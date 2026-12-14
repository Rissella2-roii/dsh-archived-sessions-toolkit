/**
 * Host half of the archived-sessions-manager bundle.
 *
 * DSH has no session-deletion API and its session store keeps a conversation
 * live in memory for the whole process once opened, so deleting only the stored
 * log would leave the conversation listed as a live ghost (and, after the
 * Workspace slot is gone, it would surface under Ungrouped). This plugin owns
 * the out-of-band operation: it archives the conversation first so the Sidebar
 * hides it even while that ghost exists, removes the stored artifacts, records
 * a tombstone for the rest of the process, and announces the removal.
 *
 * Only Node built-ins are imported: a bundle cannot resolve Harness packages.
 */
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

/** Route prefix the Client half posts deletions to. */
const ROUTE_BASE = '/plugins/dsh-archived-sessions-toolkit'

/** Largest accepted request body; a deletion request carries one id. */
const MAX_BODY_BYTES = 4096

/**
 * Files the JSONL persistence backend keeps inside one session-owned directory:
 * the durable generation (`session.vN.jsonl[.zstd]` or `session.jsonl[.zstd]`),
 * the writer lease (`session.lock`), and a transient migration temp file.
 * Anything else means the directory is not the session artifact the backend
 * described, so deletion refuses instead of removing it.
 */
const SESSION_ARTIFACT = /^session(?:\.lock|(?:\.v\d+)?\.jsonl(?:\.zstd)?|\.migration\.[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)?\.tmp)$/

/** Services this plugin cannot work without. */
export const inject = ['sessionPersistence', 'workspaceRegistry', 'sessions', 'agents', 'webServer']

/**
 * Register the deletion and state routes, and prune bookkeeping left behind by
 * an earlier deletion whose live ghost only ended with that process.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 */
export function apply(ctx) {
  /** Conversations deleted during this Host run; the live store may still list them. */
  const tombstones = new Set()

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE_BASE}/delete`,
    handler: async (req, res) => {
      if (rejectUntrusted(ctx, req, res)) return
      await handleDelete(ctx, tombstones, req, res)
    },
  }), 'archived-sessions-manager: delete route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${ROUTE_BASE}/state`,
    handler: async (req, res) => {
      if (rejectUntrusted(ctx, req, res)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        respond(res, 405, { ok: false, error: 'method-not-allowed', message: 'GET only' })
        return
      }
      respond(res, 200, { ok: true, tombstones: [...tombstones] })
    },
  }), 'archived-sessions-manager: state route')

  ctx.effect(() => {
    let stopped = false
    void pruneBookkeeping(ctx, () => stopped)
    return () => { stopped = true }
  }, 'archived-sessions-manager: bookkeeping prune')
}

/**
 * Apply the Host connection fence to one plugin route request. A page from
 * another origin, or any request the DSH host has not admitted, must never be
 * able to reach a deletion. Missing admission support fails closed.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {import('node:http').IncomingMessage} req - request.
 * @param {import('node:http').ServerResponse} res - response.
 * @returns {boolean} whether the request was rejected and already answered.
 */
function rejectUntrusted(ctx, req, res) {
  // Cordis throws when an undeclared service is read as a property, so read
  // the optional admission seam through the no-inject accessor instead.
  const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
  const rejection = connection !== null
    && connection !== undefined
    && typeof connection.requestRejection === 'function'
    ? connection.requestRejection(req)
    : 403
  if (rejection === undefined) return false
  respond(res, typeof rejection === 'number' ? rejection : 403, {
    ok: false,
    error: 'request-rejected',
    message: 'request not admitted by the DSH host',
  })
  return true
}

/**
 * Answer one deletion request.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {Set<string>} tombstones - ids deleted during this Host run.
 * @param {import('node:http').IncomingMessage} req - request.
 * @param {import('node:http').ServerResponse} res - response.
 */
async function handleDelete(ctx, tombstones, req, res) {
  if (req.method !== 'POST') {
    respond(res, 405, { ok: false, error: 'method-not-allowed', message: 'POST only' })
    return
  }
  let request
  try {
    request = await readJson(req)
  } catch (error) {
    respond(res, error.status ?? 400, { ok: false, error: error.code ?? 'bad-request', message: describe(error) })
    return
  }
  try {
    respond(res, 200, await purge(ctx, tombstones, request.sessionId))
  } catch (error) {
    const status = typeof error?.status === 'number' ? error.status : 500
    respond(res, status, {
      ok: false,
      error: typeof error?.code === 'string' ? error.code : 'delete-failed',
      message: describe(error),
    })
  }
}

/**
 * Permanently delete one stored conversation.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {Set<string>} tombstones - ids deleted during this Host run.
 * @param {unknown} rawId - requested session id.
 * @returns {Promise<{ ok: true, deleted: boolean, live: boolean, sessionId: string }>} result after every artifact and bookkeeping write settled.
 */
async function purge(ctx, tombstones, rawId) {
  const sessionId = typeof rawId === 'string' ? rawId : ''
  if (!isSafeSessionId(sessionId)) throw fail('session-id-invalid', 'not a session id', 400)

  const live = ctx.sessions.get(sessionId) !== undefined
  let snapshot
  try {
    snapshot = await ctx.sessionPersistence.stat(sessionId)
  } catch (error) {
    throw fail('session-unreadable', `could not read the stored conversation: ${describe(error)}`, 500)
  }

  // Refuse while the conversation still owns running work. An already-archived
  // conversation skips the registry's own admission check, so ask the same seam
  // directly; archiving below applies that check for a non-archived one.
  const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
  if (Array.isArray(activity) && activity.length > 0) {
    throw fail('session-active', `conversation is still active (${activity.map(activityLabel).join(', ')})`, 409)
  }

  // Keep the archive mark: the conversation may still be live in this process,
  // and an archived live row stays hidden by the Sidebar's default filter until
  // the process ends. The mark is pruned on the next activation.
  if (!ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
    try {
      await ctx.workspaceRegistry.archiveSession(sessionId)
    } catch (error) {
      throw fail('session-archive-refused', `could not archive the conversation before deleting it: ${describe(error)}`, 409)
    }
  }
  await ctx.workspaceRegistry.unpinSession(sessionId)

  let deleted = false
  if (snapshot !== undefined) {
    const directory = await sessionDirectory(sessionId, snapshot)
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })
      if (await lstat(directory).then(() => true, error => error.code !== 'ENOENT')) {
        throw fail('session-delete-unconfirmed', `the stored log survived removal at "${directory}"`, 500)
      }
      deleted = true
    }
  }

  // A deleted conversation must not keep a Workspace slot; the archive mark is
  // deliberate, so it is not cleared here.
  for (const workspace of ctx.workspaceRegistry.list()) {
    if (workspace.sessionIds.some(id => String(id) === sessionId)) {
      await workspace.detachSession(sessionId)
    }
  }
  await dropProjectionCheckpoint(sessionId)

  tombstones.add(sessionId)
  // Allowlisted Host event: every open page drops the row without a restart.
  ctx.emit('api-session/removed', sessionId)

  return { ok: true, deleted, live, sessionId }
}

/**
 * Resolve and verify the session-owned directory holding this session's log.
 * @param {string} sessionId - stored session id.
 * @param {{ location?: { path?: string } }} snapshot - backend snapshot for the session.
 * @returns {Promise<string | undefined>} the real directory path, or undefined when nothing is stored.
 */
async function sessionDirectory(sessionId, snapshot) {
  const location = snapshot.location
  if (location === undefined || typeof location.path !== 'string' || location.path === '') return undefined
  const log = normalize(location.path)
  if (!isAbsolute(log)) throw fail('session-location-unsafe', 'the stored log path is not absolute', 409)
  const directory = dirname(log)
  const project = dirname(directory)
  if (directory === project || project === dirname(project)) {
    throw fail('session-location-unsafe', 'the stored log is not inside a session-owned directory', 409)
  }
  const stats = await lstat(directory)
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw fail('session-location-unsafe', 'the session directory is not a plain directory', 409)
  }
  let names
  try {
    names = (await readdir(directory)).map(entry => String(entry))
  } catch (error) {
    throw fail('session-location-unverified', `could not list the session directory: ${describe(error)}`, 500)
  }
  const foreign = names.filter(name => !SESSION_ARTIFACT.test(name))
  if (foreign.length > 0) {
    throw fail('session-location-unsafe', `the session directory holds unexpected files: ${foreign.join(', ')}`, 409)
  }
  // The directory name is the escaped session id; require a single segment that
  // still belongs to this session rather than trusting the raw id.
  if (basename(directory) === '' || basename(directory) === sessionId) return realpath(directory)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(basename(directory))) {
    throw fail('session-location-unsafe', `the session directory name is not a session id: ${basename(directory)}`, 409)
  }
  return realpath(directory)
}

/**
 * Remove the derived projection checkpoint for one conversation, best effort.
 * @param {string} sessionId - stored session id.
 * @returns {Promise<void>} settles even when the checkpoint is absent or unreadable.
 */
async function dropProjectionCheckpoint(sessionId) {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  await rm(join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), { force: true })
    .catch(() => { /* a different storage layout keeps its own checkpoint */ })
}

/**
 * Drop archive and pin ids that belong to no stored and no live conversation:
 * the leftovers of a deletion whose live ghost ended with the previous process.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {() => boolean} stopped - whether the plugin unloaded meanwhile.
 * @returns {Promise<void>} settles after every stale id was dropped or the plugin unloaded.
 */
async function pruneBookkeeping(ctx, stopped) {
  let stored = new Set()
  try {
    const snapshots = await ctx.sessionPersistence.list()
    stored = new Set(snapshots.map(entry => String(entry.header.id)))
  } catch {
    return
  }
  if (stopped()) return
  const live = new Set(ctx.sessions.list().map(session => String(session.id)))
  const archived = ctx.workspaceRegistry.archivedSessionIds.map(String)
  for (const id of archived) {
    if (stopped()) return
    if (stored.has(id) || live.has(id)) continue
    await ctx.workspaceRegistry.unarchiveSession(id).catch(() => {})
  }
  const pinned = ctx.workspaceRegistry.pinnedSessionIds.map(String)
  for (const id of pinned) {
    if (stopped()) return
    if (stored.has(id) || live.has(id)) continue
    await ctx.workspaceRegistry.unpinSession(id).catch(() => {})
  }
}

/**
 * Reject anything that could escape the session directory as a path segment.
 * @param {string} value - candidate session id.
 * @returns {boolean} whether the id is one plain path segment.
 */
function isSafeSessionId(value) {
  if (value === '' || value === '.' || value === '..') return false
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) return false
  return !isAbsolute(value) && !/^[A-Za-z]:/.test(value)
}

/**
 * Read one bounded JSON request body.
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {Promise<Record<string, unknown>>} the parsed body.
 */
function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    let settled = false
    const stop = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > MAX_BODY_BYTES) stop(fail('body-too-large', 'request body is too large', 413))
    })
    req.on('error', (error) => { stop(fail('body-read-failed', describe(error), 400)) })
    req.on('end', () => {
      if (settled) return
      settled = true
      try {
        const parsed = body === '' ? {} : JSON.parse(body)
        if (parsed === null || typeof parsed !== 'object') throw new Error('body must be a JSON object')
        resolve(parsed)
      } catch (error) {
        reject(fail('body-invalid', `request body is not valid JSON: ${describe(error)}`, 400))
      }
    })
  })
}

/**
 * Write one JSON response.
 * @param {import('node:http').ServerResponse} res - response.
 * @param {number} status - HTTP status.
 * @param {unknown} payload - JSON payload.
 */
function respond(res, status, payload) {
  if (res.headersSent) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

/** @param {string} code - stable failure code. @param {string} message - human-readable text. @param {number} status - HTTP status. */
function fail(code, message, status) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

/** @param {unknown} item - one Workspace activity descriptor. */
function activityLabel(item) {
  if (item === null || typeof item !== 'object') return 'work'
  const { kind, label, id } = /** @type {{ kind?: unknown, label?: unknown, id?: unknown }} */ (item)
  const family = typeof kind === 'string' ? kind : 'work'
  const name = typeof label === 'string' ? label : (typeof id === 'string' ? id : '')
  return name === '' ? family : `${family}: ${name}`
}

/** @param {unknown} error - thrown value. */
function describe(error) {
  return error instanceof Error ? error.message : String(error)
}

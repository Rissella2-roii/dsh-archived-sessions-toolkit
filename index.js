/**
 * Host half of the archived-sessions-manager bundle.
 *
 * DSH has no session-deletion API, so this plugin owns the one out-of-band
 * operation the Web UI cannot perform itself: permanently deleting a
 * conversation's stored log. The Client half posts to one exact HTTP route on
 * this server, and this half removes the session-owned directory, clears the
 * Workspace registry's archive/pin/membership bookkeeping, drops the derived
 * projection checkpoint, and announces the removal so every open page updates.
 *
 * Only Node built-ins are imported: a bundle cannot resolve Harness packages.
 */
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

/** Route the Client half posts one deletion request to. */
const DELETE_ROUTE = '/plugins/dsh-archived-sessions-toolkit/delete'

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
 * Register the deletion route.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: DELETE_ROUTE,
    handler: async (req, res) => { await handle(ctx, req, res) },
  }), 'archived-sessions-manager: delete route')
}

/**
 * Answer one deletion request.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {import('node:http').IncomingMessage} req - request.
 * @param {import('node:http').ServerResponse} res - response.
 */
async function handle(ctx, req, res) {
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
    respond(res, 200, await purge(ctx, request.sessionId))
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
 * @param {unknown} rawId - requested session id.
 * @returns {Promise<{ ok: true, deleted: boolean, sessionId: string }>} result after every artifact and bookkeeping write settled.
 */
async function purge(ctx, rawId) {
  const sessionId = typeof rawId === 'string' ? rawId : ''
  if (!isSafeSessionId(sessionId)) throw fail('session-id-invalid', 'not a session id', 400)

  // The same admission seam the Sidebar's archive action uses: a turn, running
  // job, scheduled task, or subagent still owned by this conversation refuses
  // the deletion instead of racing it.
  const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
  if (Array.isArray(activity) && activity.length > 0) {
    throw fail('session-active', `conversation is still active (${activity.map(activityLabel).join(', ')})`, 409)
  }
  const agent = ctx.agents.get(sessionId)
  if (agent !== undefined && agent.status !== 'idle') {
    throw fail('session-active', 'conversation is still working', 409)
  }

  const directory = await sessionDirectory(ctx, sessionId)
  if (directory === undefined) return { ok: true, deleted: false, sessionId }

  await rm(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 })
  if (await lstat(directory).then(() => true, error => error.code !== 'ENOENT')) {
    throw fail('session-delete-unconfirmed', `the stored log survived removal at "${directory}"`, 500)
  }

  // Bookkeeping: detach the Workspace slot, then leave the archive and pin sets.
  // All three removals are existence-free, so they are safe once the log is gone.
  for (const workspace of ctx.workspaceRegistry.list()) {
    if (workspace.sessionIds.some(id => String(id) === sessionId)) {
      await workspace.detachSession(sessionId)
    }
  }
  await ctx.workspaceRegistry.unarchiveSession(sessionId)
  await ctx.workspaceRegistry.unpinSession(sessionId)

  await dropProjectionCheckpoint(sessionId)

  // Allowlisted Host event: every open page drops the row without a restart.
  ctx.emit('api-session/removed', sessionId)

  return { ok: true, deleted: true, sessionId }
}

/**
 * Resolve and verify the session-owned directory holding this session's log.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {string} sessionId - stored session id.
 * @returns {Promise<string | undefined>} the real directory path, or undefined when nothing is stored.
 */
async function sessionDirectory(ctx, sessionId) {
  let snapshot
  try {
    snapshot = await ctx.sessionPersistence.stat(sessionId)
  } catch (error) {
    throw fail('session-unreadable', `could not read the stored conversation: ${describe(error)}`, 500)
  }
  // The persistence seam resolves `undefined` for a session that is not stored,
  // which is also the state after an earlier successful deletion.
  if (snapshot === undefined) return undefined
  const location = snapshot?.location
  if (location === undefined || typeof location.path !== 'string' || location.path === '') {
    throw fail('session-location-unavailable', 'the stored conversation has no materialized log', 409)
  }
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
  return realpath(directory)
}

/**
 * Remove the derived projection checkpoint for one conversation, best effort.
 * The cache is a storage-domain record with no public delete API, so this only
 * removes the JSON artifact the shipped backend keeps for it.
 * @param {string} sessionId - stored session id.
 * @returns {Promise<void>} settles even when the checkpoint is absent or unreadable.
 */
async function dropProjectionCheckpoint(sessionId) {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  await rm(join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`), { force: true })
    .catch(() => { /* a different storage layout keeps its own checkpoint */ })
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

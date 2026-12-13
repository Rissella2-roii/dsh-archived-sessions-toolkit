/**
 * Client half of the archived-sessions-manager bundle.
 *
 * - Adds a "Permanently delete" row to every conversation's "..." / right-click
 *   menu, behind a confirmation dialog.
 * - Adds a sidebar-foot action that lists archived conversations with restore
 *   and permanent-delete controls.
 *
 * Deletion is one POST to a route the Host half registers, because the browser
 * cannot touch session storage and a bundle cannot define its own Host Remote
 * method. This module renders with React.createElement and injects its own
 * stylesheet: a plugin bundle must not import Harness Client packages.
 */
window.__ModuleLoader__.load({
  id: 'dsh-archived-sessions-toolkit',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'archivedSessionsManager'
    const ROUTE_BASE = '/plugins/dsh-archived-sessions-toolkit'
    const DELETE_ROUTE = ROUTE_BASE + '/delete'
    const STATE_ROUTE = ROUTE_BASE + '/state'
    const DELETE_ICON_KEY = 'archived-sessions-manager.delete'

    const zh = {
      'footer.label': '已归档',
      'footer.aria': '查看已归档会话',
      'list.title': '已归档会话',
      'list.description': '这些会话已从列表中隐藏。可以恢复显示，或从磁盘彻底删除。',
      'list.empty': '还没有已归档的会话。',
      'list.count': '共 {count} 个',
      'list.loading': '正在读取会话列表…',
      'list.restore': '恢复',
      'list.restoreAria': '恢复「{title}」',
      'list.deleteAria': '彻底删除「{title}」',
      'list.untitled': '未命名会话',
      'dialog.title': '彻底删除会话？',
      'dialog.desc': '将永久删除「{title}」及其已存储的完整记录，此操作无法撤销。',
      'dialog.pending': '正在删除…',
      'dialog.confirm': '彻底删除',
      'dialog.cancel': '取消',
      'dialog.close': '关闭',
      'menu.delete': '彻底删除会话',
      'toast.deleted': '已彻底删除「{title}」',
      'toast.restored': '已恢复「{title}」',
      'error.deleteFailed': '删除失败',
      'error.restoreFailed': '恢复失败',
    }

    const en = {
      'footer.label': 'Archived',
      'footer.aria': 'View archived conversations',
      'list.title': 'Archived conversations',
      'list.description': 'These conversations are hidden from the list. Restore one, or delete it permanently from disk.',
      'list.empty': 'No archived conversations yet.',
      'list.count': '{count} total',
      'list.loading': 'Loading conversations…',
      'list.restore': 'Restore',
      'list.restoreAria': 'Restore "{title}"',
      'list.deleteAria': 'Permanently delete "{title}"',
      'list.untitled': 'Untitled conversation',
      'dialog.title': 'Permanently delete this conversation?',
      'dialog.desc': 'This removes "{title}" and its stored log from disk. It cannot be undone.',
      'dialog.pending': 'Deleting…',
      'dialog.confirm': 'Delete permanently',
      'dialog.cancel': 'Cancel',
      'dialog.close': 'Close',
      'menu.delete': 'Delete conversation permanently',
      'toast.deleted': 'Deleted "{title}" permanently',
      'toast.restored': 'Restored "{title}"',
      'error.deleteFailed': 'Delete failed',
      'error.restoreFailed': 'Restore failed',
    }

    const CSS = `
.asm-footer-button {
  display: flex; align-items: center; gap: 8px; width: 100%; height: 28px; padding: 0 8px;
  border: none; border-radius: 7px; background: transparent; cursor: pointer;
  font-family: inherit; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary);
}
@media (hover: hover) { .asm-footer-button:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }
.asm-footer-button:focus-visible { outline: none; background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.asm-footer-button[data-rail] { width: 28px; height: 28px; padding: 0; justify-content: center; }
.asm-footer-icon { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 16px; height: 16px; }
.asm-footer-label { flex: 1; min-width: 0; overflow: hidden; text-align: left; text-overflow: ellipsis; white-space: nowrap; }
.asm-footer-count { flex: none; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.asm-modal-root { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 24px; }
.asm-modal-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); }
.asm-modal {
  position: relative; z-index: 1; display: flex; flex-direction: column; width: min(440px, 100%); max-height: 72vh;
  overflow: hidden; border: none; border-radius: 16px; background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-prominent); outline: none;
}
.asm-modal-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 20px 14px 10px 24px; }
.asm-modal-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.asm-modal-close {
  width: 28px; height: 28px; padding: 0; border: none; border-radius: 7px; background: transparent;
  color: var(--dsw-alias-label-secondary); font-size: 18px; line-height: 28px; cursor: pointer;
}
@media (hover: hover) { .asm-modal-close:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.asm-modal-close:disabled { opacity: 0.4; cursor: default; }
.asm-modal-description { margin: 0; padding: 0 24px; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-primary); }
.asm-modal-body { display: flex; flex-direction: column; gap: 8px; min-height: 0; overflow-y: auto; margin-top: 16px; padding: 0 24px; }
.asm-modal-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 20px 24px 24px; }
.asm-button {
  display: inline-flex; align-items: center; justify-content: center; height: 28px; padding: 0 10px;
  border: 0.5px solid transparent; border-radius: 7px; background: transparent; cursor: pointer;
  font-family: inherit; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-primary);
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3);
}
@media (hover: hover) { .asm-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
.asm-button:disabled { opacity: 0.4; cursor: default; }
.asm-button-danger { color: var(--dsw-alias-state-error-primary); }
.asm-button-danger:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover-danger); }
.asm-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.asm-error { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-state-error-primary); }
.asm-rows { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
.asm-row { display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 4px 8px; border-radius: 7px; }
@media (hover: hover) { .asm-row:hover { background: var(--dsw-alias-interactive-bg-hover); } }
.asm-row-text { display: flex; flex-direction: column; flex: 1; min-width: 0; gap: 2px; }
.asm-row-title { overflow: hidden; font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-caption); text-overflow: ellipsis; white-space: nowrap; }
.asm-row-meta { overflow: hidden; font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-tertiary); text-overflow: ellipsis; white-space: nowrap; }
.asm-row-actions { flex: none; display: flex; align-items: center; gap: 4px; }
.asm-row-action {
  display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0;
  border: none; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer;
}
@media (hover: hover) { .asm-row-action:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); } }
.asm-row-action:disabled { opacity: 0.4; cursor: default; }
.asm-row-action-danger:hover:not(:disabled) { color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-interactive-bg-hover-danger); }
`

    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        set: (next) => {
          value = next
          for (const listener of [...listeners]) listener()
        },
      }
    }

    function useStore(store) {
      return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    }

    // ---- 16px stroke glyphs in the shipped icon style ----

    function ArchiveGlyph({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 2.2, y: 2.6, width: 11.6, height: 2.9, rx: 1, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', { d: 'M3.4 7.2v4.5c0 .83.67 1.5 1.5 1.5h2.6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M12.6 7.2v2.1', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M5.6 9.4h4.9', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
    }

    function TrashGlyph({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3.2 4.4h9.6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M6.2 4.4V3.3c0-.5.4-.9.9-.9h1.8c.5 0 .9.4.9.9v1.1', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M4.4 4.4l.6 8c0 .55.47 1 1.03 1h4.94c.56 0 1.03-.45 1.03-1l.6-8', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M6.8 7.1v4M9.2 7.1v4', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }))
    }

    function RestoreGlyph({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 2.2, y: 2.6, width: 11.6, height: 2.9, rx: 1, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', { d: 'M3.4 7.2v4.5c0 .83.67 1.5 1.5 1.5h6.2c.83 0 1.5-.67 1.5-1.5V7.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M8 13.4V8.6', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('path', { d: 'M6.2 10.4L8 8.6l1.8 1.8', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    /** Shared frame-wide dialog: Escape cancels, the mask cancels, focus moves in. */
    function Dialog({ title, description, children, footer, onClose, busy, closeLabel }) {
      const dialogRef = React.useRef(null)
      React.useEffect(() => { if (dialogRef.current !== null) dialogRef.current.focus() }, [])
      React.useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || busy) return
          event.stopPropagation()
          onClose()
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => { window.removeEventListener('keydown', onKeyDown, true) }
      }, [busy, onClose])
      return h('div', { className: 'asm-modal-root' },
        h('div', { className: 'asm-modal-mask', onClick: busy ? undefined : onClose }),
        h('div', {
          ref: dialogRef, className: 'asm-modal', role: 'dialog', 'aria-modal': 'true',
          'aria-label': title, tabIndex: -1,
        },
        h('div', { className: 'asm-modal-header' },
          h('h2', { className: 'asm-modal-title' }, title),
          h('button', {
            type: 'button', className: 'asm-modal-close', 'aria-label': closeLabel,
            disabled: busy, onClick: onClose,
          }, '\u00d7')),
        description === undefined ? null : h('p', { className: 'asm-modal-description' }, description),
        h('div', { className: 'asm-modal-body' }, children),
        h('div', { className: 'asm-modal-footer' }, footer)))
    }

    function relativeTime(updatedAt, now) {
      const delta = Math.max(0, now - updatedAt)
      const minute = 60000
      const hour = 60 * minute
      const day = 24 * hour
      if (delta < minute) return 'now'
      if (delta < hour) return `${String(Math.floor(delta / minute))}m`
      if (delta < day) return `${String(Math.floor(delta / hour))}h`
      if (delta < 30 * day) return `${String(Math.floor(delta / day))}d`
      return new Date(updatedAt).toISOString().slice(0, 10)
    }

    /**
     * Project the archived conversation rows the Sidebar hides: catalog rows
     * intersected with the Workspace registry's archive set, minus the ids this
     * Host run already deleted (a still-live session keeps listing itself).
     */
    function archivedRows(ids, byId, archivedSessionIds, t, now, deleted) {
      const archived = new Set(archivedSessionIds ?? [])
      const rows = []
      for (const id of ids ?? []) {
        if (!archived.has(id)) continue
        if (deleted !== undefined && deleted.has(id)) continue
        const summary = byId[id]
        if (summary === undefined) continue
        if (summary.blank === true || summary.origin === 'subagent') continue
        const title = typeof summary.title === 'string' && summary.title.trim() !== ''
          ? summary.title.trim()
          : (summary.displayTitle ?? t('list.untitled'))
        const updatedAt = typeof summary.updatedAt === 'number' ? summary.updatedAt : undefined
        rows.push({
          id,
          title,
          cwd: summary.cwd,
          running: summary.running === true,
          updatedAt,
          meta: [
            updatedAt === undefined ? undefined : relativeTime(updatedAt, now),
            summary.cwd,
          ].filter(part => typeof part === 'string' && part !== '').join(' \u00b7 '),
        })
      }
      rows.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))
      return rows
    }

    function describe(error) {
      return error instanceof Error ? error.message : String(error)
    }

    function apply(ctx) {
      const requests = createStore({ view: 'none', target: null, busy: false, error: null })
      const settle = (next) => { requests.set(next) }
      /** Ids this Host run already deleted; a still-live session would otherwise keep listing itself. */
      const tombstones = createStore(new Set())

      const loadTombstones = async () => {
        try {
          const response = await fetch(STATE_ROUTE, { cache: 'no-store' })
          if (!response.ok) return
          const payload = await response.json()
          if (Array.isArray(payload?.tombstones)) tombstones.set(new Set(payload.tombstones))
        } catch { /* the Host route is unavailable; the local set still hides this page's deletions */ }
      }
      void loadTombstones()

      ctx.effect(() => {
        const tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-archived-sessions-toolkit'
        tag.textContent = CSS
        document.head.appendChild(tag)
        return () => { tag.remove() }
      }, 'archived-sessions-manager: styles')

      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'archived-sessions-manager: dictionaries')

      const t = ctx.locale.bind(NS)
      const text = (key, vars) => t(key, vars)

      const notify = (message, success) => {
        try { ctx.contextMenus.notify(message, success) } catch { /* the action itself already succeeded */ }
      }

      const openList = () => { void loadTombstones(); settle({ view: 'list', target: null, busy: false, error: null }) }
      const openDelete = (target) => { settle({ view: 'delete', target, busy: false, error: null }) }
      const close = () => { settle({ view: 'none', target: null, busy: false, error: null }) }

      const restoreSession = async (target) => {
        try {
          await ctx.uiWorkspace.unarchiveSession(target.id)
          notify(text('toast.restored', { title: target.title }), true)
        } catch (error) {
          settle({ view: 'list', target: null, busy: false, error: `${text('error.restoreFailed')}: ${describe(error)}` })
        }
      }

      const deleteSession = async (target) => {
        settle({ view: 'delete', target, busy: true, error: null })
        let payload
        try {
          const response = await fetch(DELETE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessionId: target.id }),
          })
          payload = await response.json().catch(() => ({}))
          if (!response.ok) {
            throw new Error(typeof payload.message === 'string'
              ? `${payload.error ?? 'delete-failed'}: ${payload.message}`
              : `HTTP ${String(response.status)}`)
          }
        } catch (error) {
          settle({ view: 'delete', target, busy: false, error: `${text('error.deleteFailed')}: ${describe(error)}` })
          return
        }
        close()
        // The stored log is gone. Do NOT refresh the catalog here: the Host keeps
        // the conversation live in memory until DSH restarts, and a list refresh
        // would list it again (as Ungrouped, since its Workspace slot is gone).
        // The Host's `api-session/removed` event drops the row, and the tombstone
        // set keeps this plugin's own list from showing the live ghost.
        tombstones.set(new Set([...tombstones.getSnapshot(), target.id]))
        notify(text('toast.deleted', { title: target.title }), true)
        return payload
      }

      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: 'archived-sessions-manager',
        order: 50,
        locale: NS,
        inject: () => ({ openList, tombstones }),
      }, ArchivedFooterButton))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'archived-sessions-manager.overlay',
        order: 60,
        locale: NS,
        inject: () => ({ requests, deleteSession, restoreSession, openDelete, close, tombstones }),
      }, ArchivedOverlay))

      ctx.effect(() => ctx.contextMenus.register({
        id: 'archived-sessions-manager.delete',
        target: 'session',
        order: 700,
        resolve: (target) => [{
          id: 'delete',
          label: text('menu.delete'),
          danger: true,
          separatorBefore: true,
          afterContent: true,
          icon: { key: DELETE_ICON_KEY },
          failureLabel: text('error.deleteFailed'),
          run: () => { openDelete({ id: target.sessionId, title: target.displayTitle }) },
        }],
      }), 'archived-sessions-manager: menu action')

      ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
        name: 'contextMenu.icon',
        key: DELETE_ICON_KEY,
      }, DeleteMenuIcon))
    }

    function DeleteMenuIcon() {
      return h('span', { style: { display: 'inline-flex' } }, h(TrashGlyph, { size: 14 }))
    }

    /** Sidebar-foot row: an icon, and while wide a label plus the archived count. */
    function ArchivedFooterButton({ wide, useSessions, useWorkspaces, openList, tombstones, t }) {
      const ids = useSessions(snapshot => snapshot.ids)
      const byId = useSessions(snapshot => snapshot.byId)
      const archivedSessionIds = useWorkspaces(snapshot => snapshot.archivedSessionIds)
      const deleted = useStore(tombstones)
      let count = 0
      for (const id of archivedSessionIds ?? []) {
        if (deleted.has(id)) continue
        if (ids.includes(id) && byId[id] !== undefined) count += 1
      }
      return h('button', {
        type: 'button',
        className: 'asm-footer-button',
        'data-rail': wide ? undefined : '',
        'aria-label': t('footer.aria'),
        title: wide ? undefined : t('footer.aria'),
        onClick: openList,
      },
      h('span', { className: 'asm-footer-icon' }, h(ArchiveGlyph, { size: wide ? 16 : 18 })),
      wide ? h('span', { className: 'asm-footer-label' }, t('footer.label')) : null,
      wide && count > 0 ? h('span', { className: 'asm-footer-count' }, String(count)) : null)
    }

    /** Frame-wide surface: the archived list, or one deletion confirmation. */
    function ArchivedOverlay({ useSessions, useWorkspaces, requests, deleteSession, restoreSession, openDelete, close, tombstones, t }) {
      const state = useStore(requests)
      const ids = useSessions(snapshot => snapshot.ids)
      const byId = useSessions(snapshot => snapshot.byId)
      const phase = useSessions(snapshot => snapshot.phase)
      const archivedSessionIds = useWorkspaces(snapshot => snapshot.archivedSessionIds)
      const deleted = useStore(tombstones)

      if (state.view === 'none') return null

      if (state.view === 'delete' && state.target !== null) {
        const target = state.target
        return h(Dialog, {
          title: t('dialog.title'),
          description: t('dialog.desc', { title: target.title }),
          onClose: close,
          closeLabel: t('dialog.close'),
          busy: state.busy,
          footer: [
            h('button', {
              key: 'cancel', type: 'button', className: 'asm-button', disabled: state.busy, onClick: close,
            }, t('dialog.cancel')),
            h('button', {
              key: 'confirm', type: 'button', className: 'asm-button asm-button-danger',
              disabled: state.busy, onClick: () => { void deleteSession(target) },
            }, t('dialog.confirm')),
          ],
        },
        state.busy ? h('p', { className: 'asm-note', role: 'status' }, t('dialog.pending')) : null,
        state.error === null ? null : h('p', { className: 'asm-error', role: 'alert' }, state.error))
      }

      const rows = archivedRows(ids, byId, archivedSessionIds, t, Date.now(), deleted)
      const empty = phase !== 'pending' && rows.length === 0
      return h(Dialog, {
        title: t('list.title'),
        description: t('list.description'),
        onClose: close,
        closeLabel: t('dialog.close'),
        busy: false,
        footer: [
          h('span', { key: 'count', className: 'asm-note', style: { marginRight: 'auto' } },
            t('list.count', { count: rows.length })),
          h('button', { key: 'close', type: 'button', className: 'asm-button', onClick: close }, t('dialog.close')),
        ],
      },
      state.error === null ? null : h('p', { className: 'asm-error', role: 'alert' }, state.error),
      phase === 'pending' ? h('p', { className: 'asm-note' }, t('list.loading')) : null,
      empty ? h('p', { className: 'asm-note' }, t('list.empty')) : null,
      rows.length === 0 ? null : h('ul', { className: 'asm-rows' },
        rows.map(row => h(ArchivedRow, {
          key: row.id,
          row,
          onRestore: () => { void restoreSession({ id: row.id, title: row.title }) },
          onDelete: () => { openDelete({ id: row.id, title: row.title }) },
          t,
        }))))
    }

    /** One archived conversation: muted title, recency and path, then its two actions. */
    function ArchivedRow({ row, onRestore, onDelete, t }) {
      return h('li', { className: 'asm-row', 'data-session-id': row.id },
        h('div', { className: 'asm-row-text' },
          h('span', { className: 'asm-row-title', title: row.title }, row.title),
          row.meta === '' ? null : h('span', { className: 'asm-row-meta', title: row.cwd ?? row.meta }, row.meta)),
        h('div', { className: 'asm-row-actions' },
          h('button', {
            type: 'button',
            className: 'asm-row-action',
            title: t('list.restore'),
            'aria-label': t('list.restoreAria', { title: row.title }),
            disabled: row.running,
            onClick: onRestore,
          }, h(RestoreGlyph, { size: 14 })),
          h('button', {
            type: 'button',
            className: 'asm-row-action asm-row-action-danger',
            title: t('list.deleteAria', { title: row.title }),
            'aria-label': t('list.deleteAria', { title: row.title }),
            disabled: row.running,
            onClick: onDelete,
          }, h(TrashGlyph, { size: 14 }))))
    }

    return {
      inject: [
        'slots', 'locale', 'contextMenus', 'sessions', 'workspaces', 'uiWorkspace',
      ],
      apply,
    }
  },
})

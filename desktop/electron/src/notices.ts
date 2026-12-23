/**
 * macOS notifications for approvals: the ops and answers of desktop/NotificationBridge.swift, which
 * names each. One notice per id however many windows post it; a click brings the window that posted
 * it forward and tells the page.
 */
import { Notification, shell, type BrowserWindow, type WebContents } from 'electron'
import { BACKGROUND, log } from './shell-state'

const OPEN_EVENT = 'walnut:open-approval'
const PREFIX = 'walnut-approval-'
const live = new Map<string, Notification>()
let clicked: { id: string; at: number } | null = null
/** What macOS answered the last post; `ask` before the first one. */
let access: 'ask' | 'allowed' | 'off' = 'ask'

interface Host {
  windowOf(wc: WebContents): BrowserWindow | null
  bringForward(win: BrowserWindow): void
  fallback(): BrowserWindow | null
  bundleId: string
}

function post(host: Host, from: WebContents, id: string, title: string, body: string): Promise<Record<string, unknown>> {
  if (live.has(id)) return Promise.resolve({ posted: false, status: 'already' })
  // A test copy beside the person's own apps never shows a notice, nor sounds one.
  if (BACKGROUND || !Notification.isSupported()) return Promise.resolve({ posted: false, status: 'off' })
  const note = new Notification({ id: PREFIX + id, groupId: 'walnut-approvals', title, body })
  live.set(id, note)
  note.on('click', () => {
    log('approval_notice_clicked', { approval: id })
    clicked = { id, at: Date.now() }
    const win = (from.isDestroyed() ? null : host.windowOf(from)) ?? host.fallback()
    if (!win) return
    host.bringForward(win)
    void win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(OPEN_EVENT)}, { detail: ${JSON.stringify({ id })} }))`).catch(() => {})
  })
  return new Promise((resolve) => {
    const done = (answer: Record<string, unknown>): void => { clearTimeout(timer); resolve(answer) }
    // macOS answers after the person does, the first time: no answer yet is not a refusal.
    const timer = setTimeout(() => done({ posted: true, status: 'ask' }), 20_000)
    note.once('show', () => { access = 'allowed'; log('approval_notice_posted', { approval: id }); done({ posted: true, status: 'allowed' }) })
    note.once('failed', (_e, error) => {
      access = 'off'
      live.delete(id)
      log('approval_notice_failed', { error })
      done({ posted: false, status: 'off', error })
    })
    note.show()
  })
}

export async function answerNotice(host: Host, from: WebContents, raw: unknown): Promise<Record<string, unknown>> {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const text = (k: string, max: number): string => (typeof body[k] === 'string' ? (body[k] as string).slice(0, max) : '')
  const id = text('id', 80)
  switch (body.op) {
    case 'status':
      return { status: !BACKGROUND && Notification.isSupported() ? access : 'off' }
    case 'post':
      if (!id) throw new Error('no id')
      return post(host, from, id, text('title', 200), text('body', 400))
    case 'clear':
      if (!id) throw new Error('no id')
      live.delete(id)
      if (process.platform === 'darwin') Notification.remove(PREFIX + id)
      return { cleared: true }
    case 'keep': {
      const keep = new Set((Array.isArray(body.ids) ? body.ids : []).filter((x): x is string => typeof x === 'string').map((x) => PREFIX + x))
      if (process.platform !== 'darwin') return { removed: 0 }
      const stale = (await Notification.getHistory()).map((n) => n.id).filter((x) => x.startsWith(PREFIX) && !keep.has(x))
      if (stale.length) Notification.remove(stale)
      return { removed: stale.length }
    }
    case 'take': {
      const c = clicked
      clicked = null
      return c && Date.now() - c.at < 120_000 ? { id: c.id } : {}
    }
    case 'settings':
      await shell.openExternal(`x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${host.bundleId}`)
      return { opened: true }
    default:
      throw new Error('unknown op')
  }
}

/** An empty page at the console's address, which no server is asked for: the store is the address's, the code is page.ts. */
import { BrowserWindow, net, session } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { MovePage } from './steps'

const PLACE = '/walnut-move-in'
let users = 0

/** While `use` runs, that place answers with an empty page, whatever server runs there. All else goes where it went. */
export async function withEmptyPages<T>(use: () => Promise<T>): Promise<T> {
  const { protocol } = session.defaultSession
  if (users++ === 0) {
    protocol.handle('http', (r) => (new URL(r.url).pathname === PLACE
      ? new Response('<!doctype html><title>walnut-move-in</title>', { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } })
      : net.fetch(r, { bypassCustomProtocolHandlers: true })))
  }
  try { return await use() } finally { if (--users === 0) protocol.unhandle('http') }
}

export const pageScript = (): string => fs.readFileSync(path.join(__dirname, 'move-page.js'), 'utf8')

/** `stop` closes it, also while it loads: what waits for it ends with an error. */
export async function openEmptyPage(origin: string, stop: AbortSignal): Promise<MovePage> {
  if (stop.aborted) throw new Error('stopped')
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  const close = (): void => { stop.removeEventListener('abort', close); if (!win.isDestroyed()) win.destroy() }
  stop.addEventListener('abort', close)
  const gone = new Promise<never>((_yes, no) => {
    win.webContents.once('render-process-gone', () => no(new Error('the page stopped')))
    win.once('closed', () => no(new Error('the page was closed')))
  })
  gone.catch(() => {})
  const call = <T>(js: string): Promise<T> => Promise.race([win.webContents.executeJavaScript(js) as Promise<T>, gone])
  try {
    await Promise.race([win.loadURL(`${origin}${PLACE}`), gone])
    if (await call('document.title') !== 'walnut-move-in') throw new Error('another page answered')
    await call(pageScript() + ';0')
    return { call, close }
  } catch (err) { close(); throw err }
}

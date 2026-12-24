/**
 * The console opens fast when its server is slow (loadConsole in desktop/main.swift: WebKit's cached
 * page after 1.5 s). After a wake or a deploy a server can take seconds to answer its first request;
 * the page itself starts from what it kept, and its code is in Chromium's cache for good
 * (`/assets/`, immutable). So only the HTML is missing, and this keeps the last one it was given.
 *
 * Chromium has no "from the cache, else the network" for a window that has loaded something
 * (navigationHistory.restore does it, in a new window only). Its debugger protocol can answer the
 * one request for the document, with the address and the origin as they are. It is attached only
 * for that request: a server that answers in time is never touched.
 *
 * After a deploy the kept page is the build before. The server still has that build's code, and
 * nothing loads the new one by itself, as for a window left open: the page finds the newer build
 * at its own check and says so, and the reload is the reader's press.
 */
import { app, type WebContents } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { BACKGROUND, log } from '../shell-state'

const AFTER_MS = 1500
interface Page { port: number; headers: Array<{ name: string; value: string }>; html: string }
const file = (): string => path.join(app.getPath('userData'), 'console-start.json')
/** Of the body as it was sent, or of the connection: they are not true of the kept text. */
const NOT_KEPT = new Set(['content-length', 'content-encoding', 'transfer-encoding', 'connection', 'keep-alive', 'date', 'etag', 'last-modified', 'set-cookie'])

function kept(port: number): Page | null {
  try {
    const page = JSON.parse(fs.readFileSync(file(), 'utf8')) as Page
    return page.port === port && typeof page.html === 'string' && Array.isArray(page.headers) ? page : null
  } catch { return null }
}

/** The page the server gives now, for a start when it does not answer. */
async function keep(port: number): Promise<void> {
  const r = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(30_000) })
  const html = await r.text()
  // Only the console, and only one that names its code: never an error page.
  if (!r.ok || !/<title>[^<]*Walnut/i.test(html) || !/<script[^>]+src=/.test(html)) return
  const page: Page = { port, html, headers: [...r.headers].filter(([name]) => !NOT_KEPT.has(name.toLowerCase())).map(([name, value]) => ({ name, value })) }
  const text = JSON.stringify(page)
  if (text === (await fs.promises.readFile(file(), 'utf8').catch(() => ''))) return
  await fs.promises.writeFile(file() + '.tmp', text, { mode: 0o600 })
  await fs.promises.rename(file() + '.tmp', file())
}

async function fromKept(wc: WebContents, url: string, page: Page): Promise<void> {
  const { debugger: chromium } = wc
  chromium.attach('1.3')
  try {
    const paused = new Promise<string>((resolve) => chromium.on('message', (_e, method, params: { requestId: string }) => { if (method === 'Fetch.requestPaused') resolve(params.requestId) }))
    await chromium.sendCommand('Fetch.enable', { patterns: [{ urlPattern: url, resourceType: 'Document' }] })
    void wc.loadURL(url).catch(() => { /* did-fail-load has it */ })
    const requestId = await Promise.race([paused, new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('the page asked for nothing')), 5000))])
    await chromium.sendCommand('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: page.headers, body: Buffer.from(page.html).toString('base64') })
  } finally {
    chromium.removeAllListeners('message')
    if (chromium.isAttached()) chromium.detach()
  }
}

/** Loads the console's root, from the kept page when the server has not answered in time. */
export async function openConsole(wc: WebContents, url: string, port: number): Promise<void> {
  const page = kept(port)
  const late = page && setTimeout(() => {
    done()
    if (wc.isDestroyed() || !wc.isLoading() || wc.debugger.isAttached()) return
    log('console_start_from_cache', { afterSec: AFTER_MS / 1000 })
    void fromKept(wc, url, page).catch((err: Error) => log('console_cache_failed', { error: err.message }))
  }, AFTER_MS)
  /** The page is there, or the person went to another: no kept page over it. */
  const done = (): void => {
    if (late) clearTimeout(late)
    wc.off('did-navigate', done)
    wc.off('did-start-navigation', elsewhere)
  }
  const elsewhere = (d: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>): void => { if (d.isMainFrame && !d.isSameDocument && d.url !== url) done() }
  wc.on('did-navigate', done)
  wc.on('did-start-navigation', elsewhere)
  // The server's own page for next time, once it has a moment.
  wc.once('did-finish-load', () => setTimeout(() => void keep(port).catch(() => {}), BACKGROUND ? 200 : 5000))
  await wc.loadURL(url).catch(() => { /* did-fail-load has it, or the kept page took its place */ })
}

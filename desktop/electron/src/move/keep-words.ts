/**
 * What the page holds that could be lost, in a file for the Swift app (`words-back/export.jsonl` in this app's
 * data folder): so a person who goes back to that app finds their unsent words there, also when this one
 * no longer opens. Written as the app quits, before it is swapped for the other one (keepWords), and
 * by itself once the words changed, at most once a minute and only while the page has nothing else to do.
 * What is written, and when that is needless, is in kept-file.ts; here are the pages it asks. The Swift app
 * takes the file in with the same rules as this one uses for its own move (swift/app.ts).
 */
import { app, powerMonitor, session, type BrowserWindow } from 'electron'
import { REPLACES_INSTALLED_APP } from '../flavor'
import { log } from '../shell-state'
import { openEmptyPage, pageScript, withEmptyPages } from './empty-page'
import { folder, type Address } from './file'
import { keepFile } from './kept-file'
import type { Kept } from './page'
import { readRecord } from './record'

const EVERY_MS = 60_000
/** A page that does not answer in this time is left alone, and an empty one is asked. */
const ANSWER_MS = 3000
const QUIT_MS = 5000
/** The world of page.ts beside the console's own code, which never sees it. */
const WORLD = 1871

/** On average no more than 100 kB a second, however much the page holds. */
export const restOf = (bytes: number): number => Math.max(EVERY_MS, bytes / 100)

/** `page`: the window that shows the console now. `port`: where a console is looked for before one was found. */
interface Deps { page(): BrowserWindow | null; port(): number }
let deps: Deps | null = null
/** Where the last console was, also while its server is away; null: none ran since the start. */
let here: string | null = null
const left = new Set<string>()
let notBefore = 0
/** Every keepWords there was, one after the other. A save by itself that one of them overtakes writes nothing, and none waits for it. */
let asked = 0
let turn: Promise<void> = Promise.resolve()
let busy = 0

/** The console of the server at `port` opens. */
export function consoleOpens(port: number): void {
  const at = `http://localhost:${port}`
  if (here !== null && here !== at) left.add(here)
  here = at
}

/** `stop` is called at the end of the time. */
async function within<T>(ms: number, what: (stop: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController()
  let timer: NodeJS.Timeout | undefined
  try { return await Promise.race([what(stop.signal), new Promise<never>((_yes, no) => { timer = setTimeout(() => { no(new Error('the page did not answer')); stop.abort() }, ms) })]) } finally { clearTimeout(timer) }
}

/** The console's own page, asked beside its code. */
async function besideConsole<T>(win: BrowserWindow, js: string): Promise<T> {
  const run = <R>(code: string): Promise<R> => win.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<R>
  if (await run<string>('typeof walnutMove') === 'undefined') await run(pageScript() + ';0')
  return run<T>(js)
}

async function ask(origin: string, last: Address, calm: boolean): Promise<Kept | null> {
  const win = origin === here ? deps?.page() ?? null : null
  const js = (idle: boolean): string => `walnutMove.keep(${JSON.stringify({ words: last.words, all: last.all })}, ${idle})`
  if (win) {
    try { return await within(calm ? 2 * ANSWER_MS + 5000 : ANSWER_MS, () => besideConsole<Kept | null>(win, js(calm))) } catch (err) {
      if (calm) throw err
      log('words_page_not_asked', { error: (err as Error).message })
    }
  }
  return withEmptyPages(() => within(3 * ANSWER_MS, async (stop) => {
    const page = await openEmptyPage(origin, stop)
    try { return await page.call<Kept | null>(js(false)) } finally { page.close() }
  }))
}

async function save(calm: boolean, over: () => boolean): Promise<void> {
  if (calm && here === null) return
  busy++
  try {
    const from = performance.now()
    // What the file says was sent stays sent here, should the power fail.
    session.defaultSession.flushStorageData()
    const userData = app.getPath('userData')
    // Words of an earlier start may be at any address one was at, and in no file yet.
    const also = here !== null ? [] : [`http://localhost:${deps!.port()}`, ...readRecord(folder(userData)).origins]
    const { wrote, unread } = await keepFile({ userData, here, calm, left, also, over, ask: (origin, last) => ask(origin, last, calm) })
    if (wrote) {
      notBefore = Date.now() + restOf(wrote.bytes)
      log('words_kept', { ...wrote, ms: Math.round(performance.now() - from), calm })
    }
    // After all that could be written.
    if (unread.length > 0) throw new Error(`What was typed at ${unread.map(([o]) => o.replace('http://', '')).join(' and ')} could not be read (${unread[0]![1].message}).`)
  } finally { busy-- }
}

/**
 * Every word this app holds is in the file, whole and on the disk, when it resolves; it rejects when one may not be, with a reason
 * the person is told (server/change.ts). Nothing changed since the last one: nothing is written.
 */
export async function keepWords(): Promise<void> {
  if (!REPLACES_INSTALLED_APP) return
  if (!deps) throw new Error('Walnut is still starting.')
  asked++
  turn = turn.catch(() => {}).then(() => save(false, () => false))
  await turn
}

/** One look by itself, unless one is under way. Never throws. */
export async function keepByItself(): Promise<void> {
  if (busy > 0 || !deps?.page() || Date.now() < notBefore) return
  const at = asked
  try { await save(true, () => asked !== at) } catch (err) { log('words_not_kept', { error: (err as Error).message }) }
}

/** From now on by itself. */
export function startKeepingWords(d: Deps): void {
  if (!REPLACES_INSTALLED_APP) return
  deps = d
  setInterval(() => void keepByItself(), EVERY_MS).unref()
  /** A logout held up here would be called off. The last minute's words are in this app's own store. */
  let logout = false
  powerMonitor.on('shutdown', () => { logout = true; setTimeout(() => { logout = false }, 60_000) })
  let state: 'open' | 'keeping' | 'kept' = 'open'
  // Every window is closed by now, so this has what each page wrote as it closed.
  app.on('will-quit', (e) => {
    if (state === 'kept' || logout) return
    e.preventDefault()
    if (state === 'keeping') return
    state = 'keeping'
    void within(QUIT_MS, () => keepWords()).catch((err: Error) => log('words_not_kept', { error: err.message })).finally(() => { state = 'kept'; app.quit() })
  })
}

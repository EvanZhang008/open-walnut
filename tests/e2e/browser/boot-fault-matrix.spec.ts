/**
 * A start whose files fail: each file a start loads, failing each way it fails in real use, in
 * both engines, against the start's guard (web/src/boot-guard-inline.ts) and the stale-build
 * recovery (web/src/utils/stale-assets.ts).
 *
 * The built SPA starts behind a front of this spec's own (failing-front.ts): the product's static
 * stack over the same build, with one of its files failing (the connection cut, a 404, a 500 from
 * a disk that will not open the file, a page's HTML in its place with 200, an error that tells a
 * cache to keep it), as often as the case says. No Playwright route is used, so the browser's
 * caches work as in real use, and what reached the server is the front's own record.
 *
 * What every case is held to:
 *   - a file that fails once: the console (or the pop-out's view) comes up with every stylesheet
 *     in, a stylesheet in the same document and code after one load again, and neither the crash
 *     screen nor the "could not finish loading" screen is ever drawn;
 *   - a start that recovers is not an error of the page: no `unhandledrejection` and no uncaught
 *     `error` reaches the window, in any document (what utils/browser-logger.ts sends the server
 *     as `[unhandledrejection]` and `[uncaught]`, the lines the real-use watch counts);
 *   - never a reload over unsaved text;
 *   - never loading again without end, also where sessionStorage refuses every write: 7
 *     documents at most (the first, the guard's three, the stale-build recovery's three);
 *   - never left blank or on the launch logo: the console, or a screen with a key that works. A
 *     file that never comes is no render crash: where it reaches the root boundary, the screen
 *     says a part of the app did not download and offers Reload, never the reset of the saved
 *     layout;
 *   - nothing a person stored is cleared, and a file that did not load is never counted as a crash
 *     of the page (the root boundary's self-heal clears the session, the layout and, on the third,
 *     the stored preferences on the server: utils/crash-recovery.ts).
 *
 * What it caught on the guard as first landed (2026-12-18, each red before its fix):
 *   - sessionStorage refusing writes with the plugin loader lost: the page loaded again without end;
 *   - WebKit's words for code answered with a page ("'text/html' is not a valid JavaScript MIME
 *     type.") were not taken for a lost file: a failure screen with no load again;
 *   - code that failed once and came back after a load again still raised `unhandledrejection`;
 *   - Chromium fires `load` for a stylesheet answered with a page: the console came up without it;
 *   - a lazy screen's code that never came was counted as a crash of the page: the second in a
 *     minute emptied the session and trimmed the layout, and left the pop-out for `/`.
 *
 * Both engines: `PW_WEBKIT=1 bun x playwright test boot-fault-matrix --project chromium --project webkit`.
 * BOOT_MATRIX_OUT=<file> appends every case's reading to it (the engine's words, the requests).
 * BOOT_MATRIX_SHOTS=<directory> keeps a picture of the root boundary's screen for a lost file.
 * On the dev server (PW_DEV_SPA=1) there is no hashed file to fail: every case is skipped.
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { startFront, type Front, type Hit, type Kind } from './failing-front'
import { RETURNING_VISITOR_FOLDS } from './pw-storage'
import { onShownPage } from './shown-page-helpers'
import { moduleUrl, servedBuildDir } from './test-spa'

test.use({ viewport: { width: 1440, height: 900 } })
test.setTimeout(240_000)

type Times = 0 | 1 | 2 | 'always'
type State = 'console' | 'recovery' | 'lost file screen' | 'failed screen' | 'popout'

const KINDS: readonly Kind[] = ['abort', '404', '500', 'html']
const KEPT: Kind = 'kept'
// Asked of the whole document from inside the page: never what Home holds while it is behind another page.
const SHELL = onShownPage('.app-shell .sidebar-link')
const CRASH = 'Something went wrong rendering the page.'
const FAILED_SCREEN = onShownPage('[data-testid="boot-failed"]')
/** The root boundary's screen for a file of the app that did not load (components/common/AppErrorBoundary.tsx). */
const LOST_FILE_SCREEN = onShownPage('[data-testid="app-file-lost"]')
/**
 * A wait of the start's guard, in ms, read from its source: the guard is written into the page as
 * text and exports nothing (web/src/boot-guard-inline.ts). A name that is gone fails the file.
 */
const GUARD_SOURCE = fs.readFileSync(path.resolve(process.cwd(), 'web/src/boot-guard-inline.ts'), 'utf8')
function guardMs(name: string): number[] {
  const written = new RegExp(`const ${name} = ([^;]+);`).exec(GUARD_SOURCE)?.[1]
  const values = [...(written ?? '').matchAll(/\d[\d_]*/g)].map((n) => Number(n[0].replace(/_/g, '')))
  if (!values.length) throw new Error(`boot-guard-inline.ts no longer has a constant ${name}`)
  return values
}
const GUARD_RELOAD_WAITS_MS = guardMs('RELOAD_WAITS_MS')
/** The start's guard reloads three times at most (1 s, 3 s, 8 s apart), the stale-build recovery three more. */
const GUARD_RELOADS = GUARD_RELOAD_WAITS_MS.length
const STALE_RELOADS = 3
/**
 * Nothing changed for this long, so nothing more will: the longest a page stays as it is and
 * still loads again. That is the guard's longest wait before a reload (8 s, with a screen of the
 * root boundary already drawn), then the 3 s it gives links still loading, then its limit on
 * asking for every code file (8 s: a pass that ran out of time is gone on with before a later
 * reload, and the stale-build recovery's reload waits for the same two), and 2 s over.
 */
const QUIET_MS = Math.max(...GUARD_RELOAD_WAITS_MS) + guardMs('LINKS_SETTLE_MS')[0]! + guardMs('ASK_ALL_MS')[0]! + 2_000
const OUT = process.env.BOOT_MATRIX_OUT ? path.resolve(process.cwd(), process.env.BOOT_MATRIX_OUT) : null
const SHOTS = process.env.BOOT_MATRIX_SHOTS ? path.resolve(process.cwd(), process.env.BOOT_MATRIX_SHOTS) : null
const STORED = [{ name: 'walnut-todo-panel-design', value: 'project' }, ...RETURNING_VISITOR_FOLDS]

/**
 * The chunk that holds the session panel, which App imports, or its stylesheet: asked of the build
 * (test-spa.ts moduleUrl) when a case runs. App shares that chunk with other screens, so the bundler
 * names it after whichever module it likes: it was SessionPanel-*, then DraftSessionPanel-*.
 */
const panelFile = (ext: 'js' | 'css'): RegExp => {
  const chunk = /^\/assets\/([\w-]+)-[0-9a-f]{12}\.js$/.exec(moduleUrl('/src/components/sessions/SessionPanel.tsx'))?.[1]
  if (!chunk) throw new Error('the build names the session panel\'s chunk another way')
  return new RegExp(`^/assets/${chunk}-[0-9a-f]{12}\\.${ext}$`)
}

const FILES = {
  'global stylesheet': { re: /^\/assets\/global-styles-[0-9a-f]{12}\.css$/, css: true },
  'App stylesheet': { re: /^\/assets\/App-[0-9a-f]{12}\.css$/, css: true },
  'a stylesheet App imports': { get re() { return panelFile('css') }, css: true },
  'main stylesheet': { re: /^\/assets\/main-[0-9a-f]{12}\.css$/, css: true },
  'App code': { re: /^\/assets\/App-[0-9a-f]{12}\.js$/, css: false },
  'a chunk App imports': { get re() { return panelFile('js') }, css: false },
  'main code': { re: /^\/assets\/main-[0-9a-f]{12}\.js$/, css: false },
  'plugin loader code': { re: /^\/assets\/loader-[0-9a-f]{12}\.js$/, css: false },
  'entry script': { re: null, css: false },
} as const
type FileName = keyof typeof FILES

interface Watch {
  /** Documents the tab made (1: no reload), counted as each starts. */
  loads: () => number
  /** Times an element of the page ended without its file (a stylesheet link's error, or its load with no rule; a module script's error). */
  linkErrors: (re: RegExp) => number
  /** Times an import of the page failed on a file (Vite's `vite:preloadError`). */
  importFailures: () => number
  /** Which screens were ever drawn, in any document. */
  ever: Set<'crash screen' | 'lost file screen' | 'failed screen'>
  lines: string[]
  /** Every `unhandledrejection` and uncaught `error` at the window, in any document, as browser-logger.ts hears them. */
  pageErrors: string[]
  /** The same as Playwright reports them (`pageerror`). */
  playwrightErrors: string[]
  /** Every `vite:preloadError`, with its words and whether a listener cancelled it. */
  preloadErrors: string[]
}

async function watch(page: Page): Promise<Watch> {
  let documents = 0
  let imports = 0
  const errors: string[] = []
  const lines: string[] = []
  const ever: Watch['ever'] = new Set()
  const pageErrors: string[] = []
  const playwrightErrors: string[] = []
  const preloadErrors: string[] = []
  const nameless = (text: string): string => text.replace(/-[0-9a-f]{12}\.(css|js)/g, '-<hash>.$1').slice(0, 300)
  page.on('pageerror', (e) => { playwrightErrors.push(nameless(String(e.message))) })
  await page.exposeBinding('__pwPageError', (_source, text: string) => { pageErrors.push(nameless(text)) })
  await page.exposeBinding('__pwPreloadError', (_source, text: string) => { preloadErrors.push(nameless(text)) })
  page.on('console', (m) => {
    const text = m.text()
    if (/\[boot\]|\[assets\]|crash-recovery|error-boundary|stale build|previous build/.test(text)) lines.push(text.slice(0, 300))
  })
  await page.exposeBinding('__pwDocument', (source) => { if (source.frame === page.mainFrame()) documents++ })
  await page.exposeBinding('__pwLinkError', (_source, file: string) => { errors.push(file) })
  await page.exposeBinding('__pwImportFailed', () => { imports++ })
  await page.exposeBinding('__pwEver', (_source, what: 'crash screen' | 'lost file screen' | 'failed screen') => { ever.add(what) })
  await page.addInitScript(({ crash, lost, failed }) => {
    const pw = window as unknown as { __pwLinkError: (f: string) => Promise<void>; __pwDocument: () => Promise<void>; __pwImportFailed: () => Promise<void>; __pwEver: (w: string) => Promise<void>; __pwPageError: (t: string) => Promise<void>; __pwPreloadError: (t: string) => Promise<void> }
    void pw.__pwDocument()
    const tell = (address: string): void => { void pw.__pwLinkError(new URL(address).pathname) }
    const styleLink = (e: Event): HTMLLinkElement | null => {
      const t = e.target as HTMLLinkElement | null
      return t && t.tagName === 'LINK' && t.rel === 'stylesheet' ? t : null
    }
    document.addEventListener('error', (e) => {
      const link = styleLink(e)
      if (link) { tell(link.href); return }
      const script = e.target as HTMLScriptElement | null
      if (script && script.tagName === 'SCRIPT' && script.type === 'module' && script.src) tell(script.src)
    }, true)
    document.addEventListener('load', (e) => {
      const t = styleLink(e)
      if (!t) return
      let rules = 0
      try { rules = t.sheet ? t.sheet.cssRules.length : 0 } catch { rules = 1 }
      if (rules === 0) tell(t.href)
    }, true)
    window.addEventListener('vite:preloadError', () => { void pw.__pwImportFailed() })
    // Its words, and (read once every listener has run) whether it was cancelled.
    window.addEventListener('vite:preloadError', (e) => {
      const payload = (e as Event & { payload?: unknown }).payload as { message?: string } | undefined
      const words = String(payload?.message ?? payload)
      setTimeout(() => { void pw.__pwPreloadError(`${words} | cancelled: ${e.defaultPrevented}`) }, 0)
    })
    // As utils/browser-logger.ts listens (not in the capture phase: an element's load error never gets here).
    window.addEventListener('error', (e) => { if (e.target === window) void pw.__pwPageError(`[uncaught] ${String(e.message)}`) })
    window.addEventListener('unhandledrejection', (e) => {
      const reason = e.reason as { message?: string } | undefined
      void pw.__pwPageError(`[unhandledrejection] ${String(reason?.message ?? reason)}`)
    })
    let crashSeen = false
    let lostSeen = false
    let failedSeen = false
    new MutationObserver(() => {
      if (!crashSeen && (document.getElementById('root')?.textContent ?? '').includes(crash)) { crashSeen = true; void pw.__pwEver('crash screen') }
      if (!lostSeen && document.querySelector(lost)) { lostSeen = true; void pw.__pwEver('lost file screen') }
      if (!failedSeen && document.querySelector(failed)) { failedSeen = true; void pw.__pwEver('failed screen') }
    }).observe(document, { childList: true, subtree: true, characterData: true })
  }, { crash: CRASH, lost: LOST_FILE_SCREEN, failed: FAILED_SCREEN })
  return { loads: () => documents, linkErrors: (re) => errors.filter((f) => re.test(f)).length, importFailures: () => imports, ever, lines, pageErrors, playwrightErrors, preloadErrors }
}

const fronts: Front[] = []
test.afterEach(async () => { for (const front of fronts.splice(0)) await front.close() })
// The dev server (PW_DEV_SPA=1) serves modules, not a build: there is no hashed file to fail.
test.beforeEach(() => { test.skip(!servedBuildDir(), 'needs the built front end (tests/e2e/browser/test-spa.ts): the dev server has no hashed files to fail') })

async function stage(page: Page, baseURL: string): Promise<{ front: Front; w: Watch }> {
  const build = servedBuildDir()
  if (!build) throw new Error('runs on the built front end (tests/e2e/browser/test-spa.ts), not on the dev server')
  const front = await startFront(baseURL, build)
  fronts.push(front)
  await page.addInitScript((items) => {
    try { for (const item of items) if (localStorage.getItem(item.name) === null) localStorage.setItem(item.name, item.value) } catch { /* storage off */ }
  }, STORED)
  return { front, w: await watch(page) }
}

const pathOf = (hit: Hit): string => hit.address.split('?')[0]!

/**
 * The file fails `times` times. `use` is where the page uses it: at an element (a stylesheet's
 * link, the entry's script) or at an import. The page also asks for these ahead of use (a
 * preload, the parser's look-ahead), and the use may ride on that request or make its own, so
 * every request fails until the page's own use has failed once; the first of them is the one
 * failure, and `times` - 1 more requests fail after it. An ask past the caches, or a request of a
 * second document, is never part of the first failure.
 */
function failing(front: Front, w: Watch, re: RegExp, use: 'element' | 'import', kind: Kind, times: Times): void {
  let used = false
  let more = 0
  front.fail(re, kind, ({ pastCaches }) => {
    if (times === 0) return false
    if (times === 'always') return true
    used ||= pastCaches || front.documents() >= 2 || (use === 'element' ? w.linkErrors(re) : w.importFailures()) >= 1
    if (!used) return true
    if (more < times - 1) { more++; return true }
    return false
  })
}

/** What the page shows: the "could not finish loading" screen (it covers everything), the console, a pop-out's view, the root boundary's screen for a lost file or for a render crash, or nothing yet. */
function shown(page: Page): Promise<State | null> {
  return page.evaluate(({ shell, crash, lost, failed }) => {
    if (document.querySelector(failed)) return 'failed screen'
    const root = document.getElementById('root')
    if (!root) return null
    if (document.querySelector(shell)) return 'console'
    if (document.querySelector('[data-testid="popout-app"]')) return 'popout'
    if (document.querySelector(lost)) return 'lost file screen'
    if ((root.textContent ?? '').includes(crash)) return 'recovery'
    return null
  }, { shell: SHELL, crash: CRASH, lost: LOST_FILE_SCREEN, failed: FAILED_SCREEN }).catch(() => null)
}

interface Settled { state: State | null; firstShownMs: number | null; settledMs: number }

/**
 * The state the page stays in: shown, with no other load and no change for QUIET_MS. A page that
 * shows nothing by the deadline (blank, or the launch logo), or never stops changing, comes back
 * with `state: null` and what it showed last in `last`.
 */
async function settled(page: Page, w: Watch, deadlineMs = 150_000, most = 1 + GUARD_RELOADS + STALE_RELOADS): Promise<Settled & { last: State | null }> {
  const started = Date.now()
  const until = started + deadlineMs
  let last: State | null = null
  let lastLoads = -1
  let since = Date.now()
  let firstShownMs: number | null = null
  while (Date.now() < until && w.loads() <= most) {
    const now = await shown(page)
    if (now && firstShownMs === null) firstShownMs = Date.now() - started
    if (now !== last || w.loads() !== lastLoads) { last = now; lastLoads = w.loads(); since = Date.now() }
    else if (now && Date.now() - since >= QUIET_MS) return { state: now, last: now, firstShownMs, settledMs: since - started }
    await page.waitForTimeout(250)
  }
  return { state: null, last, firstShownMs, settledMs: Date.now() - started }
}

/** Every stylesheet of the page is in, and the one a rule of the global sheet decides is applied. */
async function styles(page: Page): Promise<{ bg: string; missing: string[] }> {
  return page.evaluate(() => ({
    bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    missing: Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
      .filter((l) => { try { return !l.sheet || l.sheet.cssRules.length === 0 } catch { return true } })
      .map((l) => new URL(l.href).pathname.replace(/-[0-9a-f]{12}\./, '-<hash>.')),
  }))
}

/** How many crashes of the page the root boundary has counted in this tab (utils/crash-recovery.ts keeps their times here). */
async function crashesCounted(page: Page): Promise<number> {
  return page.evaluate(() => {
    try { return (JSON.parse(sessionStorage.getItem('open-walnut-crash-log') ?? '[]') as unknown[]).length } catch { return -1 }
  })
}

function record(entry: Record<string, unknown>): void {
  if (!OUT) return
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.appendFileSync(OUT, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
}

function when(ready: () => boolean, maxMs: number): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now()
    const tick = (): void => { if (ready() || Date.now() - started > maxMs) resolve(); else setTimeout(tick, 50) }
    tick()
  })
}

function asksFor(front: Front, re: RegExp): { all: Hit[]; faulted: Hit[]; after: Hit[]; told: string[] } {
  const all = front.hits.filter((h) => re.test(pathOf(h)))
  const last = all.map((h) => h.fault !== null).lastIndexOf(true)
  return {
    all,
    faulted: all.filter((h) => h.fault !== null),
    after: all.slice(last + 1),
    told: all.map((h) => `${h.fault ?? 'ok'} ${h.status}${h.pastCaches ? ' past caches' : ''}${h.address.includes('?') ? ' new address' : ''} (document ${h.document}, +${h.at - all[0]!.at} ms)`),
  }
}

async function entryOf(page: Page): Promise<RegExp> {
  const entry = /<script type="module"[^>]*src="(\/assets\/index-[\w-]+\.js)"/.exec(await (await page.request.get('/')).text())?.[1]
  expect(entry, 'the page names its entry script').toBeTruthy()
  return new RegExp(`^${entry!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
}

/** sessionStorage refuses every write, as a browser with storage full or blocked for the site does. */
async function refuseSessionWrites(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (this: Storage, name: string, value: string) {
      if (this === window.sessionStorage) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      set.call(this, name, value)
    }
  })
}

// ── No fault: what a start looks like to this spec ──

/**
 * Every stylesheet of the build, read as a browser reads it: how many there are, and which have no
 * rule at all (the guard asks the server once for such a one when a page loads it). A reading for
 * BOOT_MATRIX_OUT, held to nothing: a start's own stylesheets are held to it in the case below.
 */
async function buildStylesheets(page: Page, front: Front): Promise<{ files: number; noRule: string[] }> {
  const dir = path.join(servedBuildDir()!, 'assets')
  const names = fs.readdirSync(dir).filter((name) => name.endsWith('.css'))
  const noRule = await page.evaluate(async ({ origin, files }) => {
    const empty: string[] = []
    for (const name of files) {
      const text = await (await fetch(`${origin}/assets/${name}`)).text()
      const sheet = new CSSStyleSheet()
      sheet.replaceSync(text)
      // A sheet made this way drops @import, which a link keeps as a rule.
      if (sheet.cssRules.length === 0 && !/@import\b/.test(text)) empty.push(name.replace(/-[0-9a-f]{12}\./, '-<hash>.'))
    }
    return empty
  }, { origin: front.origin, files: names })
  return { files: names.length, noRule }
}

test('nothing fails: the console comes up in one document, and the guard asks for nothing', async ({ page, browserName, baseURL }) => {
  const { front, w } = await stage(page, baseURL!)
  await page.goto(`${front.origin}/`)
  const end = await settled(page, w)
  const look = end.state === 'console' ? await styles(page) : null
  // What the guard's look at each stylesheet costs a start: one read of its rule count per
  // stylesheet link of the head, and no request, as long as none of them is empty.
  const links = await page.evaluate(() => ({
    stylesheets: document.querySelectorAll('link[rel="stylesheet"]').length,
    inHead: document.head.querySelectorAll('link[rel="stylesheet"]').length,
    askedAgain: document.querySelectorAll('link[data-walnut-retry]').length,
  }))
  const pastCaches = front.hits.filter((h) => h.pastCaches).map((h) => pathOf(h).replace(/-[0-9a-f]{12}\./, '-<hash>.'))
  const crashes = await crashesCounted(page)
  record({ test: 'nothing fails', engine: browserName, ...end, loads: w.loads(), ever: [...w.ever], look, links, pastCaches, crashes, assetRequests: front.hits.length, build: OUT ? await buildStylesheets(page, front) : undefined, pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines })
  expect(end.state).toBe('console')
  expect(w.loads()).toBe(1)
  expect(look!.missing, 'a stylesheet of a start has no rule: the guard asks the server for it again on every start').toEqual([])
  expect(links.askedAgain, 'stylesheets the guard asked for again on a start where nothing failed').toBe(0)
  expect(pastCaches.filter((file) => file.endsWith('.css')), 'stylesheets asked for past the caches on a start where nothing failed').toEqual([])
  expect([...w.ever]).toEqual([])
  expect(crashes, 'crashes of the page the root boundary counted').toBe(0)
  expect(w.pageErrors, "the page's own error on a start where nothing failed").toEqual([])
})

// ── One file fails once, each way it can ──

const ONCE: Array<{ file: FileName; use: 'element' | 'import' }> = [
  { file: 'global stylesheet', use: 'element' },
  { file: 'App stylesheet', use: 'element' },
  { file: 'main code', use: 'import' },
  { file: 'App code', use: 'import' },
  { file: 'a chunk App imports', use: 'import' },
  { file: 'plugin loader code', use: 'import' },
  { file: 'entry script', use: 'element' },
]

/** A page in the file's place that forbids caching: only where the engines differ, for code. */
const NO_STORE: Kind = 'html no-store'
/** A page in a stylesheet's place that a cache is told to keep for a year. */
const HTML_KEPT: Kind = 'html kept'
const kindsOf = (file: FileName): Kind[] => [...KINDS, KEPT, ...(file === 'main code' || file === 'App code' ? [NO_STORE] : []), ...(file === 'global stylesheet' ? [HTML_KEPT] : [])]

/**
 * Besides the file that failed, the files the guard may note as failed for it: the imports an
 * engine's words name. Chromium's words for an import that failed name the import, not the file
 * under it that did not load. The chunk App imports is imported by App and by the plugin loader,
 * so losing it fails both imports, with App's and the loader's address in the words; the guard
 * notes what the words name beside what failed at its own link, and asks for each before the
 * page loads again (tests/web/boot-guard.test.ts, "asks past the cache for every file of the page
 * that failed"). WebKit's words name no file, and each other file here fails no import but its own.
 */
const namedForIt = (file: FileName, engine: string): RegExp[] =>
  engine === 'chromium' && file === 'a chunk App imports' ? [FILES['App code'].re, FILES['plugin loader code'].re] : []

for (const member of ONCE) {
  for (const kind of kindsOf(member.file)) {
    test(`${member.file} fails once (${kind === KEPT ? 'an error a cache is told to keep' : kind === HTML_KEPT ? 'a page a cache is told to keep' : kind}): the console comes up with every stylesheet, and no failure screen is drawn`, async ({ page, browserName, baseURL }) => {
      const { front, w } = await stage(page, baseURL!)
      const re = FILES[member.file].re ?? await entryOf(page)
      failing(front, w, re, member.use, kind, 1)
      // The start that showed the bug: the file has failed before the server's answer lets the console boot.
      front.hold('/api/v1/me', when(() => asksFor(front, re).faulted.length >= 1, 15_000))
      await page.goto(`${front.origin}/`)
      const end = await settled(page, w)
      const look = end.state === 'console' ? await styles(page) : null
      const asks = asksFor(front, re)
      const crashes = await crashesCounted(page)
      // What the page asked for past the caches, and how often each file.
      const pastCaches = front.hits.filter((h) => h.pastCaches).map(pathOf)
      const pastCacheFiles = [...new Set(pastCaches)]
      const allCode = w.lines.filter((line) => line.includes('every code file of the page'))
      // What the guard noted as failed, as it says each one: by its path.
      const noted = [...new Set(w.lines.flatMap((line) => {
        const url = /\[boot\] a file of the page (?:did not load|loaded with nothing in it) \{url: ([^\s}]+)\}/.exec(line)?.[1]
        return url ? [new URL(url).pathname] : []
      }))]
      record({ test: 'once', engine: browserName, file: member.file, kind, ...end, loads: w.loads(), ever: [...w.ever], look, crashes, pastCaches: pastCaches.length, pastCacheFiles: pastCacheFiles.length, noted, asked: allCode.length ? [] : pastCacheFiles, allCode, asks: asks.told, failureLines: front.lines, pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines })
      expect(asks.faulted.length, 'the fault was injected').toBeGreaterThanOrEqual(1)
      // Never without end, whatever the engine keeps.
      expect(w.loads(), 'more documents than both recoveries allow').toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS)
      expect(end.state, 'what the page ended on').toBe('console')
      expect([...w.ever], 'a failure screen was drawn on the way').toEqual([])
      expect(look!.missing, 'the console is up without a stylesheet').toEqual([])
      expect(look!.bg, 'a variable of the global stylesheet').not.toBe('')
      // The start of the report (2026-12-18) reached the root boundary: a file that did not load is
      // not a crash of the page, and the next real one must not find one already counted.
      expect(crashes, 'crashes of the page the root boundary counted for a file that did not load').toBe(0)
      expect(w.pageErrors, "the page's own error on a start that recovered ([unhandledrejection] or [uncaught] in the server's log)").toEqual([])
      // What the guard asks for past the caches. In every case: the file that failed, and no file twice.
      expect(pastCacheFiles.filter((file) => re.test(file)), 'the file that failed, among those asked for past the caches').toHaveLength(1)
      expect(pastCaches.length, 'asks past the caches: no file twice').toBe(pastCacheFiles.length)
      if (allCode.length === 0) {
        // And only what it noted as failed, which it notes by role: the file that failed, and
        // the imports an engine's words name for it (namedForIt). That is one file in every case
        // but Chromium's for the chunk App imports, where it is three at most. Two of the three
        // is as good a reading there as all three: an import that fails while the asks are out
        // is noted for the next ask, and the page loads again before one comes.
        const roles = [re, ...namedForIt(member.file, browserName)]
        expect(noted.filter((file) => !roles.some((role) => role.test(file))), 'files the guard noted that are neither the one that failed nor an import its words name').toEqual([])
        expect(pastCacheFiles.filter((file) => !noted.includes(file)), 'files asked for past the caches that the guard had not noted').toEqual([])
        expect(pastCacheFiles.length, 'files asked for past the caches for one file that failed').toBeLessThanOrEqual(roles.length)
      } else {
        // Only for code whose failure names no file and was reported at no link (WebKit, a page
        // in a script's place) does it ask for every code file, once in one failure: never for a
        // file that got no answer or an error (its link says so), a stylesheet, or the entry
        // (its own script element says so).
        expect(browserName, 'the engine that asked for every code file again').toBe('webkit')
        expect(['html', NO_STORE], `every code file was asked for again for a file that failed with "${kind}"`).toContain(kind)
        expect(FILES[member.file].css || member.file === 'entry script', `every code file was asked for again for ${member.file}`).toBe(false)
        expect(allCode, 'times every code file was asked for again in one failure').toHaveLength(1)
      }
      // The line that says so is gone once the asking is over.
      await expect(page.getByTestId('boot-retrying'), 'the "Loading the app again" line over the console').toHaveCount(0)
      // A stylesheet comes back in place; code with one load again (what an engine does with an
      // error it was told to keep is its own: counted above only).
      if (FILES[member.file].css) expect(w.loads(), 'a reload for a stylesheet').toBe(1)
      else if (kind !== KEPT) expect(w.loads(), 'documents for a code file that failed once').toBe(2)
    })
  }
}

for (const member of [
  { name: "a pop-out's own view", re: /^\/assets\/PopoutAppView-[\w-]+\.css$/ },
  { name: "a built-in app's screen in its window", re: /^\/assets\/AppsPage-[\w-]+\.css$/ },
]) {
  test(`${member.name}, its stylesheet failing once: drawn with it`, async ({ page, browserName, baseURL }) => {
    const { front, w } = await stage(page, baseURL!)
    failing(front, w, member.re, 'element', 'abort', 1)
    await page.goto(`${front.origin}/popout?view=app&app=core:apps`)
    const end = await settled(page, w)
    const look = end.state === 'popout' ? await styles(page) : null
    const asks = asksFor(front, member.re)
    record({ test: 'pop-out', engine: browserName, file: member.name, ...end, loads: w.loads(), ever: [...w.ever], look, asks: asks.told, pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines })
    // A file the pop-out never asked for proves nothing: say so, do not pass.
    expect(asks.faulted.length, 'the fault was injected').toBeGreaterThanOrEqual(1)
    expect(w.loads()).toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS)
    expect(end.state).toBe('popout')
    expect([...w.ever], 'a failure screen was drawn on the way').toEqual([])
    expect(look!.missing, 'drawn without a stylesheet of its own').toEqual([])
    expect(w.pageErrors, "the page's own error on a start that recovered ([unhandledrejection] or [uncaught] in the server's log)").toEqual([])
  })
}

// ── A file that never comes: the page ends on a screen with a key that works ──

for (const member of [
  { file: 'main code' as FileName, use: 'import' as const },
  { file: 'global stylesheet' as FileName, use: 'element' as const },
]) {
  test(`${member.file} fails every time (404), then comes back: the page ends on a screen whose key brings the console up`, async ({ page, browserName, baseURL }) => {
    const { front, w } = await stage(page, baseURL!)
    const re = FILES[member.file].re!
    let back = false
    front.fail(re, '404', () => !back)
    await page.goto(`${front.origin}/`)
    const end = await settled(page, w)
    const loadsAtEnd = w.loads()
    record({ test: 'never comes', engine: browserName, file: member.file, ...end, loads: loadsAtEnd, ever: [...w.ever], asks: asksFor(front, re).told.slice(0, 40), pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines })
    expect(end.state, 'the page was left blank or on the launch logo').not.toBeNull()
    expect(loadsAtEnd, 'more documents than both recoveries allow').toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS)
    expect(end.state, 'a start without the file must say so, with a key').toBe('failed screen')
    // The file is back: the screen's own key gets the console.
    back = true
    const key = end.state === 'failed screen' ? page.getByRole('button', { name: 'Try again', exact: true }) : page.getByRole('button', { name: 'Reload', exact: true })
    if (end.state === 'failed screen' || end.state === 'recovery' || end.state === 'lost file screen') {
      await expect(key).toBeEnabled()
      await key.click()
      const after = await settled(page, w)
      const look = after.state === 'console' ? await styles(page) : null
      record({ test: 'never comes, then its key', engine: browserName, file: member.file, ...after, loads: w.loads(), look, pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines.slice(-12) })
      expect(after.state, 'the key did not bring the console up').toBe('console')
      expect(look!.missing).toEqual([])
    }
  })
}

// ── A load again that cannot be counted must not go on without end ──

test.describe('sessionStorage refuses every write', () => {
  for (const member of [
    { file: 'main code' as FileName, kind: '404' as Kind, ends: 'failed screen' as State, why: 'the start cannot run: the screen, with no load again nobody could count' },
    { file: 'plugin loader code' as FileName, kind: '404' as Kind, ends: 'console' as State, why: 'the console comes up without it, and stays' },
    // WebKit asks for every code file again for this one, with a line that says the app is
    // loading again. No load again follows here (it cannot be counted): the line must not stay.
    { file: 'plugin loader code' as FileName, kind: 'html' as Kind, ends: 'console' as State, why: 'answered with a page: the console stays, with no line left over it about loading again' },
  ]) {
    test(`${member.file} fails every time (${member.why})`, async ({ page, browserName, baseURL }) => {
      const { front, w } = await stage(page, baseURL!)
      await refuseSessionWrites(page)
      const re = FILES[member.file].re!
      front.fail(re, member.kind, () => true)
      await page.goto(`${front.origin}/`)
      // Until nothing changes any more, or one document past what both recoveries allow.
      const end = await settled(page, w)
      const allCode = w.lines.filter((line) => line.includes('every code file of the page'))
      const lineLeft = await page.getByTestId('boot-retrying').count()
      record({ test: 'uncounted', engine: browserName, file: member.file, kind: member.kind, ...end, loads: w.loads(), ever: [...w.ever], allCode, lineLeft, asks: asksFor(front, re).told.slice(0, 40), pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines.slice(0, 60) })
      expect(w.loads(), 'documents made with nothing able to count a load again').toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS)
      // No count, no load again: the one document, on a screen a person can act on.
      expect(w.loads()).toBe(1)
      expect(end.state).toBe(member.ends)
      // The asking happened where this says the line is gone after it: WebKit, a page in a script's place.
      expect(allCode.length, 'times every code file was asked for again').toBe(browserName === 'webkit' && member.kind === 'html' ? 1 : 0)
      expect(lineLeft, 'the "Loading the app again" line left on a page that did not load again').toBe(0)
    })
  }
})

test('the plugin loader fails every time, sessionStorage as usual: the load again stops, on the console', async ({ page, browserName, baseURL }) => {
  const { front, w } = await stage(page, baseURL!)
  const re = FILES['plugin loader code'].re
  front.fail(re, '404', () => true)
  await page.goto(`${front.origin}/`)
  const end = await settled(page, w)
  record({ test: 'counted', engine: browserName, file: 'plugin loader code', ...end, loads: w.loads(), ever: [...w.ever], pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines.slice(0, 60) })
  expect(w.loads()).toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS)
  expect(end.state).toBe('console')
  expect([...w.ever], 'a failure screen was drawn on the way').toEqual([])
  expect(w.pageErrors, "the page's own error for a file the guard was already loading the page again for").toEqual([])
})

// ── A file that did not load is not a crash of the page ──

/** A layout as a person arranged it: one locked column and one that is not (utils/layout-record.ts). */
const COLUMNS_KEY = 'open-walnut-layout:home-columns'
const COLUMNS = JSON.stringify({ v: 1, value: [{ id: 'pw-pinned', locked: true }, { id: 'pw-open-beside-it', locked: false }] })

test("a pop-out's lazy screen whose code never comes: loading again stops, and the session, the layout and the stored preferences are as they were", async ({ page, browserName, baseURL }) => {
  const { front, w } = await stage(page, baseURL!)
  // Arranged once (the mark is outside what a heal clears): set again by every document, a
  // clearing followed by a load again would not show.
  await page.addInitScript(({ key, columns }) => {
    try {
      if (localStorage.getItem('pw-arranged-once')) return
      localStorage.setItem('pw-arranged-once', '1')
      localStorage.setItem(key, columns)
      localStorage.setItem('open-walnut-pw-kept', 'mine')
      sessionStorage.setItem('pw-session-kept', 'mine')
    } catch { /* storage off */ }
  }, { key: COLUMNS_KEY, columns: COLUMNS })
  // The window's one screen is a lazy import under no boundary but the root's (popout/PopoutAppView.tsx).
  const re = /^\/assets\/AppsPage-[0-9a-f]{12}\.js$/
  front.fail(re, '404', () => true)
  await page.goto(`${front.origin}/popout?view=app&app=core:apps`)
  const first = await settled(page, w)
  const loadsByItself = w.loads()
  const caughtSoFar = (): number => w.lines.filter((line) => line.includes('[error-boundary]')).length
  // Twice more by the person's own Reload, so the screen has failed three times and more within
  // a minute whatever the recoveries' reloads left the boundary to catch.
  const reload = page.getByRole('button', { name: 'Reload', exact: true })
  let pressed = 0
  while (pressed < 2 && new URL(page.url()).pathname === '/popout' && await reload.isVisible().catch(() => false)) {
    const before = caughtSoFar()
    await reload.click()
    pressed++
    await expect.poll(caughtSoFar, { timeout: 60_000, message: 'the lost screen reaches the root boundary again after a Reload' }).toBeGreaterThan(before)
  }
  const end = await settled(page, w, 90_000, Number.POSITIVE_INFINITY)
  const caught = caughtSoFar()
  const heals = w.lines.filter((line) => line.includes('[crash-recovery]'))
  const crashes = await crashesCounted(page)
  const kept = await page.evaluate((key) => ({
    columns: localStorage.getItem(key),
    stored: localStorage.getItem('open-walnut-pw-kept'),
    session: sessionStorage.getItem('pw-session-kept'),
    path: location.pathname,
  }), COLUMNS_KEY)
  const deleted = front.prefsWrites.flatMap((write) => write.deleted)
  record({ test: 'lazy screen', engine: browserName, ...end, first: first.state, loadsByItself, pressed, loads: w.loads(), ever: [...w.ever], caught, heals, crashes, kept, deleted, prefsWrites: front.prefsWrites.length, asks: asksFor(front, re).told.slice(0, 40), pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines.slice(0, 60) })
  expect(asksFor(front, re).faulted.length, 'the fault was injected').toBeGreaterThanOrEqual(1)
  expect(loadsByItself, 'more documents than both recoveries allow').toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS)
  expect(w.loads(), 'more documents than both recoveries allow, with one for each press of Reload').toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS + pressed)
  expect(crashes, 'crashes of the page the root boundary counted for it').toBe(0)
  expect(heals, 'a self-heal for a file that did not load').toEqual([])
  expect(kept.session, "the tab's session was emptied").toBe('mine')
  expect(kept.columns, 'the layout was trimmed or cleared').toBe(COLUMNS)
  expect(kept.stored, 'something a person stored was cleared').toBe('mine')
  expect(deleted, 'stored preferences deleted on the server').toEqual([])
  expect(kept.path, 'the window left for another page').toBe('/popout')
  // All of that after the screen failed three times and more within a minute, each time caught
  // by the root boundary.
  expect(caught, 'times the root boundary caught the lost screen').toBeGreaterThanOrEqual(3)
  // It ends on a screen with a key that works, not blank: the root boundary's own for a file that
  // did not load. It says so, and offers Reload alone. The render crash screen's "Reset UI state
  // & reload" would clear, at one press, all that was found kept above, and bring no file back.
  if (SHOTS && end.state === 'lost file screen') {
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.screenshot({ path: path.join(SHOTS, `lost-file-screen-${browserName}.png`) })
  }
  expect(end.state, 'what the page ended on').toBe('lost file screen')
  expect([...w.ever], 'the render crash screen was drawn for a file that did not load').not.toContain('crash screen')
  const screen = page.getByTestId('app-file-lost')
  await expect(screen).toContainText('Part of the app did not download.')
  await expect(screen.getByRole('button')).toHaveText(['Reload'])
  await expect(page.getByText('Reset UI state')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled()
})

// ── Unsaved text ──

test('a chunk fails after something was typed and not saved: no reload over the text', async ({ page, browserName, baseURL }) => {
  const { front, w } = await stage(page, baseURL!)
  const re = FILES['plugin loader code'].re
  // The plugin loader is the one file of a start the console does not wait for: held until the text is in.
  let release!: () => void
  front.hold(re, new Promise<void>((resolve) => { release = resolve }))
  front.fail(re, '404', () => true)
  await page.goto(`${front.origin}/`)
  const TEXT = 'typed and not saved'
  const field = page.locator('.todo-search-input').first()
  await expect(field).toBeVisible({ timeout: 60_000 })
  await field.fill(TEXT)
  await expect(field).toBeFocused()
  const loadsBefore = w.loads()
  release()
  await expect.poll(() => asksFor(front, re).faulted.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
  await page.waitForTimeout(QUIET_MS + 7_000)
  const value = await field.inputValue().catch(() => null)
  record({ test: 'unsaved text', engine: browserName, loadsBefore, loads: w.loads(), value, ever: [...w.ever], pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines })
  expect(w.loads(), 'the page reloaded over unsaved text').toBe(loadsBefore)
  expect(value).toBe(TEXT)
  expect(w.pageErrors, "the page's own error for a file the stale-build recovery now holds").toEqual([])
})

// ── Seeded cases: a file, a way to fail, how often, with or without unsaved text and a stored sign-in answer ──

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Case { seed: number; file: FileName; kind: Kind; times: Times; unsaved: boolean; storedAnswer: boolean }

function caseOf(seed: number): Case {
  const rnd = mulberry32(seed)
  const pick = <T,>(of: readonly T[]): T => of[Math.floor(rnd() * of.length)]!
  const file = pick(Object.keys(FILES) as FileName[])
  return { seed, file, kind: pick(KINDS), times: pick([0, 1, 2, 'always'] as const), unsaved: rnd() < 0.5, storedAnswer: rnd() < 0.5 }
}

const SEEDS = (process.env.BOOT_MATRIX_SEEDS ?? '2,5,8,12,19,36,41,47,49,50,61,73,89,187').split(',').map(Number)

for (const seed of SEEDS) {
  const c = caseOf(seed)
  // Text is typed only where a reload could come over a console in use: the one file the console does not wait for, lost for good.
  const typed = c.unsaved && c.file === 'plugin loader code' && c.times === 'always'
  test(`seed ${seed}: ${c.file} fails ${c.times === 'always' ? 'every time' : `${c.times}x`} (${c.kind})${typed ? ', with unsaved text' : ''}${c.storedAnswer ? ', stored sign-in answer' : ''}`, async ({ page, browserName, baseURL }) => {
    const { front, w } = await stage(page, baseURL!)
    if (c.storedAnswer) await page.addInitScript(() => { try { localStorage.setItem('walnut.signInAnswer', 'app') } catch { /* storage off */ } })
    // Something a person stored: no recovery may clear it. Stored once (the mark is outside what a
    // heal clears): set again by every document, a clearing followed by a load again would not show.
    await page.addInitScript(() => {
      try {
        if (localStorage.getItem('pw-stored-once')) return
        localStorage.setItem('pw-stored-once', '1')
        localStorage.setItem('open-walnut-pw-kept', 'mine')
      } catch { /* storage off */ }
    })
    const file = FILES[c.file]
    const re = file.re ?? await entryOf(page)
    let release!: () => void
    if (typed) front.hold(re, new Promise<void>((resolve) => { release = resolve }))
    failing(front, w, re, file.css || c.file === 'entry script' ? 'element' : 'import', c.kind, c.times)
    if (!c.storedAnswer && !typed && c.times !== 0) front.hold('/api/v1/me', when(() => asksFor(front, re).faulted.length >= 1, 15_000))

    await page.goto(`${front.origin}/`)
    const TEXT = 'typed and not saved'
    if (typed) {
      const field = page.locator('.todo-search-input').first()
      await expect(field).toBeVisible({ timeout: 60_000 })
      await field.fill(TEXT)
      await expect(field).toBeFocused()
      release()
      await expect.poll(() => asksFor(front, re).faulted.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
      await page.waitForTimeout(QUIET_MS + 7_000)
      expect(w.loads(), 'the page reloaded over unsaved text').toBe(1)
      await expect(field).toHaveValue(TEXT)
    }
    const end = await settled(page, w)
    const look = end.state === 'console' ? await styles(page) : null
    const kept = await page.evaluate(() => localStorage.getItem('open-walnut-pw-kept')).catch(() => 'the page could not be read')
    const asks = asksFor(front, re)
    record({ test: 'seed', engine: browserName, ...c, typed, ...end, loads: w.loads(), ever: [...w.ever], look, kept, asks: asks.told.slice(0, 40), failureLines: front.lines.slice(0, 20), pageErrors: w.pageErrors, playwrightErrors: w.playwrightErrors, preloadErrors: w.preloadErrors, lines: w.lines.slice(0, 60) })

    expect(end.state, 'the page was left blank or on the launch logo, or never stopped changing').not.toBeNull()
    expect(w.loads(), 'more documents than both recoveries allow').toBeLessThanOrEqual(1 + GUARD_RELOADS + STALE_RELOADS)
    expect(kept, 'something a person stored was cleared').toBe('mine')
    if (end.state === 'console') {
      expect(look!.missing, 'the console is up without a stylesheet').toEqual([])
    } else if (end.state === 'recovery' || end.state === 'lost file screen') {
      await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeEnabled()
    } else if (end.state === 'failed screen') {
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled()
    }
    // A file the page never asked for, or one the build no longer has, proves nothing: say so, do not pass.
    if (c.times === 0) expect(asks.faulted).toEqual([])
    else expect(asks.faulted.length, 'the fault was injected').toBeGreaterThanOrEqual(1)
    if (c.times !== 'always') {
      // A file that fails once or twice and then comes: the console, with no failure screen on the way.
      expect(end.state, 'what the page ended on').toBe('console')
      expect([...w.ever], 'a failure screen was drawn on the way').toEqual([])
    }
    expect(await crashesCounted(page), 'crashes of the page the root boundary counted for a file that did not load').toBe(0)
    // A start that ends on the console never raised an error of the page on its way there.
    if (end.state === 'console') expect(w.pageErrors, "the page's own error on a start that recovered ([unhandledrejection] or [uncaught] in the server's log)").toEqual([])
  })
}

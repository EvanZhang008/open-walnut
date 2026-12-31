/**
 * A slow key's line names what made it slow, on a heavily loaded page (web/src/utils/
 * frame-timing.ts, page-shape.ts, input-latency-monitor.ts keyDetail).
 *
 * Why: a `key over budget` line that names no callback, no phase, no draw and no page cannot be
 * acted on, because nothing in it says where the frame's time went.
 *
 * Here, a heavily loaded Home (typing-hold-page.ts openHeavyHome fills it with chats and tasks and
 * turns the experiments on, so a key has real work to compete with), the production bundle, in
 * both engines (the Mac app is WebKit): one key in a chat's composer is made slow on purpose by
 * each kind of cause, and its line must name that kind:
 *  - its own handlers: a keydown handler that runs long (the key's `handlers` part is the largest);
 *  - a task the key waited behind: a timer that starts running just before the key is pressed (the
 *    key's `delay` is the largest part, and the timer's callback is named among the slow callbacks).
 *    Not a timer the key's own input starts: Chromium runs that one after the key's frame was drawn
 *    and before the task that ends the measure, WebKit after both, so it holds no frame of the key;
 *  - style and layout the browser runs itself: an input that restyles the whole page once the
 *    page's own handlers ran, the page first grown until that restyle takes three times the hold on
 *    the machine running it (no part of the handlers: Chromium lays the page out to show the caret
 *    right after the key's events, outside any script, so its long frame's time is not script);
 *  - forced layout: a handler that reads layout after each write (`handlers` is the largest, and
 *    where the engine reports it, Chromium, the long frame's forced layout holds most of it).
 * And work that comes after a callback has returned (the second test): after an API answer's parse, a
 * socket event's handlers, a timer that only resolves a promise. The browser names each by where the
 * script was entered; the line names the route's template, as the server's answer gave it, the event
 * (frame-work.ts), and where the timer was set (timer-origin.ts).
 * Where the engine reports long frames (Chromium) the frame names the script by its entry, and
 * where it has Event Timing the key's own entry rides along; an engine without them has no such
 * field at all. Every line says which page it was on, and never holds a word that was typed.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { census, USER_PAGE } from './heavy-page'
import { openHeavyHome } from './typing-hold-page'

test.use({ viewport: { width: 1600, height: 900 } })
test.setTimeout(300_000)

/** Typed into the composer before every slow key: no line may hold it. */
const WORD = 'quokkalinewords'
/** How long each made-up cause holds the main thread, ms: well past the 50 ms budget. */
const HOLD_MS = 150

type Parts = { delay: number; handlers?: number; toFrame: number }
type LongFrame = { ms: number; render: number; styleLayout: number; scriptMs: number; forcedLayout: number; topScript?: string }
type KeyLine = {
  ms: number; key: string; parts: Parts; frame: number; slowCallbacks?: string[]
  wsEvents?: string[]; apiAnswers?: string[]; afterTimers?: string[]
  page: { route: string; panels: number; nodes: string; field: string; fieldIn?: string; text?: string }
  eventTiming?: { delay: number; handlers: number; presented: number } | null
  loafs?: LongFrame[]
}
type Cause = 'handlers' | 'task' | 'style' | 'forced'

/** Every `key over budget` line the page writes, as it hands it to the logger (browser-logger.ts forwards the console). */
function keyLines(page: Page): { lines: KeyLine[]; raw: string[] } {
  const out = { lines: [] as KeyLine[], raw: [] as string[] }
  page.on('console', (msg) => {
    if (!msg.text().startsWith('[budget] key over budget')) return
    void msg.args()[1]?.jsonValue().then((v: KeyLine) => { out.lines.push(v); out.raw.push(JSON.stringify(v)) })
  })
  return out
}

/** The next key into the box with the caret is held by one cause (page code: named functions, so a line can name them). */
async function arm(page: Page, cause: Cause, holdMs: number): Promise<void> {
  await page.evaluate(([kind, ms]) => {
    const busy = (n: number) => { const end = performance.now() + n; while (performance.now() < end) { /* the cause */ } }
    const box = document.activeElement as HTMLElement
    const once = (type: string, fn: () => void) => {
      const armed = () => { box.removeEventListener(type, armed); fn() }
      box.addEventListener(type, armed)
    }
    if (kind === 'handlers') once('keydown', function slowKeydown() { busy(ms as number) })
    // Runs as soon as this evaluation returns: the key pressed next arrives while it runs.
    if (kind === 'task') setTimeout(function slowTask() { busy(ms as number) }, 0)
    if (kind === 'style') {
      if (!document.getElementById('pw-restyle')) {
        const sheet = document.createElement('style')
        sheet.id = 'pw-restyle'
        sheet.textContent = '.pw-restyle * { letter-spacing: 0.02em; word-spacing: 0.05em }'
        document.head.append(sheet)
        // Sized on this machine: rows of text the restyle lays out again are added until one restyle
        // and layout of the page takes three times the hold, so the cause outweighs the rest of the
        // key on a fast machine as on a slow one.
        const load = document.createElement('div')
        load.id = 'pw-restyle-load'
        load.setAttribute('aria-hidden', 'true')
        load.style.cssText = 'position:absolute;left:0;top:0;width:400px;opacity:0;pointer-events:none'
        document.body.append(load)
        const restyleMs = () => {
          void document.body.offsetHeight
          const t = performance.now()
          document.body.classList.toggle('pw-restyle')
          void document.body.offsetHeight
          const took = performance.now() - t
          document.body.classList.toggle('pw-restyle')
          void document.body.offsetHeight
          return took
        }
        for (let rows = 500; restyleMs() < 3 * (ms as number) && rows <= 256_000; rows *= 2) {
          for (let i = 0; i < rows; i++) { const r = document.createElement('span'); r.textContent = 'row of words '; load.append(r) }
        }
      }
      // After the page's own input handlers (a bubbling listener on the window): the composer's
      // handler reads layout, and a restyle before it would be paid there, in its handlers.
      const restyleAll = () => { window.removeEventListener('input', restyleAll); document.body.classList.toggle('pw-restyle') }
      window.addEventListener('input', restyleAll)
    }
    if (kind === 'forced') {
      once('input', function forcedLayouts() {
        const end = performance.now() + (ms as number)
        let i = 0
        while (performance.now() < end) { document.body.style.paddingTop = `${i++ % 2}px`; void document.body.offsetHeight }
        document.body.style.paddingTop = ''
      })
    }
  }, [cause, holdMs] as const)
}

/**
 * The style cause taken away once its line is in (review r2, N7): its rows, its sheet and the class
 * its key left on the body, then two frames, so the next cause runs on the page as it was.
 */
async function disarmStyle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    document.getElementById('pw-restyle-load')?.remove()
    document.getElementById('pw-restyle')?.remove()
    document.body.classList.remove('pw-restyle')
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
}

/** The largest of the key's parts and its frame. */
function largest(l: KeyLine): string {
  const all: Array<[string, number]> = [['delay', l.parts.delay], ['handlers', l.parts.handlers ?? -1], ['toFrame', l.parts.toFrame], ['frame', l.frame]]
  return all.sort((a, b) => b[1] - a[1])[0]![0]
}

test('a slow key on the heavy Home names the kind of thing that held it', async ({ page, browserName }) => {
  await serveProductionBundle(page)
  const seen = keyLines(page)
  await openHeavyHome(page)
  const c = await census(page)
  // As the app tells (frame-timing.ts initFrameTiming): the entry types the engine reports.
  const engine = await page.evaluate(() => {
    const types = (globalThis as unknown as { PerformanceObserver?: { supportedEntryTypes?: readonly string[] } }).PerformanceObserver?.supportedEntryTypes ?? []
    return { event: types.includes('event'), loaf: types.includes('long-animation-frame') }
  })

  const box = page.locator(`${REAL_PANEL} textarea.chat-input-textarea`).first()
  await box.click()
  await page.keyboard.type(WORD, { delay: 20 })
  await expect(box).toHaveValue(WORD)

  // Each slow key is a Backspace, the only ones typed: its line is the one with key `backspace`.
  const backspaces = () => seen.lines.filter((l) => l.key === 'backspace')
  const results: Record<string, KeyLine> = {}
  for (const cause of ['handlers', 'task', 'style', 'forced'] as const) {
    await test.step(cause, async () => {
      const before = backspaces().length
      await arm(page, cause, HOLD_MS)
      await page.keyboard.press('Backspace')
      await expect.poll(() => backspaces().length, { timeout: 20_000, message: `the ${cause} key's line` }).toBe(before + 1)
      results[cause] = backspaces()[before]!
      if (cause === 'style') await disarmStyle(page)
      // Typed back, so every cause finds the same text.
      await page.keyboard.type(WORD.slice(-1))
      await expect(box).toHaveValue(WORD)
    })
  }
  const facts = JSON.stringify({ browserName, engine, census: c, results })
  console.log('SLOW KEY LINES ' + facts)
  test.info().annotations.push({ type: 'slow key lines', description: facts })

  for (const [cause, l] of Object.entries(results)) {
    const why = `${cause}: ${JSON.stringify(l)}`
    expect(l.ms, why).toBeGreaterThan(50)
    // The parts and the frame add up to the key's time.
    expect(l.parts.delay + (l.parts.handlers ?? 0) + l.parts.toFrame + l.frame, why).toBe(l.ms)
    expect(l.page, why).toMatchObject({ route: 'home', field: 'composer', fieldIn: 'panel', text: '<100' })
    expect(l.page.panels, why).toBeGreaterThanOrEqual(USER_PAGE.home.panels)
    // A field the engine lacks is not there; one it has is.
    if (engine.loaf) expect(Array.isArray(l.loafs), why).toBe(true)
    else expect(l, why).not.toHaveProperty('loafs')
    if (!engine.event) expect(l, why).not.toHaveProperty('eventTiming')
  }

  const h = results.handlers!
  expect(largest(h), JSON.stringify(h)).toBe('handlers')
  if (engine.event) expect(h.eventTiming?.handlers ?? 0, JSON.stringify(h)).toBeGreaterThanOrEqual(HOLD_MS - 20)
  if (engine.loaf) expect(h.loafs!.some((f) => f.topScript?.startsWith('event-listener TEXTAREA.onkeydown')), JSON.stringify(h)).toBe(true)

  const t = results.task!
  expect(largest(t), JSON.stringify(t)).toBe('delay')
  expect(t.slowCallbacks?.some((s) => s.includes('slowTask')), JSON.stringify(t)).toBe(true)
  if (engine.event) expect(t.eventTiming?.delay ?? 0, JSON.stringify(t)).toBeGreaterThanOrEqual(t.parts.delay - 5)
  // The timer's entry, as Chromium names it (the dispatcher wrapper in trace-dispatchers.ts is its source).
  if (engine.loaf) expect(t.loafs!.some((f) => f.topScript?.startsWith('user-callback TimerHandler:setTimeout')), JSON.stringify(t)).toBe(true)

  const s = results.style!
  expect(['toFrame', 'frame'], JSON.stringify(s)).toContain(largest(s))
  expect(s.slowCallbacks ?? [], JSON.stringify(s)).not.toContainEqual(expect.stringContaining('restyleAll'))
  if (engine.loaf) {
    const longest = [...s.loafs!].sort((a, b) => b.ms - a.ms)[0]!
    expect(longest.ms - longest.scriptMs, JSON.stringify(s)).toBeGreaterThanOrEqual(longest.ms / 2)
  }

  const f = results.forced!
  expect(largest(f), JSON.stringify(f)).toBe('handlers')
  if (engine.loaf) expect(Math.max(...f.loafs!.map((x) => x.forcedLayout)), JSON.stringify(f)).toBeGreaterThanOrEqual(HOLD_MS / 2)

  // Nothing typed reaches a line.
  for (const raw of seen.raw) expect(raw).not.toContain(WORD.slice(0, 6))
})

test('a key held by what comes after an API answer, a socket event or a timer names the route, the event and the timer', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'what runs after a callback is timed by the browser\'s report of long frames alone')
  await serveProductionBundle(page)
  // A bundle file of the app's own, as far as the page can tell: it waits a moment and then works.
  await page.route('**/assets/pw-waits.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `
    window.__waitThenWork = async function waitThenWork() { await new Promise((r) => setTimeout(r, 1)); window.__work() }` }))
  // The next answer or event asked for is followed by a long promise step, said on the console as it
  // starts, so that a key is pressed while it runs.
  await page.addInitScript((ms) => {
    const w = window as unknown as { __hold?: 'api' | 'event'; __work: () => void }
    w.__work = () => { console.log('[pw] holding'); const end = performance.now() + ms; while (performance.now() < end) { /* the step after it */ } }
    const answers = new Set<string>()
    const text = Response.prototype.text
    Response.prototype.text = async function (this: Response) {
      const t = await text.call(this)
      if (w.__hold === 'api' && new URL(this.url).pathname.includes('/pw-heavy-home-')) answers.add(t)
      return t
    }
    const parse = JSON.parse
    JSON.parse = function (t: string, ...rest: []) {
      const v = parse(t, ...rest) as { type?: string; name?: string } | null
      if (w.__hold === 'api' ? answers.has(t) : w.__hold === 'event' && v?.type === 'event' && v.name === 'task:created') {
        w.__hold = undefined
        queueMicrotask(w.__work)
      }
      return v
    } as typeof JSON.parse
  }, HOLD_MS * 3)
  const seen = keyLines(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [HEAVY_HOME_SESSIONS[0]!])
  await loadHome(page)
  const box = page.locator(`${REAL_PANEL} textarea.chat-input-textarea`).first()
  await box.click()
  await page.keyboard.type(WORD, { delay: 20 })
  const backspaces = () => seen.lines.filter((l) => l.key === 'backspace')
  const held = async (what: string, cause: () => Promise<unknown>) => {
    const before = backspaces().length
    const holding = page.waitForEvent('console', { predicate: (m) => m.text() === '[pw] holding', timeout: 60_000 })
    await cause()
    await holding
    await page.keyboard.press('Backspace')
    await expect.poll(() => backspaces().length, { timeout: 20_000, message: `the key held after ${what}` }).toBeGreaterThan(before)
    return backspaces()[before]!
  }
  const arm = (what: 'api' | 'event') => page.evaluate((k) => { (window as unknown as { __hold?: string }).__hold = k }, what)
  const event = await held('a socket event', async () => { await arm('event'); await page.request.post('/api/tasks', { data: { title: `Quokka shelf ${Date.now()}` } }) })
  // A chat reads its own state again every few seconds: one such answer comes by itself.
  const api = await held('an API answer', () => arm('api'))
  await page.addScriptTag({ url: '/assets/pw-waits.js' })
  const timer = await held('a timer', () => page.evaluate(() => { void (window as unknown as { __waitThenWork: () => Promise<void> }).__waitThenWork() }))
  console.log('HELD KEY LINES ' + JSON.stringify({ event, api, timer }))
  const ms = (list: string[] | undefined, name: RegExp) => Number(/\((\d+)ms\)$/.exec(list?.find((x) => name.test(x)) ?? '')?.[1] ?? 0)
  const all = HOLD_MS * 3 - 5
  expect(ms(event.wsEvents, /^task:created x/), JSON.stringify(event)).toBeGreaterThanOrEqual(all)
  expect(ms(api.apiAnswers, /^GET \/api\/sessions\/:\w+\/[a-z-]+ x/), JSON.stringify(api)).toBeGreaterThanOrEqual(all)
  expect(ms(timer.afterTimers, /^timeout\(1\) @pw-waits\.js:2:\d+/), JSON.stringify(timer)).toBeGreaterThanOrEqual(all)
  for (const raw of seen.raw) expect(raw).not.toMatch(/quokka|pw-heavy/i)
})

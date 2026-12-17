/**
 * A cited task's working dot breathes with no animation on it, and nothing else that moves without
 * end on the working Home animates what the compositor cannot run alone. Judged by work done (the
 * animations that run, style, layout and paint passes, style invalidations), not by time.
 *
 * The dot is masked by an animated PNG (working-pulse.css). What that costs, by engine:
 *   Chromium plays an image's frames on its compositor. The old rule (an endless animation of the
 *     dot's background color, 2 s in 32 steps), on a page of 25,000 nodes at rest, 2026-12-17,
 *     medians of three rounds: the main thread used 259 ms of CPU a second with 60 such dots and
 *     372 ms with 20 (127 ms with one, 2026-12-16), against 16 and 24 ms with the image. With no
 *     dots it read 17 ms in the old build's rounds and 49 in the image's (one of its three rounds
 *     held a spike of script). Every main frame styled each dot again and painted the chat around
 *     it, the dot in view or not: on this spec's page, 18 to 23 style passes a second with 24 dots
 *     against 8 to 12 without, 277 to 308 paint events against 34 to 110.
 *   WebKit steps an image's frames on its main thread, one a paint, and paints each. No gain was
 *     measured there: 20 dots in view cost its main thread 26 ms a second under the old rule and 22
 *     under the image, a difference a run of 10 rounds could not tell from none (Playwright's
 *     WebKit on Linux, 2026-12-17). The style pass the old rule made (1 a second) and the
 *     animationiteration dispatches the inspector recorded (176 a second for 20 dots) are gone;
 *     the paints stay. macOS WebKit was not measured.
 *
 * The page is the working heavy Home (heavy-working-home.ts): four long chats mid-turn. The dots are
 * task links put into the chats' messages the way a reply cites a task, marked working as the app's
 * stamper marks one (web/src/utils/task-pill-status.ts), so the product's rule draws them. They
 * carry no task id, so the stamper leaves them be: the fixture's own tasks can turn unread while a
 * slow page opens, and a link to one is then stamped red, not working (WebKit, 2026-12-16).
 * What the first test holds, and in which engine:
 *   1. No animation runs on a working dot, a script's or a composited one included (both engines).
 *      This is what the old rule fails in WebKit, whose pass counts do not tell it from the image.
 *   2. With the dots in the messages, in view or out of it, and once they are gone again, the main
 *      thread styles and lays out no more often than before any dot was on the page (`allowed`
 *      below: the measured bound), in both engines. Paints are judged in Chromium in and out of
 *      view; in WebKit out of view only: a dot in view is an image frame WebKit paints on its main
 *      thread (logged, not judged, so nothing here bounds what the image costs WebKit). Chromium's
 *      passes are read from its trace, WebKit's from its inspector timeline, and every window has
 *      to hold the page's own passes: a record of nothing judges nothing.
 *   3. In Chromium, no animation makes a style stale because of the dots (the trace's invalidation
 *      tracking): none with the image, every dot on every main frame with the old rule, whatever
 *      the machine's load.
 *   4. The dot still breathes (its pixels change through a cycle), and holds still under reduced
 *      motion: a rule that stopped the motion would pass the rest and fail here. In WebKit each
 *      shot paints the page and so steps the image: there this shows that the image plays, not
 *      that it keeps its pace on a page that paints rarely (it does not: working-pulse.css).
 * The second test: no animation without end on the page animates a property the compositor cannot
 * run alone (the runtime twin of tests/web/infinite-animation-composited.test.ts: it also sees one
 * a script starts). A new endless animation of color, size or shadow fails here by name, as the
 * old rule's does, in both engines.
 * Not held here: layers (tests/e2e/browser/chat-layer-memory.ts reads them in macOS WebKit), and
 * what an endless animation the compositor can run costs.
 * CI runs this in Chromium. WebKit: PW_WEBKIT=1 ... --project webkit.
 */
import { createHash } from 'node:crypto'
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { heldServerEvents, holdServerEvents, openWorkingHome } from './heavy-working-home'

test.use({ viewport: { width: 1920, height: 1080 } })
test.setTimeout(420_000)

/** Dots put in each time: six a chat. */
const DOTS = 24
const WINDOW_MS = 5_000
/**
 * Passes a second the page may make with the dots, given what it makes without them. Measured
 * 2026-12-16 and 12-17 in Chromium (the working heavy Home, 24 dots, host load 82 to 170):
 *   styles: 8 to 12.4 without, in eight windows of four runs; 18.4 to 22.6 with the old color animation
 *     (more on a free machine: one a frame); 7.6 to 10.2 with the masked dots. So 5 over the count without.
 *   paint events: 34 to 41 without in six windows, 103 and 110 in two; 277 to 308 with the old dots,
 *     34 to 40 with the masked ones. The page's own count swings, so three times the count without,
 *     and 5: an animation that paints is caught by its styles first.
 */
const allowed = (k: keyof Passes, without: number): number => (k === 'paint' ? without * 3 + 5 : without + 5)
const DOT = 'a.task-link[data-idle-dot]'
/** What an animation may change and still run on the compositor alone. */
const COMPOSITED = ['opacity', 'transform', 'translate', 'rotate', 'scale']

/**
 * A window's reading. Chromium's also carries `restyles`: how often a second an animation made an
 * element's style stale (its trace's invalidation tracking). WebKit's also carries its style time a
 * second and the event dispatches its inspector recorded a second, by type: logged, not judged.
 */
interface Passes { style: number; layout: number; paint: number; restyles?: number; styleMs?: number; events?: Record<string, number> }

/**
 * Chromium's style, layout and paint passes a second on the page's main thread, from its trace, and
 * the style invalidations an animation caused. That last count does not move with the machine's
 * load: the old color animation made each dot's style stale on every main frame (4,320 times in
 * 3.2 s for 60 dots, 2026-12-17) and an image that plays itself never does (0).
 */
async function chromiumPasses(page: Page, ms: number): Promise<Passes> {
  const browser = page.context().browser()!
  await browser.startTracing(page, { categories: ['-*', 'devtools.timeline', 'disabled-by-default-devtools.timeline.invalidationTracking'] })
  const t0 = Date.now()
  await page.waitForTimeout(ms)
  const wall = Date.now() - t0
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: Array<{ ph: string; name: string; pid: number; tid: number; args?: { name?: string; data?: { reason?: string } } }> }
  const mains = new Set(traceEvents.filter((e) => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`))
  const byThread = new Map<string, Record<string, number>>()
  for (const e of traceEvents) {
    const thread = `${e.pid}:${e.tid}`
    if (!mains.has(thread)) continue
    const pass = e.ph === 'X' && ['UpdateLayoutTree', 'Layout', 'Paint'].includes(e.name)
    const restyle = e.name === 'StyleRecalcInvalidationTracking' && e.args?.data?.reason === 'Animation'
    if (!pass && !restyle) continue
    const n = byThread.get(thread) ?? {}
    const key = pass ? e.name : 'restyles'
    n[key] = (n[key] ?? 0) + 1
    byThread.set(thread, n)
  }
  // The page's renderer is the one that drew: a spare one draws nothing.
  const n = [...byThread.values()].sort((a, b) => (b.UpdateLayoutTree ?? 0) + (b.Paint ?? 0) - (a.UpdateLayoutTree ?? 0) - (a.Paint ?? 0))[0] ?? {}
  const perS = (k: string) => Math.round((n[k] ?? 0) / wall * 1000 * 10) / 10
  return { style: perS('UpdateLayoutTree'), layout: perS('Layout'), paint: perS('Paint'), restyles: perS('restyles') }
}

interface TimelineRecord { type: string; startTime?: number; endTime?: number; data?: { type?: string }; children?: TimelineRecord[] }
interface Inspector { send(method: string, params?: unknown): Promise<unknown>; on(event: string, f: (p: { record: TimelineRecord }) => void): void; off(event: string, f: (p: { record: TimelineRecord }) => void): void }

/** WebKit's passes a second from its inspector timeline (Playwright's own session, as chat-layer-memory.ts reads it), or null when it does not answer. */
async function webkitPasses(page: Page, ms: number): Promise<Passes | null> {
  try {
    const session = (page as unknown as { _connection: { toImpl(x: unknown): { delegate: { _session: Inspector } } } })._connection.toImpl(page).delegate._session
    const n: Record<string, number> = {}
    const events: Record<string, number> = {}
    let styleMs = 0
    const walk = (r: TimelineRecord) => {
      n[r.type] = (n[r.type] ?? 0) + 1
      // With the old color animation WebKit dispatched 499 events a second for 60 dots, animationiteration by type (2026-12-16).
      if (r.type === 'EventDispatch') events[String(r.data?.type)] = (events[String(r.data?.type)] ?? 0) + 1
      if (r.type === 'RecalculateStyles' && r.startTime !== undefined && r.endTime !== undefined) styleMs += (r.endTime - r.startTime) * 1000
      for (const c of r.children ?? []) walk(c)
    }
    const on = (p: { record: TimelineRecord }) => walk(p.record)
    session.on('Timeline.eventRecorded', on)
    await session.send('Timeline.enable')
    await session.send('Timeline.start')
    const t0 = Date.now()
    await page.waitForTimeout(ms)
    const wall = Date.now() - t0
    await session.send('Timeline.stop')
    // Left enabled, the next window's enable is refused and its passes go unread.
    await session.send('Timeline.disable').catch(() => {})
    session.off('Timeline.eventRecorded', on)
    const aSecond = (v: number) => Math.round(v / wall * 1000 * 10) / 10
    const perS = (k: string) => aSecond(n[k] ?? 0)
    return { style: perS('RecalculateStyles'), layout: perS('Layout'), paint: perS('Paint'), styleMs: aSecond(styleMs), events: Object.fromEntries(Object.entries(events).map(([k, v]) => [k, aSecond(v)])) }
  } catch (e) {
    console.log(`[working-dots-idle] WebKit's timeline did not answer: ${String(e).slice(0, 300)}`)
    return null
  }
}

const passes = (page: Page, engine: string): Promise<Passes | null> => (engine === 'chromium' ? chromiumPasses(page, WINDOW_MS) : webkitPasses(page, WINDOW_MS))

/**
 * Cites a working task in the chats' messages, `n` links in all, in paragraphs in view or out of
 * it: a task link as markdown.ts writes one, marked working as the app's stamper marks it.
 */
async function citeWorkingTasks(page: Page, where: 'in view' | 'out of view', n: number): Promise<void> {
  const placed = await page.evaluate(({ inView, n }) => {
    // A paragraph whose last line shows (the link goes at its end), or one wholly off the view by more than a screen's margin.
    const fits = (p: Element): boolean => {
      const r = p.getBoundingClientRect()
      const h = p.closest('.session-history')!.getBoundingClientRect()
      const top = Math.max(0, h.top)
      const bottom = Math.min(innerHeight, h.bottom)
      if (r.height === 0) return false
      return inView ? r.bottom > top + 24 && r.bottom < bottom - 8 : r.bottom < top - 400 || r.top > bottom + 400
    }
    const chats = [...document.querySelectorAll('.main-page-session-column .session-history')]
      .map((chat) => [...chat.querySelectorAll('.markdown-body p')].filter(fits).reverse())
    let made = 0
    // One link a paragraph in each chat in turn, newest first; a chat with few such paragraphs gets a second link in them.
    for (let k = 0; made < n && k < n; k++) {
      chats.forEach((lines) => {
        if (made >= n || lines.length === 0) return
        const a = document.createElement('a')
        a.className = 'task-link'
        a.href = '/tasks/working-dots-idle'
        a.dataset.userState = 'working'
        a.dataset.idleDot = ''
        a.textContent = 'the task at work'
        lines[k % lines.length]!.append(' ', a)
        made++
      })
    }
    return made
  }, { inView: where === 'in view', n })
  expect(placed, `task links cited ${where}`).toBe(n)
  // The stamper works in the frame after a change to the page (task-pill-status.ts: an observer, then
  // one animation frame). Two frames asked for after the links went in end after that one.
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  await expect(page.locator(`${DOT}[data-user-state="working"]`), 'each cited link is still marked working once the stamper has passed').toHaveCount(n)
}

const uncite = (page: Page) => page.evaluate((sel) => {
  for (const a of document.querySelectorAll(sel)) {
    if (a.previousSibling?.nodeType === 3 && a.previousSibling.textContent === ' ') a.previousSibling.remove()
    a.remove()
  }
}, DOT)

/** Stops every other endless animation (as hidden-motion.ts stops them), so the dots' own work is all that differs; returns how many. */
const stillOthers = (page: Page) => page.evaluate(() => {
  let n = 0
  for (const a of document.getAnimations()) {
    if (a.effect?.getComputedTiming().iterations === Infinity && a.playState === 'running') { a.pause(); n++ }
  }
  return n
})

/** How many different pictures one dot in view draws over a breath and more: shots of its link's first 24 px (the pill's edge, the dot, the first letter). */
async function picturesOfOneDot(page: Page): Promise<number> {
  const box = await page.evaluate((sel) => {
    for (const a of document.querySelectorAll(sel)) {
      const r = a.getClientRects()[0]
      // On show: nothing lies over the dot (a header or a composer over the chat's edge).
      if (r && document.elementFromPoint(r.left + 3, r.top + r.height / 2) === a) return { x: Math.max(0, Math.floor(r.left) - 2), y: Math.max(0, Math.floor(r.top)), width: 24, height: Math.ceil(r.height) }
    }
    return null
  }, DOT)
  expect(box, 'a dot in view').not.toBeNull()
  const seen = new Set<string>()
  const until = Date.now() + 4_500
  for (let i = 0; i < 40 || Date.now() < until; i++) {
    seen.add(createHash('sha1').update(await page.screenshot({ clip: box! })).digest('hex'))
    await page.waitForTimeout(45)
    if (i > 200) break
  }
  return seen.size
}

test('working task link dots run no animation and add no style or layout pass to a page at rest (in Chromium no paint either), and still breathe', async ({ page, browserName }) => {
  await serveProductionBundle(page)
  await openWorkingHome(page, { everyExperiment: true })
  await holdServerEvents(page, true)
  // Nothing holds the keyboard: a caret blinking in a composer is a paint of its own.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  const stilled = await stillOthers(page)

  const without = await passes(page, browserName)
  await citeWorkingTasks(page, 'out of view', DOTS)
  const outOfView = await passes(page, browserName)
  await uncite(page)
  await citeWorkingTasks(page, 'in view', DOTS)
  const inView = await passes(page, browserName)
  const withoutAgain = await (async () => { await uncite(page); await page.waitForTimeout(500); return passes(page, browserName) })()

  await citeWorkingTasks(page, 'in view', DOTS)
  const dotAnimations = await page.evaluate((sel) => document.getAnimations().filter((a) => (a.effect as KeyframeEffect | null)?.target?.matches(sel)).map((a) => `${(a as CSSAnimation).animationName || 'script'} ${a.playState}`), DOT)
  const moving = await picturesOfOneDot(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForTimeout(600)
  const reduced = await picturesOfOneDot(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  const seen = { browserName, dots: DOTS, stilled, without, outOfView, inView, withoutAgain, dotAnimations, moving, reduced, heldEvents: await heldServerEvents(page), nodes: await page.evaluate(() => document.getElementsByTagName('*').length) }
  console.log('[working-dots-idle]', JSON.stringify(seen))
  test.info().annotations.push({ type: 'working-dots-idle', description: JSON.stringify(seen) })

  expect(seen.nodes, 'the page is at the user\'s weight').toBeGreaterThan(14_000)
  // No animation runs on the dots at all, a script's or an opacity one included: this is what turns
  // red on the old rule in WebKit, whose pass counts do not tell the old rule from the image.
  expect(dotAnimations, `no animation runs on a working dot: ${JSON.stringify(seen)}`).toEqual([])
  expect(moving, `the dot breathes: its picture changes through a cycle: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(4)
  expect(reduced, `the dot holds still under reduced motion: ${JSON.stringify(seen)}`).toBe(1)
  // Every window was read: the page's own passes show in each (each column's clock redraws every
  // second), so a window of 0, 0, 0 is a record that held nothing, and it judges nothing.
  const windows = { without, outOfView, inView, withoutAgain }
  for (const [name, w] of Object.entries(windows)) {
    expect(!!w && w.style + w.layout + w.paint > 0, `the engine's own record shows the page's passes in the window "${name}": ${JSON.stringify(seen)}`).toBe(true)
  }
  if (!without || !outOfView || !inView || !withoutAgain) return
  for (const k of ['style', 'layout', 'paint'] as const) {
    // Against the page before any dot was on it. The window after the dots are gone is judged too:
    // work the dots started and left running would lift it, and must not lift the bound with it.
    const most = allowed(k, without[k])
    expect(outOfView[k], `${k} passes a second with ${DOTS} working dots out of view, against ${without[k]} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(most)
    expect(withoutAgain[k], `${k} passes a second once the dots are gone again, against ${without[k]} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(most)
    // WebKit steps an image's frames on its main thread, one a paint: a dot in view is a paint there (logged), never a style or a layout.
    if (k === 'paint' && browserName !== 'chromium') continue
    expect(inView[k], `${k} passes a second with ${DOTS} working dots in view, against ${without[k]} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(most)
  }
  if (browserName === 'chromium') {
    // The sharp one: an animation never makes a style stale because of the dots (1 a second over the page's own, for a transition of the page's that falls in a window).
    for (const [name, w] of [['out of view', outOfView], ['in view', inView], ['gone again', withoutAgain]] as const) {
      expect(w.restyles, `style invalidations by an animation, a second, with the dots ${name}, against ${without.restyles} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual((without.restyles ?? 0) + 1)
    }
  }
})

test('no animation without end on the working heavy Home animates what the compositor cannot run alone', async ({ page }) => {
  await serveProductionBundle(page)
  await openWorkingHome(page, { everyExperiment: true })
  await holdServerEvents(page, true)
  await citeWorkingTasks(page, 'in view', DOTS)
  const endless = await page.evaluate(() => {
    const out: Record<string, { n: number; props: string[] }> = {}
    for (const a of document.getAnimations()) {
      const effect = a.effect as KeyframeEffect | null
      if (effect?.getComputedTiming().iterations !== Infinity || a.playState !== 'running') continue
      const name = (a as CSSAnimation).animationName || a.id || 'script'
      const props = [...new Set(effect.getKeyframes().flatMap((k) => Object.keys(k)))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort()
      out[name] = { n: (out[name]?.n ?? 0) + 1, props }
    }
    return out
  })
  console.log('[working-dots-idle] endless', JSON.stringify(endless))
  test.info().annotations.push({ type: 'endless-animations', description: JSON.stringify(endless) })
  // The case has members: the working lines move (at-rest-main-thread.spec.ts names the same three).
  for (const name of ['session-working-scan', 'pulse-dot', 'task-working-pulse']) expect(endless[name]?.n ?? 0, `${name} runs: ${JSON.stringify(endless)}`).toBeGreaterThan(0)
  const onMainThread = Object.entries(endless).filter(([, a]) => a.props.some((p) => !COMPOSITED.includes(p))).map(([name, a]) => `${name} x${a.n}: ${a.props.join(', ')}`)
  expect(onMainThread, 'an animation without end of a property the compositor cannot run alone works the main thread on every frame. Before adding one, measure what it costs this page at rest in both engines (the test above shows how): a composited one restyles its box on every main frame too').toEqual([])
})

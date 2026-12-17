/**
 * A cited task's working dot breathes without the page's main thread, and nothing else that moves
 * without end runs on it either. Judged by work done (style, layout and paint passes), not by time.
 *
 * The old rule (an endless animation of the dot's background color, 2 s in 32 steps), on a page
 * of 25,000 nodes at rest, 2026-12-17, medians of three rounds: Chromium's main thread used 259 ms
 * of CPU a second with 60 such dots and 372 ms with 20 (127 ms with one, 2026-12-16), against 16
 * and 24 ms with the dots masked by an image that breathes (working-pulse.css) and 17 ms with no
 * dots. Every main frame styled each dot again and painted the chat around it, the dot in view or
 * not: on this spec's page, 18 to 23 style passes a second with 24 dots against 8 to 12 without,
 * 277 to 308 paint events against 34 to 110.
 *
 * The page is the working heavy Home (heavy-working-home.ts): four long chats mid-turn. The dots are
 * task links put into the chats' messages the way a reply cites a task, marked working as the app's
 * stamper marks one (web/src/utils/task-pill-status.ts), so the product's rule draws them. They
 * carry no task id, so the stamper leaves them be: the fixture's own tasks can turn unread while a
 * slow page opens, and a link to one is then stamped red, not working (WebKit, 2026-12-16).
 * Three things are held:
 *   1. With the dots in the messages, in view or out of it, the main thread styles, lays out and
 *      paints no more often than without them (`allowed` below: the measured bound). Chromium's
 *      passes are read from its trace, WebKit's from its inspector timeline (a dot in view is an
 *      image frame WebKit paints: its paints are logged, its style and layout judged; its style
 *      time and the events it dispatches are logged beside them). WebKit makes few passes a second
 *      on this page whatever runs, so the old rule is red there by 3, not by 1.
 *   2. The dot still breathes (its pixels change through a cycle), and holds still under reduced
 *      motion: a rule that stopped the motion would pass 1 and fail here.
 *   3. No animation without end on the page animates a property the compositor cannot run alone
 *      (the runtime twin of tests/web/infinite-animation-composited.test.ts: it also sees one a
 *      script starts). A new endless animation of color, size or shadow fails here by name.
 * Both engines (WebKit: PW_WEBKIT=1 ... --project webkit).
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

/** WebKit's reading also carries its style time a second and the events it dispatched a second, by type: logged, not judged. */
interface Passes { style: number; layout: number; paint: number; styleMs?: number; events?: Record<string, number> }

/** Chromium's style, layout and paint passes a second on the page's main thread, from its trace. */
async function chromiumPasses(page: Page, ms: number): Promise<Passes> {
  const browser = page.context().browser()!
  await browser.startTracing(page, { categories: ['-*', 'devtools.timeline'] })
  const t0 = Date.now()
  await page.waitForTimeout(ms)
  const wall = Date.now() - t0
  const { traceEvents } = JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: Array<{ ph: string; name: string; pid: number; tid: number; args?: { name?: string } }> }
  const mains = new Set(traceEvents.filter((e) => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`))
  const byThread = new Map<string, Record<string, number>>()
  for (const e of traceEvents) {
    const thread = `${e.pid}:${e.tid}`
    if (e.ph !== 'X' || !mains.has(thread) || !['UpdateLayoutTree', 'Layout', 'Paint'].includes(e.name)) continue
    const n = byThread.get(thread) ?? {}
    n[e.name] = (n[e.name] ?? 0) + 1
    byThread.set(thread, n)
  }
  // The page's renderer is the one that drew: a spare one draws nothing.
  const n = [...byThread.values()].sort((a, b) => (b.UpdateLayoutTree ?? 0) + (b.Paint ?? 0) - (a.UpdateLayoutTree ?? 0) - (a.Paint ?? 0))[0] ?? {}
  const perS = (k: string) => Math.round((n[k] ?? 0) / wall * 1000 * 10) / 10
  return { style: perS('UpdateLayoutTree'), layout: perS('Layout'), paint: perS('Paint') }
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
  // The stamper's frame has passed: each link is still marked working.
  await page.waitForTimeout(500)
  await expect(page.locator(`${DOT}[data-user-state="working"]`), 'each cited link stays marked working').toHaveCount(n)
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
      if (r && document.elementFromPoint(r.left + 3, r.top + r.height / 2) === a) return { x: Math.floor(r.left) - 2, y: Math.floor(r.top), width: 24, height: Math.ceil(r.height) }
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

test('working task link dots cost the main thread no style, layout or paint at rest, and still breathe', async ({ page, browserName }) => {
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
  expect(moving, `the dot breathes: its picture changes through a cycle: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(4)
  expect(reduced, `the dot holds still under reduced motion: ${JSON.stringify(seen)}`).toBe(1)
  // The reading sees the page's own passes (each column's clock redraws every second): a reading of nothing judges nothing.
  const read = !!without && !!outOfView && !!inView && !!withoutAgain && without.style + without.layout + without.paint > 0
  expect(read, `the engine's own record shows the page's passes in each window: ${JSON.stringify(seen)}`).toBe(true)
  if (!without || !outOfView || !inView || !withoutAgain) return
  // The page's own passes without the dots: the higher of the two windows around the dotted ones.
  const base: Passes = { style: Math.max(without.style, withoutAgain.style), layout: Math.max(without.layout, withoutAgain.layout), paint: Math.max(without.paint, withoutAgain.paint) }
  for (const k of ['style', 'layout', 'paint'] as const) {
    expect(outOfView[k], `${k} passes a second with ${DOTS} working dots out of view, against ${base[k]} without them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(allowed(k, base[k]))
    // WebKit draws an image's frames on its main thread: a dot in view is a paint there, never a style or a layout.
    if (k === 'paint' && browserName !== 'chromium') continue
    expect(inView[k], `${k} passes a second with ${DOTS} working dots in view, against ${base[k]} without them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(allowed(k, base[k]))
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
  expect(onMainThread, 'an endless animation of a property the compositor cannot run works the main thread on every frame: animate opacity or transform, or draw the motion as an image').toEqual([])
})

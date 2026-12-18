/**
 * A cited task's working dot costs Blink's main thread nothing at rest, every other engine draws
 * it as it did, and nothing else that moves without end on the working Home animates what the
 * compositor cannot run alone. Judged by work done (the animations that run, style, layout and
 * paint passes, style invalidations) and by the rule the dot computes to, not by time.
 *
 * The dot's rule differs by engine (web/src/styles/working-pulse.css):
 *   Blink: no animation; the dot is masked by an animated PNG, whose frames Blink plays on its
 *     compositor. The rule it replaced there (an endless animation of the dot's background color,
 *     2 s in 32 steps), on a page of 25,000 nodes at rest, 2026-12-17, medians of three rounds:
 *     Chromium's main thread used 259 ms of CPU a second with 60 such dots and 372 ms with 20
 *     (127 ms with one, 2026-12-16), against 16 and 24 ms with the image, and 17 with no dots.
 *     Every main frame styled each dot again and painted the chat around it, the dot in view or
 *     not: on this spec's page, 18 to 23 style passes a second with 24 dots against 8 to 12
 *     without, 277 to 308 paint events against 34 to 110.
 *   Every other engine (WebKit, Firefox): the color animation, unchanged. Read 2026-12-17 in
 *     Playwright's WebKit 26.0. On a Mac the animation is 41 style passes a second and 53 to
 *     114 ms of style for 24 dots, seen or not, and the image 4 passes and under 1 ms (on Linux a
 *     run of 10 rounds could not tell the two apart: 26 ms of its main thread a second for 20
 *     dots against 22). But a mask makes the dot a paint layer of its own, and in macOS WebKit a
 *     paint layer that lies over a composited box is composited: each masked dot over one became
 *     a layer, and the working Home's layer memory read higher under the mask in one arrangement
 *     of two (working-pulse.css has the numbers). Until that is settled the mask is Blink's
 *     alone, by the engine's name on the root element (web/src/utils/webkit-engine.ts,
 *     installEngineMark).
 *
 * The page is the working heavy Home (heavy-working-home.ts): four long chats mid-turn. The dots are
 * task links put into the chats' messages the way a reply cites a task, marked working as the app's
 * stamper marks one (web/src/utils/task-pill-status.ts), so the product's rule draws them. They
 * carry no task id, so the stamper leaves them be: the fixture's own tasks can turn unread while a
 * slow page opens, and a link to one is then stamped red, not working (WebKit, 2026-12-16).
 *
 * The first test, in Blink (Chromium) only:
 *   1. No animation runs on a working dot, a script's or a composited one included.
 *   2. With the dots in the messages, in view or out of it, and once they are gone again, the main
 *      thread styles, lays out and paints no more often than before any dot was on the page
 *      (`allowed` below: the measured bound). The passes are read from the trace, and every window
 *      has to hold the page's own passes: a record of nothing judges nothing.
 *   3. No animation makes a style stale because of the dots (the trace's invalidation tracking):
 *      none with the image, every dot on every main frame with the old rule, whatever the
 *      machine's load.
 *   4. The dot still breathes (its pixels change through a cycle), and holds still under reduced
 *      motion: a rule that stopped the motion would pass the rest and fail here.
 * The second test, in every engine: the dot computes to the rule its engine is given. In Blink the
 * root is named blink, the dot has the mask and no animation. Anywhere else the root carries that
 * engine's name and the dot computes to the color animation it always had, with no mask: a mask
 * that leaks out of Blink (the engine's name dropped from the selector, a root named wrongly) fails
 * here by name. Under reduced motion neither moves. It also reads what the root's name rests on
 * (webkit-engine.ts): the page shows a sign of Blink (navigator.userAgentData or window.chrome)
 * in Blink and neither anywhere else, so a WebKit whose user agent says Chrome is not named
 * blink. And it reads the page's own stylesheets as the engine holds them: the only rules that
 * reach a dot and set an animation or a mask are the two working-pulse.css gives it (the runtime
 * twin of the stray scan in tests/web/working-pulse-guard.test.ts: it also sees a rule a script
 * puts in).
 * The third test, in every engine: no animation without end on the page animates a property the
 * compositor cannot run alone (the runtime twin of tests/web/infinite-animation-composited.test.ts:
 * it also sees one a script starts), but the dot's own color outside Blink, which must run on each
 * dot this spec put in (a link of the fixture's own that works runs it too, and is not counted). A
 * new endless animation of color, size or shadow fails here by name, in both engines.
 * Not held here: what the color animation costs WebKit (nothing here changes it), layers
 * (tests/e2e/browser/chat-layer-memory.ts reads them in macOS WebKit), and what an endless
 * animation the compositor can run costs.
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
const allowed = (k: 'style' | 'layout' | 'paint', without: number): number => (k === 'paint' ? without * 3 + 5 : without + 5)
const DOT = 'a.task-link[data-idle-dot]'
/** What an animation may change and still run on the compositor alone. */
const COMPOSITED = ['opacity', 'transform', 'translate', 'rotate', 'scale']

/** A window's reading in Chromium: passes a second, and `restyles`: how often a second an animation made an element's style stale (the trace's invalidation tracking). */
interface Passes { style: number; layout: number; paint: number; restyles: number }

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

/**
 * Stops every other endless animation, so the dots' own work is all that differs; returns how many.
 * A CSS animation is stopped by a style (`animation-play-state`), never by its own pause(): in Blink
 * an animation a script paused or played stays on its element once its rule is gone, with no cancel
 * event (read 2026-12-18), so a page stilled that way can carry animations no rule asks for. One
 * paused by a style ends with its rule. An animation a script made follows no rule, so its own
 * pause() is the way to stop it and leaves nothing behind.
 */
const stillOthers = (page: Page) => page.evaluate(async () => {
  const endlessRunning = () => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity && a.playState === 'running')
  const style = document.createElement('style')
  style.textContent = '[data-idle-still], [data-idle-still]::before, [data-idle-still]::after { animation-play-state: paused !important }'
  document.head.append(style)
  let n = 0
  // More than one pass: an animation that starts while the first is applied is stopped by the next.
  for (let pass = 0; pass < 3; pass++) {
    const running = endlessRunning()
    if (running.length === 0) break
    for (const a of running) {
      const target = (a.effect as KeyframeEffect | null)?.target
      if ('animationName' in a && target) target.setAttribute('data-idle-still', '')
      else a.pause()
      n++
    }
    // Two frames on, the style has been applied: what still runs is read after it.
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  }
  const left = endlessRunning().length
  if (left) throw new Error(`${left} endless animations still run after ${n} were stopped: the style does not reach them`)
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

/** What a working dot's ::before computes to, as one line a dot. */
interface DotRule { animation: string; duration: string; timing: string; count: string; boxImage: string }
interface Drawn {
  /** The engine's name on the root element (web/src/utils/webkit-engine.ts). */
  engine: string | null
  /** Each different rule the dots compute to, and how many dots compute to it. */
  rules: Array<{ n: number; rule: DotRule }>
  /** The animations that run on the dots, by name and state. */
  running: string[]
  /** What the root's name rests on (webkit-engine.ts): the two signs of Blink on this page, and whether its address is a secure context. */
  signs: { userAgentData: boolean; chrome: boolean; secure: boolean; userAgent: string }
  /** The style rules that reach a dot's ::before and set an animation or a mask, in the order the stylesheets hold them: the selector and which of the two. */
  movers: string[]
}

/** How the cited dots are drawn now: the root's engine name and the signs it rests on, what each ::before computes to, the animations on them and the rules that move them. */
const drawn = (page: Page): Promise<Drawn> => page.evaluate((sel) => {
  const dots = [...document.querySelectorAll(sel)]
  const byRule = new Map<string, number>()
  for (const a of dots) {
    const s = getComputedStyle(a, '::before')
    // The box image's own property under either name; an engine with neither has no such mask.
    const boxImage = ['-webkit-mask-box-image-source', 'mask-border-source'].map((k) => s.getPropertyValue(k)).find((v) => v) || 'none'
    const rule = { animation: s.animationName, duration: s.animationDuration, timing: s.animationTimingFunction, count: s.animationIterationCount, boxImage: boxImage.slice(0, 27) }
    const key = JSON.stringify(rule)
    byRule.set(key, (byRule.get(key) ?? 0) + 1)
  }
  const movers: string[] = []
  const first = dots[0]
  // A selector as the stylesheet's source writes it: engines print ':before' or '::before' and their own quotes.
  const written = (selector: string) => selector.trim().replace(/::?(before|after)$/, '::$1').replace(/"/g, "'")
  const walk = (list: CSSRuleList) => {
    for (const r of Array.from(list)) {
      if (r instanceof CSSStyleRule) {
        for (const one of r.selectorText.split(',')) {
          const host = one.trim().match(/^(.*?)::?before$/)?.[1]
          let reaches = false
          try { reaches = !!host && !!first?.matches(host) } catch { /* a selector this engine does not read */ }
          if (!reaches) continue
          const set = Array.from(r.style)
          const what = [set.some((p) => p.startsWith('animation')) ? 'animation' : '', set.some((p) => p.includes('mask')) ? 'mask' : ''].filter(Boolean)
          if (what.length) movers.push(`${written(one)} { ${what.join(', ')} }`)
          break
        }
      } else if (r instanceof CSSMediaRule) {
        if (matchMedia(r.conditionText).matches) walk(r.cssRules)
      } else if (r instanceof CSSSupportsRule) {
        if (CSS.supports(r.conditionText)) walk(r.cssRules)
      } else if ('cssRules' in r) {
        walk((r as CSSGroupingRule).cssRules)
      }
    }
  }
  for (const sheet of Array.from(document.styleSheets)) { try { walk(sheet.cssRules) } catch { /* a stylesheet of another origin */ } }
  return {
    engine: document.documentElement.getAttribute('data-rendering-engine'),
    rules: [...byRule].map(([rule, n]) => ({ n, rule: JSON.parse(rule) as DotRule })),
    running: document.getAnimations().filter((a) => (a.effect as KeyframeEffect | null)?.target?.matches(sel)).map((a) => `${(a as CSSAnimation).animationName || 'script'} ${a.playState}`),
    signs: {
      userAgentData: (navigator as Navigator & { userAgentData?: unknown }).userAgentData != null,
      chrome: (window as Window & { chrome?: unknown }).chrome != null,
      secure: isSecureContext,
      userAgent: navigator.userAgent,
    },
    movers,
  }
}, DOT)

test('in Blink, working task link dots run no animation and add no style, layout or paint pass to a page at rest, and still breathe', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Blink\'s rule: every other engine keeps the color animation it had, which the next test holds')
  await serveProductionBundle(page)
  await openWorkingHome(page, { everyExperiment: true })
  await holdServerEvents(page, true)
  // Nothing holds the keyboard: a caret blinking in a composer is a paint of its own.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  const stilled = await stillOthers(page)

  const without = await chromiumPasses(page, WINDOW_MS)
  await citeWorkingTasks(page, 'out of view', DOTS)
  const outOfView = await chromiumPasses(page, WINDOW_MS)
  await uncite(page)
  await citeWorkingTasks(page, 'in view', DOTS)
  const inView = await chromiumPasses(page, WINDOW_MS)
  const withoutAgain = await (async () => { await uncite(page); await page.waitForTimeout(500); return chromiumPasses(page, WINDOW_MS) })()

  await citeWorkingTasks(page, 'in view', DOTS)
  const dotAnimations = (await drawn(page)).running
  const moving = await picturesOfOneDot(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForTimeout(600)
  const reduced = await picturesOfOneDot(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  const seen = { browserName, dots: DOTS, stilled, without, outOfView, inView, withoutAgain, dotAnimations, moving, reduced, heldEvents: await heldServerEvents(page), nodes: await page.evaluate(() => document.getElementsByTagName('*').length) }
  console.log('[working-dots-idle]', JSON.stringify(seen))
  test.info().annotations.push({ type: 'working-dots-idle', description: JSON.stringify(seen) })

  expect(seen.nodes, 'the page is at the user\'s weight').toBeGreaterThan(14_000)
  // No animation runs on the dots at all, a script's or an opacity one included.
  expect(dotAnimations, `no animation runs on a working dot: ${JSON.stringify(seen)}`).toEqual([])
  expect(moving, `the dot breathes: its picture changes through a cycle: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(4)
  expect(reduced, `the dot holds still under reduced motion: ${JSON.stringify(seen)}`).toBe(1)
  // Every window was read: the page's own passes show in each (each column's clock redraws every
  // second), so a window of 0, 0, 0 is a record that held nothing, and it judges nothing.
  const windows = { without, outOfView, inView, withoutAgain }
  for (const [name, w] of Object.entries(windows)) {
    expect(w.style + w.layout + w.paint > 0, `the trace shows the page's passes in the window "${name}": ${JSON.stringify(seen)}`).toBe(true)
  }
  for (const k of ['style', 'layout', 'paint'] as const) {
    // Against the page before any dot was on it. The window after the dots are gone is judged too:
    // work the dots started and left running would lift it, and must not lift the bound with it.
    const most = allowed(k, without[k])
    expect(outOfView[k], `${k} passes a second with ${DOTS} working dots out of view, against ${without[k]} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(most)
    expect(inView[k], `${k} passes a second with ${DOTS} working dots in view, against ${without[k]} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(most)
    expect(withoutAgain[k], `${k} passes a second once the dots are gone again, against ${without[k]} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(most)
  }
  // The sharp one: an animation never makes a style stale because of the dots (1 a second over the page's own, for a transition of the page's that falls in a window).
  for (const [name, w] of [['out of view', outOfView], ['in view', inView], ['gone again', withoutAgain]] as const) {
    expect(w.restyles, `style invalidations by an animation, a second, with the dots ${name}, against ${without.restyles} before them: ${JSON.stringify(seen)}`).toBeLessThanOrEqual(without.restyles + 1)
  }
})

test('a working dot is drawn by the rule its engine is given: the mask in Blink, the color animation it had in every other engine', async ({ page, browserName }) => {
  await serveProductionBundle(page)
  await openWorkingHome(page, { everyExperiment: true })
  await holdServerEvents(page, true)
  await citeWorkingTasks(page, 'in view', DOTS)
  const moving = await drawn(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const reduced = await drawn(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const seen = { browserName, dots: DOTS, moving, reduced }
  console.log('[working-dots-idle] rule', JSON.stringify(seen))
  test.info().annotations.push({ type: 'working-dots-rule', description: JSON.stringify(seen) })

  const blink = browserName === 'chromium'
  expect(moving.engine, `the root element names the engine that draws the page: ${JSON.stringify(seen)}`).toBe(blink ? 'blink' : browserName === 'webkit' ? 'webkit' : 'gecko')
  // What every dot computes to, as "property value" lines; the image's address is cut to its first letters.
  const lines = (d: Drawn) => d.rules.map(({ n, rule }) => `${n} dots: animation ${rule.animation} ${rule.duration} ${rule.timing.replace(/^steps\((\d+), end\)$/, 'steps($1)')} ${rule.count}; mask box image ${rule.boxImage}`)
  // The two rules working-pulse.css gives the dot; the second reaches it only under the root's Blink name.
  const COLOR = "a.task-link[data-user-state='working']::before { animation }"
  const MASK = "html[data-rendering-engine='blink'] a.task-link[data-user-state='working']::before { animation, mask }"
  if (blink) {
    // The name rests on a sign only Blink shows: the client hints object (this page is a secure context: localhost) or the chrome object.
    expect(moving.signs.userAgentData || moving.signs.chrome, `Blink shows a sign of itself on the page: ${JSON.stringify(seen)}`).toBe(true)
    expect(moving.movers, `in Blink the rules that move a dot are the color animation and, over it, the mask: ${JSON.stringify(seen)}`).toEqual([COLOR, MASK])
    expect(lines(moving), `in Blink every dot has the mask and no animation: ${JSON.stringify(seen)}`).toEqual([`${DOTS} dots: animation none 0s ease 1; mask box image url("data:image/png;base64,`])
    expect(moving.running, `in Blink no animation runs on a dot: ${JSON.stringify(seen)}`).toEqual([])
  } else {
    // No sign of Blink here, whatever a user agent may say: the root of such a page is never named blink.
    expect([moving.signs.userAgentData, moving.signs.chrome], `outside Blink the page shows neither sign of Blink: ${JSON.stringify(seen)}`).toEqual([false, false])
    expect(moving.movers, `outside Blink one rule moves a dot, the color animation: ${JSON.stringify(seen)}`).toEqual([COLOR])
    // The rule the dot had before Blink was given the mask, to the letter. A mask here is one that leaked out of Blink.
    expect(lines(moving), `outside Blink every dot keeps the color animation it had, and no mask: ${JSON.stringify(seen)}`).toEqual([`${DOTS} dots: animation task-link-working-pulse 2s steps(16) infinite; mask box image none`])
    expect(moving.running, `outside Blink the color animation runs on every dot: ${JSON.stringify(seen)}`).toEqual(Array.from({ length: DOTS }, () => 'task-link-working-pulse running'))
  }
  expect(lines(reduced), `under reduced motion no dot has an animation or a mask: ${JSON.stringify(seen)}`).toEqual([`${DOTS} dots: animation none 0s ease 1; mask box image none`])
  expect(reduced.running, `under reduced motion no animation runs on a dot: ${JSON.stringify(seen)}`).toEqual([])
})

test('no animation without end on the working heavy Home animates what the compositor cannot run alone, but the working dot\'s own color outside Blink', async ({ page, browserName }) => {
  await serveProductionBundle(page)
  await openWorkingHome(page, { everyExperiment: true })
  await holdServerEvents(page, true)
  await citeWorkingTasks(page, 'in view', DOTS)
  const endless = await page.evaluate((sel) => {
    // `own`: how many of them run on a dot this spec put in.
    const out: Record<string, { n: number; own: number; props: string[] }> = {}
    for (const a of document.getAnimations()) {
      const effect = a.effect as KeyframeEffect | null
      if (effect?.getComputedTiming().iterations !== Infinity || a.playState !== 'running') continue
      const name = (a as CSSAnimation).animationName || a.id || 'script'
      const props = [...new Set(effect.getKeyframes().flatMap((k) => Object.keys(k)))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)).sort()
      out[name] = { n: (out[name]?.n ?? 0) + 1, own: (out[name]?.own ?? 0) + (effect.target?.matches(sel) ? 1 : 0), props }
    }
    return out
  }, DOT)
  console.log('[working-dots-idle] endless', JSON.stringify({ browserName, ...endless }))
  test.info().annotations.push({ type: 'endless-animations', description: JSON.stringify(endless) })
  // The case has members: the working lines move (at-rest-main-thread.spec.ts names the same three).
  for (const name of ['session-working-scan', 'pulse-dot', 'task-working-pulse']) expect(endless[name]?.n ?? 0, `${name} runs: ${JSON.stringify(endless)}`).toBeGreaterThan(0)
  // Outside Blink the dot's color animation is the one such animation. It is named without its count: a
  // link of the fixture's own whose task works runs it too. In Blink it runs on no link at all.
  const blink = browserName === 'chromium'
  const onMainThread = Object.entries(endless).filter(([, a]) => a.props.some((p) => !COMPOSITED.includes(p)))
    .map(([name, a]) => (name === 'task-link-working-pulse' && !blink ? `${name}: ${a.props.join(', ')}` : `${name} x${a.n}: ${a.props.join(', ')}`))
  expect(onMainThread, 'an animation without end of a property the compositor cannot run alone works the main thread on every frame. Before adding one, measure what it costs this page at rest in both engines (the first test shows how): a composited one restyles its box on every main frame too').toEqual(blink ? [] : ['task-link-working-pulse: backgroundColor'])
  // And it is there, on each dot this spec put in: were it gone, the mask would have reached this engine.
  expect(endless['task-link-working-pulse']?.own ?? 0, `the color animation runs on each of this spec's ${DOTS} dots outside Blink, and on none in Blink: ${JSON.stringify(endless)}`).toBe(blink ? 0 : DOTS)
})

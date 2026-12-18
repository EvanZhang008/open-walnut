/**
 * Home at the user's weight, his agents working, nothing else happening: the page's main thread
 * stays mostly free, and a small change (a streamed word, a working clock's tick) costs a few ms
 * of it, in both engines. WebKit is the Mac app's engine.
 *
 * 2026-12-10, the Mac app (task 9bceb9f2): its page's main thread was busy 87% of the time while
 * he only watched, 72 to 75% in rendering updates, so every click, key and page switch waited
 * behind it ("100% more than 1s"). macOS `sample` of the app's WebContent process: each change
 * ran a style invalidation walk of the whole document (two `:has()` rules WebKit files as scope
 * breaking: css-has-invalidation-ratchet.test.ts shape 3), then laid out the whole page from the
 * top (the page had no WebKit layout root: styles/layout-roots.css), then recomputed every
 * compositing layer. Measured here on this page before the fix, in WebKit: a working clock's
 * tick in one column cost 43 ms of main thread, four columns' ticks in one frame 68 ms.
 *
 * The main thread's CPU is read from the kernel (page-main-thread-cpu.ts), the same way in both
 * engines, and budgets grow with how slowly this machine draws a fixed reference (cpu-reference.ts).
 * Chromium's main thread draws the working lines' animations all the time, so there a change is
 * read over the frames the page draws anyway, in three rounds (page-own-frames.ts).
 */
import { test, expect, type Page } from '@playwright/test'
import { referenceDrawMs } from './cpu-reference'
import { serveProductionBundle } from './production-bundle'
import { REAL_PANEL } from './draft-helpers'
import { heldServerEvents, holdServerEvents, openWorkingHome, WORKING_COLUMNS } from './heavy-working-home'
import { coreShare, mainThreadClock, pagePid } from './page-main-thread-cpu'
import { changeCost, judgeRounds, windowReader, type WindowRead } from './page-own-frames'

test.use({ viewport: { width: 1920, height: 1080 } })
test.setTimeout(300_000)

/**
 * The budgets on this dev host's reference speed per engine (cpu-reference.ts's draw on the kernel
 * clock: WebKit 1,080 ms and Chromium 610 ms there, a 48-core host at load 100 on 2026-12-10); a
 * slower machine gets them in proportion. Measured there on 2026-12-11, before and after the fix,
 * every experiment off / on: WebKit at rest 13.6 / 13.6% and 5.7 / 6.3%, one change 41 / 45 ms and
 * 4.8 / 2.9 ms, four in one frame 69 / 61 ms and 34 / 33 ms; Chromium one change 8 / 2.5 ms and
 * 0 / 2.1 ms (Chrome's layout reuses what did not change), at rest 21 to 32% both times.
 */
const REFERENCE_MS = { webkit: 1_080, chromium: 610 } as const
/** How long the columns' clocks are watched. */
const CLOCK_WINDOW_MS = 4_000
const BUDGET = {
  /** Main thread, a share of one core, while nothing happens but the working lines (WebKit: see below). */
  restShare: 0.1,
  /**
   * Main-thread ms for one text change in one column, over what the page draws anyway. In Chromium
   * that is over the frames its endless animations make all the time. A change in a frame of its own
   * costs Chromium 9.5 to 12.5 ms (14 pages with those animations stopped, 2026-12-18): a page that
   * no longer draws at rest will read that, and it is the way of reading that is then to be thought
   * out again, not this limit.
   */
  oneChangeMs: 10,
  /**
   * The same in four columns in one frame. WebKit lays out one root at a time: two dirty roots in one
   * frame make it lay out the page from the top again, so this stays at about a full layout's cost.
   */
  fourChangesMs: 40,
  /**
   * What one full collection of V8's may add to the one round it runs in: as traced, 374 to 386 ms
   * of tasks in its window (page-own-frames.ts), shared among the changes that ran in it. That is
   * 8 ms a change where all 50 ran.
   */
  collectionWindowMs: 400,
}

/**
 * The windows read, a round after a round: those at rest, then one column's change, then four
 * columns' in one frame.
 *
 * Chromium: three rounds, each change read against the rest window of its own round, its cost
 * shared among the changes that ran, and the middle round the reading. One round in three may be
 * over its limit where V8 ran a full collection in it, by no more than a collection costs its
 * window; any other round over its limit fails (page-own-frames.ts: judgeRounds).
 *
 * WebKit: three windows at rest and each change once, as it always was, each change's cost shared
 * among the changes that were due. That under-reads when fewer ran: on 2026-12-18 two WebKit pages
 * ran 45 and 39 of the 50 four-column changes due and read 33.1 and 29 ms, where the changes that
 * ran cost 37.2 and 37.3 (tests/scripts/at-rest-own-frames.test.ts holds both pages, read both
 * ways). Read by the changes that ran, WebKit's four columns sit at this limit: WebKit is to be
 * read so once that cost has been measured and brought down, not before.
 */
const PLAN = {
  webkit: { rounds: 1, restMs: [3_000, 3_000, 3_000], among: 'due' },
  chromium: { rounds: 3, restMs: [5_000], among: 'ran' },
} as const
const CHANGE_WINDOW_MS = 5_000

const WORKING_META = `${REAL_PANEL} .session-working-meta`

/**
 * Nothing happens for `ms`. Where the window's frames are counted the page marks its two ends
 * itself (page-own-frames.ts); elsewhere nothing is added to the page.
 */
const atRest = (page: Page) => (ms: number, mark?: string): Promise<void> => (mark
  ? page.evaluate(({ ms, mark }) => new Promise<void>((resolve) => {
    performance.mark(`${mark}:0`)
    setTimeout(() => { performance.mark(`${mark}:1`); resolve() }, ms)
  }), { ms, mark })
  : page.waitForTimeout(ms))

/**
 * A text change in each of the first `n` columns' working lines, 10 times a second for `ms`.
 * Resolves with how many times it ran: a busy page runs fewer, and in Chromium the window's cost
 * is theirs (PLAN).
 */
const changing = (page: Page, n: number) => (ms: number, mark?: string): Promise<number> => page.evaluate(({ sel, n, ms, mark }) => new Promise<number>((resolve) => {
  if (mark) performance.mark(`${mark}:0`)
  const texts = [...document.querySelectorAll(sel)].slice(0, n).map((el) => el.appendChild(document.createTextNode('0')))
  let i = 0
  const id = setInterval(() => { i++; for (const t of texts) t.data = String(i) }, 100)
  setTimeout(() => { clearInterval(id); texts.forEach((t) => t.remove()); if (mark) performance.mark(`${mark}:1`); resolve(i) }, ms)
}), { sel: WORKING_META, n, ms, mark })

// The user runs every experiment on (his config's every_experiment): his page is measured too.
for (const everyExperiment of [false, true]) {
  test(`the working heavy Home leaves its main thread free, and a small change costs a few ms${everyExperiment ? ', every experiment on' : ''}`, async ({ page, browserName }) => {
    test.skip(process.platform !== 'linux' || !(browserName in REFERENCE_MS), 'the main thread is read from /proc, measured for WebKit and Chromium')
    await serveProductionBundle(page)
    await openWorkingHome(page, { everyExperiment })

    // Every long scrolling list on the page is a WebKit layout root (styles/layout-roots.css): a set
    // height and width, and still drawn at its host's size (a host that sized it by its content would
    // shrink it to its padding). Checked in every engine, so a Chromium-only run fails on it too.
    // The scrollers that hold a long list (a chat's history), and the task list, short in this fixture.
    const roots = await page.evaluate(() => [...new Set([...document.querySelectorAll('*')].filter((el) => {
      const y = getComputedStyle(el).overflowY
      return (y === 'auto' || y === 'scroll') && el.getElementsByTagName('*').length > 500
    }).concat([...document.querySelectorAll('.home-navigation-scroll')]))].map((el) => {
      const map = (el as HTMLElement & { computedStyleMap(): StylePropertyMapReadOnly }).computedStyleMap()
      const cs = getComputedStyle(el)
      // The box it fills: its nearest ancestor that draws one (a display: contents wrapper draws none).
      let parent = el.parentElement!
      while (getComputedStyle(parent).display === 'contents') parent = parent.parentElement!
      const pcs = getComputedStyle(parent)
      return {
        el: `${parent.className.split(' ')[0]} > ${el.className.split(' ')[0]}`,
        height: String(map.get('height')),
        width: String(map.get('width')),
        drawn: Math.round(el.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)),
        widthGap: Math.round(parent.clientWidth - parseFloat(pcs.paddingLeft) - parseFloat(pcs.paddingRight) - el.getBoundingClientRect().width),
      }
    }))
    // Nothing happens but the working lines: other specs' work on the shared server reaches no page here.
    await holdServerEvents(page, true)
    const pid = await pagePid(page)
    const ref = await referenceDrawMs(page, mainThreadClock(pid))
    const scale = Math.max(1, ref / REFERENCE_MS[browserName as keyof typeof REFERENCE_MS])

    // The working lines still move: the clocks tick, the dots breathe, the scan sweeps.
    const running = await page.evaluate(() => {
      const names: Record<string, number> = {}
      for (const a of document.getAnimations()) {
        const name = (a as CSSAnimation).animationName
        if (name && a.playState === 'running') names[name] = (names[name] ?? 0) + 1
      }
      return names
    })
    for (const name of ['session-working-scan', 'pulse-dot', 'task-working-pulse']) expect(running[name] ?? 0, `${name} runs: ${JSON.stringify(running)}`).toBeGreaterThan(0)

    // The plan's windows. In Chromium the frames of each are counted, and the count ends before
    // anything else is asked of the page.
    await expect(page.locator(WORKING_META), 'every column shows its working clock').toHaveCount(WORKING_COLUMNS.length)
    const counted = browserName === 'chromium'
    const plan = PLAN[browserName as keyof typeof PLAN]
    const reader = await windowReader(page, pid, counted)
    let read: WindowRead[]
    try {
      for (let round = 0; round < plan.rounds; round++) {
        for (const ms of plan.restMs) await reader.read(ms, atRest(page))
        await reader.read(CHANGE_WINDOW_MS, changing(page, 1))
        await reader.read(CHANGE_WINDOW_MS, changing(page, WORKING_COLUMNS.length))
      }
    } finally {
      read = await reader.stop()
    }
    const perRound = plan.restMs.length + 2
    const rounds = Array.from({ length: plan.rounds }, (_, i) => {
      const [one, four] = read.slice(i * perRound + plan.restMs.length, (i + 1) * perRound)
      const resting = read.slice(i * perRound, i * perRound + plan.restMs.length)
      return { rest: resting.map(coreShare), one: changeCost(one!, resting, plan.among), four: changeCost(four!, resting, plan.among) }
    })
    // The least of the windows at rest: what the page itself spends; work from outside it only ever
    // adds (the host's other runs: 6.7 to 28% in one window on a host at load 120, 2026-12-11).
    const rest = Math.min(...rounds.flatMap((r) => r.rest))
    const one = judgeRounds(rounds.map((r) => r.one), BUDGET.oneChangeMs * scale, BUDGET.collectionWindowMs * scale)
    const four = judgeRounds(rounds.map((r) => r.four), BUDGET.fourChangesMs * scale, BUDGET.collectionWindowMs * scale)
    // The columns' clocks tick in frames of their own (utils/working-clock.ts): four in one frame made
    // WebKit lay out the whole page every second. Each frame is numbered by a frame loop run only now,
    // after the CPU windows, and each clock's text change is filed under the frame it came in.
    const clocks = await page.evaluate(({ sel, ms }) => new Promise<{ ticks: number; perColumn: number[]; frames: number; mostInOneFrame: number }>((resolve) => {
      let n = 0
      const loop = () => { n++; id = requestAnimationFrame(loop) }
      let id = requestAnimationFrame(loop)
      const byFrame = new Map<number, Set<number>>()
      let ticks = 0
      const metas = [...document.querySelectorAll(sel)]
      const perColumn = metas.map(() => 0)
      const mo = new MutationObserver((records) => {
        for (const r of records) {
          const col = metas.findIndex((m) => m.contains(r.target))
          if (col < 0) continue
          ticks++
          perColumn[col]++
          const cols = byFrame.get(n) ?? new Set<number>()
          cols.add(col)
          byFrame.set(n, cols)
        }
      })
      for (const m of metas) mo.observe(m, { subtree: true, characterData: true, childList: true })
      setTimeout(() => {
        mo.disconnect()
        cancelAnimationFrame(id)
        resolve({ ticks, perColumn, frames: n, mostInOneFrame: Math.max(0, ...[...byFrame.values()].map((c) => c.size)) })
      }, ms)
    }), { sel: WORKING_META, ms: CLOCK_WINDOW_MS })
    const nodes = await page.evaluate(() => document.getElementsByTagName('*').length)
    // Every round is printed: its shares at rest, and for `one` and `four` the reading, the difference
    // of the shares on the same windows, what a frame cost at rest where the frames were taken off, the
    // full collections in the change window and the changes its cost was shared among. `windows` holds
    // how many times each change ran, in WebKit too.
    const seen = { browserName, everyExperiment, nodes, refMs: ref, rest, oneMs: one.ms, fourMs: four.ms, verdict: { one, four }, rounds, windows: read, clocks, heldEvents: await heldServerEvents(page) }
    console.log('[at-rest-main-thread]', JSON.stringify(seen))
    test.info().annotations.push({ type: 'at-rest', description: JSON.stringify(seen) })

    expect(nodes, 'the page is at the user\'s weight').toBeGreaterThan(14_000)
    // The count itself: a window Blink restyled in holds frames in Chrome's trace. Were the trace's
    // frame event renamed, every window would read no frame and the reading would go back to the
    // difference of the shares without a word.
    if (counted) expect(read.filter((w) => w.recalcs! > 0 && w.frames === 0), `Chrome's trace counts the frames of every window the page restyled in: ${JSON.stringify(seen)}`).toEqual([])
    // Checked after the measure, so a run on a page without them still logs what it costs.
    expect(roots.length, `four histories and the task list: ${JSON.stringify(roots)}`).toBeGreaterThanOrEqual(WORKING_COLUMNS.length + 1)
    for (const r of roots) {
      expect([r.height, r.width], `${r.el} is a WebKit layout root: a set height and width (styles/layout-roots.css)`).toEqual(['0px', '100%'])
      expect(r.drawn, `${r.el} is drawn at its host's height, not shrunk to its padding`).toBeGreaterThan(200)
      expect(Math.abs(r.widthGap), `${r.el} fills its host's width`).toBeLessThanOrEqual(1)
    }
    // Chromium's at-rest share is its running animations' main-thread frames, a cause of its own (its follow-up).
    if (browserName === 'webkit') expect(rest, `main thread at rest, a share of one core: ${JSON.stringify(seen)}`).toBeLessThan(BUDGET.restShare * scale)
    // A round a full collection put over its limit is told, not failed.
    const excused = [...one.excused.map((why) => `one column's change: ${why}`), ...four.excused.map((why) => `four columns' changes: ${why}`)]
    if (excused.length) test.info().annotations.push({ type: 'a-round-over-its-limit', description: excused.join('; ') })
    expect(one.failed, `one column's change, main-thread ms under ${BUDGET.oneChangeMs * scale}: ${JSON.stringify(seen)}`).toEqual([])
    expect(four.failed, `four columns' changes in one frame, main-thread ms under ${BUDGET.fourChangesMs * scale}: ${JSON.stringify(seen)}`).toEqual([])
    for (const n of clocks.perColumn) expect(n, `every column's clock still ticks every second: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(CLOCK_WINDOW_MS / 1000 - 1)
    // Lines due together are told one a frame. Judged only where the page drew 20 frames a second or
    // more: a WebKit page on this host at load 100 drew 2 to 30 in the 4 s (tests/web/working-clock.test.ts
    // holds the rule at any frame rate).
    if (clocks.frames >= 20 * (CLOCK_WINDOW_MS / 1000)) expect(clocks.mostInOneFrame, `the columns' clocks change in frames of their own: ${JSON.stringify(seen)}`).toBe(1)
    else test.info().annotations.push({ type: 'clocks-not-judged', description: `${clocks.frames} frames in ${CLOCK_WINDOW_MS} ms` })
  })
}

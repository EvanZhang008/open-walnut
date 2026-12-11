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
 */
import { test, expect, type Page } from '@playwright/test'
import { referenceDrawMs } from './cpu-reference'
import { serveProductionBundle } from './production-bundle'
import { REAL_PANEL } from './draft-helpers'
import { heldServerEvents, holdServerEvents, openWorkingHome, WORKING_COLUMNS } from './heavy-working-home'
import { mainThreadClock, mainThreadShare, pagePid } from './page-main-thread-cpu'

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
  /** Main-thread ms for one text change in one column, in a frame of its own. */
  oneChangeMs: 10,
  /**
   * The same in four columns in one frame. WebKit lays out one root at a time: two dirty roots in one
   * frame make it lay out the page from the top again, so this stays at about a full layout's cost.
   */
  fourChangesMs: 40,
}

/** Main-thread ms per frame with a text change in each of the first `n` columns' working lines (10 frames a second). */
async function changeCost(page: Page, pid: number, n: number, rest: number): Promise<number> {
  await expect(page.locator(`${REAL_PANEL} .session-working-meta`), 'every column shows its working clock').toHaveCount(WORKING_COLUMNS.length)
  const share = await mainThreadShare(pid, 5_000, (ms) => page.evaluate(({ sel, n, ms }) => new Promise<void>((resolve) => {
    const texts = [...document.querySelectorAll(sel)].slice(0, n).map((el) => el.appendChild(document.createTextNode('0')))
    let i = 0
    const id = setInterval(() => { i++; for (const t of texts) t.data = String(i) }, 100)
    setTimeout(() => { clearInterval(id); texts.forEach((t) => t.remove()); resolve() }, ms)
  }), { sel: `${REAL_PANEL} .session-working-meta`, n, ms }))
  return Math.round(Math.max(0, share - rest) * 100 * 10) / 10
}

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

    // The least of three windows: what the page itself spends; work from outside it only ever adds
    // (the host's other runs: 6.7 to 28% in one window on a host at load 120, 2026-12-11).
    const windows: number[] = []
    for (let i = 0; i < 3; i++) windows.push(await mainThreadShare(pid, 3_000, (ms) => page.waitForTimeout(ms)))
    const rest = Math.min(...windows)
    const one = await changeCost(page, pid, 1, rest)
    const four = await changeCost(page, pid, WORKING_COLUMNS.length, rest)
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
    }), { sel: `${REAL_PANEL} .session-working-meta`, ms: CLOCK_WINDOW_MS })
    const nodes = await page.evaluate(() => document.getElementsByTagName('*').length)
    const seen = { browserName, everyExperiment, nodes, refMs: ref, rest, restWindows: windows, oneMs: one, fourMs: four, clocks, heldEvents: await heldServerEvents(page) }
    console.log('[at-rest-main-thread]', JSON.stringify(seen))
    test.info().annotations.push({ type: 'at-rest', description: JSON.stringify(seen) })

    expect(nodes, 'the page is at the user\'s weight').toBeGreaterThan(14_000)
    // Checked after the measure, so a run on a page without them still logs what it costs.
    expect(roots.length, `four histories and the task list: ${JSON.stringify(roots)}`).toBeGreaterThanOrEqual(WORKING_COLUMNS.length + 1)
    for (const r of roots) {
      expect([r.height, r.width], `${r.el} is a WebKit layout root: a set height and width (styles/layout-roots.css)`).toEqual(['0px', '100%'])
      expect(r.drawn, `${r.el} is drawn at its host's height, not shrunk to its padding`).toBeGreaterThan(200)
      expect(Math.abs(r.widthGap), `${r.el} fills its host's width`).toBeLessThanOrEqual(1)
    }
    // Chromium's at-rest share is its running animations' main-thread frames, a cause of its own (its follow-up).
    if (browserName === 'webkit') expect(rest, `main thread at rest, a share of one core: ${JSON.stringify(seen)}`).toBeLessThan(BUDGET.restShare * scale)
    expect(one, `one column's change, main-thread ms: ${JSON.stringify(seen)}`).toBeLessThan(BUDGET.oneChangeMs * scale)
    expect(four, `four columns' changes in one frame, main-thread ms: ${JSON.stringify(seen)}`).toBeLessThan(BUDGET.fourChangesMs * scale)
    for (const n of clocks.perColumn) expect(n, `every column's clock still ticks every second: ${JSON.stringify(seen)}`).toBeGreaterThanOrEqual(CLOCK_WINDOW_MS / 1000 - 1)
    // Lines due together are told one a frame. Judged only where the page drew 20 frames a second or
    // more: a WebKit page on this host at load 100 drew 2 to 30 in the 4 s (tests/web/working-clock.test.ts
    // holds the rule at any frame rate).
    if (clocks.frames >= 20 * (CLOCK_WINDOW_MS / 1000)) expect(clocks.mostInOneFrame, `the columns' clocks change in frames of their own: ${JSON.stringify(seen)}`).toBe(1)
    else test.info().annotations.push({ type: 'clocks-not-judged', description: `${clocks.frames} frames in ${CLOCK_WINDOW_MS} ms` })
  })
}

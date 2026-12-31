/**
 * A heavy Home with its agents working: the focus moving from one column's composer to
 * another's costs the page's main thread a few ms, in both engines. WebKit is the Mac app's engine.
 *
 * A few rules of the shape `.row:is(:hover, :focus-within) .actions`, even when none is about a
 * chat, make WebKit check the whole page again once for every ancestor of the focused element,
 * when the focus leaves and when it lands. On a page this heavy a change of focus then takes
 * hundreds of ms in WebKit (a few in Chromium), and a press into another column's composer waits as
 * long between its mousedown and its focusin (tests/web/css-state-keys.ts reads WebKit's own filing of
 * such a rule; tests/web/css-state-invalidation-ratchet.test.ts keeps the style sheets free of the
 * shape). Asked of the page here: its own style sheets, as the build shipped them and the engine
 * read them back, hold no rule of that shape, and a change of focus stays within its budget.
 *
 * What is timed is the change itself, on the page's clock: focus() and the style it leaves to be
 * worked out (one getComputedStyle read), after what the move before left pending is worked out.
 * The limit is written for a fast desktop core, the same for both engines, and grows by how much
 * slower this machine draws a fixed reference (cpu-reference.ts longTaskBudget; the 165 ms that
 * core draws it in was taken, not timed, and WebKit is assumed to draw it in the same time there).
 * Chromium is under the limit on the sheets as they were and as they are (a change of focus was
 * never dear there): on the old sheets it fails by the rules it names, and only WebKit fails by
 * the time as well. The main thread's CPU over the whole loop, read from the kernel
 * (page-main-thread-cpu.ts), is printed beside the time and not asserted: it also holds the app's
 * own answer to a change of focus and the frames between two moves.
 */
import { test, expect } from '@playwright/test'
import { splitTop } from '../../../web/css-subject-keys'
import { wholeSubtreeStates } from '../../web/css-state-keys'
import { longTaskBudget, referenceDrawMs } from './cpu-reference'
import { serveProductionBundle } from './production-bundle'
import { REAL_PANEL } from './draft-helpers'
import { holdServerEvents, openWorkingHome, WORKING_COLUMNS } from './heavy-working-home'
import { mainThreadClock, pagePid } from './page-main-thread-cpu'

test.use({ viewport: { width: 1920, height: 1080 } })
test.setTimeout(300_000)

/** The engines whose main thread page-main-thread-cpu.ts reads. */
const ENGINES = ['webkit', 'chromium']
/**
 * Ms on the page's clock for one change of focus, on a fast desktop core, the same for both
 * engines. A key has 50 ms in all (Tab is a key): the limit holds WebKit to Chromium's order, not
 * to what a change cost WebKit before.
 */
const FOCUS_CHANGE_MS = 20
const MOVES = 20
const COLUMN = '.main-page-session-column[data-column-id]'
const COMPOSER = 'textarea.chat-input-textarea'
const WORKING_META = `${REAL_PANEL} .session-working-meta`

test('a change of focus between two columns of the working heavy Home costs its main thread a few ms', async ({ page, browserName }) => {
  test.skip(process.platform !== 'linux' || !ENGINES.includes(browserName), 'the main thread is read from /proc, measured for WebKit and Chromium')
  await serveProductionBundle(page)
  // Every experiment is on (the config's every_experiment), so the page carries all the UI they add.
  await openWorkingHome(page, { everyExperiment: true })
  // Nothing happens but the working lines: other specs' work on the shared server reaches no page here.
  await holdServerEvents(page, true)
  const pid = await pagePid(page)
  const clock = mainThreadClock(pid)
  const ref = await referenceDrawMs(page, clock)
  await expect(page.locator(WORKING_META), 'every column shows its working clock').toHaveCount(WORKING_COLUMNS.length)

  // The page: its weight, and every selector of its style sheets as the engine reads them back.
  const sheets = await page.evaluate((column) => {
    const selectors: string[] = []
    let unreadable = 0
    const walk = (list: CSSRuleList): void => {
      for (const rule of Array.from(list)) {
        if (rule instanceof CSSKeyframesRule) continue
        const text = (rule as CSSStyleRule).selectorText
        if (typeof text === 'string') selectors.push(text)
        const inner = (rule as CSSGroupingRule).cssRules
        if (inner?.length) walk(inner)
      }
    }
    for (const sheet of Array.from(document.styleSheets)) { try { walk(sheet.cssRules) } catch { unreadable++ } }
    return { selectors, unreadable, nodes: document.getElementsByTagName('*').length, columns: document.querySelectorAll(column).length }
  }, COLUMN)
  const costly: string[] = []
  const unread: string[] = []
  for (const list of sheets.selectors) {
    for (const selector of splitTop(list, ',')) {
      try {
        const states = wholeSubtreeStates(selector)
        if (states.length) costly.push(`${selector} (${states.join(', ')})`)
      } catch (e) { unread.push(`${selector}: ${String(e).slice(0, 120)}`) }
    }
  }

  // The focus, from the first column's composer to the second's and back, a task's turn between two moves.
  const before = await clock()
  const moved = await page.evaluate(async ({ column, composer, n }) => {
    const fields = [...document.querySelectorAll<HTMLElement>(column)].slice(0, 2).map((c) => c.querySelector<HTMLTextAreaElement>(composer))
    const [a, b] = fields
    if (!a || !b) return { ms: [] as number[], landed: 0 }
    const task = () => new Promise<void>((r) => setTimeout(r, 0))
    b.focus()
    await task()
    const ms: number[] = []
    let landed = 0
    for (let i = 0; i < n; i++) {
      const to = i % 2 ? b : a
      // What the move before left pending (the app's own answer to it) is worked out first: it is not this move's.
      void document.body.offsetHeight
      const t0 = performance.now()
      to.focus()
      void getComputedStyle(to).outlineStyle
      ms.push(Math.round((performance.now() - t0) * 10) / 10)
      if (document.activeElement === to) landed++
      await task()
    }
    return { ms, landed }
  }, { column: COLUMN, composer: COMPOSER, n: MOVES })
  const loopCpuMs = await clock() - before
  const loopCpuPerMove = Math.round(loopCpuMs / MOVES * 10) / 10
  const middle = [...moved.ms].sort((x, y) => x - y)[moved.ms.length >> 1] ?? NaN
  const budget = longTaskBudget(FOCUS_CHANGE_MS, ref)

  const seen = { browserName, refMs: ref, nodes: sheets.nodes, columns: sheets.columns, selectorLists: sheets.selectors.length, unreadable: sheets.unreadable, costly, unread: unread.slice(0, 5), moves: MOVES, landed: moved.landed, middleMs: middle, budget, ms: moved.ms, loopCpuMs, loopCpuPerMove }
  console.log('[focus-change-main-thread]', JSON.stringify(seen))
  test.info().annotations.push({ type: 'focus-change', description: JSON.stringify(seen) })

  expect(sheets.nodes, 'the page is at the user\'s weight').toBeGreaterThanOrEqual(17_200)
  expect(sheets.columns, 'four columns side by side').toBe(WORKING_COLUMNS.length)
  expect(moved.landed, 'every move landed on the composer it went to').toBe(MOVES)
  expect(sheets.selectors.length, 'the page\'s style sheets were read').toBeGreaterThan(5_000)
  expect(sheets.unreadable, 'every style sheet of the page lets its rules be read').toBe(0)
  expect(unread, 'every selector of the page is one tests/web/css-state-keys.ts reads').toEqual([])
  expect(costly, 'no rule of the page reads a state in a compound with no key before a descendant part (tests/web/css-state-invalidation-ratchet.test.ts says how to write it)').toEqual([])
  expect(middle, `ms on the page's clock for one change of focus, the middle of ${MOVES} (${moved.ms.join(' ')}); the limit is ${FOCUS_CHANGE_MS} ms on a fast core, ${budget} here (reference ${ref} ms); the main thread's CPU over the loop was ${loopCpuPerMove} ms a move`).toBeLessThanOrEqual(budget)
})

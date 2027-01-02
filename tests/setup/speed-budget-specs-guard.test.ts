/**
 * A browser test that holds the app to a speed or work budget is never a known failure.
 *
 * The browser suite is judged against a list of known failures (tests/setup/known-failures-browser.json,
 * scripts/browser-baseline.mjs): a failure on the list does not turn main red. The millisecond
 * budgets run only there, after a land (no browser spec runs before one), so that list is the one
 * place a slowdown could be written off: recorded once, a budget that went red stays red in silence
 * and the app keeps the slowdown. A red budget is fixed or its land is reverted; it is not recorded.
 *
 * Which tests, named here one by one:
 *  - SPEED_BUDGET_SPECS: a spec that is a budget as a whole. No test of it may be recorded (the
 *    other tests of such a spec set up or prove what the budget is measured on).
 *  - BUDGET_TESTS_IN: a budget test inside a spec about something else (a layout spec that also
 *    holds a drag to 30 ms). Judged by test, because the rest of that spec fails and is recorded
 *    for reasons of its own: tests/setup/known-failures-browser.json holds a layout test of
 *    board-kanban-layout.spec.ts today.
 *
 * So that the lists follow the suite, a spec is found by rule and must then be sorted: one whose
 * name says budget, latency, draws, main thread, idle, heavy and the like (SPEED_NAME), or whose
 * source counts draws, reads the app's budgets, grows a budget by the machine's reference draw,
 * watches long tasks or names a ..._BUDGET constant (SPEED_SOURCE), is on one of the two lists
 * or on NOT_SPEED with why it is not one. Every spec on the two lists is one the rules find, so
 * the rules are never narrower than the lists. In a spec judged by test, a test is found by the
 * same words (BUDGET_WORDS): one of them in the test's own source, or a name its spec imports
 * from a budget helper (inside a test the helper's import is the names it brought). A test
 * found is listed.
 *
 * What the rules cannot find: a budget written as a bare number with none of those words (a count
 * of requests held under 3), and in a spec judged by test a budget held through a helper of the
 * spec's own (hidden-home-columns-idle.spec.ts counts layout reads that way). Such a spec or test
 * is protected once it is named here, and not before.
 * A test that holds a switched-off feature to no work at all is a contract of the switch, not a
 * budget of a step the user takes (draft-quick-parse-off.spec.ts is recorded today for the order
 * of two checks).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { landReach } from '../helpers/land-reach.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const SPECS_DIR = 'tests/e2e/browser'
const KNOWN_FAILURES = 'tests/setup/known-failures-browser.json'

/** What a click, a key, a push, a page switch or a page at rest may cost: time, draws, layouts, style passes, requests, memory. */
const SPEED_BUDGET_SPECS = [
  'app-responsiveness-budget.spec.ts', // keys, Cmd+N, send, chat open, page and column switch: times and draws at the user's density
  'at-rest-main-thread.spec.ts', // the main thread at rest, and the cost of a streamed word or a clock tick
  'click-draws-heavy.spec.ts', // a click draws no chat it is not about, on the heavy page
  'click-draws-random.spec.ts', // the same over random clicks with Back and Forward
  'click-latency-heavy.spec.ts', // a click's first frame and its end, full screen in and out
  'client-budgets-log.spec.ts', // every budget of real use is measured and reaches the server log
  'extension-panel-speed.spec.ts', // the side panel shows its page within a second
  'focus-change-main-thread.spec.ts', // a focus change between composers costs a few ms
  'hidden-animations.spec.ts', // no endless animation runs where nobody sees it
  'hidden-page-frame-callbacks.spec.ts', // a hidden page piles up no frame callbacks, draws and reads nothing per push
  'hidden-page-stream-catch-up.spec.ts', // a hidden page draws none of a stream
  'hidden-page-work.spec.ts', // what a hidden page does: commits, draws, requests, CPU
  'home-task-push-reads.spec.ts', // a task push on Home forces no layout
  'home-to-org-commit-reads.spec.ts', // a page switch forces no layout inside its commit
  'home-to-org-commit-reads.webkit.spec.ts', // the same in WebKit
  'idle-frame-loops.spec.ts', // a page left alone asks for no frame per frame
  'new-row-restyle-budget.spec.ts', // a message entering a chat has the engine style its row and next to nothing beside it
  'org-home-redraw-budget.spec.ts', // a status write on Org and Home draws only what changed
  'org-send-redraw-budget.spec.ts', // a send from an Org node's chat draws each big part a few times
  'org-threads-read-storm.spec.ts', // a busy team does not flood the page with reads
  'page-held-at-rest.spec.ts', // a walk of a chat page leaves few state updates in its hook queues at rest
  'page-held-at-rest.webkit.spec.ts', // the same count in WebKit
  'page-memory-soak.spec.ts', // three hours of pushes keep the page's fetches, heap and DOM under budget
  'page-switch-budget.spec.ts', // every rail page shows within the page switch budget
  'page-switch-working-draws.spec.ts', // a second turning while a page switch renders draws the page no second time
  'page-switch-working-draws.webkit.spec.ts', // the same count in WebKit
  'phone-boot-latency.spec.ts', // phone startup through a slow tunnel
  'review-card-click-paragraphs.spec.ts', // a review card's click in full screen restyles none of the chat's paragraphs
  'search-param-pick-at-once.spec.ts', // a picked node shows before the next click, with the CPU slowed
  'send-long-chat-budget.spec.ts', // a send in a long chat restyles a fraction of it
  'session-thread-perf.spec.ts', // no long task on a thread push or pop
  'thread-leaves-at-once.spec.ts', // a thread card leaves within one frame budget of the action
  'threads-open-heavy.spec.ts', // a task's Threads view opens within the paint budget
  'threads-pane-press-draws.spec.ts', // an Acknowledge in a task's Threads pane draws no message of the long chat beside it
  'threads-pane-press-draws.webkit.spec.ts', // the same count in WebKit
  'todo-panel-draws.spec.ts', // the task panel and its project rows draw only for what changes them: a node open, a task renamed elsewhere
  'top-fit-cost.spec.ts', // the card above a chat is fitted only where something changed, with few layout reads
  'typing-holds-list.spec.ts', // a key runs neither Home's body nor the task list's
  'working-dots-idle.spec.ts', // a working dot costs the main thread nothing at rest
] as const

/** The budget tests of specs that are about something else, by their titles as the spec writes them. */
const BUDGET_TESTS_IN: Record<string, readonly string[]> = {
  'board-kanban-layout.spec.ts': [
    'C50: 37 cards are on screen and live within 1s of the Board click; no task of a drag takes over 30ms',
    'C96: 30s of status pushes: no task over 32ms, the hovered card holds still, activity text at most every 2s, one card per update, card reloads keep the Page frame',
  ],
  'chat-full-read-steps.spec.ts': ['no long task when it lands nor on the way up, every row drawn once the reader is there, the reader at the end stays there'],
  'hidden-home-columns-idle.spec.ts': ['a column following the newest row reads no layout while hidden and still follows after'],
  'mail-grouping-live.spec.ts': ['3,000 mails: the group lines and the first Important page draw inside a second and a half'],
  'thread-reply-entries.spec.ts': ['with the close motion: the answer he acknowledged alone fades where it stands with nothing drawn over it, then the answer below takes its place; the card stays'],
  // Eight keys typed in the search field draw the list of threads 0 times.
  'threads-view-search.spec.ts': ['the pane keeps its field, shows the found threads as their cards in rank order, and gives the list back'],
  'thread-light-conversation.spec.ts': ['390: a swipe over the list draws none of its conversations again'],
}

/** Found by a rule, and not a speed budget. */
const NOT_SPEED: Record<string, string> = {
  'request-reply-reads-all.spec.ts': 'what the page shows before the server answered: which messages read, never how fast or how often',
  'chat-card-reply-reads.spec.ts': 'reads is which answer a Reply counts as read by him, not a count of requests',
  'grey-opens-fold-after-reload.spec.ts': 'a build is the newer one the hidden page moves to: it checks which parts of a card are open after, never how fast',
  'hidden-page-moves-itself.spec.ts': 'moves is the hidden page going to the newer build by itself: it checks where the list, the card and the chat stand after, never how fast',
  'ledger-cost-probe.spec.ts': 'cost is money: a session ledger probe',
  'pinned-drag-storm.spec.ts': 'storm is a burst of task updates during a drag: a regression test of a crash',
  'request-reply-reads-all.spec.ts': 'reads is which messages of a Request his reply counts as read, not a count of requests',
  'top-pick-reads-seen.spec.ts': 'reads is which answers his pick counts as read, and its frames say which were in sight, never how fast',
  'request-reads-what-was-drawn.spec.ts': 'reads is which messages his reply or his press counts as read, not a count of requests',
  'scroll-latency.spec.ts': 'it holds the main thread on purpose and checks that the record of the scroll says so, and under which box: never how fast a scroll is',
  'session-cost-picker.spec.ts': 'cost is money: the model picker shows a session cost',
  'session-speed-readout.spec.ts': 'speed is a model output rate shown in the picker, not the app',
  'session-usage-budget.spec.ts': 'budget is a session token allowance and its pauses',
  'slow-key-line-names-cause.spec.ts': 'it makes one key slow on purpose and checks what its log line names, not how fast a key is',
  'thread-close-motion-density.spec.ts': 'it measures and reports what runs while a card closes, and judges only that the close ends',
  'trigger-fire-budget.spec.ts': 'budget is how often a trigger may fire a day',
  'usage-costs.spec.ts': 'costs are money: the Usage and Costs settings page',
}

const SPEED_NAME = /(?:^|-)(?:budgets?|latency|redraw|draws|costs?|perf|speed|main-thread|idle|soak|storm|heavy|at-rest|hidden-page|reads|at-once|animations?|responsiveness)(?=[-.])/
/** The helpers a budget is written with (tests/e2e/browser): an import of one, in either quote and with or without its extension. */
const BUDGET_HELPERS = ['cpu-reference', 'forced-layout-count', 'home-to-org-commit-reads', 'home-task-push-reads', 'click-draws-page', 'board-kanban-perf']
/**
 * The words a budget is written with, one set for a spec and for a test: counting draws, reading
 * the app's own budgets, a budget grown by the reference draw, a long task watch, a ..._BUDGET constant.
 */
const BUDGET_WORDS = [
  '__walnutRenderCounts',
  String.raw`\bCLIENT_BUDGETS\b`,
  String.raw`\b(?:longTaskBudget|cpuBudget)\b`,
  String.raw`\bPerformanceObserver\b`,
  String.raw`["'\`](?:longtask|long-animation-frame)["'\`]`,
  String.raw`\b[A-Z][A-Z0-9_]*_BUDGET(?:_[A-Z0-9_]+)?\b`,
]
const HELPER_FROM = String.raw`from\s+["']\./(?:${BUDGET_HELPERS.join('|')})(?:\.[jt]s)?["']`
/** A spec holds a budget: one of the words, or an import of a budget helper. */
const SPEED_SOURCE = new RegExp([...BUDGET_WORDS, HELPER_FROM].join('|'))
const BUDGET_WORD = new RegExp(BUDGET_WORDS.join('|'), 'g')

interface Spec { file: string; text: string }

/**
 * The names a spec brings in from the budget helpers (its values, not its types): `a`, the `c` of
 * `b as c`, the `ns` of `* as ns`. What the helper's import is when read from inside a test.
 */
function helperNames(text: string): string[] {
  const names: string[] = []
  for (const m of text.matchAll(new RegExp(String.raw`import\s+(type\s+)?(?:\{([^}]*)\}|\*\s+as\s+(\w+)|(\w+))\s*${HELPER_FROM}`, 'g'))) {
    if (m[1]) continue
    for (const part of (m[2] ?? m[3] ?? m[4] ?? '').split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()!
      if (name && !/^type\s/.test(part.trim())) names.push(name)
    }
  }
  return names
}

/** What in a test's own source says it holds a budget: the words in it, and the helper names of its spec it uses. */
function budgetIn(source: string, names: readonly string[]): string[] {
  const used = names.filter((name) => new RegExp(String.raw`\b${name}\b`).test(source))
  return [...new Set([...(source.match(BUDGET_WORD) ?? []), ...used])]
}

/** A known failure's key is `<spec file> :: <title>`, the title after its describe blocks, each followed by U+203A between spaces (scripts/playwright-summary.mjs). */
const KEY_SEP = ' :: '
const specOf = (key: string): string => path.posix.basename(key.split(KEY_SEP)[0]!)
/** The key names the test `title`: alone, or after the describe blocks it is in. */
const namesTest = (key: string, title: string): boolean => {
  const said = key.slice(key.indexOf(KEY_SEP) + KEY_SEP.length)
  return said === title || said.endsWith(` \u203A ${title}`)
}

/** The known failures that name a speed budget: any test of a budget spec, or a budget test of another spec. */
function recordedBudgets(keys: readonly string[], whole: ReadonlySet<string> = new Set(SPEED_BUDGET_SPECS), byTest: Record<string, readonly string[]> = BUDGET_TESTS_IN): string[] {
  return keys.filter((key) => whole.has(specOf(key)) || (byTest[specOf(key)] ?? []).some((title) => namesTest(key, title)))
}

const found = ({ file, text }: Spec): boolean => SPEED_NAME.test(file) || SPEED_SOURCE.test(text)

/** The specs a rule finds that are on none of the three lists. */
function unsorted(specs: readonly Spec[], sorted: ReadonlySet<string> = new Set([...SPEED_BUDGET_SPECS, ...Object.keys(BUDGET_TESTS_IN), ...Object.keys(NOT_SPEED)])): string[] {
  return specs.filter((spec) => found(spec) && !sorted.has(spec.file)).map(({ file }) => file)
}

/** The tests of a spec: each title as written, with its source up to the next test. */
function testsOf(text: string): Array<{ title: string; source: string }> {
  const starts = [...text.matchAll(/^[ \t]*test(?:\.(?:only|fixme|skip|slow|fail))?\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gm)]
  return starts.map((m, i) => ({ title: m[2]!.replace(/\\(.)/g, '$1'), source: text.slice(m.index, starts[i + 1]?.index ?? text.length) }))
}

/** What is wrong with a by-test list against its spec: a listed title that is no test of it, a test with a budget in its own source that is not listed. */
function byTestFaults(file: string, text: string, listed: readonly string[]): string[] {
  const tests = testsOf(text)
  const titles = new Set(tests.map((t) => t.title))
  const names = helperNames(text)
  return [
    ...listed.filter((title) => !titles.has(title)).map((title) => `${file}: no test titled "${title}" (renamed or removed: follow it here)`),
    ...tests.filter((t) => !listed.includes(t.title)).map((t) => ({ title: t.title, by: budgetIn(t.source, names) })).filter((t) => t.by.length > 0)
      .map((t) => `${file}: "${t.title}" holds a budget in its own source (${t.by.join(', ')}) and is not listed in BUDGET_TESTS_IN`),
  ]
}

const specs: Spec[] = fs.readdirSync(path.join(REPO, SPECS_DIR)).filter((f) => f.endsWith('.spec.ts')).sort()
  .map((file) => ({ file, text: fs.readFileSync(path.join(REPO, SPECS_DIR, file), 'utf8') }))
const textOf = new Map(specs.map((s) => [s.file, s.text]))
const known = JSON.parse(fs.readFileSync(path.join(REPO, KNOWN_FAILURES), 'utf8')) as { failures: string[]; reasons?: Record<string, string> }

describe('the speed budgets of the browser suite', () => {
  it('are never on the list of known failures', () => {
    const keys = [...new Set([...known.failures, ...Object.keys(known.reasons ?? {})])]
    expect(keys.length, 'the list was read').toBeGreaterThan(0)
    expect(recordedBudgets(keys), `a speed budget that fails is fixed or its land is reverted, never recorded in ${KNOWN_FAILURES}`).toEqual([])
  })

  it('are all sorted: a spec a rule finds is on one of the lists', () => {
    expect(unsorted(specs), 'add it to SPEED_BUDGET_SPECS, to BUDGET_TESTS_IN with its budget tests, or to NOT_SPEED with why it is no speed budget').toEqual([])
  })

  it('are all found by a rule: the rules are as wide as the lists', () => {
    const listed = [...SPEED_BUDGET_SPECS, ...Object.keys(BUDGET_TESTS_IN)]
    expect(listed.filter((file) => textOf.has(file) && !found({ file, text: textOf.get(file)! })), 'a budget spec no rule finds: the next one written like it would not be asked for. Widen SPEED_NAME or SPEED_SOURCE').toEqual([])
  })

  it('judged by test are tests of their spec, and no budget test of such a spec is left out', () => {
    expect(Object.entries(BUDGET_TESTS_IN).flatMap(([file, titles]) => byTestFaults(file, textOf.get(file) ?? '', titles))).toEqual([])
  })

  it('exist, each on one list only', () => {
    const files = new Set(specs.map((s) => s.file))
    const listed = [...SPEED_BUDGET_SPECS, ...Object.keys(BUDGET_TESTS_IN), ...Object.keys(NOT_SPEED)]
    expect(listed.filter((f) => !files.has(f)), `not in ${SPECS_DIR} (renamed or removed: follow it here)`).toEqual([])
    expect(listed.filter((f, i) => listed.indexOf(f) !== i), 'listed twice').toEqual([])
    for (const why of Object.values(NOT_SPEED)) expect(why.length).toBeGreaterThan(20)
    for (const titles of Object.values(BUDGET_TESTS_IN)) expect(titles.length).toBeGreaterThan(0)
  })

  it('a land that adds or changes a browser spec, or changes the known failures, runs this file', () => {
    for (const changed of [`${SPECS_DIR}/a-spec-added-tomorrow.spec.ts`, `${SPECS_DIR}/page-switch-budget.spec.ts`, KNOWN_FAILURES]) {
      expect(landReach(import.meta.filename, changed), changed).not.toBeNull()
    }
  })
})

describe('the guard catches', () => {
  it('a budget spec recorded as a known failure, by its file whatever its test', () => {
    expect(recordedBudgets([
      'page-switch-budget.spec.ts :: every rail page shows within the budget',
      'click-latency-heavy.spec.ts :: full screen \u203A enters at once',
      'session-usage-budget.spec.ts :: session budget keeps dirty edits, conflicts, pauses and recovery honest',
      'board-kanban-layout.spec.ts :: a layout',
    ])).toEqual([
      'page-switch-budget.spec.ts :: every rail page shows within the budget',
      'click-latency-heavy.spec.ts :: full screen \u203A enters at once',
    ])
  })

  it('a budget test of a spec about something else, alone or inside a describe, and not that spec\'s other tests', () => {
    const drag = BUDGET_TESTS_IN['board-kanban-layout.spec.ts']![0]!
    const read = BUDGET_TESTS_IN['chat-full-read-steps.spec.ts']![0]!
    expect(recordedBudgets([
      `board-kanban-layout.spec.ts :: ${drag}`,
      'board-kanban-layout.spec.ts :: C37 C51: layout A (Home, chat open) and B (full screen) are wide, C (520px) narrow; shot light and dark; nothing overflows',
      `chat-full-read-steps.spec.ts :: A long chat's full read draws a step a frame \u203A ${read}`,
      'chat-full-read-steps.spec.ts :: A long chat\'s full read draws a step a frame \u203A a reader up in the first screen keeps their place while the rows above open',
    ])).toEqual([
      `board-kanban-layout.spec.ts :: ${drag}`,
      `chat-full-read-steps.spec.ts :: A long chat's full read draws a step a frame \u203A ${read}`,
    ])
  })

  it('a new spec named like a budget, or written like one, until it is sorted', () => {
    const quiet = { file: 'board-cards.spec.ts', text: "import { test } from '@playwright/test'" }
    expect(unsorted([
      quiet,
      { file: 'inbox-open-budget.spec.ts', text: '' },
      { file: 'rail-click-latency.webkit.spec.ts', text: '' },
      { file: 'chat-main-thread.spec.ts', text: '' },
      { file: 'notes-open.spec.ts', text: 'window.__walnutRenderCounts = {}' },
      { file: 'mail-switch.spec.ts', text: 'import { countForcedLayouts } from "./forced-layout-count.js"' },
      { file: 'file-open.spec.ts', text: "import { longTaskBudget } from './cpu-reference'" },
      { file: 'chat-scroll.spec.ts', text: 'const FRAME_BUDGET_MS = 100' },
      { file: 'chat-stream.spec.ts', text: "new PerformanceObserver(() => {}).observe({ type: 'longtask' })" },
      { file: 'page-switch-budget.spec.ts', text: 'CLIENT_BUDGETS.pageSwitch' },
      { file: 'usage-costs.spec.ts', text: '' },
      { file: 'board-kanban-layout.spec.ts', text: 'longTaskBudget(30, reference)' },
    ])).toEqual(['inbox-open-budget.spec.ts', 'rail-click-latency.webkit.spec.ts', 'chat-main-thread.spec.ts', 'notes-open.spec.ts', 'mail-switch.spec.ts', 'file-open.spec.ts', 'chat-scroll.spec.ts', 'chat-stream.spec.ts'])
  })

  it('in a spec judged by test: a budget test that is not listed, and a listed title that is no test of it', () => {
    const spec = [
      "test('the lanes keep their width', async ({ page }) => { await page.goto('/board') })",
      "  test('no task of a drop takes over 30ms', async ({ page }) => {",
      '    const budget = longTaskBudget(30, reference)',
      '  })',
      "test('it\\'s drawn once', async () => { expect(await page.evaluate(() => window.__walnutRenderCounts.Board)).toBe(1) })",
    ].join('\n')
    expect(testsOf(spec).map((t) => t.title)).toEqual(['the lanes keep their width', 'no task of a drop takes over 30ms', "it's drawn once"])
    expect(byTestFaults('board.spec.ts', spec, ['no task of a drop takes over 30ms', "it's drawn once"])).toEqual([])
    expect(byTestFaults('board.spec.ts', spec, ['no task of a drop takes over 30ms', 'a test renamed since'])).toEqual([
      'board.spec.ts: no test titled "a test renamed since" (renamed or removed: follow it here)',
      'board.spec.ts: "it\'s drawn once" holds a budget in its own source (__walnutRenderCounts) and is not listed in BUDGET_TESTS_IN',
    ])
  })

  it('in a spec judged by test: a budget written with only what the spec imports from a budget helper, with none of the words in the test', () => {
    const spec = [
      "import { test, expect, type Page } from '@playwright/test'",
      "import { call, seedTeam } from './board-fixture'",
      "import { machineQuiet, traceTaskTimes as taskTimes, type TaskTime } from './cpu-reference'",
      'import {',
      '  PUSH_TASK_MS, TRACE_FROM_MS, longTasks,',
      '} from "./board-kanban-perf.js"',
      "import type { Budget } from './forced-layout-count'",
      '',
      "test('the lanes keep their width', async ({ page }) => { await call(page, seedTeam) })",
      "test('no task of a push takes over 32ms', async ({ page }) => {",
      '  const tasks = await taskTimes(page, TRACE_FROM_MS)',
      '  noneOver(tasks, PUSH_TASK_MS)',
      '})',
      "test('a drag leaves no long task behind', async ({ page }) => { expect(await longTasks(page)).toEqual([]) })",
    ].join('\n')
    expect(helperNames(spec), 'the values the helpers gave it: no type, and a name as the spec calls it').toEqual(['machineQuiet', 'taskTimes', 'PUSH_TASK_MS', 'TRACE_FROM_MS', 'longTasks'])
    expect(byTestFaults('board.spec.ts', spec, [])).toEqual([
      'board.spec.ts: "no task of a push takes over 32ms" holds a budget in its own source (taskTimes, PUSH_TASK_MS, TRACE_FROM_MS) and is not listed in BUDGET_TESTS_IN',
      'board.spec.ts: "a drag leaves no long task behind" holds a budget in its own source (longTasks) and is not listed in BUDGET_TESTS_IN',
    ])
    expect(byTestFaults('board.spec.ts', spec, ['no task of a push takes over 32ms', 'a drag leaves no long task behind'])).toEqual([])
    // The same words find the spec and the test: a spec found by a word has a test that holds it.
    expect(SPEED_SOURCE.test("test('a', async () => { new PerformanceObserver(() => {}) })")).toBe(true)
    expect(budgetIn("test('a', async () => { new PerformanceObserver(() => {}).observe({ type: 'longtask' }) })", [])).toEqual(['PerformanceObserver', "'longtask'"])
  })
})

/**
 * A browser spec that holds the app to a speed or work budget is never a known failure.
 *
 * The browser suite is judged against a list of known failures (tests/setup/known-failures-browser.json,
 * scripts/browser-baseline.mjs): a failure on the list does not turn main red. The millisecond
 * budgets run only there, after a land (no browser spec runs before one), so that list is the one
 * place a slowdown could be written off: recorded once, a budget that went red stays red in silence
 * and the app keeps the slowdown. A red budget is fixed or its land is reverted; it is not recorded.
 *
 * Which specs: named here, one by one (SPEED_BUDGET_SPECS). So that the list follows the suite, a
 * spec whose name says budget, latency, redraw, draws, cost, perf or speed, or whose source counts
 * draws, forced layouts or reads the app's own budgets, must be on that list or on NOT_SPEED with
 * why it is not one: a new such spec fails here until it is sorted.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '../..')
const SPECS_DIR = 'tests/e2e/browser'
const KNOWN_FAILURES = 'tests/setup/known-failures-browser.json'

/** What a click, a key, a push, a page switch or a page at rest may cost: time, draws, layouts, style passes, requests. */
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
  'org-home-redraw-budget.spec.ts', // a status write on Org and Home draws only what changed
  'org-send-redraw-budget.spec.ts', // a send from an Org node's chat draws each big part a few times
  'org-threads-read-storm.spec.ts', // a busy team does not flood the page with reads
  'page-switch-budget.spec.ts', // every rail page shows within the page switch budget
  'phone-boot-latency.spec.ts', // phone startup through a slow tunnel
  'send-long-chat-budget.spec.ts', // a send in a long chat restyles a fraction of it
  'session-thread-perf.spec.ts', // no long task on a thread push or pop
  'threads-open-heavy.spec.ts', // a task's Threads view opens within the paint budget
  'typing-holds-list.spec.ts', // a key runs neither Home's body nor the task list's
  'working-dots-idle.spec.ts', // a working dot costs the main thread nothing at rest
] as const

/** Named or written like a speed budget, and not one. */
const NOT_SPEED: Record<string, string> = {
  'ledger-cost-probe.spec.ts': 'cost is money: a session ledger probe',
  'session-cost-picker.spec.ts': 'cost is money: the model picker shows a session cost',
  'session-speed-readout.spec.ts': 'speed is a model output rate shown in the picker, not the app',
  'session-usage-budget.spec.ts': 'budget is a session token allowance and its pauses',
  'threads-view-search.spec.ts': 'a search spec: it counts one draw among many checks of what the search shows',
  'trigger-fire-budget.spec.ts': 'budget is how often a trigger may fire a day',
  'usage-costs.spec.ts': 'costs are money: the Usage and Costs settings page',
}

const SPEED_NAME = /(?:^|-)(?:budgets?|latency|redraw|draws|costs?|perf|speed)(?=[-.])/
/** Counting draws, forced layouts, or reading the app's own budgets. */
const SPEED_SOURCE = /__walnutRenderCounts|\bCLIENT_BUDGETS\b|from '\.\/(?:forced-layout-count|home-to-org-commit-reads|home-task-push-reads|click-draws-page)'/

/** The spec file of a known failure's key (`<spec file> :: <describe > title>`, scripts/playwright-summary.mjs). */
const specOf = (key: string): string => key.split(' :: ')[0]!

/** The known failures that name a speed budget spec. */
function recordedBudgets(keys: readonly string[], budgets: ReadonlySet<string> = new Set(SPEED_BUDGET_SPECS)): string[] {
  return keys.filter((key) => budgets.has(specOf(key)) || budgets.has(path.posix.basename(specOf(key))))
}

/** The specs that look like a speed budget and are on neither list. */
function unsorted(specs: ReadonlyArray<{ file: string; text: string }>): string[] {
  const sorted = new Set<string>([...SPEED_BUDGET_SPECS, ...Object.keys(NOT_SPEED)])
  return specs.filter(({ file, text }) => (SPEED_NAME.test(file) || SPEED_SOURCE.test(text)) && !sorted.has(file)).map(({ file }) => file)
}

const specs = fs.readdirSync(path.join(REPO, SPECS_DIR)).filter((f) => f.endsWith('.spec.ts')).sort()
  .map((file) => ({ file, text: fs.readFileSync(path.join(REPO, SPECS_DIR, file), 'utf8') }))
const known = JSON.parse(fs.readFileSync(path.join(REPO, KNOWN_FAILURES), 'utf8')) as { failures: string[]; reasons?: Record<string, string> }

describe('the speed budget specs of the browser suite', () => {
  it('are never on the list of known failures', () => {
    const keys = [...new Set([...known.failures, ...Object.keys(known.reasons ?? {})])]
    expect(keys.length, 'the list was read').toBeGreaterThan(0)
    expect(recordedBudgets(keys), `a speed budget that fails is fixed or its land is reverted, never recorded in ${KNOWN_FAILURES}`).toEqual([])
  })

  it('are all listed: a spec named or written like one is sorted here', () => {
    expect(unsorted(specs), 'add it to SPEED_BUDGET_SPECS, or to NOT_SPEED with why it is no speed budget').toEqual([])
  })

  it('exist, each on one list only', () => {
    const files = new Set(specs.map((s) => s.file))
    const listed = [...SPEED_BUDGET_SPECS, ...Object.keys(NOT_SPEED)]
    expect(listed.filter((f) => !files.has(f)), `not in ${SPECS_DIR} (renamed or removed: follow it here)`).toEqual([])
    expect(listed.filter((f, i) => listed.indexOf(f) !== i), 'listed twice').toEqual([])
    for (const why of Object.values(NOT_SPEED)) expect(why.length).toBeGreaterThan(20)
  })
})

describe('the guard catches', () => {
  it('a budget spec recorded as a known failure, by its file whatever its test', () => {
    expect(recordedBudgets([
      'page-switch-budget.spec.ts :: every rail page shows within the budget',
      'click-latency-heavy.spec.ts :: full screen › enters at once',
      'session-usage-budget.spec.ts :: session budget keeps dirty edits, conflicts, pauses and recovery honest',
      'board-kanban-layout.spec.ts :: a layout',
    ])).toEqual([
      'page-switch-budget.spec.ts :: every rail page shows within the budget',
      'click-latency-heavy.spec.ts :: full screen › enters at once',
    ])
  })

  it('a new spec named like a budget, or one that counts draws, until it is sorted', () => {
    const quiet = { file: 'board-cards.spec.ts', text: "import { test } from '@playwright/test'" }
    expect(unsorted([
      quiet,
      { file: 'inbox-open-budget.spec.ts', text: '' },
      { file: 'rail-click-latency.webkit.spec.ts', text: '' },
      { file: 'notes-open.spec.ts', text: 'window.__walnutRenderCounts = {}' },
      { file: 'mail-switch.spec.ts', text: "import { countForcedLayouts } from './forced-layout-count'" },
      { file: 'page-switch-budget.spec.ts', text: 'CLIENT_BUDGETS.pageSwitch' },
      { file: 'usage-costs.spec.ts', text: '' },
    ])).toEqual(['inbox-open-budget.spec.ts', 'rail-click-latency.webkit.spec.ts', 'notes-open.spec.ts', 'mail-switch.spec.ts'])
  })
})

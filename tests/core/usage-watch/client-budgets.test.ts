/**
 * The page's speed budgets (src/core/usage-watch/client-budgets.ts): how a window aggregates its
 * samples (n, p50/p95/max, over the budget, the histogram), what the server takes from a page's
 * report (known budgets, sane numbers), the log line's fields, and the report counted into the
 * real-use hours as kind `budget`, read back with its percentiles and its over-budget count.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BudgetWindow, CLIENT_BUDGETS, MAX_REPORT_N, MAX_SAMPLES, budgetLogFields, readBudgetReport, scrollLogFields, type ScrollSample } from '../../../src/core/usage-watch/client-budgets.js'
import { setUsageWatchFile, closeUsageWatchStore } from '../../../src/core/usage-watch/store.js'
import { usageReport } from '../../../src/core/usage-watch/report.js'
import { _resetUsageRecorderForTesting, flushUsage, recordClientBudgets } from '../../../src/core/usage-watch/record.js'
import { runUsageWatchAction } from '../../../src/core/usage-watch/actions.js'

describe('BudgetWindow', () => {
  it('counts n, p50, p95, max and the samples over each budget', () => {
    const w = new BudgetWindow(1_000)
    for (const ms of [10, 12, 15, 20, 30, 40, 45, 48, 60, 400]) w.add('key', ms)
    w.add('send', 120)
    w.add('send', 260)
    const r = w.take(61_000)!
    expect(r.windowMs).toBe(60_000)
    expect(r.stats.key).toMatchObject({ n: 10, p50: 40, p95: 400, max: 400, over: 2, sum: 680 })
    expect(r.stats.send).toMatchObject({ n: 2, max: 260, over: 1 })
    expect(r.stats.newTask).toBeUndefined()
    // The histogram holds every sample: the server merges it into its hours.
    expect(Object.values(r.stats.key!.hist).reduce((a, b) => a + b, 0)).toBe(10)
  })

  it('a take starts a fresh window; an empty one reports nothing', () => {
    const w = new BudgetWindow(0)
    expect(w.take(10)).toBeNull()
    w.add('chatOpen', 900)
    expect(w.take(20)?.stats.chatOpen?.n).toBe(1)
    expect(w.take(30)).toBeNull()
  })

  it('drops what is no sample (negative, not a number, past two minutes, an unknown budget)', () => {
    const w = new BudgetWindow(0)
    w.add('key', -1)
    w.add('key', Number.NaN)
    w.add('key', 121_000)
    w.add('nope' as 'key', 5)
    expect(w.take(1)).toBeNull()
  })

  it('past the kept samples n, max and over stay exact', () => {
    const w = new BudgetWindow(0)
    for (let i = 0; i < MAX_SAMPLES + 500; i++) w.add('key', 10)
    w.add('key', 900)
    const s = w.take(1)!.stats.key!
    expect(s.n).toBe(MAX_SAMPLES + 501)
    expect(s.max).toBe(900)
    expect(s.over).toBe(1)
  })
})

describe('readBudgetReport', () => {
  const good = () => {
    const w = new BudgetWindow(0)
    for (const ms of [8, 9, 30, 70]) w.add('key', ms)
    w.add('newTask', 90)
    return w.take(60_000)!
  }

  it('takes a page\'s report as it sent it', () => {
    const r = good()
    expect(readBudgetReport(JSON.parse(JSON.stringify(r)))).toEqual(r)
  })

  it('keeps known budgets with sane numbers only', () => {
    const r = JSON.parse(JSON.stringify(good()))
    r.stats.other = { n: 1, p50: 1, p95: 1, max: 1, over: 0, sum: 1, hist: {} }
    r.stats.newTask.over = 5 // more over than samples
    const read = readBudgetReport(r)!
    expect(Object.keys(read.stats)).toEqual(['key'])
    expect(readBudgetReport({ windowMs: 1, stats: { key: { n: 0, p50: 1, p95: 1, max: 1, over: 0 } } })).toBeNull()
    // More samples than a minute of use makes is no page's report.
    expect(readBudgetReport({ windowMs: 1, stats: { key: { n: MAX_REPORT_N + 1, p50: 1, p95: 1, max: 1, over: 0, sum: 1 } } })).toBeNull()
    expect(readBudgetReport('x')).toBeNull()
    expect(readBudgetReport({ windowMs: 1 })).toBeNull()
  })

  it('a histogram that does not add up to n counts every sample at the max', () => {
    const r = JSON.parse(JSON.stringify(good()))
    r.stats.key.hist = { 3: 1 }
    const hist = readBudgetReport(r)!.stats.key!.hist
    expect(Object.values(hist)).toEqual([4])
  })

  it('the log fields put each budget beside its numbers, in the table order', () => {
    expect(budgetLogFields(good())).toEqual({
      key: { budget: CLIENT_BUDGETS.key, n: 4, p50: 30, p95: 70, max: 70, over: 1 },
      newTask: { budget: CLIENT_BUDGETS.newTask, n: 1, p50: 90, p95: 90, max: 90, over: 0 },
    })
  })

  it('takes and logs the chat-current budgets beside chatOpen, each at 1 s', () => {
    // The page's names (web/src/utils/session-open-latency.ts): a report the server would drop
    // as unknown budgets would read as "never slow".
    const w = new BudgetWindow(0)
    w.add('chatOpen', 300)
    for (const ms of [600, 1_900]) w.add('chatCurrent', ms)
    w.add('chatCurrentMount', 1_200)
    for (const ms of [150, 2_500]) w.add('chatLeft', ms)
    const sent = w.take(60_000)!
    const read = readBudgetReport(JSON.parse(JSON.stringify(sent)))!
    expect(read).toEqual(sent)
    expect(budgetLogFields(read)).toEqual({
      chatOpen: { budget: 1_000, n: 1, p50: 300, p95: 300, max: 300, over: 0 },
      chatCurrent: { budget: 1_000, n: 2, p50: 1_900, p95: 1_900, max: 1_900, over: 1 },
      chatCurrentMount: { budget: 1_000, n: 1, p50: 1_200, p95: 1_200, max: 1_200, over: 1 },
      chatLeft: { budget: 1_000, n: 2, p50: 2_500, p95: 2_500, max: 2_500, over: 1 },
    })
  })
})

describe('scrolls', () => {
  const scroll = (box: ScrollSample['box'], longest: number, longFrames: number, frames: number, ms: number): ScrollSample => ({ box, longest, longFrames, frames, ms })
  const window = () => {
    const w = new BudgetWindow(0)
    w.addScroll(scroll('threads', 16.4, 0, 40, 640.2))
    w.addScroll(scroll('threads', 180.6, 3, 60, 1_400))
    w.addScroll(scroll('chat', 50, 0, 10, 160))
    return w.take(60_000)!
  }
  const wire = (r: unknown) => JSON.parse(JSON.stringify(r))

  it('a scroll is a sample of its longest frame, and its counts add up in its box', () => {
    const r = window()
    expect(r.stats.scroll).toMatchObject({ n: 3, p50: 50, max: 181, over: 1 })
    expect(r.scrolls).toEqual({
      threads: { n: 2, over: 1, max: 181, longFrames: 3, frames: 100, ms: 2_040 },
      chat: { n: 1, over: 0, max: 50, longFrames: 0, frames: 10, ms: 160 },
    })
  })

  it('the server takes them as sent and logs them beside the budget', () => {
    const read = readBudgetReport(wire(window()))!
    expect(read).toEqual(window())
    expect(budgetLogFields(read)).toEqual({ scroll: { budget: 50, n: 3, p50: 50, p95: 181, max: 181, over: 1 } })
    expect(Object.keys(scrollLogFields(read)!)).toEqual(['threads', 'chat'])
  })

  it('takes the fixed boxes and their numbers alone, and no more scrolls than the window had', () => {
    const r = wire(window())
    r.scrolls.somewhere = { ...r.scrolls.chat }
    r.scrolls.threads.title = 'words'
    r.scrolls.chat.longFrames = 11 // more long frames than frames
    r.scrolls.notes = { n: 9, over: 0, max: 1, longFrames: 0, frames: 1, ms: 1 }
    expect(readBudgetReport(r)!.scrolls).toEqual({ threads: { n: 2, over: 1, max: 181, longFrames: 3, frames: 100, ms: 2_040 } })
    expect(readBudgetReport({ ...r, stats: { key: { n: 1, p50: 9, p95: 9, max: 9, over: 0, sum: 9, hist: {} } } })).not.toHaveProperty('scrolls')
  })

  it('a window without a scroll says nothing of them; a take starts afresh', () => {
    const w = new BudgetWindow(0)
    w.addScroll(scroll('notes', 20, 0, 5, 80))
    w.take(1)
    w.add('key', 10)
    expect(w.take(2)).not.toHaveProperty('scrolls')
    w.addScroll(scroll('notes', Number.NaN, 0, 5, 80))
    w.addScroll(scroll('nowhere' as 'notes', 20, 0, 5, 80))
    expect(w.take(3)).toBeNull()
  })
})

describe('the real-use hours', () => {
  const T0 = Date.parse('2026-11-29T10:00:00Z')
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-budgets-'))
    setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
    _resetUsageRecorderForTesting(true)
  })
  afterEach(() => {
    closeUsageWatchStore()
    setUsageWatchFile(null)
    _resetUsageRecorderForTesting(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('two pages\' windows add up in one row per budget, read with p95 and over budget', () => {
    for (const samples of [[10, 20, 30, 40], [12, 22, 600]]) {
      const w = new BudgetWindow(T0)
      for (const ms of samples) w.add('key', ms)
      w.add('send', 150)
      recordClientBudgets(readBudgetReport(JSON.parse(JSON.stringify(w.take(T0 + 60_000))))!, T0 + 60_000)
    }
    flushUsage(T0 + 61_000)
    const rows = usageReport('24h', { now: T0 + 120_000 }).rows.filter((r) => r.kind === 'budget')
    const key = rows.find((r) => r.name === 'key')!
    expect(key).toMatchObject({ calls: 7, slow: 1, msMax: 600 })
    // From the merged histogram: the upper edge of the sample's bucket (22 ms reads 27), never past the max.
    expect(key.msP95).toBe(600)
    expect(key.msP50).toBe(27)
    expect(key.series.reduce((a, p) => a + p.bad, 0)).toBe(1)
    expect(rows.find((r) => r.name === 'send')).toMatchObject({ calls: 2, slow: 0 })
  })

  it('scrolls are counted into the hours like every budget', () => {
    const w = new BudgetWindow(T0)
    for (const longest of [20, 130]) w.addScroll({ box: 'chat', longest, longFrames: longest > 50 ? 1 : 0, frames: 30, ms: 500 })
    recordClientBudgets(readBudgetReport(JSON.parse(JSON.stringify(w.take(T0 + 1_000))))!, T0 + 1_000)
    flushUsage(T0 + 61_000)
    const row = usageReport('24h', { now: T0 + 120_000 }).rows.find((r) => r.kind === 'budget' && r.name === 'scroll')
    expect(row).toMatchObject({ calls: 2, slow: 1, msMax: 130 })
  })

  it('the usage_watch report names each budget with its budget and times', async () => {
    const w = new BudgetWindow(T0)
    w.add('chatOpen', 1_400)
    recordClientBudgets(w.take(T0 + 1_000)!, T0 + 1_000)
    flushUsage(T0 + 61_000)
    const ctx = { callerTask: null, taskInfo: async () => null, now: T0 + 120_000 }
    const out = await runUsageWatchAction({ action: 'report', range: '24h' }, ctx) as { rows?: Array<Record<string, unknown>>; budgets?: Array<Record<string, unknown>> }
    // Listed apart, never among the 15 rows with the most problems.
    expect(out.budgets).toEqual([expect.objectContaining({ kind: 'budget', name: 'chatOpen', calls: 1, budget_ms: 1000, over: 1 })])
    expect(out.rows?.some((r) => r.kind === 'budget')).toBe(false)
  })

  it('every budget is listed however many routes have problems', async () => {
    const { recordHttp } = await import('../../../src/core/usage-watch/record.js')
    for (let i = 0; i < 20; i++) recordHttp({ method: 'GET', template: `/api/r${i}`, status: 500, ms: 10, waits: false, now: T0 + 1_000 })
    const w = new BudgetWindow(T0)
    for (const name of ['send', 'key', 'newTask', 'chatOpen'] as const) w.add(name, 5_000)
    recordClientBudgets(w.take(T0 + 1_000)!, T0 + 1_000)
    flushUsage(T0 + 61_000)
    const ctx = { callerTask: null, taskInfo: async () => null, now: T0 + 120_000 }
    const out = await runUsageWatchAction({ action: 'report', range: '24h' }, ctx) as { rows?: unknown[]; budgets?: Array<{ name: string }> }
    expect(out.rows).toHaveLength(15)
    expect(out.budgets?.map((b) => b.name)).toEqual(['key', 'newTask', 'chatOpen', 'send'])
  })
})

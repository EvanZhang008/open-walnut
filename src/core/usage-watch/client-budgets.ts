/**
 * The speed budgets of the app a person uses (the Mac app wraps the web UI), set 2026-11-29
 * (pageSwitch added 2026-12-09, after "from home to org it takes like 5s", at 1 s; 300 ms since
 * 2026-12-10, after "I want instant ... 0.3 second below"):
 *
 *   key       a key press shows                         under 50 ms
 *   newTask   Cmd+N opens the new-task composer         under 150 ms
 *   chatOpen  a chat opens with its history painted      under 1 s
 *   send      a send is acknowledged on screen          under 200 ms
 *   pageSwitch a move to another page (Home, Org, Notes, ...) shows it under 300 ms
 *   click     any click shows its first frame             under 100 ms (added 2026-12-10)
 *   clickSettled any click's work is done (no long frame)  under 300 ms
 *   chatCurrent  a chat a person opens has its full history read and drawn  under 1 s (2026-12-19)
 *   chatCurrentMount  the same for a chat the page mounts or restores itself  under 1 s
 *   chatLeft  a chat a person opened and left before it was current: how long he had waited
 *
 * chatOpen ends at the first message body on screen, often a cached or first-screen row with the
 * rest still to come, and an open left before that had no sample (2026-12-19: every chatOpen sample
 * of two days under 1 s, while a third of the card clicks took over 1 s to be current). chatCurrent
 * ends where he stops waiting (web/src/utils/session-open-latency.ts); an open he left after
 * waiting over its budget is also its sample, the wait so far. Unlike every other budget here, which
 * drops a measure that a hidden page crosses, chatCurrent and chatLeft count another browser tab as
 * leaving: the open ends then, timed to that moment, and coming back starts a new wait
 * (chatCurrentMount).
 *
 * One table both sides read. The page measures each at its real start and end and aggregates a
 * window of them (web/src/utils/client-budgets.ts); the server reads its report
 * (web/routes/browser-logs.ts), logs one `client budgets` line per report and counts it into the
 * real-use hours as kind `budget` (record.ts recordClientBudgets), which the usage_watch report
 * lists (the Real Use page leaves them out for now: usage-watch-v1.ts). Pure: the page imports it.
 */
import { bucketOf } from './agg.js'

export const CLIENT_BUDGETS = { key: 50, newTask: 150, chatOpen: 1000, chatCurrent: 1000, chatCurrentMount: 1000, chatLeft: 1000, send: 200, pageSwitch: 300, click: 100, clickSettled: 300 } as const
export type BudgetName = keyof typeof CLIENT_BUDGETS
export const BUDGET_NAMES = Object.keys(CLIENT_BUDGETS) as BudgetName[]

export const isBudgetName = (v: unknown): v is BudgetName => typeof v === 'string' && Object.hasOwn(CLIENT_BUDGETS, v)

/** One budget over one window: exact count, max, sum and over-budget count; percentiles from the kept samples. */
export interface BudgetStats {
  n: number
  p50: number
  p95: number
  max: number
  /** Samples over the budget. */
  over: number
  sum: number
  /** Log-scale ms buckets (agg.ts bucketOf): the server merges them into its hourly rows. */
  hist: Record<string, number>
}

export type BudgetStatsByName = Partial<Record<BudgetName, BudgetStats>>

/** What the page sends, at most once a minute and on pagehide. */
export interface BudgetReport {
  /** The window's length, ms. */
  windowMs: number
  stats: BudgetStatsByName
}

/** Kept per budget per window for the percentiles; n, max, over and the histogram stay exact past it. */
export const MAX_SAMPLES = 2_000
/** A sample longer than this is no interaction anyone waited through (a page asleep): dropped. */
export const MAX_SAMPLE_MS = 120_000
/**
 * The most samples of one budget one report may carry: a minute of very fast typing (about 15
 * keys a second) with room to spare. A report past it is no page's minute: the server takes none
 * of that budget.
 */
export const MAX_REPORT_N = 5_000

const pick = (sorted: number[], p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]! : 0

/** One window of samples of every budget. */
export class BudgetWindow {
  private samples = new Map<BudgetName, { kept: number[]; n: number; max: number; over: number; sum: number; hist: Record<string, number> }>()
  private started: number

  constructor(now: number) {
    this.started = now
  }

  /** Adds one sample; returns how many of its budget the window holds now (0 for no sample). */
  add(name: BudgetName, ms: number): number {
    if (!isBudgetName(name) || !Number.isFinite(ms) || ms < 0 || ms > MAX_SAMPLE_MS) return 0
    let s = this.samples.get(name)
    if (!s) { s = { kept: [], n: 0, max: 0, over: 0, sum: 0, hist: {} }; this.samples.set(name, s) }
    s.n++
    s.sum += ms
    if (ms > s.max) s.max = ms
    if (ms > CLIENT_BUDGETS[name]) s.over++
    const b = String(bucketOf(Math.round(ms)))
    s.hist[b] = (s.hist[b] ?? 0) + 1
    if (s.kept.length < MAX_SAMPLES) s.kept.push(ms)
    return s.n
  }

  get empty(): boolean {
    return this.samples.size === 0
  }

  /** The window so far as a report; null when nothing was measured. */
  report(now: number): BudgetReport | null {
    if (this.empty) return null
    const stats: BudgetStatsByName = {}
    for (const [name, s] of this.samples) {
      const sorted = [...s.kept].sort((a, b) => a - b)
      stats[name] = {
        n: s.n, p50: Math.round(pick(sorted, 0.5)), p95: Math.round(pick(sorted, 0.95)),
        max: Math.round(s.max), over: s.over, sum: Math.round(s.sum), hist: { ...s.hist },
      }
    }
    return { windowMs: Math.max(0, Math.round(now - this.started)), stats }
  }

  /** The window's report, and a fresh window from `now`. */
  take(now: number): BudgetReport | null {
    const report = this.report(now)
    this.samples = new Map()
    this.started = now
    return report
  }
}

const count = (v: unknown, max: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null
const ms = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_SAMPLE_MS ? Math.round(v) : null

/** A page's report as the server takes it: known budgets with sane numbers only, else null. */
export function readBudgetReport(raw: unknown): BudgetReport | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const windowMs = count(r.windowMs, 24 * 3_600_000) ?? 0
  if (!r.stats || typeof r.stats !== 'object') return null
  const stats: BudgetStatsByName = {}
  for (const [name, v] of Object.entries(r.stats as Record<string, unknown>)) {
    if (!isBudgetName(name) || !v || typeof v !== 'object') continue
    const s = v as Record<string, unknown>
    const n = count(s.n, MAX_REPORT_N)
    const over = count(s.over, MAX_REPORT_N)
    const [p50, p95, max] = [ms(s.p50), ms(s.p95), ms(s.max)]
    if (!n || over === null || over > n || p50 === null || p95 === null || max === null) continue
    const hist: Record<string, number> = {}
    let inHist = 0
    if (s.hist && typeof s.hist === 'object') {
      for (const [k, c] of Object.entries(s.hist as Record<string, unknown>).slice(0, 64)) {
        const kn = Number(k)
        const cn = count(c, n)
        if (Number.isInteger(kn) && kn >= 0 && kn <= 100 && cn) { hist[String(kn)] = cn; inHist += cn }
      }
    }
    // A histogram that does not add up to n is not this window's: the max stands in for it.
    const sum = typeof s.sum === 'number' && Number.isFinite(s.sum) && s.sum >= 0 ? Math.min(Math.round(s.sum), n * MAX_SAMPLE_MS) : p50 * n
    stats[name] = { n, p50, p95, max, over, sum, hist: inHist === n ? hist : { [String(bucketOf(max))]: n } }
  }
  return Object.keys(stats).length ? { windowMs, stats } : null
}

/** The log line's fields: each budget's numbers beside its budget, in the table's order. */
export function budgetLogFields(report: BudgetReport): Record<string, { budget: number; n: number; p50: number; p95: number; max: number; over: number }> {
  const out: Record<string, { budget: number; n: number; p50: number; p95: number; max: number; over: number }> = {}
  for (const name of BUDGET_NAMES) {
    const s = report.stats[name]
    if (s) out[name] = { budget: CLIENT_BUDGETS[name], n: s.n, p50: s.p50, p95: s.p95, max: s.max, over: s.over }
  }
  return out
}

/**
 * The speed budgets of the app a person uses (the Mac app wraps the web UI), set 2026-11-29
 * (pageSwitch added 2026-12-09 at 1 s, after a move from Home to Org took about 5 s; 300 ms
 * since 2026-12-10, so that a page switch feels immediate):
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
 *   scroll    the longest frame of one scroll by the reader's wheel  under 50 ms (added 2026-12-30)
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

export const CLIENT_BUDGETS = { key: 50, newTask: 150, chatOpen: 1000, chatCurrent: 1000, chatCurrentMount: 1000, chatLeft: 1000, send: 200, pageSwitch: 300, click: 100, clickSettled: 300, scroll: 50 } as const
export type BudgetName = keyof typeof CLIENT_BUDGETS
export const BUDGET_NAMES = Object.keys(CLIENT_BUDGETS) as BudgetName[]

export const isBudgetName = (v: unknown): v is BudgetName => typeof v === 'string' && Object.hasOwn(CLIENT_BUDGETS, v)

/**
 * Where a click's time to its first frame went (web/src/utils/click-latency.ts), summed per window
 * beside the budgets: no budget of their own, only their numbers (2026-12-20: the Mac app's chat
 * opens spent 193 to 345 ms in the click's own task, and nothing in real use said whether that was
 * script, React's commit or a layout the script forced). The first three add up to `click`:
 *   clickInput       the click's time stamp to the end of its dispatch (every handler, React's
 *                    synchronous render and commit with it)
 *   clickToFrame     from there to the measure's frame callback, the first frame after the click
 *                    (other tasks: timers, a transition's render, socket messages)
 *   clickFrame       from that callback to a task posted from it: the frame's style, layout, paint
 *   clickChatRender  a chat's history drawn in that time: from its body to its last child's
 *                    (wall clock, children included), summed over every chat that drew
 *   clickChatCommit  the same chats' commit: the DOM writes and layout effects inside the chat
 *                    (web/src/utils/chat-draw-clock.ts), summed; never another component's
 * Input, to-frame and frame of one click add up to its paint time. The page records a click's
 * parts with its paint time, so a part has no more samples than `click`; input and to-frame fewer
 * when a click's dispatch end was not seen, the chat parts when no chat drew.
 * Only numbers leave the page: no target, no text.
 */
export const CLICK_PARTS = ['clickInput', 'clickToFrame', 'clickFrame', 'clickChatRender', 'clickChatCommit'] as const
export type ClickPart = (typeof CLICK_PARTS)[number]
export const isClickPart = (v: unknown): v is ClickPart => typeof v === 'string' && (CLICK_PARTS as readonly string[]).includes(v)
/** One part over one window: count, percentiles from the kept samples, max and sum. */
export interface PartStats { n: number; p50: number; p95: number; max: number; sum: number }

/**
 * The boxes a scroll is told apart by (web/src/utils/scroll-latency.ts): a threads list or its card,
 * a chat's history, the notes, the tasks (a list or a Board), and any other. Fixed names only: a report never says which
 * list, chat or note it was.
 */
export const SCROLL_BOXES = ['threads', 'chat', 'notes', 'tasks', 'other'] as const
export type ScrollBox = (typeof SCROLL_BOXES)[number]
export const isScrollBox = (v: unknown): v is ScrollBox => typeof v === 'string' && (SCROLL_BOXES as readonly string[]).includes(v)
/** One scroll: its box's name, and numbers. Nothing of what was scrolled belongs in it. */
export interface ScrollSample {
  box: ScrollBox
  /** The longest time between two of its frames, ms: the `scroll` budget's sample. */
  longest: number
  /** Its frames over the budget, and all of them. */
  longFrames: number
  frames: number
  /** From the wheel that began it to its last scroll event. */
  ms: number
}
/** The scrolls of one box over one window, summed: longFrames of frames says how rough they were. */
export interface ScrollStats { n: number; over: number; max: number; longFrames: number; frames: number; ms: number }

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
  /** Where the clicks' time went (CLICK_PARTS); absent when no click drew. */
  parts?: Partial<Record<ClickPart, PartStats>>
  /** The window's scrolls by box (SCROLL_BOXES); absent when nobody scrolled. */
  scrolls?: Partial<Record<ScrollBox, ScrollStats>>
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
  private parts = new Map<ClickPart, { kept: number[]; n: number; max: number; sum: number }>()
  private scrolls = new Map<ScrollBox, ScrollStats>()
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

  /** Adds one sample of a click's part; returns how many of it the window holds now (0 for no sample). */
  addPart(name: ClickPart, ms: number): number {
    if (!isClickPart(name) || !Number.isFinite(ms) || ms < 0 || ms > MAX_SAMPLE_MS) return 0
    let s = this.parts.get(name)
    if (!s) { s = { kept: [], n: 0, max: 0, sum: 0 }; this.parts.set(name, s) }
    s.n++
    s.sum += ms
    if (ms > s.max) s.max = ms
    if (s.kept.length < MAX_SAMPLES) s.kept.push(ms)
    return s.n
  }

  /** Adds one scroll: its longest frame to the budget, its counts to its box; returns how many scrolls the window holds now. */
  addScroll(s: ScrollSample): number {
    if (!isScrollBox(s.box)) return 0
    const n = this.add('scroll', s.longest)
    if (!n) return 0
    const b = this.scrolls.get(s.box) ?? { n: 0, over: 0, max: 0, longFrames: 0, frames: 0, ms: 0 }
    this.scrolls.set(s.box, {
      n: b.n + 1, over: b.over + (s.longest > CLIENT_BUDGETS.scroll ? 1 : 0), max: Math.max(b.max, s.longest),
      longFrames: b.longFrames + s.longFrames, frames: b.frames + s.frames, ms: b.ms + s.ms,
    })
    return n
  }

  get empty(): boolean {
    return this.samples.size === 0 && this.parts.size === 0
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
    const parts: Partial<Record<ClickPart, PartStats>> = {}
    for (const [name, s] of this.parts) {
      const sorted = [...s.kept].sort((a, b) => a - b)
      parts[name] = { n: s.n, p50: Math.round(pick(sorted, 0.5)), p95: Math.round(pick(sorted, 0.95)), max: Math.round(s.max), sum: Math.round(s.sum) }
    }
    const scrolls: Partial<Record<ScrollBox, ScrollStats>> = {}
    for (const [box, s] of this.scrolls) scrolls[box] = { ...s, max: Math.round(s.max), ms: Math.round(s.ms) }
    return { windowMs: Math.max(0, Math.round(now - this.started)), stats, ...(this.parts.size ? { parts } : {}), ...(this.scrolls.size ? { scrolls } : {}) }
  }

  /** The window's report, and a fresh window from `now`. */
  take(now: number): BudgetReport | null {
    const report = this.report(now)
    this.samples = new Map()
    this.parts = new Map()
    this.scrolls = new Map()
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
  // A click's parts come with its paint time (web/src/utils/client-budgets.ts recordClick): no more
  // of a part than the window's clicks, in order, the five names alone; a part that is not is left out.
  const parts: Partial<Record<ClickPart, PartStats>> = {}
  const clicks = stats.click?.n ?? 0
  const rawParts = r.parts && typeof r.parts === 'object' ? r.parts as Record<string, unknown> : null
  if (rawParts && clicks) {
    for (const name of CLICK_PARTS) {
      const v = Object.hasOwn(rawParts, name) ? rawParts[name] : undefined
      if (!v || typeof v !== 'object') continue
      const s = v as Record<string, unknown>
      const n = count(s.n, clicks)
      const [p50, p95, max] = [ms(s.p50), ms(s.p95), ms(s.max)]
      if (!n || p50 === null || p95 === null || max === null || p50 > p95 || p95 > max) continue
      const sum = typeof s.sum === 'number' && Number.isFinite(s.sum) && s.sum >= 0 ? Math.min(Math.round(s.sum), n * MAX_SAMPLE_MS) : p50 * n
      parts[name] = { n, p50, p95, max, sum }
    }
  }
  const hasParts = Object.keys(parts).length > 0
  const scrolls = readScrolls(r.scrolls, stats.scroll?.n ?? 0)
  return Object.keys(stats).length ? { windowMs, stats, ...(hasParts ? { parts } : {}), ...(scrolls ? { scrolls } : {}) } : null
}

/** The most a window's scrolls may sum to, frames or ms: a day of them. Past it, no page's numbers. */
const MAX_SCROLL_SUM = 24 * 3_600_000

/** A report's scrolls by box: the fixed names and their numbers alone, no more scrolls than the window's `scroll` samples. */
function readScrolls(raw: unknown, samples: number): BudgetReport['scrolls'] | null {
  if (!raw || typeof raw !== 'object' || !samples) return null
  const out: Partial<Record<ScrollBox, ScrollStats>> = {}
  let left = samples
  for (const box of SCROLL_BOXES) {
    const v = Object.hasOwn(raw, box) ? (raw as Record<string, unknown>)[box] : undefined
    if (!v || typeof v !== 'object') continue
    const s = v as Record<string, unknown>
    const n = count(s.n, left)
    if (!n) continue
    const [over, max] = [count(s.over, n), ms(s.max)]
    const frames = count(s.frames, MAX_SCROLL_SUM)
    const longFrames = count(s.longFrames, frames ?? 0)
    const total = count(s.ms, MAX_SCROLL_SUM)
    if (over === null || max === null || frames === null || longFrames === null || total === null) continue
    left -= n
    out[box] = { n, over, max, longFrames, frames, ms: total }
  }
  return Object.keys(out).length ? out : null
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

/** The log line's `clickParts`: each part's numbers, in CLICK_PARTS order; null when none. */
export function partLogFields(report: BudgetReport): Record<string, { n: number; p50: number; p95: number; max: number }> | null {
  if (!report.parts) return null
  const out: Record<string, { n: number; p50: number; p95: number; max: number }> = {}
  for (const name of CLICK_PARTS) {
    const s = report.parts[name]
    if (s) out[name] = { n: s.n, p50: s.p50, p95: s.p95, max: s.max }
  }
  return Object.keys(out).length ? out : null
}

/** The log line's `scrollBoxes`: each box's numbers, in SCROLL_BOXES order; null when nobody scrolled. */
export function scrollLogFields(report: BudgetReport): Partial<Record<ScrollBox, ScrollStats>> | null {
  if (!report.scrolls) return null
  const out: Partial<Record<ScrollBox, ScrollStats>> = {}
  for (const box of SCROLL_BOXES) if (report.scrolls[box]) out[box] = { ...report.scrolls[box]! }
  return Object.keys(out).length ? out : null
}

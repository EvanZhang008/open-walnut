/**
 * How long a witness takes to answer, kept in memory for the leader status: per witness, the last answer, how many
 * answers were timed in all, and the median, 95th percentile and maximum over the last RTT_WINDOW answers. A
 * measurement only (the rehearsals print it; nothing here feeds a decision of the permit client), so it holds a
 * fixed number of numbers per witness and logs nothing.
 */

/** Answers kept per witness: the statistics below are over these. */
export const RTT_WINDOW = 64

export interface RttSummary {
  /** The last answer's round trip, ms. */
  last: number
  /** Answers timed since this process started (not only the window). */
  count: number
  /** Over the window, ms. */
  median: number
  /** Over the window, nearest rank, ms. */
  p95: number
  max: number
}

export class RttWindow {
  private readonly samples: number[] = []
  private total = 0
  private lastMs = 0

  add(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return
    this.samples.push(ms)
    if (this.samples.length > RTT_WINDOW) this.samples.shift()
    this.total++
    this.lastMs = ms
  }

  /** null before the first answer. */
  summary(): RttSummary | null {
    const n = this.samples.length
    if (n === 0) return null
    const s = [...this.samples].sort((a, b) => a - b)
    const median = n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2
    const round = (v: number): number => Math.round(v * 10) / 10
    return { last: round(this.lastMs), count: this.total, median: round(median), p95: round(s[Math.ceil(0.95 * n) - 1]!), max: round(s[n - 1]!) }
  }

  /** Numbers held (never above RTT_WINDOW). */
  size(): number {
    return this.samples.length
  }
}

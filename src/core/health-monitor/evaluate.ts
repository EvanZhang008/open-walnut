/**
 * Alarm evaluation, CloudWatch's way: fold the minute rows of a metric into
 * periods, compare each period with the threshold, and read ALARM when at least
 * M of the latest N periods cross it. Pure: rows in, state out.
 *
 * Periods end at the start of the current minute (that minute is still being
 * written), so a period never reads a partial minute.
 */

import type { AlarmDef, AlarmState, Comparison, MinuteRow, SeriesKind, Statistic } from './types.js'

export const MINUTE_MS = 60_000

/** Minute rows by their start, built once per tick. */
export type RowIndex = Map<number, MinuteRow>

export function indexRows(rows: readonly MinuteRow[]): RowIndex {
  const m: RowIndex = new Map()
  for (const r of rows) m.set(r.t, r)
  return m
}

/** `name{a=1,b=2}` → its parts. */
export function parseSeriesKey(key: string): { name: string; labels: Record<string, string> } {
  const i = key.indexOf('{')
  if (i < 0 || !key.endsWith('}')) return { name: key, labels: {} }
  const labels: Record<string, string> = {}
  for (const part of key.slice(i + 1, -1).split(',')) {
    const eq = part.indexOf('=')
    if (eq > 0) labels[part.slice(0, eq)] = part.slice(eq + 1)
  }
  return { name: key.slice(0, i), labels }
}

/** The canonical key (labels sorted), as metrics.ts writes it. */
export function seriesKeyOf(name: string, labels?: Record<string, string>): string {
  const ks = labels ? Object.keys(labels).sort() : []
  return ks.length ? `${name}{${ks.map((k) => `${k}=${labels![k]}`).join(',')}}` : name
}

/**
 * Does `key` match `pattern` (whose label values may be `*`)? Returns the
 * starred labels' values, or null.
 */
export function matchSeries(pattern: string, key: string): Record<string, string> | null {
  const p = parseSeriesKey(pattern)
  const k = parseSeriesKey(key)
  if (p.name !== k.name) return null
  const pk = Object.keys(p.labels)
  if (pk.length !== Object.keys(k.labels).length) return null
  const star: Record<string, string> = {}
  for (const l of pk) {
    const want = p.labels[l]
    const got = k.labels[l]
    if (got === undefined) return null
    if (want === '*') star[l] = got
    else if (want !== got) return null
  }
  return star
}

/** Put the starred labels' values into a pattern. */
export function fillPattern(pattern: string, values: Record<string, string>): string {
  const p = parseSeriesKey(pattern)
  const labels: Record<string, string> = {}
  for (const [k, v] of Object.entries(p.labels)) labels[k] = v === '*' ? (values[k] ?? '*') : v
  return seriesKeyOf(p.name, labels)
}

export function compare(value: number, cmp: Comparison, threshold: number): boolean {
  switch (cmp) {
    case '>': return value > threshold
    case '>=': return value >= threshold
    case '<': return value < threshold
    case '<=': return value <= threshold
  }
}

function fold(values: number[], stat: Statistic): number {
  switch (stat) {
    case 'sum': return values.reduce((a, b) => a + b, 0)
    case 'max': return Math.max(...values)
    case 'min': return Math.min(...values)
    case 'avg': return values.reduce((a, b) => a + b, 0) / values.length
    case 'last': return values[values.length - 1]
  }
}

/**
 * The value of each of the latest `n` periods, oldest first; null = no data.
 * A counter reads 0 for a minute whose row exists without its key; no row at
 * all (the server was down) is no data for both kinds.
 */
export function periodValues(
  index: RowIndex, key: string, kind: SeriesKind, stat: Statistic,
  periodMin: number, n: number, nowMs: number,
): Array<number | null> {
  const end = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS
  const out: Array<number | null> = []
  for (let i = n - 1; i >= 0; i--) {
    const pEnd = end - i * periodMin * MINUTE_MS
    const vals: number[] = []
    for (let t = pEnd - periodMin * MINUTE_MS; t < pEnd; t += MINUTE_MS) {
      const row = index.get(t)
      if (!row) continue
      const v = row.v[key]
      if (typeof v === 'number') vals.push(v)
      else if (kind === 'counter') vals.push(0)
    }
    out.push(vals.length ? fold(vals, stat) : null)
  }
  return out
}

/** Milliseconds of `[from, to)` the machine slept (lib/sleep-ledger.ts sleptBetween). */
export type AsleepMs = (from: number, to: number) => number

/**
 * Stats that read a state by sampling it once a minute. A row written in a dark wake carries the
 * state as it stood for that minute (hosts not yet reconnected, an error card still open), and one
 * such minute would speak for the whole period. `max` and `sum` read events (a delivery's wait, a
 * count), which a sleeping machine does not make up: those periods read as before.
 */
const SAMPLED_STATS: ReadonlySet<Statistic> = new Set(['last', 'min', 'avg'])

/**
 * Which of the latest `n` periods the machine slept through for more than half (oldest first):
 * nobody saw them, so they neither cross nor clear. 2026-11-28, `health.errors{category=sessions}`:
 * the Mac slept with a dark wake every 7 to 15 minutes, and the minute rows of two dark wakes
 * (06:03 and 06:10 UTC, its hosts still reconnecting) read as "2 of 2 periods of 5 min".
 */
export function unseenPeriods(def: Pick<AlarmDef, 'kind' | 'stat' | 'periodMin'>, n: number, nowMs: number, asleepMs?: AsleepMs): boolean[] {
  const out: boolean[] = []
  const sampled = def.kind === 'gauge' && SAMPLED_STATS.has(def.stat) && def.periodMin > 1
  const end = Math.floor(nowMs / MINUTE_MS) * MINUTE_MS
  const len = def.periodMin * MINUTE_MS
  for (let i = n - 1; i >= 0; i--) {
    const pEnd = end - i * len
    out.push(sampled && asleepMs !== undefined && asleepMs(pEnd - len, pEnd) * 2 > len)
  }
  return out
}

export interface Evaluation {
  state: AlarmState
  /** The latest period with data. */
  value: number | null
  breaching: number
  periods: Array<number | null>
  /** Too few periods with data to tell either way: the alarm keeps the state it has. */
  undetermined?: true
}

/**
 * Evaluate one alarm instance on one series key. With `asleepMs`, a sampled gauge's period the
 * machine mostly slept through (unseenPeriods) is left out, and while such periods could still
 * decide the verdict the alarm is undetermined: it keeps the state it has, ALARM or OK, until
 * the machine has been awake long enough to see.
 */
export function evaluateAlarm(
  def: AlarmDef, index: RowIndex, key: string, nowMs: number, alsoKey?: string, asleepMs?: AsleepMs, notToldMs?: AsleepMs,
): Evaluation {
  const raw = periodValues(index, key, def.kind, def.stat, def.periodMin, def.evaluationPeriods, nowMs)
  // `notToldMs`: time no row could carry a gauge its owner tells (a restart: the server down, then
  // its owner's first pass). Only a period with no value is left out for it: a value is what it is.
  const slept = unseenPeriods(def, def.evaluationPeriods, nowMs, asleepMs)
  const notTold = notToldMs ? unseenPeriods(def, def.evaluationPeriods, nowMs, notToldMs) : slept.map(() => false)
  const unseen = slept.map((s, i) => s || (raw[i] === null && notTold[i]))
  const periods = raw.map((v, i) => (unseen[i] ? null : v))
  const alsoPeriods = def.also
    ? periodValues(index, alsoKey ?? def.also.metric, 'gauge', def.also.stat, def.periodMin, def.evaluationPeriods, nowMs)
    : null
  let breaching = 0
  let withData = 0
  const unseenCount = unseen.filter(Boolean).length
  periods.forEach((v, i) => {
    if (unseen[i]) return
    if (v === null) {
      if (def.missing === 'breaching') breaching++
      return
    }
    withData++
    let hit = compare(v, def.comparison, def.threshold)
    if (hit && def.also && alsoPeriods) {
      const a = alsoPeriods[i]
      hit = a !== null && compare(a, def.also.comparison, def.also.threshold)
    }
    if (hit) breaching++
  })
  const value = [...periods].reverse().find((v) => v !== null) ?? null
  if (breaching >= def.datapointsToAlarm) return { state: 'ALARM', value, breaching, periods }
  // The periods nobody saw could still make it ring: neither ALARM nor OK yet.
  if (unseenCount > 0 && breaching + unseenCount >= def.datapointsToAlarm) {
    return { state: 'INSUFFICIENT_DATA', value, breaching, periods, undetermined: true }
  }
  if (def.missing === 'missing') {
    if (withData === 0) return { state: 'INSUFFICIENT_DATA', value, breaching, periods }
    // The missing periods could still be crossing: OK only once enough periods with data are not,
    // so one failed check (a missed sample) never reads as a recovery.
    if (withData - breaching < def.evaluationPeriods - def.datapointsToAlarm + 1) {
      return { state: 'INSUFFICIENT_DATA', value, breaching, periods, undetermined: true }
    }
  }
  return { state: 'OK', value, breaching, periods }
}

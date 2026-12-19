/**
 * Failures a verdict already told a task about, so another watch's verdict does not count them again.
 *
 * 2026-12-18: one page error (01:04:40Z, "Unable to preload CSS" at a page's start) failed three
 * page:home watches of three tasks, with 49, 59 and 62 visits each. Every verdict reopened its
 * finished task, and each task read the same error and found it was not its change
 * (rq-cd32c20a3471). A failed verdict now keeps the hours of what it failed on
 * (TargetResult.counted): a place's page errors by place and hour, an op's or a route's own faults
 * and new codes by row and hour. A later verdict of another watch leaves those out and names the
 * watch that had them: the first task told owns the tracing (and hands it on when it is not its
 * change), so each failure is told once. More of them in the same hour, or in any other hour,
 * still count.
 */
import { ownFaults, type Agg } from './agg.js'

/** One hour of failures a failed verdict told: page errors (`n`), own faults (`n`) or new codes. */
export interface CountedRow {
  /** `place:<key>` for a place's page errors, else `<kind>:<name>` of the hour's row (op, http, page). */
  row: string
  hour: number
  n?: number
  codes?: Record<string, number>
}

/** One hour's row a target read: its kept name (CountedRow.row) and its use as it was recorded. */
export interface ReadRow { row: string; hour: number; agg: Agg }

/** What told verdicts of other watches counted of one row's hour: the most any of them counted. */
export interface Reported { n: number; codes: Record<string, number>; by: string[] }

export type ReportedRows = ReadonlyMap<string, Reported>

export const NONE_REPORTED: ReportedRows = new Map()

export const rowKey = (row: string, hour: number): string => `${row}\t${hour}`

/** The watch fields this reads: a failed verdict that reached a task (`told` names it). */
interface ToldWatch {
  id: string
  taskId: string
  state: string
  told?: string
  createdAt: number
  checkAt: number
  result?: Array<{ target: string; ok: boolean; counted?: CountedRow[] }>
}

const backfilled = new Map<string, ToldWatch>()

/**
 * The rows other watches' told verdicts failed on, for a verdict of watch `w` judged up to `until`:
 * the failed watches whose window meets its own. A verdict judged before verdicts kept their hours
 * (2026-12-19) gets them when it shares a target with `w` (`sameTarget` keys a target: a page by its
 * place), by judging its failed targets again over its own window (`again`), once per watch.
 */
export function reportedFor<T extends ToldWatch>(
  w: { id: string; targets: string[]; createdAt: number },
  until: number,
  failed: readonly T[],
  again: (o: T, target: string) => CountedRow[],
  sameTarget: (t: string) => string,
): ReportedRows {
  const mine = new Set(w.targets.map(sameTarget))
  const meets = failed.filter((o) => o.id !== w.id && o.createdAt < until && o.checkAt > w.createdAt)
  const withHours = meets.map((o) => {
    const old = (o.result ?? []).some((r) => !r.ok && !r.counted)
    if (!old || !(o.result ?? []).some((r) => mine.has(sameTarget(r.target)))) return o
    const done = backfilled.get(o.id)
    if (done) return done
    const out: ToldWatch = { ...o, result: (o.result ?? []).map((r) => (r.ok || r.counted ? r : { ...r, counted: again(o, r.target) })) }
    if (backfilled.size >= 2_000) backfilled.clear()
    backfilled.set(o.id, out)
    return out
  })
  return reportedRows(withHours, w.id)
}

export function _resetBackfilledForTesting(): void {
  backfilled.clear()
}

/** The rows failed verdicts told, of every watch but `exceptId`. Each row keeps the largest count told. */
export function reportedRows(watches: readonly ToldWatch[], exceptId: string): ReportedRows {
  const out = new Map<string, Reported>()
  for (const w of watches) {
    if (w.id === exceptId || w.state !== 'failed' || !w.told || w.told.startsWith('not told')) continue
    const name = `${w.id} of task ${w.taskId.slice(0, 8)}`
    for (const r of w.result ?? []) {
      for (const c of r.counted ?? []) {
        const k = rowKey(c.row, c.hour)
        const had = out.get(k) ?? { n: 0, codes: {}, by: [] }
        had.n = Math.max(had.n, c.n ?? 0)
        for (const [code, n] of Object.entries(c.codes ?? {})) had.codes[code] = Math.max(had.codes[code] ?? 0, n)
        if (!had.by.includes(name)) had.by.push(name)
        out.set(k, had)
      }
    }
  }
  return out
}

/** What one judge took out, and whose verdicts had it. */
export class TakenOut {
  n = 0
  readonly by = new Set<string>()

  /** Of `n` failures in a row's hour, those a told verdict had: taken out, and who had them. */
  take(rep: Reported | undefined, n: number): number {
    const taken = rep ? Math.min(n, rep.n) : 0
    if (taken > 0) { this.n += taken; for (const b of rep!.by) this.by.add(b) }
    return taken
  }

  /** Codes a told verdict had are taken too: its watches are named, the faults are not counted twice. */
  named(rep: Reported): void {
    for (const b of rep.by) this.by.add(b)
  }

  /** The verdict's words for what was taken out, or null. */
  note(what: 'page error' | 'failure'): string | null {
    if (this.n === 0 && this.by.size === 0) return null
    const watches = [...this.by].slice(0, 3).join(', ')
    if (this.n === 0) return `codes not counted: watch ${watches} already failed on them`
    return `${this.n} ${what}${this.n === 1 ? '' : 's'} not counted: watch ${watches} already failed on ${this.n === 1 ? 'it' : 'them'}`
  }
}

/**
 * A row's hour with what a told verdict had of it taken out: its own faults (errors first, then
 * timeouts) and those faults' codes. Its calls stay: they are uses all the same.
 */
export function withoutReported(agg: Agg, rep: Reported | undefined, out: TakenOut): Agg {
  if (!rep) return agg
  const taken = out.take(rep, ownFaults(agg))
  const ownCodes = { ...agg.ownCodes }
  let codesTaken = false
  for (const [code, n] of Object.entries(rep.codes)) {
    if (!(code in ownCodes)) continue
    codesTaken = true
    const left = ownCodes[code]! - n
    if (left > 0) ownCodes[code] = left
    else delete ownCodes[code]
  }
  if (codesTaken) out.named(rep)
  if (!taken && !codesTaken) return agg
  const errors = Math.max(0, (agg.errors ?? 0) - taken)
  const timeouts = Math.max(0, (agg.timeouts ?? 0) - Math.max(0, taken - (agg.errors ?? 0)))
  return { ...agg, errors, timeouts, ownCodes }
}

/** The hours a failed op or route target failed on: its own faults when their rate failed it, and its new codes. */
export function countedRows(rows: ReadRow[], faults: boolean, newCodes: string[]): CountedRow[] {
  const out: CountedRow[] = []
  for (const r of rows) {
    const n = faults ? ownFaults(r.agg) : 0
    const codes = Object.fromEntries(newCodes.filter((code) => (r.agg.ownCodes?.[code] ?? 0) > 0).map((code) => [code, r.agg.ownCodes[code]!]))
    if (n > 0 || Object.keys(codes).length) out.push({ row: r.row, hour: r.hour, ...(n ? { n } : {}), ...(Object.keys(codes).length ? { codes } : {}) })
  }
  return out
}

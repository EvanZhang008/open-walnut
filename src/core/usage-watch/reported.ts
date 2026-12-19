/**
 * Failures a verdict already told a task about, so another watch's verdict does not count them again.
 *
 * 2026-12-18: one page error (01:04:40Z, "Unable to preload CSS" at a page's start) failed four
 * page:home watches of four tasks, with 49 to 63 visits each. Every verdict reopened its finished
 * task, and each task read the same error and found it was not its change (rq-cd32c20a3471). A
 * failed verdict now keeps the hours of what it failed on (TargetResult.counted): a place's page
 * errors by place and hour, an op's or a route's own faults and new codes by row and hour. Once it
 * reached a task, a later verdict of another watch leaves those out and names the watch that had
 * them: the first task told owns the tracing (and hands it on when it is not its change), so each
 * failure is told once. More of them in the same hour, or in any other hour, still count.
 */
import { ownFaults, type Agg } from './agg.js'

/** One hour of failures a failed verdict failed on: page errors or own faults (`n`), or new codes. */
export interface CountedRow {
  /** `place:<key>` for a place's page errors, else `<kind>:<name>` of the hour's row (op, http, page). */
  row: string
  hour: number
  /** The failures the hour held when it was judged. */
  n?: number
  /** Of `n`, those no other watch's verdict had told: this verdict's own news. Absent: all of `n`. */
  own?: number
  codes?: Record<string, number>
}

/** What told verdicts of other watches had of one row's hour: the most any of them saw. */
export interface Reported { n: number; codes: Record<string, number>; by: string[] }

export type ReportedRows = ReadonlyMap<string, Reported>

export const NONE_REPORTED: ReportedRows = new Map()

export const rowKey = (row: string, hour: number): string => `${row}\t${hour}`

/** One hour's row a target read: its kept name, its use as recorded, and how many of its faults other verdicts had. */
export interface ReadRow { row: string; hour: number; agg: Agg; taken: number }

/** The watch fields this reads. */
interface ToldWatch {
  id: string
  taskId: string
  state: string
  told?: string
  result?: Array<{ target: string; ok: boolean; counted?: CountedRow[] }>
}

/** A failed verdict that reached a task (runtime.ts keeps `counted` empty until it did). */
export const toldFailed = (w: { state: string; told?: string }): boolean => w.state === 'failed' && !!w.told && !w.told.startsWith('not told')

/** Results as stored before their verdict was told: they claim nothing yet. */
export const unclaimed = <R extends { ok: boolean; counted?: CountedRow[] }>(results: R[]): R[] => results.map((r) => (r.ok ? r : { ...r, counted: [] }))

/** The rows told failed verdicts had, of every watch but `exceptId`; each row keeps the most any saw. */
export function reportedRows(watches: readonly ToldWatch[], exceptId: string): ReportedRows {
  const out = new Map<string, Reported>()
  for (const w of watches) {
    if (w.id === exceptId || !toldFailed(w)) continue
    const name = `${w.id} of task ${w.taskId.slice(0, 8)}`
    for (const r of w.result ?? []) {
      for (const c of r.counted ?? []) {
        const k = rowKey(c.row, c.hour)
        const had = out.get(k) ?? { n: 0, codes: {}, by: [] }
        had.n = Math.max(had.n, c.n ?? 0)
        for (const [code, n] of Object.entries(c.codes ?? {})) had.codes[code] = Math.max(had.codes[code] ?? 0, n)
        // Named only for what it told as its own: a watch that saw the hour after another had it told nothing new.
        if (((c.own ?? c.n ?? 0) > 0 || Object.keys(c.codes ?? {}).length > 0) && !had.by.includes(name)) had.by.push(name)
        out.set(k, had)
      }
    }
  }
  return out
}

const backfilled = new Map<string, ToldWatch>()

/**
 * The rows the told failed verdicts of other watches had (`failed`: those whose window meets this
 * one, store.ts filters them). A failed result with no `counted` was judged before verdicts kept
 * their hours (2026-12-19): its hours come from judging its target again over its own window
 * (`again`), once per watch.
 */
export function reportedFor<T extends ToldWatch>(exceptId: string, failed: readonly T[], again: (o: T, target: string) => CountedRow[]): ReportedRows {
  const withHours = failed.filter((o) => o.id !== exceptId && toldFailed(o)).map((o): ToldWatch => {
    if (!(o.result ?? []).some((r) => !r.ok && r.counted === undefined)) return o
    const done = backfilled.get(o.id)
    if (done) return done
    const out = { ...o, result: (o.result ?? []).map((r) => (r.ok || r.counted ? r : { ...r, counted: again(o, r.target) })) }
    if (backfilled.size >= 2_000) backfilled.clear()
    backfilled.set(o.id, out)
    return out
  })
  return reportedRows(withHours, exceptId)
}

export function _resetBackfilledForTesting(): void {
  backfilled.clear()
}

/** What one judge took out, and whose verdicts had it. */
export class TakenOut {
  n = 0
  readonly by = new Set<string>()
  readonly codes = new Set<string>()

  /** Of `n` failures in a row's hour, those a told verdict had: taken out, and who had them. */
  take(rep: Reported | undefined, n: number): number {
    const taken = rep ? Math.min(n, rep.n) : 0
    if (taken > 0) { this.n += taken; for (const b of rep!.by) this.by.add(b) }
    return taken
  }

  /**
   * The verdict's words for what was taken out, only where leaving it out changed the verdict
   * (`faults`: with them it would have failed; `codes`: those that would have been new), or null.
   */
  note(what: 'page error' | 'failure', faults: boolean, codes: string[]): string | null {
    const n = faults ? this.n : 0
    if ((!n && !codes.length) || !this.by.size) return null
    const codeWords = codes.length ? `code${codes.length === 1 ? '' : 's'} ${codes.slice(0, 5).join(', ')}` : ''
    const head = n ? `${n} ${what}${n === 1 ? '' : 's'}${codeWords ? ` (${codeWords})` : ''}` : codeWords
    const one = n ? n === 1 : codes.length === 1
    return `${head} not counted: watch ${[...this.by].slice(0, 3).join(', ')} already failed on ${one ? 'it' : 'them'}`
  }
}

/**
 * A row's hour with what a told verdict had of it taken out: its own faults (errors first, then
 * timeouts) and those faults' codes. Its calls stay: they are uses all the same. Answers the
 * faults taken.
 */
export function withoutReported(agg: Agg, rep: Reported | undefined, out: TakenOut): { agg: Agg; taken: number } {
  if (!rep) return { agg, taken: 0 }
  const taken = out.take(rep, ownFaults(agg))
  const ownCodes = { ...agg.ownCodes }
  let codesTaken = false
  for (const [code, n] of Object.entries(rep.codes)) {
    if (!(code in ownCodes)) continue
    codesTaken = true
    out.codes.add(code)
    for (const b of rep.by) out.by.add(b)
    const left = ownCodes[code]! - n
    if (left > 0) ownCodes[code] = left
    else delete ownCodes[code]
  }
  if (!taken && !codesTaken) return { agg, taken: 0 }
  const errors = Math.max(0, (agg.errors ?? 0) - taken)
  const timeouts = Math.max(0, (agg.timeouts ?? 0) - Math.max(0, taken - (agg.errors ?? 0)))
  return { agg: { ...agg, errors, timeouts, ownCodes }, taken }
}

/**
 * The hours a failed target failed on: its own faults when they failed it (their rate, or an older
 * page target's errors), and its new codes. Each row says how many of its faults were its own news.
 */
export function countedRows(rows: ReadRow[], faults: boolean, newCodes: string[]): CountedRow[] {
  const out: CountedRow[] = []
  for (const r of rows) {
    const n = faults ? ownFaults(r.agg) : 0
    const codes = Object.fromEntries(newCodes.filter((code) => (r.agg.ownCodes?.[code] ?? 0) > 0).map((code) => [code, r.agg.ownCodes[code]!]))
    if (n > 0 || Object.keys(codes).length) out.push({ row: r.row, hour: r.hour, ...(n ? { n, own: Math.max(0, n - r.taken) } : {}), ...(Object.keys(codes).length ? { codes } : {}) })
  }
  return out
}

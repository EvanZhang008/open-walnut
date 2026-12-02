/**
 * The checks a session's hook waits on (GET /api/v1/me/open: the Stop hook's, the compaction
 * hook's), each answered within its deadline. A check still running then counts as having found
 * nothing (null), so the hook gets an answer it can use instead of its own timeout: on the Mac
 * (2026-12-02) four open_items calls in 48 hours hit the CLI's 10 s and were lost while the
 * machine was starved of CPU (stop checks took 3 to 9.6 s, the compaction read 10.4 s). A check
 * left behind goes on by itself; what it finds is the next stop's. Any check that took longer
 * than SLOW_MS, or missed its deadline, is named in one log line.
 */
import { withDeadline } from '../../lib/with-deadline.js'
import { log } from '../../logging/index.js'

/** A check slower than this is named in the log line. */
export const SLOW_MS = 2_000

export interface ChecksAnswer<T extends Record<string, unknown>> {
  values: { [K in keyof T]: T[K] | null }
  /** The checks that missed the deadline (their value is null). */
  late: string[]
  /** Each check's time, ms (a late one's is the deadline). */
  took: Record<string, number>
}

export async function checksWithin<T extends Record<string, unknown>>(
  what: string,
  checks: { [K in keyof T]: () => Promise<T[K]> },
  ms: number,
  now: () => number = () => performance.now(),
): Promise<ChecksAnswer<T>> {
  const late: string[] = []
  const took: Record<string, number> = {}
  const names = Object.keys(checks) as Array<keyof T & string>
  const started = now()
  const settled = await Promise.all(names.map((name) => {
    const run = (async () => checks[name]())().then((v) => { took[name] = Math.round(now() - started); return v })
    return withDeadline<T[typeof name] | null>(run, ms, () => { late.push(name); took[name] = ms; return null })
  }))
  const values = {} as { [K in keyof T]: T[K] | null }
  names.forEach((name, i) => { values[name] = settled[i] as T[typeof name] | null })
  if (late.length || Object.values(took).some((t) => t >= SLOW_MS)) {
    log.web.warn(`${what}: slow checks`, { late, took, deadlineMs: ms })
  }
  return { values, late, took }
}

/**
 * The loop budget tests' shared drive and verdict (tests/core/loop-sqlite-budget.test.ts,
 * tests/core/host-replica-loop-sqlite-budget.test.ts): run a store's calls with the blocking-call
 * ledger judging every outermost SQLite call on this thread by the test clocks
 * (src/core/sqlite-loop-budget.ts), keep what went over by caller, and judge the lot against a
 * BASELINE of callers still over the budget. The rules of the verdict are loop-sqlite-budget's.
 */
import {
  LOOP_SQLITE_BUDGET_MS, LOOP_SQLITE_READ_BUDGET_BYTES, LOOP_SQLITE_STORAGE_BUDGET_BYTES, takeLoopSqliteDropped, takeLoopSqliteOverBudget, type OverBudget,
} from '../../src/core/sqlite-loop-budget.js'

/** Callers still over the budget: how many of their calls may reach half of it, and why. */
export type LoopBaseline = Record<string, [number, string]>

export type SeenCall = OverBudget & { family: string }

export interface LoopDriver {
  /** Run `fn` with the over-budget tally empty, and keep what went over under `family`. */
  drive<T>(family: string, fn: () => Promise<T> | T): Promise<T>
  /** What the drives kept, by caller site. */
  seen: Map<string, SeenCall>
  /** The same by caller site and database file (the site reads "<site> on <file path>"), to judge every call on one database whatever its caller. */
  seenByFile: Map<string, SeenCall>
}

function merge(had: SeenCall | undefined, o: OverBudget, site: string, family: string): SeenCall {
  return had
    ? {
      ...had, n: had.n + o.n, near: (had.near ?? 0) + (o.near ?? 0), noted: (had.noted ?? 0) + (o.noted ?? 0),
      maxMs: Math.max(had.maxMs, o.maxMs), maxCpuMs: Math.max(had.maxCpuMs ?? 0, o.maxCpuMs ?? 0), maxReadKb: Math.max(had.maxReadKb ?? 0, o.maxReadKb ?? 0),
      ...(had.maxStorageKb !== undefined || o.maxStorageKb !== undefined ? { maxStorageKb: Math.max(had.maxStorageKb ?? 0, o.maxStorageKb ?? 0) } : {}),
      ...(o.maxMs > had.maxMs ? { what: o.what } : {}),
    }
    : { ...o, site, family }
}

/** `testFile`: a pattern of the test file's name, whose frames stand for the family (a store function's tail call leaves none of its own). */
export function loopDriver(testFile: RegExp): LoopDriver {
  const seen = new Map<string, SeenCall>()
  const seenByFile = new Map<string, SeenCall>()
  async function drive<T>(family: string, fn: () => Promise<T> | T): Promise<T> {
    takeLoopSqliteOverBudget()
    takeLoopSqliteDropped()
    let ok = false
    try {
      const result = await fn()
      ok = true
      return result
    } finally {
      const lost = takeLoopSqliteDropped()
      for (const o of takeLoopSqliteOverBudget()) {
        // A store function that ends in a tail call (`return db.prepare(...).all()`) leaves no frame of
        // its own (JavaScriptCore runs proper tail calls), so its caller is the test file or this drive: the family names it.
        const site = testFile.test(o.site) || /loop-sqlite-verdict\.ts/.test(o.site) ? family : o.site
        seen.set(site, merge(seen.get(site), o, site, family))
        const onFile = `${site} on ${o.file ?? '?'}`
        seenByFile.set(onFile, merge(seenByFile.get(onFile), o, onFile, family))
      }
      // After the drain, and only over a result: an error from fn is the one to see.
      if (ok && lost > 0) throw new Error(`${family}: the loop budget's tally was full and dropped ${lost} call(s) from a quarter of the budget: the verdict would not see them`)
    }
  }
  return { drive, seen, seenByFile }
}

/** The call's cost as a share of the budget, on its heavier clock, and which clock that is. */
export function budgetLevel(o: OverBudget): { share: number; clock: string } {
  const cpu = (o.maxCpuMs ?? 0) / LOOP_SQLITE_BUDGET_MS
  const read = (o.maxReadKb ?? 0) * 1024 / LOOP_SQLITE_READ_BUDGET_BYTES
  const storage = (o.maxStorageKb ?? 0) * 1024 / LOOP_SQLITE_STORAGE_BUDGET_BYTES
  if (storage > cpu && storage > read) return { share: storage, clock: 'storage' }
  return cpu >= read ? { share: cpu, clock: 'cpu' } : { share: read, clock: 'read' }
}

/**
 * The verdict: problems (empty when it holds) and a report of every caller from a quarter of the budget.
 *  - a caller not in BASELINE fails when a call of it is over the budget;
 *  - a BASELINE caller fails when more of its calls reach half the budget than its number allows,
 *    and must leave BASELINE once its heaviest call is under half the budget on every clock;
 *  - a BASELINE caller no call of which reached a quarter of the budget must leave it.
 */
export function loopVerdict(seen: ReadonlyMap<string, SeenCall>, baseline: LoopBaseline): { problems: string[]; report: string } {
  const line = (o: SeenCall) => {
    const l = budgetLevel(o)
    return `${o.family}: ${o.site}: ${o.n} over, ${o.near} from half, ${o.noted} from a quarter of the budget; heaviest ${o.maxCpuMs ?? 0} ms CPU, ${o.maxReadKb ?? 0} KB read, ${o.maxStorageKb !== undefined ? `${o.maxStorageKb} KB from storage, ` : ''}${o.maxMs} ms wall (${Math.round(l.share * 100)}% of the budget, on ${l.clock}); ${o.what}`
  }
  const problems: string[] = []
  const under: SeenCall[] = []
  for (const o of seen.values()) {
    const entry = baseline[o.site]
    if (entry) {
      if ((o.near ?? 0) > entry[0]) problems.push(`${o.site}: ${o.near} call(s) at or over half the loop budget, BASELINE allows ${entry[0]} (${o.family}; ${o.what}). Make the call cheap or move it off the loop thread.`)
      if (budgetLevel(o).share < 0.5) problems.push(`${o.site}: its heaviest call is under half the loop budget on every clock: delete it from BASELINE.`)
    } else if (o.n > 0) {
      problems.push(`${o.site}: ${o.n} call(s) over the loop budget and not in BASELINE (${o.family}; ${o.what}). Make the call cheap or move it off the loop thread.`)
    } else {
      under.push(o)
    }
  }
  for (const site of Object.keys(baseline)) {
    if (!seen.has(site)) problems.push(`${site}: no call reached a quarter of the loop budget: delete it from BASELINE.`)
  }
  const nearest = under.sort((a, b) => budgetLevel(b).share - budgetLevel(a).share)[0]
  const report = [
    'callers from a quarter of the budget:', ...[...seen.values()].map(line),
    nearest ? `the heaviest caller BASELINE does not name: ${line(nearest)}` : 'no caller BASELINE does not name reached a quarter of the budget',
  ].join('\n')
  return { problems, report }
}

/** A turn of the loop held from HOLD_NOTED_MS on: when it ended (UTC clock time, to read beside the log), how long, its loop CPU. */
export interface LoopHold { endedAt: string; ms: number; cpuMs: number }
const HOLD_NOTED_MS = 50

/** The loop thread's CPU time, ms: a clock a loaded runner does not lengthen. */
const threadCpuMs = (): number => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000 }

/**
 * The longest gap between two runs of a 1 ms timer while `fn` runs, on the wall clock (`holdMs`) and
 * on the loop thread's CPU (`cpuHoldMs`: what the loop spent between two turns, which load elsewhere
 * on the machine does not move).
 */
export async function longestLoopHold<T>(fn: () => Promise<T>): Promise<{ result: T; holdMs: number; cpuHoldMs: number; holds: LoopHold[] }> {
  let last = performance.now()
  let lastCpu = threadCpuMs()
  let holdMs = 0
  let cpuHoldMs = 0
  let on = true
  const holds: LoopHold[] = []
  const tick = () => {
    const t = performance.now()
    const c = threadCpuMs()
    holdMs = Math.max(holdMs, t - last)
    cpuHoldMs = Math.max(cpuHoldMs, c - lastCpu)
    if (t - last >= HOLD_NOTED_MS) holds.push({ endedAt: new Date().toISOString().slice(11, 23), ms: Math.round(t - last), cpuMs: Math.round(c - lastCpu) })
    last = t
    lastCpu = c
    if (on) setTimeout(tick, 1)
  }
  setTimeout(tick, 1)
  let result: T
  try {
    result = await fn()
  } finally {
    on = false
  }
  // The hold that ends with fn's own last step counts too.
  tick()
  return { result, holdMs: Math.round(holdMs), cpuHoldMs: Math.round(cpuHoldMs), holds }
}

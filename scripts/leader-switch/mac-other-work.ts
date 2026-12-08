/**
 * The Mac's other work (production-watch.ts classifyProcs `other-work`): the pids that hold a production port at a gate (the
 * production is known by them), and every recognised process of other work that came or went, with what it is, for the judge's
 * NOTE. Split out of mac-judge.ts, which re-exports these.
 */
import { classifyProcs, otherWorkKind, parseSnapshot } from './production-watch.js'
import { NEVER_PORTS, withoutTurns, type GateFacts } from './mac-judge.js'

/** The pids that hold a production port (NEVER_PORTS) in these gates: the production server (and whatever else holds one). */
export function productionPids(...gates: Array<Pick<GateFacts, 'listeners'>>): Set<number> {
  return new Set(gates.flatMap((g) => g.listeners.filter((l) => NEVER_PORTS.includes(Number(l.addr.slice(l.addr.lastIndexOf(':') + 1)))).map((l) => l.pid)))
}

/**
 * What a process of other work is (for the NOTE that names it): its own kind (otherWorkKind), or the kind of the nearest process
 * above it that has one (`procs`: the snapshot it is in). classifyProcs gives `other-work` only to those, so there is no fallback.
 */
export function describeOtherWork(p: { cmd: string; chain: number[] }, procs: ReadonlyArray<{ pid: number; cmd: string }>, runTask?: string): string {
  const own = otherWorkKind(p.cmd, runTask)
  if (own) return own
  for (const a of p.chain) { const up = procs.find((x) => x.pid === a); const k = up ? otherWorkKind(up.cmd, runTask) : null; if (k) return `below ${k} (pid ${a})` }
  return 'below a process of other work'
}

/** One process of other work that came or went (otherWorkChanges), with what it is. */
export interface OtherWorkChange { sign: '+' | '-'; pid: number; tick: string; cmd: string; what: string }
/** Every process of other work (classifyProcs `other-work`, with `production`) that came or went from `before` through `later`, once each. */
export function otherWorkChanges(before: string, later: string[], production: ReadonlySet<number>, runTask?: string): OtherWorkChange[] {
  if (!production.size) return []
  const out: OtherWorkChange[] = []
  const seen = new Set<string>()
  const b = parseSnapshot(withoutTurns(before))
  const cb = classifyProcs(b, { mac: true, production, ...(runTask ? { runTask } : {}) })
  const key = (p: { pid: number; tick: string }) => `${p.pid} ${p.tick}`
  const bKeys = new Set(b.map(key))
  const add = (sign: '+' | '-', p: (typeof b)[number], in_: typeof b) => { const k = `${sign} ${key(p)}`; if (seen.has(k)) return; seen.add(k); out.push({ sign, pid: p.pid, tick: p.tick, cmd: p.cmd, what: describeOtherWork(p, in_, runTask) }) }
  for (const snap of later) {
    const procs = parseSnapshot(withoutTurns(snap))
    const c = classifyProcs(procs, { mac: true, production, ...(runTask ? { runTask } : {}) })
    const keys = new Set(procs.map(key))
    for (const p of b) if (!keys.has(key(p)) && cb.get(p.pid) === 'other-work') add('-', p, b)
    for (const p of procs) if (!bKeys.has(key(p)) && c.get(p.pid) === 'other-work') add('+', p, procs)
  }
  return out
}

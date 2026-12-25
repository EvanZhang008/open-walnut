/**
 * The Mac's other work (production-watch.ts classifyProcs `other-work`, and the production server's children, `production-child`):
 * the pids that hold a production port at a gate (the production is known by them), and every process of other work that came or
 * went, with what it is, for the judge's NOTEs. Split out of mac-judge.ts, which re-exports these.
 */
import { classifyProcs, otherWorkKind, parseSnapshot, sideProgram, systemToolOf, type FirstGate } from './production-watch.js'
import { NEVER_PORTS, sessionPids, withoutTurns, type GateFacts } from './mac-judge.js'

/** The pids that hold a production port (NEVER_PORTS) in these gates: the production server (and whatever else holds one). */
export function productionPids(...gates: Array<Pick<GateFacts, 'listeners'>>): Set<number> {
  return new Set(gates.flatMap((g) => g.listeners.filter((l) => NEVER_PORTS.includes(Number(l.addr.slice(l.addr.lastIndexOf(':') + 1)))).map((l) => l.pid)))
}

/**
 * What a process of other work is (for the NOTE that names it): its own kind (otherWorkKind), the kind of the nearest process above
 * it that has one (`procs`: the snapshot it is in), Claude Code's own program, a macOS tool with no write or run option (systemToolOf), or the
 * person's Claude session above it (`sessions`).
 * A child of the production server (`holders`: the pids holding a production port; classifyProcs `production-child`) is named by the
 * holder above it, with its own kind when it has one (this run's own S2 to S7 jobs, a Walnut CLI call).
 */
export function describeOtherWork(p: { cmd: string; chain: number[]; program?: string }, procs: ReadonlyArray<{ pid: number; cmd: string }>, runTask?: string, holders?: ReadonlySet<number>, sessions?: ReadonlySet<number>): string {
  const own = otherWorkKind(p.cmd, runTask) ?? (p.program ? sideProgram({ program: p.program, cmd: p.cmd }) : null)
  const holder = holders ? p.chain.find((a) => holders.has(a)) : undefined
  if (holder !== undefined) return `a child of the production server (pid ${holder})${own ? `: ${own}` : ''}`
  // Below the production daemon (classifyProcs: the same rule as below a holder, review r3 #8).
  const daemon = holders ? p.chain.find((a) => { const up = procs.find((x) => x.pid === a); return !!up && /\/versions\/[^/ ]+\/daemon --service( |$)/.test(`${up.cmd} `) }) : undefined
  if (daemon !== undefined) return `a child of the production daemon (pid ${daemon})${own ? `: ${own}` : ''}`
  if (own) return own
  if (p.program && /\/claude\/versions\/[^/]+$/.test(p.program)) return `Claude Code's own program (${(p.cmd.split(' ')[0] ?? '').slice(0, 40)})`
  for (const a of p.chain) { const up = procs.find((x) => x.pid === a); const k = up ? otherWorkKind(up.cmd, runTask) : null; if (k) return `below ${k} (pid ${a})` }
  const s = sessions ? p.chain.find((a) => sessions.has(a)) : undefined
  if (s !== undefined) return `below the person's own Claude session (pid ${s})`
  const tool = p.program ? systemToolOf({ program: p.program, cmd: p.cmd }) : null
  if (tool) return `a macOS tool with no write or run option (${tool})${p.chain.length ? `, its parent pid ${p.chain[0]}` : ''}`
  if (/\/Walnut\.app\/Contents\//.test(p.cmd)) return 'a helper process of Walnut.app'
  return p.chain.length ? `a program that is not the production's and did not last, or one below other work (its parent pid ${p.chain[0]})` : 'a program that is not the production\'s and did not last'
}

/** One process of other work that came or went (otherWorkChanges), with what it is. */
export interface OtherWorkChange { sign: '+' | '-'; pid: number; tick: string; cmd: string; what: string }
/**
 * Every process of other work (classifyProcs `other-work`, with `production`; with `cls` 'production-child', every child of the
 * production server instead) that came or went from `before` through `later`, once each.
 */
export function otherWorkChanges(before: string, later: string[], production: ReadonlySet<number>, runTask?: string, cls: 'other-work' | 'production-child' = 'other-work', first?: FirstGate): OtherWorkChange[] {
  if (!production.size) return []
  const out: OtherWorkChange[] = []
  const seen = new Set<string>()
  const b = parseSnapshot(withoutTurns(before))
  // Each snapshot's own sessions (a pid that is a session later may have been another process before: the Mac reuses pids).
  const sessionsB = sessionPids(before)
  const cb = classifyProcs(b, { mac: true, production, sessions: sessionsB, ...(runTask ? { runTask } : {}), ...(first ? { first } : {}) })
  const key = (p: { pid: number; tick: string }) => `${p.pid} ${p.tick}`
  const bKeys = new Set(b.map(key))
  const add = (sign: '+' | '-', p: (typeof b)[number], in_: typeof b, sessions: ReadonlySet<number>) => { const k = `${sign} ${key(p)}`; if (seen.has(k)) return; seen.add(k); out.push({ sign, pid: p.pid, tick: p.tick, cmd: p.cmd, what: describeOtherWork(p, in_, runTask, cls === 'production-child' ? production : undefined, sessions) }) }
  for (const snap of later) {
    const procs = parseSnapshot(withoutTurns(snap))
    const sessions = sessionPids(snap)
    const c = classifyProcs(procs, { mac: true, production, sessions, ...(runTask ? { runTask } : {}), ...(first ? { first } : {}) })
    const keys = new Set(procs.map(key))
    for (const p of b) if (!keys.has(key(p)) && cb.get(p.pid) === cls) add('-', p, b, sessionsB)
    for (const p of procs) if (!bKeys.has(key(p)) && c.get(p.pid) === cls) add('+', p, procs, sessions)
  }
  return out
}

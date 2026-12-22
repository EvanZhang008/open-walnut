/**
 * What a dialed-in agent (machine-agent.ts `--dial`: the Mac, and the fake Mac that stands in for it) answers. The user's rule: no copy
 * of his data leaves the Mac for clouddev. So every operation is in one class here, and a test (tests/scripts/mac-judge-on-mac.test.ts)
 * fails when a new operation is in none:
 *
 *   machine-ops.ts WRITES   its places must be inside the root already (placesOutside), and what it answers is of those places
 *   DIAL_READS              it reads a place it is given: refused unless that place is inside the root
 *   DIAL_PIDS               it answers about one pid: refused unless that pid is a process of the run (recorded, or under the root)
 *   DIAL_PLAIN              it answers no file or process of the account outside the run (each with why); its answer may be cut
 *                           to a whitelist (dialAnswer: listenersUnder answers pid and addr, no command)
 *
 * The Mac's whole process list is judged on the Mac by the watch (mac-watch.ts); there is no operation that returns it.
 */
import path from 'node:path'
import { WRITES, type OpName } from './machine-ops.js'

/** The read operations, and which of their arguments name a place (an index, `<index>.<key>`, or `<index>[]`: every item of an array). */
export const DIAL_READS: Partial<Record<OpName, string[]>> = {
  text: ['0'], exists: ['0'], ls: ['0'], mode: ['0'], size: ['0'], treeBytes: ['0'], sha256: ['0'],
  readMayAct: ['0'], readMarker: ['0'], instanceIdAt: ['0'], formerLeaderHosts: ['0'], readSwitchState: ['0'], readSwitchOutcome: ['0'],
  readTargetState: ['0'], targetJobRunning: ['0'], readTakeovers: ['0'], readSettledTail: ['0'], readTakeoverTail: ['0'], snapshotHome: ['0'],
  standbyStatus: ['0'], batchUnderWay: ['0'], committedBatches: ['0'], serverLog: ['0'], daemonShapes: ['0'], daemonPort: ['0'], cliPidOf: ['0'],
  transcriptHas: ['0'], relay: ['0'], relayMachine: ['0'], listenersUnder: ['0'], cronFires: ['0'], mockRuns: ['0'], taskSessionIds: ['0'],
  // Its paths of the old machine are only words it looks for in the new home (home-paths.ts), never read: the new home is.
  oldPathsLeft: ['0.toHome'],
  processesIn: ['0[]'],
  side: ['0.home', '0.standbyDir'],
}

/** The operations that answer about one pid (its argument index): only a process of the run. */
export const DIAL_PIDS: Partial<Record<OpName, number>> = { envOfPid: 0, procInfo: 0 }

/** The other operations, and why none answers a file or a process of the account outside the run. */
export const DIAL_PLAIN: Partial<Record<OpName, string>> = {
  alive: 'a boolean', listenerPid: 'a pid number', now: 'a clock reading', ping: 'a clock reading', wallEdge: 'a clock reading',
  runtime: 'the agent\'s own bun and checkout, in the root',
  addresses: 'the Mac\'s own interface addresses (network facts, no file or process): the NAT check from clouddev dials them (nat.txt)',
  tunnel: 'ok, or ssh\'s error about the master\'s control socket in the root',
  http: 'a request only to a port a process of the run listens on (machine-ops.ts rehearsalListens): B\'s own server',
  probeIsolation: 'connect results to the given ports and the run listeners\' addresses',
  connects: 'one connect result',
  watchStart: 'the whitelisted production watch (mac-watch.ts WATCH_ANSWER_KEYS)', watchSample: 'the whitelisted production watch (mac-watch.ts)',
  dialogWatch: 'pid and a fixed kind per new dialog program (mac-watch.ts DIALOG_KEYS)',
  stopPid: 'whether a process of the run was alive (stillOurs)', signal: 'true, for a process an operation here started',
  startWatch: 'its handle, pid and log (in the root)', setSetupWitnessWalnut: 'nothing', keptLog: 'a kept process\'s own log (in the root)',
  stopKept: 'nothing', stopAllKept: 'nothing', startLauncher: 'its handle, port and pid', serveLauncher: 'the launcher\'s own answer', launcherEntries: 'the launcher\'s own starts',
}

const inside = (p: unknown, root: string): boolean => {
  if (typeof p !== 'string' || !p) return false
  const r = path.resolve(root)
  const x = path.resolve(p)
  return x === r || x.startsWith(`${r}${path.sep}`)
}

/** Every place a read operation names outside `root` (none: it may run). */
export function readsOutside(name: string, args: unknown[], root: string): string[] {
  const at = DIAL_READS[name as OpName]
  if (!at) return []
  const out: string[] = []
  for (const a of at) {
    const list = a.endsWith('[]')
    const [i, key] = (list ? a.slice(0, -2) : a).split('.') as [string, string | undefined]
    const arg = args[Number(i)]
    const v = key ? (arg && typeof arg === 'object' ? (arg as Record<string, unknown>)[key] : undefined) : arg
    if (v === undefined || v === null) continue
    for (const p of list ? (Array.isArray(v) ? v : [v]) : [v]) if (!inside(p, root)) out.push(`${name} ${key ?? `argument ${i}`}: ${typeof p === 'string' ? p : typeof p}`)
  }
  return out
}

/**
 * Why a dialed-in agent refuses this operation (null: it runs). `ofRun(pid)`: whether a pid is a process of the run. An operation in no
 * class is refused too: a new one answers nothing until it is put in one.
 */
export function dialRefusal(name: string, args: unknown[], root: string, ofRun: (pid: number) => boolean): string | null {
  const op = name as OpName
  if (DIAL_READS[op]) { const out = readsOutside(name, args, root); return out.length ? `it reads outside the rehearsal root ${root}: ${out.join('; ')}` : null }
  if (DIAL_PIDS[op] !== undefined) { const pid = args[DIAL_PIDS[op]!]; return typeof pid === 'number' && ofRun(pid) ? null : `pid ${String(pid)} is no process of the run` }
  if (WRITES[op] || DIAL_PLAIN[op]) return null
  return `${name} is in no class of agent-dial-policy.ts (a dialed-in agent answers nothing outside the run)`
}

/** The answer of an operation as a dialed-in agent sends it: listenersUnder's processes by pid and address only (no command). */
export function dialAnswer(name: string, value: unknown): unknown {
  if (name === 'listenersUnder' && Array.isArray(value)) return value.map((l: { pid: number; addr: string }) => ({ pid: l.pid, addr: l.addr }))
  return value
}

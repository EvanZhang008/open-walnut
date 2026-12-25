/**
 * Everything the cross-machine rehearsal does ON one machine, as named operations with JSON arguments and a
 * JSON answer: its files, the product's readers of its records, its processes (the switch command, a server
 * started by hand, LocalSide's start and stop, its daemon and its host service). machine-io.ts runs them in the
 * rehearsal's own process for a machine on this computer, and over machine-agent.ts (a process ON the other
 * machine, its stdin and stdout one ssh channel) for a machine elsewhere: one code path for rehearsal (a), every
 * machine on one box, and rehearsal (b), machine B on another computer.
 *
 * Paths are that machine's paths. Nothing here reaches another machine: an operation sees only the computer it
 * runs on, with the environment of the process that runs it (on machine B: the agent's, every place inside B's
 * rehearsal root).
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, randomFill } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import type { MachinePlace } from '../../src/core/leader/switch/settings.js'
import { FAULT_OPS, tcpListeners } from './machine-ops-faults.js'
import { launcherOps } from './launcher-ops.js'
import { withoutOwnKills } from './own-kills.js'
import { darwinProvider, listenersUnderRoot, LSOF_RECORDER, lsofProgram, platformProvider, startKeyOf, underRoot, usesDarwinProvider } from './mac-proc.js'
import { psProgram } from '../../src/utils/ps-program.js'
import { programRegistryFile } from '../../src/providers/session-registry-path.js'
import { kindOf, snapshotFromRows } from './mac-judge.js'
import { MAC_GATE_IN_ROOT, macWatch, type DialogAnswer, type WatchAnswer, type WatchStartArgs } from './mac-watch.js'
import { tunnelCommand, type DialPlan, type TunnelOp } from './mac-dial.js'
import { removeTreeSync } from '../../src/utils/remove-tree.js'

/** This repo's root on the machine the operation runs on (its own checkout, or B's staged code). */
const REPO = path.resolve(import.meta.dirname, '../..')

/** A process an operation started and keeps a handle to (a daemon, a host service). */
interface Kept { pid: number; stop: () => Promise<void>; log?: () => string }
const kept = new Map<string, Kept>()
const setupWitnesses = new Map<string, { walnutId: string | null; close(): Promise<void> }>()
let nextHandle = 1
/** Keep a process under a new handle (`<prefix>-<n>`), which stopKept and stopAllKept stop: the handle. */
function keep(prefix: string, k: Kept): string { const handle = `${prefix}-${nextHandle++}`; kept.set(handle, k); return handle }
async function stopKept(handle: string): Promise<void> { const k = kept.get(handle); kept.delete(handle); await k?.stop() }

/** A process's start key (Linux: the start tick since boot, /proc/<pid>/stat field 22; macOS: its start second from ps), or null (gone, unreadable). */
export function startTick(pid: number): number | null {
  if (usesDarwinProvider()) return startKeyOf(pid, darwinProvider())
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const t = Number(s.slice(s.lastIndexOf(')') + 2).split(' ')[19])
    return Number.isFinite(t) ? t : null
  } catch { return null }
}

/** Each process started here and its start tick: a pid is signalled only while it is still that process. */
const startedHere = new Map<number, number | null>()

/**
 * Each process started here, as the cleanup reads it: one JSON line per start in $WALNUT_REHEARSAL_PIDS, when set. The process
 * runs already, so it is recorded whatever happens: a start key that cannot be read (a Mac's ps that did not run) is recorded
 * as null with `tickError`, and the pid is then never taken for this process by its key (stillOurs).
 */
function recordStart(what: string, pid: number | undefined, argv: string[]): void {
  if (!pid) return
  let tick: number | null = null
  let tickError: string | undefined
  try { tick = startTick(pid) } catch (err) { tickError = err instanceof Error ? err.message : String(err) }
  startedHere.set(pid, tick)
  if (tickError) tickUnread.set(pid, tickError)
  const file = process.env.WALNUT_REHEARSAL_PIDS
  if (!file) return
  fs.appendFileSync(file, `${JSON.stringify({ pid, tick, ...(tickError ? { tickError } : {}), what, argv, at: new Date().toISOString() })}\n`, { mode: 0o600 })
}
/** The pids whose start key could not be read when they started, and why (recordStart). */
const tickUnread = new Map<number, string>()

/**
 * Every record of $WALNUT_REHEARSAL_PIDS and every start here, by pid, with its start key (null: none recorded, as a walnut program's
 * own line has none). One reader for recordedPids and recordDescendants.
 */
function readRecords(): Map<number, number | null> {
  const out = new Map<number, number | null>(startedHere)
  const file = process.env.WALNUT_REHEARSAL_PIDS
  if (!file) return out
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { /* none yet */ }
  for (const l of text.split('\n')) {
    const p = /"pid":(\d+)/.exec(l); if (!p) continue
    const t = /"tick":(\d+)/.exec(l)
    out.set(Number(p[1]), t ? Number(t[1]) : (out.get(Number(p[1])) ?? null))
  }
  return out
}

/** Every pid this run recorded ($WALNUT_REHEARSAL_PIDS, and the ones started here): the processes of the run, as C0 reads them. */
function recordedPids(): number[] {
  return [...readRecords().keys()]
}

const alive = (pid: number): boolean => { if (!Number.isInteger(pid) || pid <= 1) return false; try { process.kill(pid, 0); return true } catch { return false } }

/** The agent's root (rehearsal (b)), resolved: a pid it signals runs there. Null in rehearsal (a). */
const agentRoot = (() => { const r = process.env.WALNUT_REHEARSAL_ROOT; if (!r) return null; try { return fs.realpathSync(r) } catch { return path.resolve(r) } })()
const underAgentRoot = (pid: number): boolean => {
  if (!agentRoot) return true
  if (usesDarwinProvider()) return underRoot(pid, agentRoot, darwinProvider())
  for (const f of ['cwd', 'exe']) { try { const t = fs.readlinkSync(`/proc/${pid}/${f}`); if (t === agentRoot || t.startsWith(agentRoot + '/')) return true } catch { /* gone or not ours */ } }
  return false
}
/** Does a process under `root` (its cwd or program) listen on 127.0.0.1:`port` or any address here? (the agent's http operation asks only such ports) */
export function rehearsalListens(root: string, port: number): boolean {
  return OPS.listenersUnder(root).some((l) => Number(l.addr.slice(l.addr.lastIndexOf(':') + 1)) === port)
}

/** Still the process that was started here (the same start tick), and on the agent's machine under its root. */
function stillOurs(pid: number): boolean {
  if (!alive(pid)) return false
  // Not knowing is not ours: a start key or a place that cannot be read now (a ps or an lsof that did not run) never lets a
  // signal through, or a pid that ended and was reused would get it. Such a process is left to the cleanup, which reads it again.
  try {
    const known = startedHere.get(pid)
    if (known !== undefined && known !== null && startTick(pid) !== known) return false
    if (known === null && tickUnread.has(pid)) return false
    return underAgentRoot(pid)
  } catch { return false }
}

/**
 * Every process below a process the run recorded (`recorded`: each pid with its start key from $WALNUT_REHEARSAL_PIDS), followed
 * only from a record that is still the process recorded (the same start key) and through every generation, but the ones in
 * `known`, and never into a process `skip` names (nor below it). B's daemon hands its children (host_exec jobs, the standby copy's
 * `walnut standby receive` calls) an env without Walnut's own variables, so they record nothing themselves, and most end before
 * C0's run-pids.sh lists what runs below the records: the agent records them as they run (recordDescendants), and every one is in
 * C0's list (Mac run c7a0ba: 24 bun children of B's daemon, none of them in the run's 2 pids, were denied /private/tmp/open-walnut
 * and counted as no process of the run).
 */
export function descendantsOf<R extends { pid: number; ppid: number; start: number }>(rows: ReadonlyArray<R>, recorded: ReadonlyMap<number, number | null>, known: ReadonlySet<number> = new Set(), skip: (r: R) => boolean = () => false): R[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const roots = new Set([...recorded].filter(([pid, tick]) => tick !== null && byPid.get(pid)?.start === tick).map(([pid]) => pid))
  const out: R[] = []
  const seen = new Set(roots)
  for (let grew = true; grew;) {
    grew = false
    // A pid recorded as another process (another start key, or none: a walnut program's own line) is recorded again (review r3 #4).
    for (const r of rows) if (!seen.has(r.pid) && seen.has(r.ppid) && !skip(r)) { seen.add(r.pid); grew = true; if (!known.has(r.pid) && recorded.get(r.pid) !== r.start) out.push(r) }
  }
  return out
}

/** The programs that run a script named as their next word (`/bin/sh <root>/psbin/ps`, `env VAR=1 bun x.ts`): a script's own name is kept too. */
const SCRIPT_RUNNERS = new Set(['sh', 'bash', 'zsh', 'dash', 'env', 'perl'])
const base = (w: string) => w.slice(w.lastIndexOf('/') + 1)
/**
 * A process's names as the Mac's sandbox log may name it, from its command as ps shows it: its program's file name, and for a shell
 * or env the script or program it runs (macOS may name a script's process by the script). Only the letters run-pids.sh passes on
 * ([A-Za-z0-9._+-]; any other is `_`, as sandbox-denials.sh reads the log's), joined by commas. Empty for an empty command.
 */
export function procNames(cmd: string): string {
  const words = cmd.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return ''
  const out = [base(words[0]!)]
  if (SCRIPT_RUNNERS.has(out[0]!)) { const next = words.slice(1).find((w) => !w.startsWith('-') && !w.includes('=')); if (next) out.push(base(next)) }
  return [...new Set(out.map((n) => n.replace(/[^A-Za-z0-9._+-]/g, '_').slice(0, 64)).filter(Boolean))].join(',')
}

/**
 * One of the agent's own checks, a child of the agent itself (`self`): its process list through psProgram (on a Mac the root's
 * psbin/ps, a /bin/sh script that execs the bun of ps-client.ts), and its lsof runs (lsofCall: a /bin/sh that records its pid in
 * run/check-pids, then lsof). The agent runs them every 2 s (recordDescendants itself lists processes); recorded as descendants they
 * grew the run's pid list by a pid or two a pass, and a pid the Mac gave another process later made that one's denials the run's
 * (review r2 M1). They are counted apart (`check <pid>`), and a job's own ps or lsof (below a job shell, not the agent) stays the run's.
 */
export function agentOwnCheck(r: { ppid: number; cmd?: string }, self: number = process.pid, ps: string = psProgram(), lsof: string = lsofProgram()): boolean {
  if (r.ppid !== self || !r.cmd) return false
  const c = r.cmd.trim()
  const w = c.split(/\s+/)
  if (w[0] === ps || w[0] === lsof || base(w[0]!) === 'lsof') return true
  if (base(w[0]!) === 'sh' && (w[1] === ps || c.startsWith(`${w[0]} -c ${LSOF_RECORDER} `))) return true
  return w.slice(0, 4).some((x) => x.endsWith('/scripts/leader-switch/real/mac/ps-client.ts'))
}

/** The descendants already recorded by recordDescendants, by pid and start key (a pid reused later is a new process). */
const descendantsRecorded = new Set<string>()
/** The names already written for a record (`<pid> <start key> <names>`): each once. */
const namesRecorded = new Set<string>()
/** The run's processes (`<pid> <start key>`) the last pass saw running, and the ones already written as gone. */
let runAlive = new Set<string>()
const goneRecorded = new Set<string>()
/**
 * One pass of the agent's descendant record: each process below a recorded one that is not recorded yet, appended to
 * $WALNUT_REHEARSAL_PIDS as `descendant` with its start key, parent and names (procNames), and the agent's own checks left out
 * (agentOwnCheck). Each record still running as recorded whose names as ps shows them now were not written yet gets a `seen` line
 * with them (a record written by the agent has none; a fork's names change at its exec): run-pids.sh lists an ended record with its
 * names, and sandbox-denials.sh counts a denial of its pid as the run's only by one of them (review r2 M1). A process of the run that
 * the last pass saw running and this one does not (gone, or its pid another process now) gets one `gone` line with `end`, this
 * second: sandbox-denials.sh takes no denial of that pid after it, with a margin (review r3 #6). A process list that
 * cannot be read, or a record that cannot be written, records nothing that pass and logs one line (machine-agent.ts runs it on a
 * timer: it never throws).
 */
export function recordDescendants(list: () => Array<{ pid: number; ppid: number; start: number; cmd?: string }> = () => platformProvider().list()): number {
  const file = process.env.WALNUT_REHEARSAL_PIDS
  if (!file) return 0
  // The whole pass: a process list that cannot be read, or a record that cannot be written, costs one log line, never the agent.
  try {
    const rows = list()
    const recorded = readRecords()
    const fresh = descendantsOf(rows, recorded, new Set(), (r) => agentOwnCheck(r)).filter((r) => !descendantsRecorded.has(`${r.pid} ${r.start}`))
    const at = new Date().toISOString()
    for (const r of fresh) {
      const cmd = (r.cmd ?? '').slice(0, 200)
      const name = procNames(cmd)
      fs.appendFileSync(file, `${JSON.stringify({ pid: r.pid, tick: r.start, what: 'descendant', ppid: r.ppid, ...(name ? { name } : {}), argv: cmd ? [cmd] : [], at })}\n`, { mode: 0o600 })
      descendantsRecorded.add(`${r.pid} ${r.start}`)
      if (name) namesRecorded.add(`${r.pid} ${r.start} ${name}`)
    }
    const now = new Set(rows.map((r) => `${r.pid} ${r.start}`))
    const alive = new Set([...recorded].filter(([pid, tick]) => tick !== null && now.has(`${pid} ${tick}`)).map(([pid, tick]) => `${pid} ${tick}`))
    for (const r of fresh) alive.add(`${r.pid} ${r.start}`)
    const end = Math.floor(Date.now() / 1000)
    for (const k of runAlive) {
      if (now.has(k) || goneRecorded.has(k)) continue
      const [pid, tick] = k.split(' ').map(Number)
      fs.appendFileSync(file, `${JSON.stringify({ pid, tick, what: 'gone', end, at })}\n`, { mode: 0o600 })
      goneRecorded.add(k)
    }
    runAlive = alive
    for (const r of rows) {
      if (!recorded.has(r.pid) || recorded.get(r.pid) !== r.start) continue
      const name = procNames(r.cmd ?? '')
      const key = `${r.pid} ${r.start} ${name}`
      if (!name || namesRecorded.has(key)) continue
      fs.appendFileSync(file, `${JSON.stringify({ pid: r.pid, tick: r.start, what: 'seen', name, at })}\n`, { mode: 0o600 })
      namesRecorded.add(key)
    }
    return fresh.length
  } catch (err) {
    console.error(`machine-agent: the descendant record failed: ${err instanceof Error ? err.message : String(err)}`)
    return 0
  }
}

/**
 * The walnut program a machine's bin holds (writeBin): `exec <bun> <repo>/src/cli.ts "$@"`, with `pin`'s variables set first where
 * the caller's env has none, and, when `pin` names $WALNUT_REHEARSAL_PIDS, its own pid recorded there (exec keeps it). B's daemon
 * runs this program for the standby copy with an env stripped of Walnut's own variables (daemon-standalone.ts plainChildEnv):
 * without the pins its CLI chose the daemon dir from the defaults and stat'ed the production's /tmp/open-walnut (Mac run c7a0ba).
 */
export function walnutProgram(exec: string, cli: string, pin: Readonly<Record<string, string>> = {}): string {
  const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`
  const lines = ['#!/bin/sh']
  for (const [k, v] of Object.entries(pin)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new Error(`walnutProgram: not a variable name: ${k}`)
    lines.push(`if [ -z "\${${k}:-}" ]; then ${k}=${q(v)}; export ${k}; fi`)
  }
  // Its names as the sandbox log may name it: the shell it starts as, then the program it execs (run-pids.sh lists them).
  const names = [...new Set(['sh', exec.slice(exec.lastIndexOf('/') + 1).replace(/[^A-Za-z0-9._+-]/g, '_')])].filter(Boolean).join(',')
  if (pin.WALNUT_REHEARSAL_PIDS) lines.push(`printf '{"pid":%s,"what":"walnut-program","name":"${names}"}\\n' "$$" >> "$WALNUT_REHEARSAL_PIDS" 2>/dev/null || :`)
  lines.push(`exec ${JSON.stringify(exec)} ${JSON.stringify(cli)} "$@"`)
  return `${lines.join('\n')}\n`
}

/** A process of the run: recorded at its start (by this agent or a walnut program of the run), or running under the agent's root. */
export const ofTheRun = (pid: number): boolean => Number.isInteger(pid) && pid > 1 && (readRecords().has(pid) || (alive(pid) && underAgentRoot(pid)))

/** @internal The start records and the signal gate, for tests/scripts/machine-ops-start-record.test.ts. */
export const startRecordForTest = { recordStart, stillOurs, recordedPids }

/**
 * SIGTERM, then SIGKILL after `graceMs`: one pid, never a group, never pid 1 or below or this process, and each
 * signal only while that pid is still the process started here (its start tick; a pid gone and reused is left
 * alone) and, on the other machine, runs under the agent's root.
 */
async function stopOne(pid: number, graceMs: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) throw new Error(`refused to signal pid ${pid}`)
  if (!stillOurs(pid)) return false
  try { process.kill(pid, 'SIGTERM') } catch { return false }
  for (let waited = 0; waited < graceMs && alive(pid); waited += 100) await new Promise((r) => setTimeout(r, 100))
  if (stillOurs(pid)) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  return true
}

/** The signals a rehearsal sends as a fault: a crash, a machine asleep, and its waking. */
const FAULT_SIGNALS = new Set(['SIGKILL', 'SIGSTOP', 'SIGCONT'])

/**
 * One fault signal to one process an operation of this process started (recorded at its start, startedHere), while it
 * is still that process; never a group, never pid 1 or below, never by name. Throws with the reason when refused.
 */
function faultSignal(pid: number, sig: string): true {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) throw new Error(`refused to signal pid ${pid}`)
  if (!FAULT_SIGNALS.has(sig)) throw new Error(`refused the signal ${sig}: only ${[...FAULT_SIGNALS].join(', ')}`)
  if (!startedHere.has(pid)) throw new Error(`refused to signal pid ${pid}: no operation here started it`)
  if (!stillOurs(pid)) throw new Error(`refused to signal pid ${pid}: it is gone, or no longer the process started here`)
  process.kill(pid, sig as NodeJS.Signals)
  return true
}

/**
 * A log line's time is when it was written, a little after its batch ended: a batch's start is taken this much
 * earlier still, so one that began just before `since` is never counted as begun after it (review round 1).
 */
const LOG_SLACK_MS = 1_000
type CommittedBatch = { start: number; end: number; batch: number; ms: number; sentBytes: number }
/** What has been read of each log file: its bytes so far (a whole line each) and the batches in them. */
const batchLogRead = new Map<string, { bytes: number; batches: CommittedBatch[] }>()

/** A machine's server log files, oldest first (its daemon dir's open-walnut-<day>.log). */
function serverLogFiles(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^open-walnut-.*\.log$/.test(n)).sort().map((n) => path.join(dir, n)) : []
}

/** The pid of session `sid`'s CLI in a rehearsal daemon's registry (a daemon program: its runtime dir), or null. */
function cliPidOf(daemonDir: string, sid: string): number | null {
  let doc: unknown
  try { doc = JSON.parse(fs.readFileSync(programRegistryFile(daemonDir), 'utf8')) } catch { return null }
  let found: number | null = null
  const walk = (x: unknown, key?: string): void => {
    if (found !== null || !x || typeof x !== 'object') return
    const o = x as Record<string, unknown>
    if ((o.sid === sid || o.sessionId === sid || o.id === sid || key === sid) && typeof o.pid === 'number') { found = o.pid; return }
    for (const [k, v] of Object.entries(o)) walk(v, Array.isArray(x) ? undefined : k)
  }
  walk(doc)
  return found
}

/** A process's env as the kernel holds it (Linux), or null where there is no /proc. */
function envOfPid(pid: number | null | undefined): Record<string, string> | null {
  if (!pid) return null
  try {
    const env: Record<string, string> = {}
    for (const kv of fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')) {
      const i = kv.indexOf('=')
      if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1)
    }
    return env
  } catch { return null }
}

export interface SideCall { method: 'runningServer' | 'standbyServer' | 'stopServer' | 'startServer' | 'startStandby'; args?: unknown[] }

/**
 * The operations. Each takes JSON arguments and returns a JSON value (a Map comes back as its entries); an error
 * comes back as an error with its message.
 */
/**
 * The wall clock at its next millisecond edge: Date.now() is whole milliseconds, so it is waited on (at most 1 ms) until
 * it steps; at that instant its value is exact to the loop's own few microseconds.
 */
export function wallAtEdge(): number {
  const w0 = Date.now()
  let w = w0
  while (w === w0) w = Date.now()
  return w
}

/**
 * This account's Walnut-shaped processes that are not the rehearsal's (real/snapshot.sh's twin, from `ps` and `lsof` or /proc), one
 * line each: what a change of the machine's production is judged on (production-watch.ts). Never sent off the machine as it is: the
 * watch judges it here (mac-watch.ts).
 */
function machineSnapshot(root: string, also: string[] = []): string {
  const provider = platformProvider()
  const rows = provider.list()
  const uid = process.getuid?.() ?? -1
  const resolved = (() => { try { return fs.realpathSync(root) } catch { return path.resolve(root) } })()
  const cand = rows.filter((r) => r.uid === uid && kindOf(r.cmd.slice(0, 300)))
  return snapshotFromRows(rows, { uid, selfPid: process.pid, root: resolved, also, paths: provider.paths(cand.map((r) => r.pid)) })
}

/** The agent's one watch, over this machine and the agent's root (mac-watch.ts). */
let watch: ReturnType<typeof macWatch> | null = null
function agentWatch(): ReturnType<typeof macWatch> {
  const root = process.env.WALNUT_REHEARSAL_ROOT
  if (!root) throw new Error('the watch runs only in an agent of a rehearsal root')
  return (watch ??= macWatch({
    root, uid: process.getuid?.() ?? -1,
    snapshot: (also) => machineSnapshot(root, also),
    rows: () => platformProvider().list(),
    listening: (pids) => (pids.length ? new Set(platformProvider().listeners(pids).map((l) => l.pid)) : new Set()),
    gate: () => { try { return fs.readFileSync(path.join(root, MAC_GATE_IN_ROOT), 'utf8') } catch { return null } },
    keep: (name, text, append) => { const f = path.join(root, 'run', name); if (append) fs.appendFileSync(f, text, { mode: 0o600 }); else fs.writeFileSync(f, text, { mode: 0o600 }) },
  }))
}

export const OPS = {
  // ---- files ----
  text: (p: string): string | null => { try { return fs.readFileSync(p, 'utf8') } catch { return null } },
  exists: (p: string): boolean => fs.existsSync(p),
  ls: (p: string): string[] | null => { try { return fs.readdirSync(p) } catch { return null } },
  /** The permission bits, or null when there is nothing there. */
  mode: (p: string): number | null => { try { return fs.statSync(p).mode & 0o7777 } catch { return null } },
  write: (p: string, content: string): void => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content) },
  mkdir: (p: string): void => { fs.mkdirSync(p, { recursive: true }) },
  rename: (from: string, to: string): void => fs.renameSync(from, to),
  rm: (p: string): void => removeTreeSync(p),
  chmod: (p: string, mode: number): void => fs.chmodSync(p, mode),
  /** `bytes` random bytes written over `p` at `offset` (a database broken on purpose). */
  corrupt: (p: string, offset: number, bytes: number): void => {
    const fd = fs.openSync(p, 'r+')
    try { fs.writeSync(fd, randomBytes(bytes), 0, bytes, offset) } finally { fs.closeSync(fd) }
  },
  /** `count` files of `bytesEach` random bytes under `dir` (`<prefix>-<i>.bin`), made on this machine. */
  /**
   * Files of random bytes, written 4 MiB at a time without holding the event loop: in rehearsal (a) and on A in
   * (b) this runs in the driver, whose proxies carry the doors and links (a synchronous 1.2 GB write stalled them
   * long enough for the leader to lose its permission: no witness door answered in time).
   */
  randomFiles: async (dir: string, count: number, bytesEach: number, prefix: string): Promise<void> => {
    await fs.promises.mkdir(dir, { recursive: true })
    const chunk = Buffer.alloc(4 * 1_048_576)
    for (let i = 0; i < count; i++) {
      const f = await fs.promises.open(path.join(dir, `${prefix}-${i}.bin`), 'w')
      try {
        for (let left = bytesEach; left > 0; left -= chunk.length) {
          const part = left >= chunk.length ? chunk : chunk.subarray(0, left)
          await new Promise<void>((resolve, reject) => randomFill(part, (err) => (err ? reject(err) : resolve())))
          await f.write(part)
        }
      } finally {
        await f.close()
      }
    }
  },
  /** `git <args>` in `cwd`; its stdout, or an error with its stderr. */
  git: (cwd: string, args: string[]): Promise<string> => new Promise((resolve, reject) => execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 },
    (err, stdout, stderr) => (err ? reject(new Error(`git ${args.join(' ')}: ${stderr || err.message}`)) : resolve(stdout)))),

  // ---- the product's readers of a machine's records ----
  readMayAct: async (home: string) => (await import('../../src/core/leader/switch/records.js')).readMayAct(home),
  readMarker: async (home: string) => (await import('../../src/core/leader/switch/records.js')).readMarker(home),
  /** The Walnut id a data home holds (device-store.ts instanceIdAt), read on the machine the home is on. */
  instanceIdAt: async (home: string) => (await import('../../src/core/device-store.js')).instanceIdAt(home),
  /** Every machine that led before a switch into a home, newest first (machine-facts records, plugins-on-hosts.ts), read on the machine the home is on. */
  formerLeaderHosts: async (home: string) => (await import('../../src/core/plugins/plugins-on-hosts.js')).readFormerLeaderHosts(home),
  readSwitchState: async (home: string) => (await import('../../src/core/leader/switch/flow.js')).readSwitchState(home),
  readSwitchOutcome: async (home: string) => (await import('../../src/core/leader/switch/flow.js')).readSwitchOutcome(home),
  readTargetState: async (dir: string, id: string) => (await import('../../src/core/leader/switch/flow.js')).readTargetState(dir, id),
  targetJobRunning: async (dir: string, id: string) => (await import('../../src/core/leader/switch/target-job.js')).targetJobRunning(dir, id),
  /** The takeovers a home records (takeover-job.ts: the new leader's `cache/leader-takeover/<id>/takeover.json`). */
  readTakeovers: async (home: string) => (await import('../../src/core/leader/switch/takeover-job.js')).readTakeovers(home),
  /** What the new leader read and settled of the old leader's tail (takeover-settle.ts), or null. */
  readSettledTail: async (home: string, id: string) => (await import('../../src/core/leader/switch/takeover-settle.js')).readSettledTail(home, id),
  /** The old leader's tail of takeover `id`, as its standby saved it in its standby folder (takeover-tail.ts), or null. */
  readTakeoverTail: async (dir: string, id: string) => {
    const [{ readSwitchFile }, { tailName }] = await Promise.all([import('../../src/core/leader/switch/ticket.js'), import('../../src/core/leader/switch/takeover-tail.js')])
    return readSwitchFile<import('../../src/core/leader/switch/takeover-tail.js').TakeoverTail>(dir, tailName(id))
  },
  /** A home's snapshot by the manifest's classes (home-kept.ts), as its entries. */
  snapshotHome: async (home: string) => [...(await (await import('../../src/core/home-manifest/home-kept.js')).snapshotHome(home))],
  standbyStatus: async (dir: string) => (await import('../../src/core/standby/index.js')).standbyStatus(dir),
  batchUnderWay: async (dir: string, landedAt: string | null) => (await import('../../src/core/standby/index.js')).batchUnderWay(dir, landedAt),
  /**
   * The batches a leader's standby runner made current ("standby: batch committed" in its server's log, in its
   * daemon dir `logDir`): start, end, time. Each file is read on from where the last read in this process ended
   * (a wait polls this for up to an hour on a large home).
   */
  committedBatches: (logDir: string): CommittedBatch[] => {
    const out: CommittedBatch[] = []
    for (const f of serverLogFiles(logDir)) {
      const seen = batchLogRead.get(f) ?? { bytes: 0, batches: [] }
      let size = 0
      try { size = fs.statSync(f).size } catch { continue }
      if (size < seen.bytes) { seen.bytes = 0; seen.batches = [] }
      if (size > seen.bytes) {
        const fd = fs.openSync(f, 'r')
        try {
          const buf = Buffer.alloc(size - seen.bytes)
          fs.readSync(fd, buf, 0, buf.length, seen.bytes)
          const text = buf.toString('utf8')
          // Up to the last whole line: a line still being written is read next time.
          const whole = text.lastIndexOf('\n') + 1
          seen.bytes += Buffer.byteLength(text.slice(0, whole))
          for (const line of text.slice(0, whole).split('\n')) {
            if (!line.includes('"standby: batch committed"')) continue
            try {
              const l = JSON.parse(line) as { time: string; batch?: number; totalMs?: number; sentBytes?: number }
              const end = Date.parse(l.time)
              const ms = Number(l.totalMs)
              if (Number.isFinite(end) && Number.isFinite(ms) && typeof l.batch === 'number') seen.batches.push({ start: end - ms - LOG_SLACK_MS, end, batch: l.batch, ms, sentBytes: Number(l.sentBytes) || 0 })
            } catch { /* not a log line */ }
          }
        } finally {
          fs.closeSync(fd)
        }
        batchLogRead.set(f, seen)
      }
      out.push(...seen.batches)
    }
    return out
  },
  /** A machine's server log (its daemon dir's files), parsed; `match`: only the lines whose text matches this regex. */
  serverLog: (logDir: string, match?: string): Array<Record<string, unknown>> => {
    const re = match ? new RegExp(match) : null
    return serverLogFiles(logDir).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').flatMap((l) => {
      if (re && !re.test(l)) return []
      try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] }
    }))
  },
  /** The new leader's home scanned for paths of the old machine (home-paths.ts), judged by the rule table: what is left that no rule keeps. */
  oldPathsLeft: async (o: { fromHome: string; toHome: string; fromAccount?: string; toAccount?: string }) => {
    const { describeHit, judgePathHits, pathRoots, scanHomePaths } = await import('../../src/core/leader/switch/home-paths.js')
    const { homePathRules } = await import('../../src/core/leader/switch/home-path-rules.js')
    const scan = scanHomePaths(o.toHome, pathRoots(o))
    const j = judgePathHits(scan.hits, homePathRules())
    return { files: scan.files, ms: scan.ms, keptRules: [...new Set(j.kept.map((k) => k.rule))], keptCount: j.kept.length, left: [...j.notRewritten.map((x) => x.hit), ...j.unknown].map(describeHit) }
  },
  cliPidOf,
  envOfPid,
  alive: (pid: number): boolean => alive(pid),
  /**
   * What pid `pid` is now, for a check that finds it still answering: gone, or its state (Z a zombie), parent, thread
   * group (another process's thread when not `pid`), start tick against the one recorded at its start here, command.
   */
  procInfo: (pid: number): string => {
    if (!alive(pid)) return `pid ${pid}: gone`
    const status = (() => { try { return fs.readFileSync(`/proc/${pid}/status`, 'utf8') } catch { return '' } })()
    const field = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(status)?.[1]?.trim() ?? '?'
    const cmd = (() => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim().slice(0, 160) } catch { return '?' } })()
    const known = startedHere.get(pid)
    // Each thread's state and where in the kernel it waits (a thread in D holds a killed process up), and the parent's
    // state (a zombie stays until its parent reaps it).
    const threads = (() => {
      try {
        const tids = fs.readdirSync(`/proc/${pid}/task`)
        const by = new Map<string, number>()
        for (const t of tids) {
          const tst = (() => { try { const s = fs.readFileSync(`/proc/${pid}/task/${t}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2, s.lastIndexOf(')') + 3) } catch { return '?' } })()
          const wchan = (() => { try { return fs.readFileSync(`/proc/${pid}/task/${t}/wchan`, 'utf8').trim() || '0' } catch { return '?' } })()
          by.set(`${tst}@${wchan}`, (by.get(`${tst}@${wchan}`) ?? 0) + 1)
        }
        return `${tids.length} thread(s): ${[...by].map(([k, n]) => `${n}x ${k}`).join(', ')}`
      } catch { return 'threads ?' }
    })()
    const ppid = Number(field('PPid'))
    const parent = Number.isInteger(ppid) && ppid > 0 ? (() => { try { const s = fs.readFileSync(`/proc/${ppid}/stat`, 'utf8'); return `${s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'))} ${s.slice(s.lastIndexOf(')') + 2, s.lastIndexOf(')') + 3)}${ppid === process.pid ? ' (this process)' : ''}` } catch { return 'gone' } })() : '-'
    return `pid ${pid}: state ${field('State')}, ppid ${field('PPid')} (${parent}), tgid ${field('Tgid')}, sigpnd ${field('SigPnd')}/${field('ShdPnd')}, ${threads}, start tick ${(() => { try { return startTick(pid) } catch (err) { return `unread (${(err as Error).message})` } })()}${known === undefined ? ' (not started here)' : ` (recorded ${known}: ${startTick(pid) === known ? 'the same process' : 'another process'})`}, cmd ${cmd || '(none)'}`
  },
  /**
   * Which daemon shape the servers of one machine ran, from their own logs (every server and standby of a
   * machine logs into its daemon dir): how many times a server started the daemon in its own process, and how
   * many times one used a daemon program (its `local daemon ready` with a port).
   */
  daemonShapes: (daemonDir: string): { inProcess: number; program: number } => {
    let inProcess = 0
    let program = 0
    for (const f of serverLogFiles(daemonDir)) {
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        if (line.includes('"message":"in-process daemon started"')) inProcess++
        else if (line.includes('"message":"local daemon ready"') && /"port":\d+/.test(line)) program++
      }
    }
    return { inProcess, program }
  },
  /** The processes of this account whose cwd is one of `roots` or under it (src/lib/home-processes.ts): pid, name, cwd. None whose folder is not known. */
  processesIn: async (roots: string[]) => (await (await import('../../src/lib/home-processes.js')).processesInFolders(roots)).filter((p) => !p.unread),
  /** A file's size in bytes, or null. */
  /** Bytes of every file under `dir` (lstat sizes, symlinks not followed): the home a standby copy has to carry. */
  treeBytes: (dir: string): number => {
    let total = 0
    const walk = (d: string): void => {
      let entries: fs.Dirent[] = []
      try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        const f = path.join(d, e.name)
        if (e.isDirectory()) walk(f)
        else { try { total += fs.lstatSync(f).size } catch { /* gone meanwhile */ } }
      }
    }
    walk(dir)
    return total
  },
  size: (p: string): number | null => { try { return fs.statSync(p).size } catch { return null } },
  /** The door port a machine's daemon publishes now (daemon.port), or null. */
  daemonPort: (daemonDir: string): number | null => {
    try {
      const port = Number(fs.readFileSync(path.join(daemonDir, 'daemon.port'), 'utf8').trim())
      return Number.isInteger(port) && port > 0 ? port : null
    } catch { return null }
  },
  /** Does the CLI transcript of session `sid` under `accountHome`'s .claude/projects hold `text`? */
  transcriptHas: (accountHome: string, sid: string, text: string): boolean => {
    const projects = path.join(accountHome, '.claude', 'projects')
    let dirs: string[] = []
    try { dirs = fs.readdirSync(projects) } catch { return false }
    return dirs.some((d) => { try { return fs.readFileSync(path.join(projects, d, `${sid}.jsonl`), 'utf8').includes(text) } catch { return false } })
  },
  /** One request over this machine's leader relay socket (leader-relay.ts), as a command there makes it. */
  relay: async (sock: string, method: string, route: string, body: unknown, timeoutMs: number) => {
    const { relayRequest, relaySocketOpener } = await import('../../src/core/leader/switch/leader-relay.js')
    return relayRequest(relaySocketOpener(sock), method, route, body, timeoutMs).catch((err: Error) => ({ status: 0, json: { why: err.message } }))
  },
  /** Which machine answers over this machine's leader relay socket (its whoami), or null. */
  relayMachine: async (sock: string) => {
    const { relayMachine, relaySocketOpener } = await import('../../src/core/leader/switch/leader-relay.js')
    return relayMachine(relaySocketOpener(sock)).catch(() => null)
  },

  /**
   * Every TCP port a process under `root` listens on (its cwd or program there, /proc), with the address: what the
   * rehearsal's processes open on this machine's network. Linux only (elsewhere none).
   */
  listenersUnder: (root: string): Array<{ pid: number; addr: string; cmd: string }> => {
    if (usesDarwinProvider()) return listenersUnderRoot((() => { try { return fs.realpathSync(root) } catch { return path.resolve(root) } })(), darwinProvider(), { given: root, recorded: recordedPids() })
    if (process.platform !== 'linux') return []
    // The resolved root: /proc gives a process's cwd and program resolved.
    const r = (() => { try { return fs.realpathSync(root) } catch { return path.resolve(root) } })()
    const under = (p: string | null) => !!p && (p === r || p.startsWith(`${r}${path.sep}`))
    const byInode = tcpListeners()
    const out: Array<{ pid: number; addr: string; cmd: string }> = []
    for (const e of fs.readdirSync('/proc')) {
      const pid = Number(e)
      if (!Number.isInteger(pid)) continue
      const link = (n: string) => { try { return fs.readlinkSync(`/proc/${pid}/${n}`) } catch { return null } }
      if (!under(link('cwd')) && !under(link('exe'))) continue
      let fds: string[] = []
      try { fds = fs.readdirSync(`/proc/${pid}/fd`) } catch { continue }
      const cmd = (() => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim().slice(0, 160) } catch { return '' } })()
      for (const fd of fds) {
        const m = /^socket:\[(\d+)\]$/.exec(link(`fd/${fd}`) ?? '')
        const addr = m ? byInode.get(m[1]!) : undefined
        if (addr) out.push({ pid, addr, cmd })
      }
    }
    return out
  },
  /** This machine's clock (ms). */
  now: (): number => Date.now(),
  /** An answer at once: the round trip of the dialed-in agent (real/mac: the one thing `true` was over ssh). */
  ping: (): number => Date.now(),
  /**
   * The Mac's production watch and dialog watch, judged here (mac-watch.ts): only whitelisted fields come back, never a command line.
   * The before is the GO gate the operator staged in the root (the real Mac), or a snapshot now (the fake Mac).
   */
  watchStart: (o?: WatchStartArgs): WatchAnswer => agentWatch().watchStart(o),
  watchSample: (): WatchAnswer => agentWatch().watchSample(),
  dialogWatch: (): Promise<DialogAnswer[]> => agentWatch().dialogWatch(),
  /** This machine's addresses other than loopback (the NAT evidence: this computer's dials to them). */
  addresses: async (): Promise<string[]> => (await import('./isolation.js')).nonLoopbackAddresses(),
  /**
   * One change of the master's tunnels (dial mode, machine-agent.ts): `ssh -S <root>/run/c -O forward|cancel <spec>`, only a
   * spec the staged plan names (mac-dial.ts validateTunnelSpec), no ssh config read, nothing but the master's control socket.
   */
  tunnel: async (op: TunnelOp, spec: string[]): Promise<{ ok: boolean; why: string }> => {
    const root = process.env.WALNUT_REHEARSAL_ROOT
    if (!root) throw new Error('tunnel: only an agent of a rehearsal root runs it')
    const plan = JSON.parse(fs.readFileSync(path.join(root, 'run', 'plan.json'), 'utf8')) as DialPlan
    const c = tunnelCommand(plan, op, spec)
    return await new Promise((resolve) => execFile(c.file, c.args, { timeout: 15_000 }, (err, _out, stderr) => resolve(err ? { ok: false, why: (stderr || err.message).trim().slice(0, 300) } : { ok: true, why: '' })))
  },
  /** This machine's wall clock (Date.now's) at its next millisecond edge: a reading true to a few microseconds (clocks.ts). */
  wallEdge: (): number => wallAtEdge(),
  // ---- processes ----
  /** This machine's runtime and checkout: what its servers run. */
  runtime: (): { bun: string; repo: string } => ({ bun: process.execPath, repo: REPO }),
  /** `walnut <args>` with the home `home`, as its own process here; its exit and output. */
  cli: (home: string, args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; signal: string | null; out: string }> => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(REPO, 'src/cli.ts'), ...args], { env: { ...withoutOwnKills(), OPEN_WALNUT_HOME: home, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    recordStart('cli', child.pid, ['walnut', ...args])
    let out = ''
    child.stdout.on('data', (d) => { out += String(d) })
    child.stderr.on('data', (d) => { out += String(d) })
    child.on('exit', (code, signal) => resolve({ code, signal, out }))
  }),
  /** The switch's own side of machine `m` on this computer (side.ts LocalSide), one method. */
  side: async (m: MachinePlace, call: SideCall) => {
    const { LocalSide } = await import('../../src/core/leader/switch/side.js')
    const s = new LocalSide(m)
    const args = call.args ?? []
    switch (call.method) {
      case 'runningServer': return s.runningServer()
      case 'standbyServer': { const x = s.standbyServer(); return x ? { pid: x.pid } : null }
      case 'stopServer': return s.stopServer(args[0] as number | undefined)
      case 'startServer': { const r = await s.startServer(args[0] as 'leader' | 'trial', args[1] as number | undefined); recordStart('server', r.pid, m.start ?? []); return r }
      case 'startStandby': { const r = await s.startStandby(args[0] as number | undefined); recordStart('standby', r.pid, m.start ?? []); return r }
    }
    throw new Error(`no side method ${String(call.method)}`)
  },
  /**
   * Machine `m`'s server started by hand, as a person (or a launcher) would: detached, its log in the machine's
   * folder (`<dir>/by-hand-<label>.log`), never in the home. Its pid; the caller waits for it to answer.
   */
  byHandStart: (m: MachinePlace & { dir: string }, label: string): { pid: number; log: string } => {
    const log = path.join(m.dir, `by-hand-${label}.log`)
    const fd = fs.openSync(log, 'a', 0o600)
    const cmd = m.start!
    const child = spawn(cmd[0]!, cmd.slice(1), { env: { ...process.env, ...m.env, OPEN_WALNUT_HOME: m.home }, detached: true, stdio: ['ignore', fd, fd] })
    fs.closeSync(fd)
    child.unref()
    recordStart('by-hand', child.pid, cmd)
    return { pid: child.pid!, log }
  },
  /** SIGTERM, then SIGKILL after `graceMs`: one pid (never a group, never 1 or below). Whether it was alive. */
  stopPid: (pid: number, graceMs = 30_000): Promise<boolean> => stopOne(pid, graceMs),
  /** A fault: SIGKILL, SIGSTOP or SIGCONT to one process an operation here started, while it still is that one (faultSignal). */
  signal: (pid: number, sig: 'SIGKILL' | 'SIGSTOP' | 'SIGCONT'): true => faultSignal(pid, sig),
  /** A program that is no Walnut session, at work in `dir` (a person's shell in the data home): sleeps, then ends. Its pid. */
  startIdleIn: (dir: string, seconds: number): number => {
    const child = spawn('/bin/sleep', [String(seconds)], { cwd: dir, detached: true, stdio: 'ignore' })
    child.unref()
    recordStart('idle', child.pid, ['sleep', String(seconds)])
    return child.pid!
  },
  /**
   * `walnut leader watch --standby-dir <standbyDir>` on this machine, as its service would run it: the machine's env,
   * no home of this Walnut (OPEN_WALNUT_HOME a folder of its own, `<dir>/watch-home`), its output in
   * `<dir>/leader-watch.log`. Kept here: its handle (stopKept ends it), its pid and its log.
   */
  startWatch: (o: { dir: string; standbyDir: string; env: Record<string, string> }): { handle: string; pid: number; log: string } => {
    const log = path.join(o.dir, 'leader-watch.log')
    const fd = fs.openSync(log, 'a', 0o600)
    const argv = [path.join(REPO, 'src/cli.ts'), 'leader', 'watch', '--standby-dir', o.standbyDir]
    const child = spawn(process.execPath, argv, { env: { ...process.env, ...o.env, OPEN_WALNUT_HOME: path.join(o.dir, 'watch-home') }, detached: true, stdio: ['ignore', fd, fd] })
    fs.closeSync(fd)
    child.unref()
    recordStart('watch', child.pid, ['walnut', ...argv.slice(1)])
    const pid = child.pid!
    const handle = `watch-${nextHandle++}`
    kept.set(handle, { pid, stop: async () => { await stopOne(pid, 5_000).catch(() => {}) }, log: () => { try { return fs.readFileSync(log, 'utf8') } catch { return '' } } })
    return { handle, pid, log }
  },
  /**
   * The mock Claude CLI and a refusing ssh in `bin` (replica-cluster.ts writeStubBin), and `walnut-rehearsal`: this
   * machine's walnut program. `walnut`: the same program as `walnut` too, the name a daemon's standby watch looks for
   * on its PATH (daemon-standby-watch.ts).
   */
  writeBin: async (bin: string, o: { profileHome?: string; walnut?: boolean; pin?: Record<string, string> } = {}): Promise<void> => {
    const { writeStubBin } = await import('../../tests/helpers/replica-cluster.js')
    writeStubBin(bin)
    // This machine's daemon dir (and B's run env) pinned for a caller whose env has none (walnutProgram).
    const program = walnutProgram(process.execPath, path.join(REPO, 'src', 'cli.ts'), o.pin)
    fs.writeFileSync(path.join(bin, 'walnut-rehearsal'), program, { mode: 0o755 })
    if (o.walnut) fs.writeFileSync(path.join(bin, 'walnut'), program, { mode: 0o755 })
    // A host's commands run through the login shell (host-exec-core.ts loginPath), whose system profile may set
    // PATH afresh (Debian's /etc/profile does): the machine HOME's own profiles put this bin first again, as a
    // user's profile puts ~/bin on PATH, so `walnut-rehearsal` (standby.walnut, the same word on both machines) is found.
    if (o.profileHome) {
      const line = `PATH=${JSON.stringify(bin)}:"$PATH"; export PATH\n`
      for (const f of ['.profile', '.bash_profile', '.zprofile']) fs.writeFileSync(path.join(o.profileHome, f), line)
    }
  },
  /** This machine's daemon (the built standalone twin, replica-cluster.ts startHostDaemon): kept here, its handle. */
  startDaemon: async (o: { dir: string; home: string; bin: string; env: Record<string, string> }): Promise<{ handle: string; port: number; pid: number }> => {
    const { startHostDaemon } = await import('../../tests/helpers/replica-cluster.js')
    const d = await startHostDaemon('standalone', o.dir, o.home, o.bin, true, { env: o.env })
    recordStart('daemon', d.pid, [`daemon-${process.platform}-${process.arch}`, '--start'])
    const handle = keep('daemon', { pid: d.pid, stop: async () => { await stopOne(d.pid, 10_000).catch(() => {}) } })
    return { handle, port: d.port, pid: d.pid }
  },
  ...launcherOps({ keep, stopKept, recordStart, stopOne, listenersUnder: (root: string): Array<{ pid: number; addr: string }> => OPS.listenersUnder(root) }),
  /** This machine's host replica serving its witness's direct door (witness-machines.ts startHostReplicaDoor): kept here, its handle. */
  startService: async (o: { base: string; machineDir: string; machineId: string; walnutId: string; witness: string; env?: Record<string, string> }): Promise<{ handle: string; port: number; pid: number }> => {
    const { startHostReplicaDoor } = await import('../../tests/helpers/witness-machines.js')
    // On the other machine (rehearsal (b)) nothing signals a group: the replica alone, its children left to the cleanup.
    const r = await startHostReplicaDoor({ ...o, ...(agentRoot ? { pidOnly: true } : {}) })
    recordStart('service', r.proc.pid, ['walnut', 'web', '--replica', '--dev'])
    const pid = r.proc.pid!
    const handle = keep('service', { pid, stop: agentRoot ? async () => { await stopOne(pid, 10_000).catch(() => {}) } : r.stop, log: r.log })
    return { handle, port: r.port, pid: r.proc.pid! }
  },
  /**
   * Rehearsal (b)'s setup-only link to this machine's witness (w-b): the leader door of a host's service over its
   * witness root (witness-machines.ts startWitnessMachine), in this process, on a loopback port. A host replica's
   * witness is set up only over a link to its service (no setup route on its door), so the leader's one-time
   * `witnesses init` reaches it here; the world closes it right after, and every permit round after that reaches
   * the witness through its door. Kept here, its handle.
   */
  startSetupWitness: async (o: { host: string; root: string }): Promise<{ handle: string; port: number }> => {
    const { startWitnessMachine } = await import('../../tests/helpers/witness-machines.js')
    const m = await startWitnessMachine({ host: o.host, root: o.root, walnutId: null })
    const handle = keep('setup-witness', { pid: process.pid, stop: async () => { setupWitnesses.delete(handle); await m.close() } })
    setupWitnesses.set(handle, m)
    return { handle, port: m.port }
  },
  /** The Walnut the setup-only link answers (known after A's first boot). */
  setSetupWitnessWalnut: (handle: string, walnutId: string): void => { const m = setupWitnesses.get(handle); if (m) m.walnutId = walnutId },
  /** The output a kept process wrote so far. */
  keptLog: (handle: string): string => kept.get(handle)?.log?.() ?? '',
  /** Stop a kept process. */
  stopKept,
  /**
   * One HTTP request on THIS machine's loopback (the Mac shape of rehearsal (b): B's server port is tunnelled to nobody,
   * so the driver reaches B's API through the agent). The host is not an argument: 127.0.0.1 only; the path is a path
   * on that server, never an address; a redirect is not followed (it would leave that server); the answer is the status,
   * the headers and the body text. On another machine (the agent has a root) the port must be one a process of the
   * rehearsal listens on: nothing else of that account is ever asked. A connection that fails is an error, as a fetch's is.
   */
  http: async (o: { port: number; method: string; path: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }): Promise<{ status: number; body: string; headers: Array<[string, string]> }> => {
    if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error(`http: refused port ${String(o.port)}`)
    if (typeof o.path !== 'string' || !o.path.startsWith('/') || o.path.startsWith('//')) throw new Error(`http: refused path ${JSON.stringify(o.path)}: a path on that server only`)
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(o.method)) throw new Error(`http: refused method ${String(o.method)}`)
    if (agentRoot && !rehearsalListens(agentRoot, o.port)) throw new Error(`http: refused port ${o.port}: no process of the rehearsal under ${agentRoot} listens on it`)
    const res = await fetch(`http://127.0.0.1:${o.port}${o.path}`, {
      method: o.method, redirect: 'manual', ...(o.headers ? { headers: o.headers } : {}), ...(o.body === undefined ? {} : { body: o.body }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
    })
    return { status: res.status, body: await res.text(), headers: [...res.headers.entries()] }
  },
  /**
   * "Nobody can dial this machine's processes" (isolation.ts): through each non-loopback address of this machine a
   * connect to each port its processes listen on, and on 127.0.0.1 a connect to each port that must have no listener.
   * Reads and connects only; every connect goes to this machine itself.
   */
  probeIsolation: async (o: { listening: number[]; loopbackPorts: number[]; timeoutMs?: number; addresses?: string[]; inspect?: string[] }) => (await import('./isolation.js')).probeIsolation(o),
  /** One connect to 127.0.0.1:`port` on THIS machine (isolation.ts tryConnect): whether the way to it is up. */
  connects: async (port: number, timeoutMs?: number) => (await import('./isolation.js')).tryConnect('127.0.0.1', port, timeoutMs),
  /** Stop every kept process (the agent's end). */
  stopAllKept: async (): Promise<void> => { for (const h of [...kept.keys()]) { const k = kept.get(h); kept.delete(h); await k?.stop().catch(() => {}) } },
  // ---- the org-node rehearsals' own (machine-ops-faults.ts) ----
  ...FAULT_OPS,
} as const

export type Ops = typeof OPS
export type OpName = keyof Ops
/** An operation's answer, as it comes back (awaited). */
export type OpResult<K extends OpName> = Awaited<ReturnType<Ops[K]>>

/** Run one operation here. */
/**
 * The operations that write on the machine, and which of their arguments name a place there: on another machine
 * (rehearsal (b): machine-agent.ts) each such place must be inside the rehearsal root, else the operation is refused.
 * A path built from the other machine's folders and sent here (a gate of A written on B) lands outside B's root: the
 * class this refuses. Index: a top-level argument; key: a field of a top-level object argument.
 */
export const WRITES: Partial<Record<OpName, Array<number | `${number}.${string}`>>> = {
  write: [0], mkdir: [0], rename: [0, 1], rm: [0], chmod: [0], corrupt: [0], randomFiles: [0], startIdleIn: [0],
  git: [0], cli: [0], writeBin: [0, '1.profileHome'], byHandStart: ['0.dir', '0.home'],
  startDaemon: ['0.dir', '0.home', '0.bin'], startService: ['0.base', '0.machineDir'], startSetupWitness: ['0.root'],
  // A signal goes only to a process whose HOME is under `under` (machine-ops-faults.ts): on another machine that
  // folder must be inside the root too, so no signal reaches a process outside the rehearsal.
  pausePid: [1], resumePid: [1], endPid: [1], pauseAtNewSession: ['0.under'],
}
/** Each place a writing operation names outside `root` (none: it may run). */
export function placesOutside(name: string, args: unknown[], root: string): string[] {
  const at = WRITES[name as OpName]
  if (!at) return []
  const r = path.resolve(root)
  const out: string[] = []
  for (const a of at) {
    const [i, key] = String(a).split('.') as [string, string | undefined]
    const arg = args[Number(i)]
    const v = key ? (arg && typeof arg === 'object' ? (arg as Record<string, unknown>)[key] : undefined) : arg
    if (v === undefined || v === null) continue
    const p = typeof v === 'string' ? path.resolve(v) : ''
    if (!p || (p !== r && !p.startsWith(`${r}${path.sep}`))) out.push(`${name} ${key ?? `argument ${i}`}: ${String(v)}`)
  }
  return out
}

export async function runOp<K extends OpName>(name: K, args: Parameters<Ops[K]>): Promise<OpResult<K>> {
  const f = OPS[name] as (...a: unknown[]) => unknown
  if (typeof f !== 'function') throw new Error(`no operation ${String(name)}`)
  return (await f(...args)) as OpResult<K>
}


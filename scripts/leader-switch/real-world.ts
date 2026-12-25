/**
 * Rehearsal (b)'s world (docs/reference/leader-switch.md, "Rehearsal (b)"): machine B on ANOTHER computer, A, H and
 * the companion here in the dev container, every link between the two an ssh tunnel (transport.ts), synthetic
 * homes only. It is remote-world.ts's world with B's placement: B's processes run there through machine-agent.ts,
 * started over one ssh channel, and every read of B's files runs there; the links and their cuts stay proxies here.
 *
 * What it does on the other machine, in order (each a script of real/ run there, or the agent):
 *
 *   1. preflight.sh   read only: cores, load, free memory and disk, glibc, whether the root exists, its clock.
 *                     Refused below the stated limits (LIMITS); a large-home run is cut to the small-data scenarios
 *                     when only its own disk limit fails, and the run says so.
 *   2. snapshot.sh    this account's processes there that are not the rehearsal's, kept to compare during the run
 *                     (every minute: a changed service ends the run at once, cleanup first) and after it. A Mac that dials in
 *                     (and its fake) judges its own processes: the agent's watch (mac-watch.ts) holds the before (the GO gate
 *                     the operator staged in its root) and answers each sample with whitelisted fields only.
 *   3. make-root.sh   the root, fresh and owner only, with refusing stand-ins for crontab, systemctl, ssh, claude.
 *   4. staging        the tree of the commit (`git archive`), its dist (the daemon binary of that platform, the web
 *                     build), its node_modules (search's models left out), and this Bun, by `tar` over ssh into the root.
 *   5. the agent      `cd <root>/code && exec env -i <machine env> <root>/bin/bun scripts/leader-switch/machine-agent.ts`:
 *                     every place of its env inside the root. It starts B's daemon and host service and runs the
 *                     operations the scenarios ask for.
 *   6. tunnels        through the master's control socket (transport.ts). No port one machine chose is bound under its number on
 *                     the other: a forward listens here at its own pick (B's port is mapped to it), and a reverse binds on B a
 *                     port this computer picked below both ephemeral ranges (isolation.ts judgeSameNumber; run c509f8).
 *   7. cleanup.sh     at every end (also after a failure, a signal, or a changed production process): every process
 *                     of the rehearsal there by pid (its cwd or program under the root, started after the root was
 *                     made), then the root; then the snapshot again, compared with the first.
 *
 * The FakeTransport runs the same steps against a folder of this computer: the driver's own test, with no other
 * machine (`--real-fake <dir>`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { buildRemoteWorld, type BPlacement, type MachineDaemon, type RemoteWorld, type WorldOptions } from './remote-world.js'
import { describeMachine, REPO } from './world.js'
import { AgentIO, registerMachineRoot } from './machine-io.js'
import { linkBound, noteClockAtStart } from './clocks.js'
import { forwardedHere, shq, type ShResult, type Transport } from './transport.js'
import { tryConnect, type ProbeRecord, type TunnelLog } from './isolation.js'
import { compareSnapshots, judgeUpdate, judgeWritten, newNamesOf, newParents, productionKeys, sortWritten, type UpdateCtx, type UpdateShape, type Written } from './production-watch.js'
import type { Readable } from 'node:stream'
import { trapFile, trapVerdict } from './run-trap.js'
import { accountInfo } from '../../src/lib/account.js'
import { fakeMacDenials, fakeMacPrepare, fakeMacPsBroker, fakeMacRunPids, fakeSandboxed } from './fake-mac-sandbox.js'
import { agentEnvFor, B_MAC_ENV, DialTransport, fixedRange, macReversePorts, parseEphemeralRange, pickServerPorts, PLAN_FLOOR, portsOutsidePlan, rangeUncovered, runLockPort, sshReversePorts } from './mac-dial.js'
import { bMachineDir } from './socket-room.js'
import { ephemeralRange } from '../lib/free-port.mjs'
import { NEVER_PORTS, type DeployShape } from './mac-judge.js'
import { describeChecks, type GateFactsPayload } from './mac-gate-facts.js'
import { watchLines, type WatchAnswer } from './mac-watch.js'
import { pollWatch } from './watch-poll.js'

const REAL = path.join(REPO, 'scripts', 'leader-switch', 'real')
const script = (name: string) => fs.readFileSync(path.join(REAL, name), 'utf8')
const GIB = 1024 ** 3

/**
 * The limits a run needs on the other machine (it runs a production host service, and is small):
 *   load       its 1-minute load below its core count, else no run at all
 *   memory     at least 3 GiB available (MemAvailable), else no run at all
 *   disk       at least 3 times the data the run puts there: about 3 GiB for the small-data scenarios (the staged
 *              tree with its node_modules, the homes, standby-behind's 1.2 GB), else no run at all; with `--gb N`,
 *              3 GiB + 2 N GiB (the copy of the filler and the home it becomes): when that is not there the run
 *              goes on without the filler, the small-data scenarios only, and says so
 */
export const LIMITS = { memAvailGib: 3, smallDataGib: 3, diskFactor: 3 } as const

export interface Facts { [k: string]: string }

/** What the preflight allows: refused (why), or a run, small-data only (why) or as asked. */
export function judgeFacts(f: Facts, gb: number): { refused: string | null; smallOnly: string | null; needGib: number } {
  const nproc = Number(f.nproc)
  const load = Number(f.load1)
  const mem = Number(f.mem_avail_kb) * 1024
  const disk = Number(f.disk_avail_kb) * 1024
  const small = LIMITS.diskFactor * LIMITS.smallDataGib * GIB
  const large = LIMITS.diskFactor * (LIMITS.smallDataGib + 2 * gb) * GIB
  const fmt = (b: number) => `${(b / GIB).toFixed(1)} GiB`
  if (f.root_exists === 'yes') return { refused: `the root exists there (an earlier run's?): clean it first (real/cleanup.sh)`, smallOnly: null, needGib: 0 }
  if (!Number.isFinite(nproc) || !Number.isFinite(load) || load >= nproc) return { refused: `load ${f.load1} is not below its ${f.nproc} cores`, smallOnly: null, needGib: 0 }
  if (!Number.isFinite(mem) || mem < LIMITS.memAvailGib * GIB) return { refused: `${fmt(mem)} of memory available, under ${LIMITS.memAvailGib} GiB`, smallOnly: null, needGib: 0 }
  if (!Number.isFinite(disk) || disk < small) return { refused: `${fmt(disk)} of disk free, under ${fmt(small)} (3 x ${LIMITS.smallDataGib} GiB)`, smallOnly: null, needGib: 0 }
  if (gb > 0 && disk < large) return { refused: null, smallOnly: `${fmt(disk)} of disk free, under ${fmt(large)} (3 x (${LIMITS.smallDataGib} + 2 x ${gb}) GiB) for --gb ${gb}: no filler, small-data scenarios only`, needGib: large / GIB }
  return { refused: null, smallOnly: null, needGib: (gb > 0 ? large : small) / GIB }
}

export const parseFacts = (out: string): Facts => Object.fromEntries(out.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))

export class RealRefused extends Error {}

/**
 * The fake transport's guard: B's root is a folder of this computer there, so a check that reads a B path itself
 * (instead of through the agent) would still pass, and fail only on the real machine. Every call of this process's
 * `fs` with a path under `root` is recorded (with where it came from), and the run fails when there is one. In (b)
 * proper the path does not exist here, and the check fails by itself.
 */
export function watchLocalAccess(root: string): { hits: () => string[]; stop: () => void } {
  const r = path.resolve(root)
  const hits: string[] = []
  const under = (p: unknown) => {
    const s = typeof p === 'string' ? p : p instanceof URL ? p.pathname : Buffer.isBuffer(p) ? p.toString() : null
    return !!s && (path.resolve(s) === r || path.resolve(s).startsWith(`${r}${path.sep}`))
  }
  const restore: Array<() => void> = []
  const wrap = (obj: Record<string, unknown>, names: string[], label: string) => {
    for (const n of names) {
      const orig = obj[n]
      if (typeof orig !== 'function') continue
      obj[n] = function (this: unknown, ...a: unknown[]) {
        if ((under(a[0]) || under(a[1])) && hits.length < 50) hits.push(`${label}.${n}(${String(a[0])}) at ${new Error().stack?.split('\n').slice(2, 5).map((l) => l.trim()).join(' < ')}`)
        return (orig as (...x: unknown[]) => unknown).apply(this, a)
      }
      restore.push(() => { obj[n] = orig })
    }
  }
  wrap(fs as unknown as Record<string, unknown>, ['readFileSync', 'writeFileSync', 'appendFileSync', 'existsSync', 'readdirSync', 'statSync', 'lstatSync', 'openSync', 'renameSync', 'rmSync', 'mkdirSync', 'chmodSync', 'readlinkSync', 'accessSync', 'createReadStream', 'createWriteStream', 'readFile', 'writeFile', 'readdir', 'stat', 'lstat', 'open', 'rename', 'rm', 'mkdir', 'access'], 'fs')
  wrap(fs.promises as unknown as Record<string, unknown>, ['readFile', 'writeFile', 'appendFile', 'readdir', 'stat', 'lstat', 'open', 'rename', 'rm', 'mkdir', 'access', 'chmod', 'readlink'], 'fs.promises')
  return { hits: () => [...hits], stop: () => { for (const f of restore.splice(0)) f() } }
}

export interface RealOptions extends WorldOptions {
  transport: Transport
  /** B's rehearsal root there (an absolute folder there, made fresh). */
  bRoot: string
  /** Where the evidence goes (the snapshots, the cleanup's output). */
  evidence: string
  /** `--gb N` as asked: judged against the disk there. */
  fillerGb?: number
  /** Keep B's root at the end (cleanup still ends every process). */
  keepRoot?: boolean
  /** Folders whose processes are not the other machine's production (the FakeTransport's test: this computer's rehearsal). */
  notProduction?: string[]
  /** The files there of the host's own components, known source (knownWrittenPatterns); none when not given. */
  knownWritten?: RegExp[]
  /** Called once the root there is made, with what ends the run there (for a stop before the world is built: a signal, a changed production process). */
  onStop?: (stop: () => Promise<void>, update: () => UpdateResult | null) => void
  /** The shape of the production's own update (production-watch.ts updateShapePatterns): such a change voids the run. */
  productionUpdate?: UpdateShape
  /** Called when a production process there changed during the run (the run stops): `update` when every change so far has the shape of the production's own update (judged again once it is over: UpdateResult). */
  onProductionChange?: (why: string, kind: 'abort' | 'update') => void
  /** Called once when a dialed-in machine's production or dialog watch could not be read several times in a row: nothing watches it any more, so the run must stop. */
  onWatchLost?: (why: string) => void
  /**
   * A Mac that dials in (mac-dial.ts), with `transport` a DialTransport. Without `inner` the operator does everything before
   * the agent dials and after it ends (gate, root, staging, cleanup: design/mac-step-commands.md): the driver reads the
   * gate's output, judges it, waits for the dial, and leaves the cleanup and the post checks to the operator and the
   * evidence judge (real/mac/judge-evidence.ts). With `inner` (the fake world) the inner transport does that work.
   */
  dial?: {
    /**
     * The gate's facts, made on the Mac from the GO gate (real/mac/gate-facts.ts, mac-gate-facts.ts): its verdict and checks by name, and
     * the numbers the run needs. The gate's own output (the Mac's process list) stays on the Mac: the agent's watch reads it there.
     */
    gate: GateFactsPayload
    /** The Mac's deploy shape (design/mac-production-update.txt): a deploy of the production voids the run. */
    deploy: DeployShape | null
    /** How long to wait for the Mac's agent to dial (ms). */
    waitMs: number
    /** Where the NAT evidence goes (never the repo). */
    natFile: string
    /** The ports the run made up (none may be held on the Mac). */
    ports: number[]
    /** The plan's task id: a quiet window that task opened is the run's own (judged on the Mac), and the run's own jobs are other work. */
    task?: string
  }
}

export interface RealWorld extends RemoteWorld {
  /** What the preflight read there, and what it allowed. */
  facts: Facts
  /** The commit staged there. */
  commit: string
  /** The cleanup's output there (after stop). */
  cleanupOut: () => string
  /** After stop: every production process change there that is not logged only (classifyProcs), each one a failure. */
  productionChanges: () => string[]
  /** After stop: the production updated itself during the run (the run is voided, never a pass), or null. */
  update: () => UpdateResult | null
  /** After stop: every file this account wrote there whose source is not known (knownWritten), and a list that is partial: each one a failure. */
  writtenUnknown: () => string[]
  /** After stop: an update's own files seen with no update judged (judgeWritten): the part is void, not failed. */
  updateBegan: () => string[]
  /** The fake transport only: this process's own reads and writes of B's files (none: every one goes through the agent). */
  localAccess: () => string[]
  /** The fake Mac only, after stop: its sandbox stand-in's judgement (fake-mac-sandbox.ts), as the Mac's C2 is judged. */
  sandboxChecks: () => Array<{ name: string; ok: boolean; detail: string }>
  /** The ports B's processes listened on, sampled every minute and at the stop: how many samples, and each one not on loopback. */
  listeners: () => { samples: number; seen: number; open: string[] }
  /** Every tunnel the run asked for that did not open (a port taken there or here). */
  tunnelFailures: () => string[]
  /** The tunnels the run asked for, as asked (isolation.ts judgeTunnels). */
  tunnelLog: () => TunnelLog
  /** The probes made on B's machine (world.isolation.probe), in order. */
  probes: () => ProbeRecord[]
}

async function must(r: Promise<ShResult>, what: string): Promise<ShResult> {
  const x = await r
  if (x.code !== 0) throw new Error(`${what} failed (exit ${x.code}): ${(x.err || x.out).trim().slice(-1500)}`)
  return x
}

/** A local producer's stdout as a stream, and its end: a failure (exit code, stderr read as it goes) is an error. */
function produce(cmd: string, args: string[], cwd = REPO): { out: Readable; done: Promise<void>; kill: () => void } {
  const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  p.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-4000) })
  const done = new Promise<void>((resolve, reject) => {
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.slice(0, 3).join(' ')} exited ${code}: ${err.trim()}`))))
  })
  return { out: p.stdout, done, kill: () => { try { p.kill('SIGTERM') } catch { /* gone */ } } }
}
/** One stream staged there: the unpacking there and the producing here both must end well. */
async function stage(t: Transport, dest: string, src: { out: Readable; done: Promise<void>; kill: () => void }, timeoutMs: number, what: string): Promise<void> {
  // A failed unpacking there ends the producer here too (it would wait on its pipe forever).
  const there = must(t.sh(`tar -x -C ${shq(dest)}`, { input: src.out, timeoutMs }), what).catch((e: Error) => { src.kill(); throw e })
  await Promise.all([there, src.done.catch((e: Error) => { throw new Error(`${what}: ${e.message}`) })])
}

/** The production's own update during the run, judged once it was over (production-watch.ts judgeUpdate). */
export interface UpdateResult {
  /** Every condition held and the production came back steady: the run is voided. False: an ABORT. */
  voided: boolean
  why: string[]
  daemonBefore: string
  daemonAfter: string
  /** The new runtime folders its files went to. */
  runtimeAfter: string[]
  /** The new daemon and walnut-net the same (pid and start tick) for 2 minutes, and how long that took. */
  recovered: string
}

/** How long a production update may take to come back steady after the stop, and how long steady means. */
export const UPDATE_RECOVERY = { maxMs: 600_000, steadyMs: 120_000, everyMs: 20_000 } as const

export async function makeRealWorld(root: string, given: RealOptions): Promise<RealWorld> {
  let opts = given
  let lockPortOfRun = 0
  // The ports a reverse tunnel binds on B's machine under this computer's number (B's links, the fronts it dials): picked here
  // below both computers' ephemeral ranges, so no OS hands that number to a process there. Set below once the ranges are known.
  let reversePort: ((what: string) => Promise<number>) | undefined
  // The lowest port either computer's OS hands out (min of the two ephemeral ranges' starts), or null when one is unknown.
  let belowEphemeral: number | null = null
  const t = opts.transport
  const dialT = t instanceof DialTransport ? t : null
  // A Mac whose operator does the work around the agent (no inner transport): the driver runs none of the scripts.
  const op = !!opts.dial && !!dialT && !dialT.inner
  const log = opts.log ?? (() => {})
  const R = opts.bRoot.replace(/\/+$/, '')
  if (!path.isAbsolute(R) || R.split('/').filter(Boolean).length < 2) throw new RealRefused(`the root there must be an absolute folder at least two levels deep, not ${opts.bRoot}`)
  fs.mkdirSync(opts.evidence, { recursive: true })
  const evidence = (name: string, text: string) => fs.writeFileSync(path.join(opts.evidence, name), text)
  const commit = execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  // The tree, before anything there: on another machine only the commit as it is (a tracked change refuses the run;
  // the CLI refused it already), staged as `git archive`; the fake transport's test of a tree with changes stages
  // what is in it (every tracked and new file, as it is).
  const changed = (untracked: 'no' | 'all') => execFileSync('git', ['-C', REPO, 'status', '--porcelain', `--untracked-files=${untracked}`], { encoding: 'utf8' }).trim() !== ''
  if (!t.sharedLoopback && changed('no')) throw new RealRefused(`the tree has changes: ${t.label} runs only the commit ${commit} as it is; nothing was done there`)
  const dirty = t.sharedLoopback && changed('all')

  // 1. What is there, read only (a Mac that dials in: the gate the operator read there, judged there; only its facts come here).
  const gate = op ? opts.dial!.gate : null
  let facts: Facts
  let judged: { refused: string | null; smallOnly: string | null; needGib: number }
  if (gate) {
    evidence('preflight.json', `${JSON.stringify(gate, null, 2)}\n`)
    const refuse = describeChecks(gate, 'refuse')
    const wait = describeChecks(gate, 'wait')
    const heldPorts = new Set(gate.listenPorts)
    const held = opts.dial!.ports.filter((p) => heldPorts.has(p) || NEVER_PORTS.includes(p))
    facts = { uid: String(gate.uid), now_ms: String(gate.nowMs), nproc: String(gate.ncpu), load1: String(gate.load1), root_exists: gate.rootExists ? 'yes' : 'no' }
    // The verdict is the Mac's (each failed check by its name): a gate that is not go is refused or waits here too.
    const why = [...(gate.verdict === 'refuse' && !refuse.length ? ['the Mac judged the gate refuse'] : refuse), ...(held.length ? [`port(s) ${held.join(', ')} are held on the Mac or are the production's`] : [])]
    const waits = gate.verdict === 'wait' && !wait.length ? ['the Mac judged the gate wait'] : wait
    judged = { refused: why.length ? why.join('; ') : waits.length ? `WAIT, not refused: ${waits.join('; ')}` : null, smallOnly: null, needGib: 9 }
    log(`gate of ${t.label}: ${gate.verdict}${why.length || waits.length ? ` (${[...why, ...waits].join('; ')})` : ''}; ${describeChecks(gate, 'note').join('; ')}`)
  } else {
    const pre = await must(t.sh(script('preflight.sh'), { args: [R], timeoutMs: 60_000 }), 'preflight there')
    facts = parseFacts(pre.out)
    evidence('preflight.txt', pre.out)
    judged = judgeFacts(facts, opts.fillerGb ?? 0)
    log(`preflight on ${t.label}: ${JSON.stringify(facts)}; ${judged.refused ? `REFUSED: ${judged.refused}` : judged.smallOnly ? `SMALL DATA ONLY: ${judged.smallOnly}` : 'ok'}`)
  }
  if (judged.refused) throw new RealRefused(`${t.label}: ${judged.refused}; nothing was made there`)

  // 1b. A Mac that dials in: every port the run makes a process there listen on, forward or reverse is inside the plan's range (the
  // agent refuses any other; the sandbox does not). The OS-picked ports of both computers must be inside it by construction, and the
  // two fixed ports (A's server, B's server) come from it, never from the 4800 base of the other modes.
  if (dialT) {
    const plan = dialT.o.plan
    const here = ephemeralRange() as [number, number]
    const uncovered = rangeUncovered(plan.range, { 'this computer': here, 'the Mac': gate ? gate.ephemeral : dialT.inner ? here : null }, plan.fixed)
    if (uncovered.length) throw new RealRefused(`the plan's range does not hold every port the run gets from an OS (${uncovered.join('; ')}); nothing was made there: make the stage again (make-mac-stage.ts takes the range from both)`)
    const held = new Set(gate?.listenPorts ?? [])
    // The daemon's instance lock is the one listener of B's that no plan chooses (product code: a port from the user id and the daemon's folder).
    const lockPort = runLockPort(gate ? gate.uid : process.getuid!(), R, t.sharedLoopback)
    if (held.has(lockPort) || lockPort === plan.control) throw new RealRefused(`the daemon instance-lock port ${lockPort} of B's daemon folder is ${lockPort === plan.control ? 'the plan\'s control port' : 'held on the Mac'}; nothing was made there: make the stage again (a new run id moves it)`)
    lockPortOfRun = lockPort
    const fixed = await pickServerPorts(plan, held)
    dialT.macListens(fixed.portB, 'B\'s server')
    dialT.macListens(fixed.portA, 'A\'s door for hosts')
    opts = { ...opts, ...fixed }
    belowEphemeral = Math.min(here[0], (gate?.ephemeral ?? here)[0])
    // The listeners B dials through the master's -L (bound on the Mac under the same number): the plan's fixed ports too, free here,
    // none the Mac's gate saw held, nor A's, B's or the decoy's (DialTransport.reverse refuses any other).
    const taken = new Set<number>([...held, fixed.portA, fixed.portB, ...(plan.decoy !== undefined ? [plan.decoy] : [])])
    const picked: string[] = []
    reversePort = macReversePorts(plan, taken, (port, what) => {
      picked.push(`${port} ${what} (a fixed port: the master's -L binds it on the Mac)`)
      evidence('ports-reversed.txt', `${picked.join('\n')}\n`)
    })
    log(`ports of this run, from the plan's range ${plan.range.join(' to ')}: A's server ${fixed.portA}, B's server ${fixed.portB}`)
    evidence('ports.txt', `plan range ${plan.range.join(' to ')} (this computer ${here.join(' to ')}, the Mac ${(gate?.ephemeral ?? here).join(' to ')})\nfixed ports ${plan.fixed!.join(' to ')} (below both ephemeral ranges)\nA's server and its door for hosts ${fixed.portA}\nB's server ${fixed.portB}\nthe daemon instance lock of B's folder (a product port, not the plan's) ${lockPort}\ncontrol port ${plan.control}\n`)
  }

  // 1c. Another machine over ssh (the one-ssh shape): its -R binds this computer's numbers there, so they come from below both
  // ephemeral ranges as well (that machine's read over the link, read only); its own picks are never bound here (forward).
  if (!dialT && !t.sharedLoopback) {
    const here = ephemeralRange() as [number, number]
    const r = await t.sh('cat /proc/sys/net/ipv4/ip_local_port_range 2>/dev/null || sysctl -n net.inet.ip.portrange.first net.inet.ip.portrange.last 2>/dev/null', { timeoutMs: 30_000 })
    const there = parseEphemeralRange(r.out)
    if (!there) throw new RealRefused(`${t.label}: its ephemeral port range could not be read (${(r.err || r.out).trim().slice(0, 120) || `exit ${r.code}`}); nothing was made there`)
    belowEphemeral = Math.min(here[0], there[0])
    const range = fixedRange([PLAN_FLOOR, 65535], here, there)
    if (!range) throw new RealRefused(`${t.label}: no port below both ephemeral ranges (this computer from ${here[0]}, it from ${there[0]}) above ${PLAN_FLOOR}; nothing was made there`)
    // Free here, and asked once of the other machine (its loopback: nothing listens there on it) before its -R binds it there.
    reversePort = sshReversePorts(range, new Set<number>([opts.portA, opts.portB]), async (p) => (await agent!.op('probeIsolation', { listening: [], loopbackPorts: [p], timeoutMs: 3_000 })).opened.length === 0)
  }

  // 2. Its production processes before. A Mac that dials in: the agent's watch holds them on the Mac (watchStart, once it is up);
  // here only its whitelisted answer (procs-before.txt). The fake Mac keeps this computer's own snapshot too, for the diff at its end.
  const before = op
    ? { code: 0, out: '', err: '' }
    : await must(t.sh(script('snapshot.sh'), { args: [R, ...(opts.notProduction ?? [])], timeoutMs: 60_000 }), 'snapshot there')
  if (!dialT) evidence('procs-before.txt', before.out)
  else if (!op) evidence('procs-before-here.txt', before.out)
  // The production's own update: the folders whose new names it may write to, as they are now (read only).
  const uid = facts.uid ?? ''
  const shape = opts.productionUpdate && !t.sharedLoopback && !op ? opts.productionUpdate : null
  const updateCtx: UpdateCtx = { uid, before: new Map() }
  if (shape) {
    for (const dir of newParents(shape, uid)) {
      const ls = await must(t.sh('[ -d "$1" ] || { echo "[absent]"; exit 0; }; ls -1A -- "$1"', { args: [dir], timeoutMs: 60_000 }), `listing ${dir} there`)
      const names = ls.out.split('\n').map((x) => x.trim()).filter(Boolean)
      updateCtx.before.set(dir, names[0] === '[absent]' ? null : names)
    }
    evidence('production-update-before.txt', [...updateCtx.before].map(([d, n]) => `${d}: ${n === null ? '(absent)' : n.join(' ') || '(empty)'}`).join('\n') + '\n')
  }
  // Every snapshot after this one, in order (the update is judged over all of them).
  const later: string[] = []
  let updateSeen = false
  // A change of another shape ended the run already: an ABORT, nothing to wait for.
  let abortSeen = false
  let updateResult: UpdateResult | null = null

  // 3. The root.
  const runId = `${new Date().toISOString()}-${randomBytes(3).toString('hex')}`
  if (!op) log((await must(t.sh(script('make-root.sh'), { args: [R, runId], timeoutMs: 60_000 }), 'make-root there')).out.trim())
  else log(`the root ${R} is the operator's (gate, root, staging, agent start: design/mac-step-commands.md)`)
  let agent: AgentIO | null = null
  // The fake Mac's ps broker (its S4b), stopped after the cleanup.
  let psBroker: { stop: () => void } | null = null
  let unregister = () => {}
  let watcher: NodeJS.Timeout | null = null
  let follower: NodeJS.Timeout | null = null
  const stopWatches: Array<() => void> = []
  let cleanupOut = ''
  const sandboxChecks: Array<{ name: string; ok: boolean; detail: string }> = []
  // After the stop: the production changes that end the run, and the files written there sorted by source.
  let procsAbort: string[] = []
  let written: Written | null = null
  let stopped = false
  // Every port a process of the run there listened on not on its loopback (machine-ops.ts listenersUnder).
  const listen = { samples: 0, seen: new Set<string>(), open: new Set<string>() }
  const sampleListeners = async () => {
    if (!agent || agent.endedWhy) return
    const ls = await agent.op('listenersUnder', R).catch(() => null)
    if (!ls) return
    listen.samples++
    for (const l of ls) {
      listen.seen.add(l.addr)
      // A dialed-in agent answers pid and address only (agent-dial-policy.ts dialAnswer).
      if (!/^(127\.\d+\.\d+\.\d+|\[::1\]|\[::ffff:127\.\d+\.\d+\.\d+\]):\d+$/.test(l.addr)) listen.open.add(`${l.addr} (pid ${l.pid}${'cmd' in l && l.cmd ? `: ${l.cmd}` : ''})`)
    }
  }
  // One stop, whoever asks (an abort, the world's own stop, a failed start): every caller waits for that same one,
  // so nothing exits while its cleanup there still runs.
  let stopping: Promise<void> | null = null
  const stopThere = (): Promise<void> => (stopping ??= stopOnce())
  const stopOnce = async (): Promise<void> => {
    stopped = true
    if (watcher) clearInterval(watcher)
    if (follower) clearInterval(follower)
    for (const s of stopWatches) s()
    // The last sample, bounded: an agent that no longer answers must not hold the cleanup back.
    await Promise.race([sampleListeners().catch(() => {}), new Promise((r) => setTimeout(r, 15_000))])
    evidence('listeners.txt', `${listen.samples} sample(s); seen ${[...listen.seen].sort().join(' ')}\nnot on loopback: ${[...listen.open].join('\n') || 'none'}\n`)
    await agent?.close().catch(() => {})
    unregister()
    if (op) {
      // A Mac that dialed in: the agent is closed above; the operator runs the cleanup there (C1), whose output and the
      // after-checks are judged by real/mac/judge-evidence.ts from the files the operator saves. Only this side is closed here.
      cleanupOut = '(the operator runs the cleanup on the Mac: design/mac-step-commands.md C1 and C2)\n'
      log(`the agent is closed; the operator cleans up on ${t.label}`)
      if (updateSeen) updateResult = { voided: true, why: [], daemonBefore: '?', daemonAfter: '?', runtimeAfter: [], recovered: 'to be judged by the evidence judge once the operator has saved the after-state (a deploy of the Mac: judge-evidence.ts)' }
      await t.close().catch(() => {})
      guard?.stop()
      return
    }
    // The fake Mac: C0 (the run's pids) while the root is there.
    if (dialT?.inner) evidence('run-pids.txt', await fakeMacRunPids(dialT.inner, R).catch((err: Error) => `${err.message}\n`))
    // What B's processes tried that the Mac's sandbox refuses (run-trap.ts), read while the root is there.
    if (dialT?.inner) {
      // Through the agent's own shell, as every file of B: the driver reads none itself.
      const got = await dialT.inner.sh(`cat ${shq(trapFile(R))}`, { timeoutMs: 30_000 }).catch(() => null)
      const tries = got && got.code === 0 ? got.out : null
      evidence('attempts.jsonl', tries ?? '')
      sandboxChecks.push({ name: 'real-fake: no process of the run tried what the Mac\'s sandbox refuses (attempts.jsonl)', ...trapVerdict(tries) })
    }
    // Every process of the rehearsal there, by pid, then the root.
    const c = await t.sh(script('cleanup.sh'), { args: [R, ...(opts.keepRoot ? ['--keep-root'] : [])], timeoutMs: 180_000 }).catch((err: Error) => ({ code: -1, out: '', err: err.message }))
    cleanupOut = `${c.out}${c.err ? `\n[stderr] ${c.err}` : ''}\n[exit ${c.code}]\n`
    evidence('cleanup.txt', cleanupOut)
    // The fake Mac's ps broker job (S4b), as C1 stops it on the Mac: the cleanup above already ended it by its cwd.
    psBroker?.stop()
    log(`cleanup on ${t.label}: exit ${c.code}`)
    if (dialT?.inner) sandboxChecks.push(await fakeMacDenials(dialT.inner, R, evidence).catch((err: Error) => ({ name: 'real-fake: the sandbox stand-in denied nothing to the run\'s own processes', ok: false, detail: err.message })))
    const snap = () => t.sh(script('snapshot.sh'), { args: [R, ...(opts.notProduction ?? [])], timeoutMs: 60_000 }).catch(() => null)
    const after = await snap()
    if (after && after.code === 0) later.push(after.out)
    // Every tunnel closed before the slow listing below (the master stays for it).
    await t.close().catch(() => {})
    // A production update (seen during the run, or only in this last snapshot): wait, bounded, until it is over and
    // its new daemon and walnut-net have stayed the same for 2 minutes; every sample is judged with the rest.
    let recovered = ''
    if (shape && after && !abortSeen && (updateSeen || compareSnapshots(before.out, after.out).abort.length)) {
      updateSeen = true
      const t0 = Date.now()
      let keys = ''
      let since = Date.now()
      const samples: string[] = []
      for (;;) {
        const s = later[later.length - 1]!
        const k = productionKeys(before.out, s)
        if (k !== keys) { keys = k; since = Date.now() }
        samples.push(`${new Date().toISOString()} daemon and walnut-net: ${k || 'none'}`)
        if (judgeUpdate(before.out, later, shape, uid, true).shape && Date.now() - since >= UPDATE_RECOVERY.steadyMs) { recovered = `steady ${Math.round((Date.now() - since) / 1000)} s (${k}), ${Math.round((Date.now() - t0) / 1000)} s after the stop`; break }
        if (Date.now() - t0 > UPDATE_RECOVERY.maxMs) break
        await new Promise((r) => setTimeout(r, UPDATE_RECOVERY.everyMs))
        const n = await snap()
        if (n && n.code === 0) later.push(n.out)
      }
      evidence('production-recovery.txt', `${samples.join('\n')}\n${recovered || `NOT steady within ${UPDATE_RECOVERY.maxMs / 1000} s`}\n`)
    }
    // What this account wrote there since the preflight, outside the machine's own Walnut dirs (read only; the fake's
    // run lists this computer's files itself: --real-confined). Evidence for a person, not a check.
    const since = Math.floor(Number(facts.now_ms) / 1000) - 1
    if (!t.sharedLoopback && Number.isFinite(since)) {
      const w = await t.sh(script('written-since.sh'), { args: [String(since)], timeoutMs: 240_000 }).catch(() => null)
      if (w && w.code === 0) {
        written = sortWritten(w.out, opts.knownWritten ?? [], shape ? { shape, ctx: updateCtx } : undefined)
        evidence('written-since.txt', [
          `# host components, known source (${written.known.length}):`, ...written.known,
          ...(shape ? [`# production self-update, its own files (${written.update.length}):`, ...written.update] : []),
          `# unknown source (${written.unknown.length}): each one stops the run here`, ...written.unknown,
          ...(written.notes.length ? ['# notes', ...written.notes] : []),
          ...(w.err ? ['# stderr', w.err.trim()] : []), `[exit ${w.code}]`, ''].join('\n'))
      } else {
        written = { known: [], update: [], unknown: [`(written-since did not run: ${w ? `exit ${w.code} ${w.err.trim()}` : 'no answer'})`], notes: [] }
        evidence('written-since.txt', `did not run${w ? ` (exit ${w.code}): ${w.out}${w.err}` : ''}\n`)
      }
    }
    if (shape && updateSeen) {
      const j = judgeUpdate(before.out, later, shape, uid, true)
      const why = [...j.why, ...(recovered ? [] : ['the production did not come back steady (production-recovery.txt)']), ...(written?.unknown ?? []).map((f) => `a file of unknown source: ${f}`), ...(written?.notes ?? [])]
      updateResult = { voided: why.length === 0, why, daemonBefore: j.daemonBefore, daemonAfter: j.daemonAfter, runtimeAfter: newNamesOf(written?.update ?? [], shape, uid), recovered }
      evidence('production-update.txt', `${updateResult.voided ? 'production updated, voided' : 'ABORT: not the production\'s own update'}\ndaemon ${updateResult.daemonBefore} -> ${updateResult.daemonAfter}; runtime -> ${updateResult.runtimeAfter.join(' ') || 'none'}\nrecovered: ${recovered || 'no'}\n${why.map((x) => `- ${x}`).join('\n')}\n`)
    }
    if (after) {
      evidence('procs-after.txt', after.out)
      // The services only: a session's CLI (`turn`) comes and goes with the machine's own work.
      // A Mac with an operator returned above (its after-state is judge-evidence.ts's): this is every other transport.
      const d = compareSnapshots(before.out, after.out)
      procsAbort = d.abort
      evidence('procs-diff.txt', d.lines.length ? `${d.lines.join('\n')}\n` : '(the same)\n')
    }
    await t.close({ master: true }).catch(() => {})
    guard?.stop()
    if (guard?.hits().length) evidence('local-access.txt', `${guard.hits().join('\n')}\n`)
  }
  opts.onStop?.(stopThere, () => updateResult)
  // From here every read of B's files is the agent's (the fake transport: B's root is a folder here, watched).
  const guard = t.sharedLoopback ? watchLocalAccess(R) : null
  try {
    // 4. The code of this commit (or the fake's working tree, above), its build and its packages, and this Bun.
    const code = `${R}/code`
    if (!op) {
    await stage(t, code, dirty
      ? produce('sh', ['-c', 'git ls-files -z --cached --others --exclude-standard | xargs -0 sh -c \'for f; do [ -e "$f" ] && printf "%s\\0" "$f"; done\' sh | tar -c --null -T -'])
      : produce('git', ['-C', REPO, 'archive', '--format=tar', commit]), 600_000, 'staging the tree')
    if (!fs.existsSync(path.join(REPO, 'dist', 'daemon-binaries'))) throw new Error(`no dist/daemon-binaries in ${REPO}: build first (bun run build, scripts/build-daemon.sh)`)
    await stage(t, code, produce('tar', ['-c', '-C', REPO, '--exclude=*.map', `--exclude=dist/daemon-binaries/daemon-darwin-*`, `--exclude=dist/daemon-binaries/daemon-linux-arm64*`, 'dist']), 900_000, 'staging dist')
    await stage(t, code, produce('tar', ['-c', '-C', REPO, '--exclude=node_modules/.cache', '--exclude=node_modules/onnxruntime-node', '--exclude=node_modules/onnxruntime-web', '--exclude=node_modules/@huggingface', '--exclude=node_modules/playwright-core/.local-browsers', 'node_modules']), 1_800_000, 'staging node_modules')
    await must(t.sh(`cat > ${shq(`${R}/bin/bun`)} && chmod 755 ${shq(`${R}/bin/bun`)} && ${shq(`${R}/bin/bun`)} --version`, { input: fs.createReadStream(process.execPath), timeoutMs: 300_000 }), 'staging bun')
    log(`staged ${dirty ? `the working tree on commit ${commit} (changed files as they are)` : `commit ${commit}`} in ${R}/code on ${t.label}`)
    }

    // 5. The agent: B's hands there, every place of its env inside the root.
    const bDir = bMachineDir(R)
    const agentEnv = agentEnvFor(R, op, !!dialT, dialT ? accountInfo().homedir : undefined)
    // The fake Mac: its S5 (the sandbox stand-in, proved), and the agent reads processes the Mac's way (ps, lsof) under it.
    if (dialT?.inner) { psBroker = await fakeMacPsBroker(dialT.inner, R, evidence); await fakeMacPrepare(dialT.inner, R, evidence); agentEnv.WALNUT_REHEARSAL_PROC = 'darwin' }
    const envWords = Object.entries(agentEnv).map(([k, v]) => shq(`${k}=${v}`)).join(' ')
    // The fake dial world starts its agent through the inner transport, with the dial arguments; on a Mac the operator starts it.
    let dialArgs = ''
    if (dialT?.inner) {
      // The plan too, where the real Mac's stage puts it: the agent then holds the same two rules there (it dials only the control port, its `tunnel` operation checks the plan).
      await must(dialT.inner.sh(`mkdir -p ${shq(`${R}/run`)} && printf %s ${shq(dialT.o.token)} > ${shq(`${R}/run/token`)} && printf %s ${shq(JSON.stringify(dialT.o.plan))} > ${shq(`${R}/run/plan.json`)}`), 'the fake agent\'s token and plan')
      dialArgs = ` --dial 127.0.0.1:${dialT.o.plan.control} --token-file ${shq(`${R}/run/token`)}`
    }
    if (dialT) await dialT.listen()
    const agentScript = `mkdir -p ${shq(bDir)} && cd ${shq(`${R}/code`)} && exec env -i ${envWords} ${shq(`${R}/bin/bun`)} scripts/leader-switch/machine-agent.ts${dialArgs}`
    const agentProc = t.spawn(dialT?.inner ? fakeSandboxed(R, agentScript) : agentScript)
    const agentLog = fs.createWriteStream(path.join(opts.evidence, 'agent.log'), { flags: 'a' })
    agent = new AgentIO(t.label, agentProc, (s) => agentLog.write(`${new Date().toISOString()} ${s}\n`))
    const hello = await Promise.race([agent.hello, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`no hello from the agent within ${(opts.dial?.waitMs ?? 120_000) / 1000} s`)), opts.dial?.waitMs ?? 120_000))])
    log(`agent on ${t.label}: ${JSON.stringify(hello)}`)
    const io = agent
    unregister = registerMachineRoot(R, io)
    dialT?.attach(io)
    // A Mac that dials in (and its fake): the agent's watch takes the before there (the real Mac: the GO gate the operator staged in
    // the root, refused unless it is the one whose facts were judged here) and answers whitelisted fields only (mac-watch.ts).
    if (dialT) {
      const start = await io.op('watchStart', op
        ? { gateSha256: gate!.gateSha256, deploy: opts.dial!.deploy, ...(opts.dial!.task ? { task: opts.dial!.task } : {}) }
        : { also: opts.notProduction ?? [] })
      evidence('procs-before.txt', watchLines(start))
      // There from the start, empty: a missing file means its ports are not known, never that there were none (macJudgePorts).
      fs.appendFileSync(path.join(opts.evidence, 'tunnels.txt'), '')
    }

    // Its clock (clocks.ts: kept as the run's start reading, which every cross-machine comparison is bounded against)
    // and the link's round trip (an ssh command), five each.
    const times: Record<string, string> = {}
    const clock = await noteClockAtStart(io)
    const shRtt: number[] = []
    for (let i = 0; i < 5; i++) { const t0 = Date.now(); await t.sh('true'); shRtt.push(Date.now() - t0) }
    const med = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!
    times[`clock of ${t.label} minus this computer's at the start (shortest of 5 agent round trips, ${(2 * clock.halfRttMs).toFixed(1)} ms)`] = `${clock.offsetMs.toFixed(1)} ms, half round trip ${clock.halfRttMs.toFixed(1)} ms, bound ${linkBound(clock.halfRttMs).toFixed(1)} ms`
    times[`an ssh command's round trip to ${t.label} (median of 5)`] = `${med(shRtt)} ms`

    // B, its folder there.
    const b = describeMachine(bDir, 'b', opts.portB)
    await io.op('mkdir', bDir)
    await io.op('write', b.idFile, `${b.id}\n`)
    // The stand-in HOMEs a route's probe runs with (daemon-routes.ts runRemoteScript): B's of its hosts, A's of B.
    for (const id of ['machine-a', 'machine-h']) await io.op('mkdir', `${bDir}/hosts/${id}`)
    fs.mkdirSync(path.join(root, 'machines', 'hosts', b.id), { recursive: true })

    // 2b. Its production services, every minute: a change ends the run (the caller stops, cleanup first).
    // A Mac (and its fake): the agent judges each sample there (mac-watch.ts, the same productionVerdict the driver ran): a deploy of
    // its production has a known shape (VOID), the session CLIs of the person's own work and other work are logged there, never here;
    // a deploy whose whole tree waits under this run's freeze (the GO gate's runner line) is logged only. Only the verdict and the
    // production processes' whitelisted fields come here; the full lines stay in the root on the Mac (C0 copies them for its judge).
    // This side's own record of a sample never costs its verdict: a file that cannot be written is logged.
    const record = (write: () => void) => { try { write() } catch (err) { log(`an evidence file could not be written: ${(err as Error).message}`) } }
    const lost = (what: string) => (why: string) => {
      if (stopped) return
      abortSeen = true
      opts.onWatchLost?.(`the ${what} watch of ${t.label} could not be read (${why}): nothing watches it any more, so the run stops`)
    }
    const macSample = (a: WatchAnswer) => {
      if (stopped) return
      if (a.kind !== 'same' || a.procs.some((p) => p.changed)) record(() => fs.appendFileSync(path.join(opts.evidence, 'procs-during.txt'), `${new Date().toISOString()}\n${watchLines(a)}`))
      if (a.kind === 'same') return
      record(() => evidence('procs-changed.txt', watchLines(a)))
      const kind = a.kind === 'void' ? 'update' : 'abort'
      if (kind === 'update') updateSeen = true
      else abortSeen = true
      const changed = a.procs.filter((p) => p.changed).map((p) => `pid ${p.pid} start ${p.start}`)
      opts.onProductionChange?.(`a production process on ${t.label} changed during the run: the Mac's verdict ${a.kind}${changed.length ? ` (new: ${changed.slice(0, 6).join(', ')})` : ''}; the full lines stay on the Mac (run/procs-changed.txt, C0)`, kind)
    }
    watcher = setInterval(() => {
      void sampleListeners()
      if (dialT) return
      void t.sh(script('snapshot.sh'), { args: [R, ...(opts.notProduction ?? [])], timeoutMs: 60_000 }).then((now) => {
        if (now.code !== 0 || stopped) return
        later.push(now.out)
        const d = compareSnapshots(before.out, now.out)
        if (d.lines.length) fs.appendFileSync(path.join(opts.evidence, 'procs-during.txt'), `${new Date().toISOString()}\n${d.lines.join('\n')}\n`)
        if (d.abort.length) {
          evidence('procs-changed.txt', now.out)
          // Every change so far the production's own update: stop the part and judge it once it is over.
          const kind = shape && judgeUpdate(before.out, later, shape, uid, false).shape ? 'update' : 'abort'
          if (kind === 'update') updateSeen = true
          else abortSeen = true
          opts.onProductionChange?.(`a production process on ${t.label} changed during the run: ${d.abort.join('; ')}`, kind)
        }
      }).catch(() => {})
    }, 60_000)
    // A Mac (and its fake): a dialog or a program that makes sound that was not there at the start stops the run (cleanup, report:
    // never allow_prompts, never a retry). The agent compares (mac-watch.ts dialogWatch): pid and kind come here, nothing else.
    if (dialT) {
      stopWatches.push(pollWatch({ everyMs: 60_000, limitMs: 50_000, maxFails: 2, read: () => io.op('watchSample'), on: macSample, lost: lost('production') }))
      stopWatches.push(pollWatch({
        everyMs: 10_000, limitMs: 30_000, maxFails: 3, read: () => io.op('dialogWatch'), lost: lost('dialog'),
        on: (fresh) => {
          if (!fresh.length || stopped) return
          record(() => fs.appendFileSync(path.join(opts.evidence, 'dialogs.txt'), `${new Date().toISOString()} ${fresh.map((d) => `pid ${d.pid}: ${d.kind}`).join(' | ')}\n`))
          abortSeen = true
          opts.onProductionChange?.(`a dialog or sound program appeared on ${t.label} (${fresh.map((d) => `pid ${d.pid} ${d.kind}`).join('; ')}): the run stops, nothing is allowed or retried`, 'abort')
        },
      }))
    }

    // The copy link follows B's daemon port as it moves (a server taking the daemon in process): read there every second.
    const followed = new Map<string, number>()
    const tunnelFailures: string[] = []
    const failedPorts = new Set<number>()
    const forwarded = new Set<number>()
    // Every tunnel asked for, as asked (the Mac shape's proof that nothing but B's daemon is tunnelled to B), and the probes made on B's machine.
    const tunnelLog: TunnelLog = { forward: [], reverse: [], daemonPorts: [], local: [], belowEphemeral }
    // B's port of each forward, to the port of this computer that reaches it (the forward's own pick).
    const localOf = new Map<number, number>()
    const probes: ProbeRecord[] = []
    // Each tunnel, as it is opened (the evidence names every port the run opened there).
    const tunnel = (line: string) => fs.appendFileSync(path.join(opts.evidence, 'tunnels.txt'), `${new Date().toISOString()} ${line}\n`)
    // One forward per port however often it is asked for at once (the follower asks every second while the first one waits): each
    // transport joins the calls (OncePerKey) and keeps the port it opened, so here only a port not yet recorded is logged.
    // Each unforward of a port starts a new generation: a forward asked before it records nothing when it settles after it.
    const generation = new Map<number, number>()
    const forward = async (port: number, o: { here?: number } = {}): Promise<number> => {
      const gen = generation.get(port) ?? 0
      forwarded.add(port)
      if (!tunnelLog.forward.includes(port)) tunnelLog.forward.push(port)
      let here: number
      try {
        here = await t.forward(port, o)
      } catch (err) {
        // Not open: asked again next time, and named (real: every tunnel the run asked for opened).
        forwarded.delete(port)
        const why = `forward ${port}: ${err instanceof Error ? err.message : String(err)}`
        // Named once per port (the follower asks again every second).
        if (!failedPorts.has(port)) { failedPorts.add(port); tunnelFailures.push(why); tunnel(`FAILED ${why}`) }
        throw err
      }
      if ((generation.get(port) ?? 0) !== gen || localOf.get(port) === here) return here
      localOf.set(port, here)
      tunnelLog.local.push({ port, here })
      tunnel(`forward ${port}: this computer's 127.0.0.1:${here} (${here === port ? 'the same number: a port below both ephemeral ranges' : 'its own pick'}) to ${t.label}'s 127.0.0.1:${port}`)
      return here
    }
    // The Mac shape's names of the agent's env that B's daemon, servers and walnut program get too (mac-dial.ts B_MAC_ENV).
    const bMacEnv: Record<string, string> = Object.fromEntries(B_MAC_ENV.flatMap((k) => (agentEnv[k] ? [[k, agentEnv[k]!]] : [])))
    const place: BPlacement = {
      kind: 'two-machines', label: t.label, wayC: false, b, io,
      basePath: agentEnv.PATH!,
      // Every server of B listens on its loopback only (a server's default is every interface: web/bind-address.ts).
      // A listens on its loopback too: nothing of a run listens on a non-loopback address (its door's reverse tunnel is a unix socket).
      envExtraA: { WALNUT_BIND_ADDRESS: '127.0.0.1' },
      envExtra: { WALNUT_BIND_ADDRESS: '127.0.0.1', TMPDIR: agentEnv.TMPDIR!, XDG_STATE_HOME: agentEnv.XDG_STATE_HOME!, XDG_DATA_HOME: agentEnv.XDG_DATA_HOME!, XDG_CONFIG_HOME: agentEnv.XDG_CONFIG_HOME!, XDG_CACHE_HOME: agentEnv.XDG_CACHE_HOME!,
        // The Mac shape: B's daemon and server run ps from the root too, and ask no keychain and connect to nothing outside
        // (agentEnvFor); a daemon's env is made afresh, not the agent's.
        ...bMacEnv },
      // B's walnut program (the standby copy's `walnut standby receive`, which B's daemon runs with Walnut's own variables
      // stripped): the Mac shape's env, and its own pid recorded with the run's (Mac run c7a0ba).
      binPin: { ...bMacEnv, ...(agentEnv.WALNUT_REHEARSAL_PIDS ? { WALNUT_REHEARSAL_PIDS: agentEnv.WALNUT_REHEARSAL_PIDS } : {}) },
      certOnB: async (cert) => { const f = `${R}/tls/cert.pem`; await io.op('write', f, fs.readFileSync(cert.certFile, 'utf8')); return f },
      routeHomeOnB: (id) => `${bDir}/hosts/${id}`,
      routeHomeOfB: path.join(root, 'machines', 'hosts', b.id),
      // Each machine's own walnut program (its daemon's bin, machine-ops.ts writeBin): the paths differ between the two.
      walnut: ['walnut-rehearsal'],
      // Rehearsal (b) on a Mac that dials in: a port is the plan's before a tunnel or a listener is asked for it.
      ...(dialT ? { checkPort: (port: number, what: string) => dialT.macListens(port, what) } : {}),
      forward, ...(reversePort ? { reversePort } : {}), reverse: async (p) => {
        if (!tunnelLog.reverse.includes(p)) tunnelLog.reverse.push(p)
        try { await t.reverse(p) } catch (err) { const why = `reverse ${p}: ${err instanceof Error ? err.message : String(err)}`; tunnelFailures.push(why); tunnel(`FAILED ${why}`); throw err }
        tunnel(`reverse ${p}: ${t.label}'s 127.0.0.1:${p} (a listener there) to this computer's 127.0.0.1:${p}`)
      },
      // A tunnel only a real transport has: the fake one's machines share one loopback, so there is nothing to cancel.
      ...(t.sharedLoopback ? {} : { unreverse: async (p: number) => { await t.unreverse(p); tunnel(`closed reverse ${p}`) } }),
      isolation: {
        tunnels: () => ({ ...tunnelLog, forward: [...tunnelLog.forward], reverse: [...tunnelLog.reverse], daemonPorts: [...tunnelLog.daemonPorts], local: [...tunnelLog.local] }),
        // Before B starts: which of these ports an unrelated listener of that machine already holds (none: the run made them up on this computer, and B would dial them there).
        portsTaken: async (ports) => (t.sharedLoopback ? [] : (await io.op('probeIsolation', { listening: [], loopbackPorts: ports, timeoutMs: 3_000 })).opened),
        reaches: async (port) => (await io.op('connects', port, 3_000)) === 'open',
        probe: async (label, o) => {
          const ls = await io.op('listenersUnder', R)
          const listening = [...new Set(ls.map((l) => Number(l.addr.slice(l.addr.lastIndexOf(':') + 1))).filter((n) => Number.isInteger(n) && n > 0))]
          // On one loopback (the fake transport) the doors that must be silent on B's are A's own: nothing to ask.
          // A Mac: no connect through its LAN addresses (the Local Network dialog); its listeners are inspected instead.
          const result = await io.op('probeIsolation', { listening, loopbackPorts: t.sharedLoopback ? [] : o.forbidden, timeoutMs: 3_000, ...(op ? { addresses: [], inspect: ls.map((l) => l.addr) } : {}) })
          // A Mac behind a NAT: this computer's connects to the Mac's own addresses on the ports B listens on (each refused or silent).
          let nat: ProbeRecord['nat'] = null
          if (op) {
            const addrs = (await io.op('addresses')) as string[]
            const tried: string[] = []
            const open: string[] = []
            for (const a of addrs) for (const p of listening) { const r = await tryConnect(a, p, 2_000); tried.push(`${a.includes(':') ? `[${a}]` : a}:${p} ${r}`); if (r === 'open') open.push(`${a}:${p}`) }
            nat = { tried: tried.length, open, results: tried }
            fs.appendFileSync(opts.dial!.natFile, `${new Date().toISOString()} ${label}: ${tried.length} connect(s) from this computer to the Mac's ${addrs.length} address(es); open: ${open.join(' ') || 'none'}\n${tried.map((x) => `  ${x}`).join('\n')}\n`)
          }
          // This computer's own dial to B's server port, made at the same moment (a real transport only: with one loopback B's server listens here).
          const dialHere = t.sharedLoopback ? null : await tryConnect('127.0.0.1', o.bServerPort)
          // A Mac that dials in: a listener of the run that is not the plan's is named by its pid (the check itself is isolation.ts; the agent sends no command).
          const outsidePlan = dialT ? portsOutsidePlan(dialT.o.plan, listening, [lockPortOfRun]) : undefined
          if (dialT) {
            const out = new Set(outsidePlan)
            const named = ls.filter((l) => out.has(Number(l.addr.slice(l.addr.lastIndexOf(':') + 1)))).map((l) => `${l.addr} pid ${l.pid}`)
            if (named.length) fs.appendFileSync(path.join(opts.evidence, 'isolation.txt'), `${new Date().toISOString()} ${label}: outside the plan's range: ${named.join(' | ')}\n`)
            fs.appendFileSync(path.join(opts.evidence, 'listeners-run.txt'), `${new Date().toISOString()} ${label}: control ${dialT.o.plan.control}\n${ls.map((l) => `  ${l.addr} pid ${l.pid}`).join('\n')}\n`)
          }
          probes.push({ label, at: new Date().toISOString(), result, dialHere, ...(op ? { nat } : {}), ...(outsidePlan ? { outsidePlan } : {}) })
          fs.appendFileSync(path.join(opts.evidence, 'isolation.txt'), `${new Date().toISOString()} ${label}: ${result.tried} connect(s) through ${result.addresses.join(', ') || 'no non-loopback address'} to ${listening.length} listening port(s)${t.sharedLoopback ? '' : ` and ${o.forbidden.length} port(s) that must be silent on the loopback`}; opened: ${result.opened.join(' ') || 'none'}; inconclusive: ${result.inconclusive.join(' ') || 'none'}; dial from this computer to B's server port ${o.bServerPort}: ${dialHere ?? 'not made (one loopback)'}\n`)
          return result
        },
      },
      // Forgotten here at once (a forward asked during the teardown is a new one: the transport opens it after, transport.ts PortForwards).
      unforward: async (p) => { if (!forwarded.delete(p)) return; generation.set(p, (generation.get(p) ?? 0) + 1); localOf.delete(p); await t.unforward(p); tunnel(`closed forward ${p}`) },
      daemonPort: (d: MachineDaemon) => {
        followed.set(d.dir, d.port)
        if (!tunnelLog.daemonPorts.includes(d.port)) tunnelLog.daemonPorts.push(d.port)
        if (!follower) {
          follower = setInterval(() => {
            for (const [dir, cur] of followed) {
              void io.op('daemonPort', dir).then(async (p) => { if (p && p !== cur) { if (!tunnelLog.daemonPorts.includes(p)) tunnelLog.daemonPorts.push(p); await forward(p); followed.set(dir, p) } }).catch(() => {})
            }
          }, 1_000)
        }
        // A link here dials the forward's own port of B's daemon port now (never B's number: it is not bound here).
        return () => forwardedHere(localOf, followed.get(d.dir) ?? d.port, t)
      },
      times,
      stop: stopThere,
    }
    const w = await buildRemoteWorld(root, opts, place)
    return Object.assign(w, { facts, noFiller: judged.smallOnly, commit: dirty ? `${commit} with the working tree's changes` : commit, cleanupOut: () => cleanupOut, sandboxChecks: () => [...sandboxChecks], productionChanges: () => (updateResult?.voided ? [] : [...procsAbort]), update: () => updateResult, writtenUnknown: () => (written ? judgeWritten(written, updateResult).unknown : ['(written-since did not run)']), updateBegan: () => (written ? judgeWritten(written, updateResult).updateBegan : []), localAccess: () => guard?.hits() ?? [], listeners: () => ({ samples: listen.samples, seen: listen.seen.size, open: [...listen.open] }), tunnelFailures: () => [...tunnelFailures], tunnelLog: () => ({ ...tunnelLog, forward: [...tunnelLog.forward], reverse: [...tunnelLog.reverse], daemonPorts: [...tunnelLog.daemonPorts], local: [...tunnelLog.local] }), probes: () => [...probes] })
  } catch (err) {
    await stopThere()
    throw err
  }
}


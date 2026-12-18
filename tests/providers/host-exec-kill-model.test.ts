/**
 * The plans of the random test of a killed process manager (tests/helpers/host-exec-kill-plan.ts),
 * on a model with no process: the quick tier's share of
 * tests/providers/host-exec-kill-fuzz.test.ts, which runs them on real process managers in the
 * slow tier.
 *
 * What is real: the product's own code (createHostExec, twice or three times in this process on
 * one state dir) and the files it writes. What is modelled:
 *   - a wrapper is an object that does what the gate's text does (detached-run.ts GATE): it runs
 *     its command only once it was told `go` on its stdin, ends with the gate's status when its
 *     pipe is closed without the word (a run's pipe is a file here: its wrapper reads the pipe's
 *     end once the process manager closed its writing end, as a pipe's reader does), says so
 *     beside its exit file when the folder is there, and writes its exit file when its command
 *     is over;
 *   - a process manager's death: from one of its own writes on (the plan's point), every write it
 *     asks of the disk fails, it starts and signals nothing more, nothing it started tells it
 *     anything, and every wrapper it had not told reads the end of its pipe. (Its writes fail
 *     and do not hang: it is the same process as the next one here, and the product's own
 *     queues, one per file, are that process's.)
 *   - ps: a wrapper's start time and command line, and (the plan's clock step) another start time
 *     for every process on the process manager that comes after.
 * Only the plan's detached scripts and detached runs are run (a run with pipes needs a process),
 * and a plan whose moment the model has none of is killed once its work is asked. That is every
 * seed of the stop window (stop-line-before: a stop needs a command that is still running, and
 * the model's end by themselves): its window is held by real processes, in
 * tests/providers/host-exec-kill-fuzz.test.ts (its seeds of that window, what it holds as 6) and
 * tests/providers/host-exec-end-line.test.ts (why a stop began is on disk before its signal).
 * Here those seeds hold what every seed holds below, with the kill after their work.
 *
 * What every seed holds:
 *   1. The moment a wrapper is told to go, it is on record: a script's folder is in its place
 *      and names the wrapper's pid; a run's pid is in the audit or in its registry entry.
 *   2. No command runs twice, whoever was asked for it and however often.
 *   3. The next process manager answers every run as it went: one that ran, with its real end
 *      (whatever ps names for its start now); a script that never ran is started by it, once, or
 *      (in its place, never told) read as never started; a detached run that never ran reads
 *      ended with no exit code, or is not known.
 *   4. No wrapper is left waiting at the end.
 *   5. A seed of a window the model has dies in it (unless its own plan can take the point away,
 *      host-exec-kill-plan.ts pointMayNotCome): killed with its work over, it is red.
 *   6. Every file a process manager opened through the model is closed at the end of the seed:
 *      the pipes of its gates (both ends) and a script's files. One left open is a wrapper that
 *      would never read its pipe's end.
 *
 * A failure names its seed and plan, and what happened in order (the model's trace): a plan is
 * the same every time, an interleaving is not (the seeds run at once, a wrapper looks at its pipe
 * every 2 ms, the pids come from one counter), so a red seed may be green when run again alone.
 * HOST_EXEC_FUZZ_SEEDS=7,31 and HOST_EXEC_FUZZ_COUNT=400 choose the seeds, as in the slow test.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { WINDOW_POINTS, planCounts, planOf, pointMayNotCome, told, windowOf, type Op, type Plan, type Point } from '../helpers/host-exec-kill-plan.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-kill-model-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const PATH = guardedPath([], '/usr/bin:/bin')
const TASK = 'kill-model-task-1'
fs.mkdirSync(home, { recursive: true })

const DEFAULT_COUNT = 40
const SEEDS: number[] = process.env.HOST_EXEC_FUZZ_SEEDS
  ? process.env.HOST_EXEC_FUZZ_SEEDS.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0)
  : Array.from({ length: Math.max(1, Number(process.env.HOST_EXEC_FUZZ_COUNT) || DEFAULT_COUNT) }, (_, i) => i + 1)

type Result = { code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
type View = Record<string, unknown> & { running: boolean }
/** A script in its place whose wrapper said it was never told to go: not started. */
const NEVER_STARTED: Result = { code: null, stdout: '', stderr: 'walnut: the script was not started: the process manager that started it ended before it told its wrapper to go', timedOut: false, truncated: false }
/** And one whose wrapper's word is not there to read (a second process manager's wrapper, refused for the same id, wrote its own over it). */
const NO_WORD_LEFT: Result = { code: 255, stdout: '', stderr: 'walnut: the login shell never started the script', timedOut: false, truncated: false }
const RUN_NEVER_STARTED = /^no job \S+ on this host: it never started \(.+\), so nothing ran and it may be run again$/
const NOT_STARTED = /^walnut: the script was not started: /
/** The points of the plans the model has: the others are a real process's (a run with pipes, a stop). */
const MODELLED: readonly Point[] = ['meta-write', 'start', 'pid-written', 'spawned-before', 'spawned-after', 'registry-write', 'result-write', 'start-line-after', 'end-line-before', 'end-line-after']
/** The windows among them: all but the stop's (the header says which real-process tests hold that one). */
const MODEL_WINDOWS = WINDOW_POINTS.filter((p) => MODELLED.includes(p))
/** What a dead process manager's write is answered. */
const gone = (method: string): Error => Object.assign(new Error(`EIO: the process manager is gone (the model), ${method}`), { code: 'EIO' })
const tick = (): Promise<void> => new Promise((r) => { setImmediate(r) })

/** One seed's processes: every wrapper by its pid, and how often each run's command ran. */
interface World {
  stateDir: string; wrappers: Map<number, Wrapper>; ran: Map<string, number>; broken: string[]; ops: Map<string, Op>
  /** What happened, in order: printed with a failure. */
  trace: string[]
  /** Every file a process manager opened through the model, and whether it closed it. */
  handles: Array<{ file: string; by: string; closed: boolean }>
}
/** A process manager of the model. */
interface Pm {
  name: string
  world: World
  dead: boolean
  /** Settled when it dies. */
  death: Promise<void>
  die: () => void
  dieAt?: { point: Point; left: number }
  /** The point it died at, when it died at its plan's point (not killed between steps or with its work over). */
  diedAt?: Point
  fault?: Plan['fault']
  /** Its writes that never come back (its fault): let go, as failed, when it dies. */
  hung: Array<() => void>
  /** The writes of its fault it came to so far (`entry`, `line`, `pid`): a start whose record never comes back is under way until it did. */
  faultSeen: Set<string>
  /** Its calls the disk is still making, and what waits for them once it is dead (its wrappers read their pipes' ends). */
  under: number
  whenOver?: () => void
  /** Settled once it is dead and its wrappers read their pipes' ends: nothing of it is under way any more. */
  left: Promise<void>
  leaves: () => void
  wrappers: Wrapper[]
  core: ReturnType<typeof createHostExec>
}
/** Whose code is running: the process manager a call was made by, through every await and timer of it. */
const who = new AsyncLocalStorage<Pm>()
let nextPid = 5_000_000 // past any pid a system gives: nothing here is a real process
/**
 * The pipes of the runs' gates, by the inode of the file that stands in for each: whether its
 * process manager closed its writing end. A pipe's reader reads its end then; a file's does not,
 * so the model's wrapper asks here.
 */
const pipes = new Map<number, { closed: boolean }>()

/** A wrapper as the gate makes it behave. */
class Wrapper extends EventEmitter {
  readonly pid = ++nextPid
  exitCode: number | null = null
  signalCode: string | null = null
  readonly stdout = null
  readonly stderr = null
  stdin: { end: (word?: string) => void; destroy: () => void; on: () => unknown; once: () => unknown } | null = null
  told = false
  over = false
  readonly exitFile: string
  readonly script: boolean
  readonly id: string
  /** What ps names for it. */
  readonly started: string
  readonly line: string
  private gate: number | null = null
  private pipe: { closed: boolean } | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private started_ = false

  constructor(readonly world: World, readonly pm: Pm, cmd: string, args: string[], stdin: unknown) {
    super()
    this.exitFile = args[3]!
    this.script = path.basename(this.exitFile) === 'exit'
    this.id = this.script ? path.basename(path.dirname(this.exitFile)) : path.basename(this.exitFile).replace(/\.exit$/, '')
    this.started = `Fri Dec 18 10:${String(Math.floor(this.pid / 60) % 60).padStart(2, '0')}:${String(this.pid % 60).padStart(2, '0')} 2026`
    this.line = [cmd, ...args].join(' ')
    world.wrappers.set(this.pid, this)
    pm.wrappers.push(this)
    if (stdin === 'pipe') {
      // A script's: spawn's own pipe. The word, or its end without it.
      this.stdin = { end: (word) => (word === 'go\n' ? this.tell() : this.refuse()), destroy: () => this.refuse(), on: () => this.stdin, once: () => this.stdin }
    } else if (typeof stdin === 'number') {
      // A run's: the reading end of a pipe its process manager holds (a file here). It reads until the word is there.
      this.gate = fs.openSync(`/dev/fd/${stdin}`, 'r')
      this.pipe = pipes.get(fs.fstatSync(this.gate).ino)
      this.timer = setInterval(() => this.look(), 2)
    } else {
      // No gate in front of it: its command runs as it is started.
      setImmediate(() => this.tell())
    }
    setImmediate(() => this.spawned())
  }

  /** It started: its starter closes its own ends of what it handed over. Said once. */
  private spawned(): void { if (!this.started_) { this.started_ = true; this.say('spawn') } }

  private say(event: string, ...a: unknown[]): void { who.run(this.pm, () => { this.emit(event, ...a) }) }
  private look(): void {
    if (this.gate === null) return
    const buf = Buffer.alloc(3)
    if (buf.toString('utf8', 0, fs.readSync(this.gate, buf, 0, 3, 0)) === 'go\n') this.tell()
    // Its writing end closed with no word on it: the pipe's end.
    else if (this.pipe?.closed) this.refuse()
  }
  private closeGate(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.gate !== null) { try { fs.closeSync(this.gate) } catch { /* closed */ } this.gate = null }
  }
  /** Whether a later process manager would find it: read from the disk, as that one would. */
  private onRecord(): boolean {
    try {
      if (this.script) return (JSON.parse(fs.readFileSync(path.join(path.dirname(this.exitFile), 'meta.json'), 'utf8')) as { pid?: unknown }).pid === this.pid
      const audit = (() => { try { return fs.readFileSync(path.join(this.world.stateDir, 'host-exec-audit.jsonl'), 'utf8') } catch { return '' } })()
      if (audit.split('\n').some((l) => l.includes('"spawned"') && l.includes(`"jobId":"${this.id}"`) && l.includes(`"pid":${this.pid}`))) return true
      return new RegExp(`^pid=${this.pid}$`, 'm').test(fs.readFileSync(path.join(this.world.stateDir, 'detached', `host-exec-${this.id}.run`), 'utf8'))
    } catch { return false }
  }
  /** The word: its command runs, and ends by itself a little later. */
  tell(): void {
    if (this.told || this.over) return
    this.told = true
    this.closeGate()
    this.world.trace.push(`the wrapper of ${this.id} (pid ${this.pid}, the ${this.pm.name}'s) is told to go`)
    if (!this.onRecord()) this.world.broken.push(`${this.id}: its wrapper (pid ${this.pid}) was told to go with nothing on record of it`)
    this.world.ran.set(this.id, (this.world.ran.get(this.id) ?? 0) + 1)
    if (this.script) {
      // What the login shell and the script print: the mark, then the script's output.
      const dir = path.dirname(this.exitFile)
      try { fs.appendFileSync(path.join(dir, 'out'), `${(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as { mark: string }).mark}\nout\n`) } catch { /* not in its place: counted above */ }
    }
    const op = this.world.ops.get(this.id)
    const end = setTimeout(() => this.finish(op?.code ?? 0), 4 * (op?.lines ?? 1))
    end.unref?.()
  }
  private finish(code: number): void {
    if (this.over) return
    fs.writeFileSync(this.exitFile, `${code}\n`)
    this.end(0, null)
  }
  private end(code: number | null, signal: string | null): void {
    if (this.over) return
    this.over = true
    this.closeGate()
    this.exitCode = code
    this.signalCode = signal
    this.world.trace.push(`the wrapper of ${this.id} (pid ${this.pid}) ends: ${signal ?? code}`)
    this.say('exit', code, signal)
    this.say('close', code, signal)
  }
  /** Its pipe's end without the word: it says so beside its exit file when the folder is there, and ends with the gate's own status. */
  refuse(): void {
    if (this.told || this.over) return
    try { fs.writeFileSync(`${this.exitFile}.refused`, `${this.pid}\n`) } catch { /* no folder to say it in */ }
    this.end(125, null)
  }
  /** A signal to its group, from whoever is alive. */
  signal(signal: string): void { this.end(null, signal) }
  /** By its handle: its own process manager's, while that one lives. */
  kill(signal: string = 'SIGTERM'): boolean { if (this.over || this.pm.dead) return false; this.end(null, signal); return true }
  /**
   * Its process manager is gone: what that one held open for it is closed with it (here: by its
   * own `spawn` handlers, the one thing they do), nobody listens to it from then on, and one not
   * told reads the end of its pipe.
   */
  orphan(): void { this.spawned(); this.removeAllListeners(); this.refuse() }
}

// ── The disk, as each process manager sees it ───────────────────────────────

/** The calls that change the disk: a read is nobody's to lose (and the product keeps some reads for every caller in the process). */
const WRITES = ['rename', 'appendFile', 'writeFile', 'open', 'mkdir', 'rm', 'unlink'] as const
const readsOnly = (flags: unknown): boolean => flags === undefined || flags === 'r' || (typeof flags === 'number' && (flags & 3) === 0)
let attributed = 0
/** How many files the process managers of every seed opened through the model, and how many of those were closed by the end of their seed. */
const handlesSeen = { opened: 0, closed: 0 }

function kill(pm: Pm): void {
  if (pm.dead) return
  pm.dead = true
  // A wrapper reads its pipe's end once its process manager is no more, and a call the disk was
  // making for that one is made or not by then: a folder renamed into its place as its process
  // manager died is there when its wrapper says, beside its exit file, that it was never told.
  const orphan = () => { for (const w of pm.wrappers) w.orphan(); pm.leaves() }
  if (pm.under === 0) orphan()
  else pm.whenOver = orphan
  for (const letGo of pm.hung.splice(0)) letGo()
  who.run(pm, () => { pm.core.close() })
  pm.die()
}

/** Whether a process manager is at its plan's point, for the time the plan says: it dies there. */
function comes(pm: Pm, point: Point, here = true): boolean {
  if (!here || pm.dead || pm.dieAt?.point !== point || --pm.dieAt.left !== 0) return false
  pm.diedAt = point
  pm.world.trace.push(`the ${pm.name} dies at ${point}`)
  return true
}
/** A file a process manager opened: written down, and (the writing end of a gate's pipe) its word is a point of the plan and its close is the pipe's end. */
function opened(pm: Pm, file: string, flags: unknown, handle: fs.promises.FileHandle): void {
  const rec = { file, by: pm.name, closed: false }
  pm.world.handles.push(rec)
  const gate = path.dirname(file) === path.join(pm.world.stateDir, 'detached') && path.basename(file).startsWith('gate.')
  const pipe = gate && flags === fs.constants.O_RDWR ? { closed: false } : undefined
  const close = handle.close.bind(handle)
  handle.close = async () => { rec.closed = true; if (pipe) pipe.closed = true; return close() }
  if (!pipe) return
  pipes.set(fs.fstatSync(handle.fd).ino, pipe)
  const write = handle.write.bind(handle) as (...a: unknown[]) => Promise<unknown>
  ;(handle as unknown as { write: (...a: unknown[]) => Promise<unknown> }).write = async (...a: unknown[]) => {
    // On record, and about to be told: it dies with the word unsaid.
    if (comes(pm, 'spawned-after')) kill(pm)
    if (pm.dead) throw gone('write')
    return write(...a)
  }
}

/** What a call does to the process manager that makes it, before the disk sees it: its death at its point, or its fault. */
function before(pm: Pm, method: string, a: unknown[]): { hang?: true; after?: () => void } {
  const scripts = path.join(pm.world.stateDir, 'host-script')
  const registry = path.join(pm.world.stateDir, 'detached')
  const reached = (point: Point, here: boolean): boolean => comes(pm, point, here)
  const enospc = (): never => { pm.world.trace.push(`a write of the ${pm.name} fails (${method} ${path.basename(String(a[method === 'rename' ? 1 : 0]))})`); throw Object.assign(new Error(`ENOSPC: no space left on device, ${method}`), { code: 'ENOSPC' }) }
  if (method === 'rename') {
    const [from, to] = a as [string, string]
    const meta = path.basename(to) === 'meta.json' && to.startsWith(scripts + path.sep)
    const runFolder = path.dirname(to) === scripts && /^hs-[A-Za-z0-9_-]+$/.test(path.basename(to))
    const entry = to.startsWith(registry + path.sep) && to.endsWith('.run')
    if (reached('meta-write', meta) || reached('result-write', path.basename(to) === 'result.json' && to.startsWith(scripts + path.sep)) || reached('registry-write', entry) || reached('start', runFolder)) { kill(pm); return {} }
    if (pm.fault?.kind === 'record-hangs' && to === path.join(registry, `host-exec-${pm.fault.id}.run`)) { pm.faultSeen.add('entry'); return { hang: true } }
    if (pm.fault && pm.fault.kind !== 'record-hangs' && meta) {
      const folder = path.basename(path.dirname(to))
      const hasPid = (() => { try { return typeof (JSON.parse(fs.readFileSync(from, 'utf8')) as { pid?: unknown }).pid === 'number' } catch { return false } })()
      if ((folder === pm.fault.id || folder.startsWith(`${pm.fault.id}.`)) && hasPid) { pm.faultSeen.add('pid'); if (pm.fault.kind === 'pid-write-hangs') return { hang: true }; enospc() }
    }
    return { after: () => { if (reached('pid-written', runFolder)) kill(pm) } }
  }
  if (method === 'appendFile' && a[0] === path.join(pm.world.stateDir, 'host-exec-audit.jsonl')) {
    const line = (() => { try { return JSON.parse(String(a[1])) as { event?: string; jobId?: string } } catch { return {} } })()
    if (reached('end-line-before', line.event === 'end') || reached('spawned-before', line.event === 'spawned')) { kill(pm); return {} }
    if (pm.fault?.kind === 'record-hangs' && line.event === 'spawned' && line.jobId === pm.fault.id) { pm.faultSeen.add('line'); enospc() }
    return { after: () => { if (reached('end-line-after', line.event === 'end') || reached('start-line-after', line.event === 'start')) kill(pm) } }
  }
  return {}
}

beforeAll(() => {
  for (const method of WRITES) {
    const real = (fs.promises[method] as (...a: unknown[]) => Promise<unknown>).bind(fs.promises)
    vi.spyOn(fs.promises, method).mockImplementation((async (...a: unknown[]) => {
      const pm = who.getStore()
      if (!pm) return real(...a)
      if (method === 'open' && readsOnly(a[1])) {
        // A read is nobody's to lose; the reading end of a gate's pipe is still one this process manager must close.
        const handle = await real(...a) as fs.promises.FileHandle
        if (path.basename(String(a[0])).startsWith('gate.')) opened(pm, String(a[0]), a[1], handle)
        return handle
      }
      attributed++
      // A dead process manager's write fails; one that dies in this call never sees it made.
      if (pm.dead) throw gone(method)
      const then = before(pm, method, a)
      if (pm.dead) throw gone(method)
      if (then.hang) return new Promise((_, reject) => { pm.hung.push(() => reject(gone(method))) })
      let value: unknown
      pm.under++
      try { value = await real(...a) } finally {
        if (--pm.under === 0 && pm.dead) { const over = pm.whenOver; delete pm.whenOver; over?.() }
      }
      then.after?.()
      // Made, and its process manager died right after: it never learns, and a file it opened is closed with it.
      if (pm.dead) {
        if (method === 'open') await (value as fs.promises.FileHandle).close().catch(() => {})
        throw gone(method)
      }
      if (method === 'open') opened(pm, String(a[0]), a[1], value as fs.promises.FileHandle)
      return value
    }) as never)
  }
})
afterAll(() => {
  vi.restoreAllMocks()
  if (root.includes('walnut-host-exec-kill-model-')) fs.rmSync(root, { recursive: true, force: true })
})

/** mkfifo, with no process: a file stands in for the pipe (the model's wrapper reads the word from it). */
const execFile = ((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
  if (cmd !== 'mkfifo') { setImmediate(() => cb(new Error(`the model starts no process: ${cmd}`), '', '')); return }
  fs.writeFileSync(args[2]!, '', { mode: 0o600 })
  setImmediate(() => cb(null, '', ''))
}) as unknown as NonNullable<NonNullable<HostExecDeps['childProcess']>['execFile']>

function processManager(world: World, name: string, o: { dieAt?: Pm['dieAt']; fault?: Plan['fault']; stepped?: boolean } = {}): Pm {
  let die: () => void = () => {}
  const death = new Promise<void>((r) => { die = r })
  let leaves: () => void = () => {}
  const left = new Promise<void>((r) => { leaves = r })
  const pm = { name, world, dead: false, death, die, dieAt: o.dieAt, fault: o.fault, hung: [], faultSeen: new Set<string>(), under: 0, left, leaves, wrappers: [] } as unknown as Pm
  const live = (pid: number): Wrapper | undefined => { const w = world.wrappers.get(pid); return w && !w.over ? w : undefined }
  const noGroup = (pid: number): Error => Object.assign(new Error(`kill ESRCH: no process group ${pid} in the model`), { code: 'ESRCH' })
  pm.core = who.run(pm, () => createHostExec({
    spawn: (cmd, args, opts) => {
      if (pm.dead) throw new Error('a dead process manager starts nothing')
      if (args[2] !== 'walnut-detached') throw new Error(`the model starts no process: ${cmd} ${args.join(' ')}`)
      return new Wrapper(world, pm, cmd, args, (opts.stdio as unknown[])[0]) as unknown as ChildProcess
    },
    killGroup: (pid, signal) => {
      if (pm.dead) return
      const w = live(pid)
      if (!w) throw noGroup(pid)
      if (signal !== 0) w.signal(signal)
    },
    pidAlive: (pid) => !!live(pid),
    // ps: once the wall clock was stepped, it names another start for every process.
    processStart: async (pid) => { const w = live(pid); return w ? (o.stepped ? `${w.started} (the clock was stepped)` : w.started) : null },
    processCommand: async (pid) => live(pid)?.line ?? null,
    childProcess: { execFile },
    // No answer here gives up on a write: a process manager that is killed waits for nothing.
    recordWaitMs: 10 * 60_000, endLineWaitMs: 10 * 60_000,
    shell: '/bin/sh', home, taskDirRoot, stateDir: world.stateDir, env: { PATH, HOME: home }, promptProbe: null,
  }))
  return pm
}
/** A call made as a process manager's own. */
const as = <T,>(pm: Pm, f: () => Promise<T>): Promise<T> => who.run(pm, f)

const isScript = (o: Op): boolean => o.kind === 'script'
const isRun = (o: Op): boolean => o.kind === 'detached' || o.kind === 'detached-stopped'
const scriptReq = (o: Op) => ({ scriptId: o.id, detach: true, args: [], timeoutMs: 30_000, script: 'echo out' })
const runReq = (o: Op) => ({ jobId: o.id, taskId: TASK, command: 'echo out', detach: true, endGroup: true, background: true })

/** How far each seed came, and its processes: what a seed that stands still is told with. */
const seen = new Map<number, { trace: string[]; world: World }>()
const short = (v: unknown): string => { try { return JSON.stringify(v).slice(0, 240) } catch { return String(v) } }

async function oneSeed(seed: number): Promise<void> {
  const plan = planOf(seed)
  const why = told(plan)
  const trace: string[] = []
  const world: World = { stateDir: path.join(root, `s${seed}`), wrappers: new Map(), ran: new Map(), broken: [], ops: new Map(plan.ops.map((o) => [o.id, o])), trace, handles: [] }
  seen.set(seed, { trace, world })
  const point = 'point' in plan.kill && MODELLED.includes(plan.kill.point) ? { point: plan.kill.point, left: plan.kill.nth } : undefined
  const a = processManager(world, 'first', { dieAt: point, fault: plan.fault })
  const t = plan.twin ? processManager(world, 'beside') : undefined
  const asked: Array<{ o: Op; fromA?: Promise<Result>; fromT?: Promise<Result> }> = []
  /** An answer of the first process manager, or its death, whichever comes first. */
  const orDeath = (p: Promise<unknown>): Promise<unknown> => Promise.race([p.catch(() => {}), a.death])

  // The first process manager: the plan's detached work, until it dies.
  const pending: Array<Promise<unknown>> = []
  for (const [step, o] of plan.ops.entries()) {
    if (a.dead) break
    if (isScript(o) || isRun(o)) {
      const hangs = plan.fault?.id === o.id && plan.fault.kind !== 'pid-write-fails'
      const entry: typeof asked[number] = { o }
      asked.push(entry)
      let answer: Promise<unknown>
      if (isScript(o)) {
        entry.fromA = as(a, () => a.core.script(scriptReq(o)))
        answer = entry.fromA
        if (t && plan.twin === o.id) { entry.fromT = as(t, () => t.core.script(scriptReq(o))); entry.fromT.catch(() => {}) }
        // Its end, too, is the first one's to see: it reads the run again once started.
      } else {
        answer = as(a, async () => { await a.core.run(runReq(o)); return a.core.read({ jobId: o.id, taskId: TASK, wait: 5_000 }) })
      }
      answer.then((v) => trace.push(`the first answered ${o.id}: ${short(v)}`), (err: Error) => trace.push(`the first refused ${o.id}: ${err.message}`))
      trace.push(`the first is asked for ${o.id}`)
      // One whose record never comes back is not answered while its process manager lives.
      if (!hangs) pending.push(answer)
      if (o.settle && !hangs) await orDeath(answer)
      else await tick()
    }
    if ('afterStep' in plan.kill && plan.kill.afterStep === step) { trace.push(`the first is killed after step ${step}`); kill(a) }
  }
  if (!a.dead) {
    await orDeath(Promise.all(pending.map((p) => p.catch(() => {}))))
    // A start whose record never comes back is under way until it came to the writes of its fault (or its process manager died on the way).
    const fault = plan.fault
    if (!a.dead && fault && fault.kind !== 'pid-write-fails' && asked.some((x) => x.o.id === fault.id)) {
      const writes = fault.kind === 'record-hangs' ? ['entry', 'line'] : ['pid']
      await orDeath(vi.waitFor(() => expect(writes.filter((w) => !a.faultSeen.has(w)), `${why}\nthe writes of its fault ${fault.id} never came to`).toEqual([]), { timeout: 10_000, interval: 2 }))
    }
    if (!a.dead) trace.push('the first is killed once its work is over')
    kill(a)
  }
  // The next one comes after the first is gone for good: what the disk was still doing for it is
  // done, and its wrappers read their pipes' ends (a process manager starts long after a wrapper
  // has read that; the test on real processes waits for each wrapper to be gone the same way).
  // 2026-12-18, seed 284: the second was asked while a write of the dead first was still under
  // way, its wrapper had not said it was never told yet, and the run read as ended with its
  // process manager.
  await a.left
  trace.push('the first is gone')
  // 5. A seed of a window the model has dies in it: killed with its work over, its window was not tested.
  const window = windowOf(plan)
  if (window && MODEL_WINDOWS.includes(window) && pointMayNotCome(plan) === null) {
    expect(a.diedAt, `${why}\na seed of the ${window} window must die there, and its process manager was killed ${'afterStep' in plan.kill ? 'between two steps' : 'once its work was over'}: the write that point stands for is no longer made, or the model no longer sees it`).toBe(window)
  }

  // The second one, on what the first left: with the plan's clock step, ps names another start for every process.
  const b = processManager(world, 'second', { stepped: !!plan.clock })
  try {
    for (const { o, fromT } of asked) {
      const told = () => world.ran.get(o.id) ?? 0
      trace.push(`the second is asked for ${o.id}`)
      if (isScript(o)) {
        const result = await as(b, () => b.core.script(scriptReq(o)))
        if (told() === 0 && plan.twin === o.id) expect([NEVER_STARTED, NO_WORD_LEFT], `${why}\n${o.id} never ran: the second process manager's answer`).toContainEqual(result)
        else if (told() === 0) expect(result, `${why}\n${o.id} never ran: the second process manager's answer`).toEqual(NEVER_STARTED)
        else expect(result, `${why}\n${o.id} ran: the second process manager's answer`).toMatchObject({ code: o.code, stdout: 'out\n', timedOut: false, truncated: false })
        expect(await as(b, () => b.core.script(scriptReq(o))), `${why}\n${o.id} asked once more`).toEqual(result)
        const beside = await fromT
        if (beside && !NOT_STARTED.test(beside.stderr)) expect(result, `${why}\n${o.id}: the answer of the process manager beside the first`).toEqual(beside)
      } else {
        const read = await as(b, () => b.core.read({ jobId: o.id, taskId: TASK, wait: 10_000 }) as Promise<View>).then((view) => ({ view }), (err: Error) => ({ err }))
        const v = 'view' in read ? read.view : null
        if (told() === 0) {
          // Started and never told: its wrapper said so as it ended, and the run is no job, said as one that never started.
          const wasStarted = [...world.wrappers.values()].some((w) => !w.script && w.id === o.id)
          if (wasStarted) expect('err' in read ? read.err.message : `answered ${short(v)}`, `${why}\n${o.id} was started and never told to go`).toMatch(RUN_NEVER_STARTED)
          // Why is a field of the answer too: the server reads the fact there (host-exec.ts neverStartedOf), never in the words.
          if (wasStarted && 'err' in read) {
            const reason = (read.err as Error & { data?: { neverStarted?: unknown } }).data?.neverStarted
            expect(typeof reason === 'string' && reason !== '' && read.err.message.includes(`(${reason})`), `${why}\n${o.id} was started and never told to go: the reason as a field of the answer, ${String(reason)}, against its words, ${read.err.message}`).toBe(true)
          }
          else if (v) expect(v, `${why}\n${o.id} never ran`).toMatchObject({ running: false, exitCode: null })
        } else {
          expect(v, `${why}\n${o.id} ran: the second process manager's answer`).toMatchObject({ running: false, exitCode: o.code, killed: false, timedOut: false })
          expect(v!.daemonEnded, `${why}\n${o.id} ran and reads as ended with its process manager`).toBeUndefined()
        }
      }
      trace.push(`the second answered ${o.id}`)
      // 2. Once, whoever was asked for it.
      expect(told(), `${why}\n${o.id}: how often its command ran`).toBeLessThanOrEqual(1)
    }
    // 1. Every wrapper told to go was on record at that moment.
    expect(world.broken, why).toEqual([])
    // 4. None waits: every wrapper is over (one told ends by itself; one never told read its pipe's end).
    await vi.waitFor(() => expect([...world.wrappers.values()].filter((w) => !w.over).map((w) => `${w.id} (${w.told ? 'told' : 'waiting'}, started by the ${w.pm.name})`), why).toEqual([]), { timeout: 10_000, interval: 5 })
  } finally {
    kill(b)
    if (t) kill(t)
  }
  // 6. Every process manager is gone: nothing it opened through the model is still open.
  await vi.waitFor(() => expect(world.handles.filter((h) => !h.closed).map((h) => `${h.file} (opened by the ${h.by})`), `${why}\nfiles still open`).toEqual([]), { timeout: 10_000, interval: 5 })
  handlesSeen.opened += world.handles.length
  handlesSeen.closed += world.handles.filter((h) => h.closed).length
}

describe('the plans of the killed process manager test, on a model with no process', () => {
  for (const seed of SEEDS) {
    it.concurrent(`seed ${seed}: ${told(planOf(seed)).replace(/^seed \d+ \([^)]*\): /, '')}`, async () => {
      const said = told(planOf(seed))
      // A seed that stands still says how far it came, in place of a bare timeout.
      let watch: ReturnType<typeof setTimeout> | undefined
      const still = new Promise<never>((_, reject) => {
        watch = setTimeout(() => {
          const s = seen.get(seed)
          reject(new Error(`the model stood still. It came as far as: ${s?.trace.join(' | ')}. Its wrappers: ${[...(s?.world.wrappers.values() ?? [])].map((w) => `${w.id} pid ${w.pid} of the ${w.pm.name} (${w.told ? 'told' : 'not told'}, ${w.over ? `over ${w.exitCode ?? w.signalCode}` : 'there'})`).join('; ')}`))
        }, 20_000)
      })
      try { await Promise.race([oneSeed(seed), still]) } catch (err) {
        // The plan, then what failed, then what happened in order: the interleaving is not the plan's.
        if (err instanceof Error) err.message = `${err.message.includes(said) ? '' : `${said}\n`}${err.message}\nIn order: ${seen.get(seed)?.trace.join(' | ') ?? '(nothing)'}`
        throw err
      } finally { clearTimeout(watch); seen.delete(seed) }
    }, 30_000)
  }

  it('the model saw the product\'s own writes as each process manager\'s', () => {
    // Were a write not known for its process manager's, no plan would die at its point.
    expect(attributed).toBeGreaterThan(SEEDS.length)
    // And the files they opened (a gate's two ends, a run's log): a seed killed before its first
    // start opens none, so this is asked of all of them together. Each was closed by its seed's end.
    expect(handlesSeen.opened).toBeGreaterThan(SEEDS.length)
    expect(handlesSeen.closed).toBe(handlesSeen.opened)
  })

  it('the default seeds hold every window five times, and each with a broken write, a stepped clock and a second process manager', () => {
    const counts = planCounts(DEFAULT_COUNT)
    console.log(`[host-exec-kill-model] seeds 1 to ${DEFAULT_COUNT}: ${JSON.stringify(counts)}; seeds 1 to 400: ${JSON.stringify(planCounts(400))}`)
    for (const point of WINDOW_POINTS) expect(counts.moments[point], `seeds killed at ${point}`).toBe(DEFAULT_COUNT / 8)
    expect({ faults: Object.values(counts.faults).reduce((x, y) => x + y, 0), clock: counts.clock, twin: counts.twin }).toEqual({ faults: DEFAULT_COUNT / 5, clock: DEFAULT_COUNT / 5, twin: DEFAULT_COUNT / 5 })
    // What the model itself holds of them: five windows of the six (not the stop's), and the seeds
    // of those that must die in their window (the others' own plans can take the point away).
    expect(MODEL_WINDOWS).toEqual(['meta-write', 'start', 'pid-written', 'spawned-before', 'spawned-after'])
    const plans = Array.from({ length: DEFAULT_COUNT }, (_, i) => planOf(i + 1))
    const inWindow = plans.filter((p) => { const w = windowOf(p); return w !== null && MODEL_WINDOWS.includes(w) })
    expect({ seeds: inWindow.length, mustDieThere: inWindow.filter((p) => pointMayNotCome(p) === null).length }).toEqual({ seeds: 25, mustDieThere: 20 })
    // The same seed is the same plan.
    expect(planOf(7)).toEqual(planOf(7))
  })
})

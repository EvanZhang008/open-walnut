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
 *     pipe is closed without the word, and writes its exit file when its command is over;
 *   - a process manager's death: from one of its own writes on (the plan's point), every write it
 *     asks of the disk fails, it starts and signals nothing more, nothing it started tells it
 *     anything, and every wrapper it had not told reads the end of its pipe. (Its writes fail
 *     and do not hang: it is the same process as the next one here, and the product's own
 *     queues, one per file, are that process's.)
 *   - ps: a wrapper's start time and command line, and (the plan's clock step) another start time
 *     for every process on the process manager that comes after.
 * Only the plan's detached scripts and detached runs are run (a run with pipes needs a process),
 * and a plan whose moment the model has none of is killed once its work is asked.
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
 *
 * A failure names its seed and plan; HOST_EXEC_FUZZ_SEEDS=7,31 and HOST_EXEC_FUZZ_COUNT=400 choose
 * the seeds, as in the slow test.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { WINDOW_POINTS, planCounts, planOf, told, type Op, type Plan, type Point } from '../helpers/host-exec-kill-plan.js'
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
const NEVER_STARTED: Result = { code: 255, stdout: '', stderr: 'walnut: the login shell never started the script', timedOut: false, truncated: false }
const NOT_STARTED = /^walnut: the script was not started: /
/** The points of the plans the model has: the others are a real process's (a run with pipes, a stop). */
const MODELLED: readonly Point[] = ['meta-write', 'start', 'pid-written', 'spawned-before', 'spawned-after', 'registry-write', 'result-write', 'start-line-after', 'end-line-before', 'end-line-after']
/** What a dead process manager's write is answered. */
const gone = (method: string): Error => Object.assign(new Error(`EIO: the process manager is gone (the model), ${method}`), { code: 'EIO' })
const tick = (): Promise<void> => new Promise((r) => { setImmediate(r) })

/** One seed's processes: every wrapper by its pid, and how often each run's command ran. */
interface World { stateDir: string; wrappers: Map<number, Wrapper>; ran: Map<string, number>; broken: string[]; ops: Map<string, Op> }
/** A process manager of the model. */
interface Pm {
  name: string
  world: World
  dead: boolean
  /** Settled when it dies. */
  death: Promise<void>
  die: () => void
  dieAt?: { point: Point; left: number }
  fault?: Plan['fault']
  /** Its writes that never come back (its fault): let go, as failed, when it dies. */
  hung: Array<() => void>
  wrappers: Wrapper[]
  core: ReturnType<typeof createHostExec>
}
/** Whose code is running: the process manager a call was made by, through every await and timer of it. */
const who = new AsyncLocalStorage<Pm>()
let nextPid = 5_000_000 // past any pid a system gives: nothing here is a real process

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
    this.say('exit', code, signal)
    this.say('close', code, signal)
  }
  /** Its pipe's end without the word: the gate's own status. */
  refuse(): void { if (!this.told) this.end(125, null) }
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

function kill(pm: Pm): void {
  if (pm.dead) return
  pm.dead = true
  for (const w of pm.wrappers) w.orphan()
  for (const letGo of pm.hung.splice(0)) letGo()
  who.run(pm, () => { pm.core.close() })
  pm.die()
}

/** What a call does to the process manager that makes it, before the disk sees it: its death at its point, or its fault. */
function before(pm: Pm, method: string, a: unknown[]): { hang?: true; after?: () => void } {
  const scripts = path.join(pm.world.stateDir, 'host-script')
  const registry = path.join(pm.world.stateDir, 'detached')
  const reached = (point: Point, here: boolean): boolean => here && pm.dieAt?.point === point && --pm.dieAt.left === 0
  const enospc = (): never => { throw Object.assign(new Error(`ENOSPC: no space left on device, ${method}`), { code: 'ENOSPC' }) }
  if (method === 'rename') {
    const [from, to] = a as [string, string]
    const meta = path.basename(to) === 'meta.json' && to.startsWith(scripts + path.sep)
    const runFolder = path.dirname(to) === scripts && /^hs-[A-Za-z0-9_-]+$/.test(path.basename(to))
    const entry = to.startsWith(registry + path.sep) && to.endsWith('.run')
    if (reached('meta-write', meta) || reached('result-write', path.basename(to) === 'result.json' && to.startsWith(scripts + path.sep)) || reached('registry-write', entry) || reached('start', runFolder)) { kill(pm); return {} }
    if (pm.fault?.kind === 'record-hangs' && to === path.join(registry, `host-exec-${pm.fault.id}.run`)) return { hang: true }
    if (pm.fault && pm.fault.kind !== 'record-hangs' && meta) {
      const folder = path.basename(path.dirname(to))
      const hasPid = (() => { try { return typeof (JSON.parse(fs.readFileSync(from, 'utf8')) as { pid?: unknown }).pid === 'number' } catch { return false } })()
      if ((folder === pm.fault.id || folder.startsWith(`${pm.fault.id}.`)) && hasPid) { if (pm.fault.kind === 'pid-write-hangs') return { hang: true }; enospc() }
    }
    return { after: () => { if (reached('pid-written', runFolder)) kill(pm) } }
  }
  if (method === 'appendFile' && a[0] === path.join(pm.world.stateDir, 'host-exec-audit.jsonl')) {
    const line = (() => { try { return JSON.parse(String(a[1])) as { event?: string; jobId?: string } } catch { return {} } })()
    if (reached('end-line-before', line.event === 'end') || reached('spawned-before', line.event === 'spawned')) { kill(pm); return {} }
    if (pm.fault?.kind === 'record-hangs' && line.event === 'spawned' && line.jobId === pm.fault.id) enospc()
    return { after: () => { if (reached('end-line-after', line.event === 'end') || reached('start-line-after', line.event === 'start') || reached('spawned-after', line.event === 'spawned')) kill(pm) } }
  }
  return {}
}

beforeAll(() => {
  for (const method of WRITES) {
    const real = (fs.promises[method] as (...a: unknown[]) => Promise<unknown>).bind(fs.promises)
    vi.spyOn(fs.promises, method).mockImplementation((async (...a: unknown[]) => {
      const pm = who.getStore()
      if (!pm || (method === 'open' && readsOnly(a[1]))) return real(...a)
      attributed++
      // A dead process manager's write fails; one that dies in this call never sees it made.
      if (pm.dead) throw gone(method)
      const then = before(pm, method, a)
      if (pm.dead) throw gone(method)
      if (then.hang) return new Promise((_, reject) => { pm.hung.push(() => reject(gone(method))) })
      const value = await real(...a)
      then.after?.()
      // Made, and its process manager died right after: it never learns, and a file it opened is closed with it.
      if (pm.dead) {
        if (method === 'open') await (value as fs.promises.FileHandle).close().catch(() => {})
        throw gone(method)
      }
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
  const pm = { name, world, dead: false, death, die, dieAt: o.dieAt, fault: o.fault, hung: [], wrappers: [] } as unknown as Pm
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
  const world: World = { stateDir: path.join(root, `s${seed}`), wrappers: new Map(), ran: new Map(), broken: [], ops: new Map(plan.ops.map((o) => [o.id, o])) }
  const trace: string[] = []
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
  if (!a.dead) { await orDeath(Promise.all(pending.map((p) => p.catch(() => {})))); if (!a.dead) trace.push('the first is killed once its work is over'); kill(a) }
  trace.push('the first is gone')

  // The second one, on what the first left: with the plan's clock step, ps names another start for every process.
  const b = processManager(world, 'second', { stepped: !!plan.clock })
  try {
    for (const { o, fromT } of asked) {
      const told = () => world.ran.get(o.id) ?? 0
      trace.push(`the second is asked for ${o.id}`)
      if (isScript(o)) {
        const result = await as(b, () => b.core.script(scriptReq(o)))
        if (told() === 0) expect(result, `${why}\n${o.id} never ran: the second process manager's answer`).toEqual(NEVER_STARTED)
        else expect(result, `${why}\n${o.id} ran: the second process manager's answer`).toMatchObject({ code: o.code, stdout: 'out\n', timedOut: false, truncated: false })
        expect(await as(b, () => b.core.script(scriptReq(o))), `${why}\n${o.id} asked once more`).toEqual(result)
        const beside = await fromT
        if (beside && !NOT_STARTED.test(beside.stderr)) expect(result, `${why}\n${o.id}: the answer of the process manager beside the first`).toEqual(beside)
      } else {
        const v = await as(b, () => b.core.read({ jobId: o.id, taskId: TASK, wait: 10_000 }) as Promise<View>).catch(() => null)
        if (told() === 0) { if (v) expect(v, `${why}\n${o.id} never ran`).toMatchObject({ running: false, exitCode: null }) }
        else {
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
        if (err instanceof Error && !err.message.includes(said)) err.message = `${said}\n${err.message}`
        throw err
      } finally { clearTimeout(watch); seen.delete(seed) }
    }, 30_000)
  }

  it('the model saw the product\'s own writes as each process manager\'s', () => {
    // Were a write not known for its process manager's, no plan would die at its point.
    expect(attributed).toBeGreaterThan(SEEDS.length)
  })

  it('the default seeds hold every window five times, and each with a broken write, a stepped clock and a second process manager', () => {
    const counts = planCounts(DEFAULT_COUNT)
    console.log(`[host-exec-kill-model] seeds 1 to ${DEFAULT_COUNT}: ${JSON.stringify(counts)}; seeds 1 to 400: ${JSON.stringify(planCounts(400))}`)
    for (const point of WINDOW_POINTS) expect(counts.moments[point], `seeds killed at ${point}`).toBe(DEFAULT_COUNT / 8)
    expect({ faults: Object.values(counts.faults).reduce((x, y) => x + y, 0), clock: counts.clock, twin: counts.twin }).toEqual({ faults: DEFAULT_COUNT / 5, clock: DEFAULT_COUNT / 5, twin: DEFAULT_COUNT / 5 })
    // The same seed is the same plan.
    expect(planOf(7)).toEqual(planOf(7))
  })
})

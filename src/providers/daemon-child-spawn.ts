/**
 * How the session daemon starts a child process (an agent CLI, a host_exec
 * command, a terminal, `ps`), with the runtime's own defaults filled in.
 *
 * The daemon ran as a process of its own that set its umask to 077, moved its
 * cwd to the daemon dir and edited its own env, so every child got those three
 * by inheritance. A runtime created inside another process (createDaemonRuntime
 * in daemon-standalone.ts) may touch none of them, so each child is given them
 * here instead:
 *   - env: the runtime's env when the caller names none;
 *   - cwd: the runtime's dir (once started) when the caller names none;
 *   - umask: set for the instant the child is forked and put back at once. The
 *     fork happens inside the call, so nothing else on this thread runs with it;
 *     a call that does no fork (an error before it) restores it just the same.
 * A caller's own env and cwd always win. Pure wiring: the raw functions are passed in.
 *
 * With a spawn pool (spawn-pool.ts: a runtime inside a server's process), execFile starts its child
 * on the pool's thread, which gives it the umask itself; one with `shell` stays here. spawn does
 * so only for a caller that asks (`offLoop: true`, see "Off the event loop" below): its pid comes later.
 *
 * With `contain` (also a runtime inside a server's process, where an uncaught error ends the
 * server), every callback a caller hands in through these functions is guarded: execFile's
 * callback and each listener added to a returned child or to its stdin, stdout and stderr. A
 * throw there is reported and the runtime goes on; a daemon program passes none and keeps its
 * crash-and-restart rule.
 */
import type * as cp from 'node:child_process'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { promisify } from 'node:util'

export interface DaemonChildDefaults {
  /** The env a child gets when its caller names none. */
  env: NodeJS.ProcessEnv
  /** The cwd a child gets when its caller names none; undefined leaves the process's own. */
  cwd: () => string | undefined
  /** The umask a child is forked with; null leaves the process's own. */
  umask: number | null
  /** Guards a callback (daemon-runtime-timers.ts contain()); left out, callbacks run as given. */
  contain?: <A extends unknown[]>(what: string, fn: (...args: A) => unknown) => (...args: A) => void
}

// `once` and `prependOnceListener` are left as they are: they add their own one-time wrapper through
// `on`/`prependListener`, which guard it here. Each guard carries `.listener` (the caller's function),
// so a removal by that function finds it the way node's own once-wrappers are found.
const LISTENER_ADDERS = ['on', 'addListener', 'prependListener'] as const
const LISTENER_REMOVERS = ['off', 'removeListener'] as const

/**
 * Every listener later added to `emitter` runs guarded by `contain`. A removal by the caller's own
 * function finds the guarded one (one guard per function and emitter). Returns the emitter.
 */
export function containListeners<T>(emitter: T, contain: NonNullable<DaemonChildDefaults['contain']>): T {
  if (!emitter || typeof emitter !== 'object') return emitter
  const em = emitter as unknown as Record<string, unknown>
  const guards = new WeakMap<object, (...a: unknown[]) => void>()
  const guardOf = (event: unknown, fn: unknown) => {
    if (typeof fn !== 'function') return fn
    let g = guards.get(fn)
    if (!g) {
      g = contain(`child ${String(event)} listener`, fn as (...a: unknown[]) => unknown)
      ;(g as unknown as { listener: unknown }).listener = (fn as { listener?: unknown }).listener ?? fn
      guards.set(fn, g)
    }
    return g
  }
  for (const name of LISTENER_ADDERS) {
    const add = em[name]
    if (typeof add !== 'function') continue
    em[name] = function (this: unknown, event: unknown, fn: unknown) { return (add as (...a: unknown[]) => unknown).call(this, event, guardOf(event, fn)) }
  }
  for (const name of LISTENER_REMOVERS) {
    const remove = em[name]
    if (typeof remove !== 'function') continue
    em[name] = function (this: unknown, event: unknown, fn: unknown) {
      return (remove as (...a: unknown[]) => unknown).call(this, event, (typeof fn === 'function' && guards.get(fn)) || fn)
    }
  }
  return emitter
}

/** A returned child and its three streams with their listeners guarded. */
function containChild<T>(child: T, contain: DaemonChildDefaults['contain']): T {
  if (!contain || !child || typeof child !== 'object') return child
  const c = child as unknown as Record<string, unknown>
  for (const stream of ['stdin', 'stdout', 'stderr']) if (c[stream]) containListeners(c[stream], contain)
  return containListeners(child, contain)
}

interface RawChildProcess {
  spawn: typeof cp.spawn
  execFile: typeof cp.execFile
  execFileSync: typeof cp.execFileSync
  execSync: typeof cp.execSync
  /** Bun.spawn, where the runtime has it. */
  bunSpawn?: (...args: never[]) => unknown
  /** process.umask: injected so a test can watch it. */
  umask: (mask?: number) => number
  /** Starts execFile's children, and spawn's when asked (`offLoop`), off this thread (spawn-pool.ts), with the defaults' umask. */
  pool?: OffLoopPool
}

type Opts = Record<string, unknown> & { cwd?: unknown; env?: unknown }

export interface DaemonChildSpawn {
  spawn: typeof cp.spawn
  execFile: typeof cp.execFile
  execFileSync: typeof cp.execFileSync
  execSync: typeof cp.execSync
  bunSpawn: (argv: string[], opts?: Record<string, unknown>) => unknown
}

/**
 * The child-process functions a module the runtime imports starts its children with. The
 * runtime passes its wrapped ones (env, cwd, umask 077 filled in); any other caller leaves
 * them out and gets node's own, so its behaviour stays as it was.
 */
export type ChildProcessFns = Pick<DaemonChildSpawn, 'spawn' | 'execFile' | 'execFileSync' | 'execSync'>

/**
 * What such a module is handed: the functions it uses and `env`, the env it builds a child's
 * env from where it would read process.env. Every field left out is node's own / process.env.
 * The runtime hands every module the same one (all four functions and its env).
 */
export type ChildProcessUse<K extends keyof ChildProcessFns = keyof ChildProcessFns> =
  Partial<Pick<ChildProcessFns, K>> & { env?: NodeJS.ProcessEnv }

const isObject = (v: unknown): v is Opts => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Off the event loop
 * ------------------
 * A child start holds the thread that makes it until the child has exec'd. With Bun 1.4.4 on a
 * Linux older than 5.11 the child first looks at every descriptor up to the open-file limit (its
 * close_range(CLOSE_RANGE_CLOEXEC) is refused there), about 35 ms of CPU at 65535; on a host short
 * of CPU 100 to 400 ms of the server's loop a start (2026-12-15, one host: 59,068 starts on the loop
 * in 19 h, 4,339 s; trigger checks and host_exec runs nearly all of it). A caller that passes
 * `offLoop: true` to spawn has it started on the spawn pool's thread instead, when the runtime has a
 * pool (inside a server's process) that is not tripped, and its stdio can go there (`offLoopLine`
 * names the line it waits its turn in there). What it gets differs from node's ChildProcess in what
 * it must then not rely on:
 *   - `pid` is set at 'spawn' (or the start fails: 'error', then 'close' with the negative errno),
 *     never on return; a descriptor in its stdio must stay open until one of the two. offLoopStart
 *     gives the outcome as a promise that always settles;
 *   - `killGroup(signal)` signals the group a detached child leads, also before 'spawn' (a start
 *     still waiting its turn then never runs: it is told as a child that signal ended);
 *   - a detached child with no piped stdio (a run that outlives the runtime) runs on when the pool
 *     closes (no longer followed: the next runtime adopts it) or its thread dies (its end is still
 *     told, 'exit' then 'close'); a streamed one ends with the pool (SIGTERM, then SIGKILL; its
 *     group when detached), so a long-lived child the runtime must leave running stays on this thread.
 * Without a pool, or with stdio that cannot cross, it is node's spawn on this thread, as before.
 */
export interface OffLoopPool {
  execFile(file: string, args: string[], options: Record<string, unknown>, callback?: (error: Error | null, stdout: unknown, stderr: unknown) => void): unknown
  spawn?(command: string, args: string[], options: Record<string, unknown>, start?: { line?: string }): unknown
  spawnDetached?(command: string, args: string[], options: Record<string, unknown>, start?: { onWithdraw?: (withdraw: () => StartState) => void }): Promise<unknown>
  /** False while the pool is not trusted (spawn-pool.ts available). */
  readonly available?: boolean
  /** The thread's progress now (spawn-pool.ts progress). */
  progress?(): number | undefined
  /** A caller gave up waiting for a start made at that progress (spawn-pool.ts startOverdue). */
  startOverdue?(since?: number): void
}

/** What a withdraw of a detached start found (spawn-pool.ts StartState). */
export type StartState = 'withdrawn' | 'starting' | 'answered'

/** spawn's options with the opt-in; node's own spawn never sees these two through the runtime. */
export type OffLoopSpawnOptions = cp.SpawnOptions & { offLoop?: true; offLoopLine?: string }

/** How an off-loop start went: started (its pid), or not (why; the child never ran). */
export type OffLoopOutcome = { pid: number } | { error: Error & { code?: unknown } }

/**
 * A child started with `offLoop`: node's ChildProcess, its pid known from 'spawn', and its group's
 * signal. A caller that gives up waiting for its start says so (`startOverdue`: counted against the
 * pool only when its thread made no progress since this call, spawn-pool.ts POOL_OVERDUE_TO_TRIP). A
 * detached one can be withdrawn (`withdrawStart`, StartState): 'withdrawn' when the pool's thread had
 * not begun it and never will (nothing more is told; the caller may start it elsewhere), else its
 * start's outcome comes as usual.
 */
export type OffLoopChild = cp.ChildProcess & {
  killGroup?: (signal?: NodeJS.Signals) => boolean
  startOverdue?: () => void
  withdrawStart?: () => StartState
}

const STARTED = Symbol('offLoopStarted')

/**
 * The start of a child spawn started off the loop: settles once at its 'spawn' (the pid), its
 * 'error', or its 'close' (a start called off before it ran), whichever comes first. Null for a
 * child node's spawn started on this thread (its pid was known on return).
 */
export function offLoopStart(child: cp.ChildProcess): Promise<OffLoopOutcome> | null {
  return (child as unknown as { [STARTED]?: Promise<OffLoopOutcome> })[STARTED] ?? null
}

/** Marks a child started off the loop with its start's outcome (listened to before any caller can). */
function withStart<T extends cp.ChildProcess>(child: T): T {
  const started = new Promise<OffLoopOutcome>((resolve) => {
    child.once('spawn', () => resolve({ pid: child.pid! }))
    child.once('error', (error: Error) => resolve({ error }))
    child.once('close', () => resolve({ error: Object.assign(new Error('the start was called off before it ran'), { code: 'START_CALLED_OFF' }) }))
  })
  Object.defineProperty(child, STARTED, { value: started })
  return child
}

const stdioOf = (stdio: unknown): unknown[] => [0, 1, 2].map((i) => (typeof stdio === 'string' ? stdio : Array.isArray(stdio) ? stdio[i] : undefined) ?? 'pipe')

/** stdio that can go to the pool's thread: 'pipe', 'ignore', 'inherit' or a descriptor, at most three, and no shell. */
function offLoopStdio(opts: Opts): boolean {
  if (opts.shell) return false
  const raw = opts.stdio
  if (Array.isArray(raw) && raw.length > 3) return false
  return stdioOf(raw).every((s) => s === 'pipe' || s === 'ignore' || s === 'inherit' || s === null || (typeof s === 'number' && Number.isInteger(s) && s >= 0))
}

/**
 * Starts on the pool. A detached child with no piped stdio goes as a detached start (it outlives the
 * pool, which follows its pid even if its thread dies); any other as a streamed one.
 */
function spawnOffLoop(pool: OffLoopPool, command: string, args: string[], opts: Opts, line: string | undefined): cp.ChildProcess {
  const piped = stdioOf(opts.stdio).some((s) => s === 'pipe')
  if (opts.detached === true && !piped && pool.spawnDetached) return detachedStart(pool, command, args, opts)
  if (!pool.spawn) throw new Error('this pool has no streamed spawn')
  return pool.spawn(command, args, opts, line ? { line } : undefined) as cp.ChildProcess
}

type StandIn = OffLoopChild & { pid: number | undefined; exitCode: number | null; signalCode: NodeJS.Signals | null; killed: boolean }
/** The pool's child of a detached start (spawn-pool.ts PooledChild), once it started. */
type PoolChild = cp.ChildProcess & { pid: number; killGroup?: (signal?: NodeJS.Signals) => boolean }

/** A detached start's stand-in, returned at once: what the pool's child tells, once it started, is told here. */
function detachedStart(pool: OffLoopPool, command: string, args: string[], opts: Opts): cp.ChildProcess {
  const ee = new EventEmitter() as unknown as StandIn
  ee.pid = undefined
  ee.exitCode = null
  ee.signalCode = null
  ee.killed = false
  ;(ee as unknown as Record<string, unknown>).stdin = null
  ;(ee as unknown as Record<string, unknown>).stdout = null
  ;(ee as unknown as Record<string, unknown>).stderr = null
  const abort = new AbortController()
  /** The pool's child (spawn-pool.ts PooledChild): its signals go through the pool's thread (send). */
  let started: PoolChild | null = null
  /** Its end is known (or it never ran): nothing is signalled any more (its pid may be another's). */
  let over = false
  /** Signalled before it started: the start is called off, or, when it already began, the signal follows it. */
  let calledOff: { signal: NodeJS.Signals; group: boolean } | null = null
  const tell = (event: string, ...a: unknown[]) => { if (ee.listenerCount(event) > 0 || event !== 'error') ee.emit(event, ...a) }
  /**
   * Through the pool's child, never by pid from here: while the pool's thread lives it signals the
   * child it still holds (one it reaped, ended before this side read its 'exit', is no longer there,
   * so a pid taken by another process meanwhile is never reached); only after the thread died (the
   * child is `lost`, unreaped, its pid still its own) does the pool's child signal its pid itself.
   */
  const send = (child: PoolChild, signal: NodeJS.Signals, group: boolean): boolean => {
    try { return group && child.killGroup ? child.killGroup(signal) : child.kill(signal) } catch { return false }
  }
  let withdraw: (() => StartState) | null = null
  void (pool.spawnDetached!(command, args, { ...opts, signal: abort.signal }, { onWithdraw: (w) => { withdraw = w } }) as Promise<PoolChild>).then((child) => {
    started = child
    ee.pid = child.pid
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => { over = true; ee.exitCode = code; ee.signalCode = signal; tell('exit', code, signal) })
    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => { over = true; tell('close', code, signal) })
    // Its pool's thread ended while it runs on: the pool follows its pid and tells 'exit' when it ends.
    child.on('error', (err: Error & { code?: unknown }) => { if (err.code !== 'POOL_WORKER_DIED') tell('error', err) })
    tell('spawn')
    if (calledOff) send(child, calledOff.signal, calledOff.group)
  }, (err: Error & { errno?: unknown; name?: string; code?: unknown }) => {
    over = true
    // Called off before the thread began it (withdrawn, or cancelled in its queue): told as a child
    // that signal ended, before it did anything.
    if (calledOff && (err.code === 'POOL_WITHDRAWN' || err.name === 'AbortError')) {
      ee.exitCode = null
      ee.signalCode = calledOff.signal
      tell('exit', null, calledOff.signal)
      tell('close', null, calledOff.signal)
      return
    }
    // Its caller withdrew it (withdrawStart) and starts it elsewhere: nothing more to tell.
    if (err.code === 'POOL_WITHDRAWN') return
    // As node's: 'error', then 'close' with the negative errno; never 'exit'.
    tell('error', err)
    tell('close', typeof err.errno === 'number' ? err.errno : null, null)
  })
  const signalIt = (signal: NodeJS.Signals | number, group: boolean): boolean => {
    if (over) return false
    // Signal 0 only asks whether it is there: a start still to come is, and so is a child whose end
    // is not known yet (one that ended is told by its pool's child: 'exit').
    if (signal === 0) return true
    const name = (typeof signal === 'number' ? (Object.entries(os.constants.signals).find(([, n]) => n === signal)?.[0] ?? 'SIGTERM') : signal) as NodeJS.Signals
    ee.killed = true
    if (started) return send(started, name, group)
    calledOff = { signal: name, group }
    // Not begun by the thread: withdrawn, it never starts. Begun (or its pid already in its cell):
    // the signal follows it at its 'spawn', as one message to the child the thread holds (a call-off
    // of the leader alone first would let it end, and its group be out of reach, before that).
    // A pool with no withdraw: the thread calls it off when it reaches it.
    const w = withdraw as (() => StartState) | null
    if (!w) abort.abort()
    else w()
    return true
  }
  ee.withdrawStart = () => {
    const w = withdraw as (() => StartState) | null
    if (over || started) return 'answered'
    return w ? w() : 'starting'
  }
  ee.kill = ((signal: NodeJS.Signals | number = 'SIGTERM') => signalIt(signal, false)) as typeof ee.kill
  ee.killGroup = (signal: NodeJS.Signals = 'SIGTERM') => signalIt(signal, true)
  ee.ref = () => ee
  ee.unref = () => ee
  return ee
}

export function createDaemonChildSpawn(raw: RawChildProcess, defaults: DaemonChildDefaults): DaemonChildSpawn {
  const fill = (opts: Opts | undefined): Opts => {
    const out: Opts = { ...(opts ?? {}) }
    if (out.env == null) out.env = defaults.env
    if (out.cwd == null) {
      const cwd = defaults.cwd()
      if (cwd) out.cwd = cwd
    }
    return out
  }
  const underUmask = <T>(fork: () => T): T => {
    if (defaults.umask === null) return fork()
    const previous = raw.umask(defaults.umask)
    try { return fork() } finally { raw.umask(previous) }
  }

  // spawn(command, args?, options?); `offLoop: true` starts it on the pool's thread when it can (spawnOffLoop).
  const spawn = ((command: string, ...rest: unknown[]) => {
    const args = Array.isArray(rest[0]) ? rest[0] as string[] : []
    const given = isObject(rest[0]) ? rest[0] : isObject(rest[1]) ? rest[1] : undefined
    const { offLoop, offLoopLine, ...opts } = given ?? {}
    if (offLoop === true && raw.pool && raw.pool.available !== false && offLoopStdio(opts)) {
      const pool = raw.pool
      // The thread's progress at this call: a start given up on counts only if none came since.
      let since: number | undefined
      try { since = pool.progress?.() } catch { /* the pool's own */ }
      let child: cp.ChildProcess | null = null
      // A pool that cannot take it told why (POOL_START_FAILED); the start is made here, as before.
      try { child = spawnOffLoop(pool, command, args, fill(opts), typeof offLoopLine === 'string' ? offLoopLine : undefined) } catch { /* below */ }
      if (child) {
        ;(child as OffLoopChild).startOverdue = () => { try { pool.startOverdue?.(since) } catch { /* the pool's own */ } }
        return containChild(withStart(child), defaults.contain)
      }
    }
    return containChild(underUmask(() => raw.spawn(command, args, fill(opts) as cp.SpawnOptions)), defaults.contain)
  }) as typeof cp.spawn

  // execFile(file, args?, options?, callback?): any of the three may be left out.
  const execFile = ((file: string, ...rest: unknown[]) => {
    let i = 0
    let args: string[] = []
    if (Array.isArray(rest[0])) args = rest[i++] as string[]
    else if (rest[0] == null && rest.length > 1) i++ // execFile(file, null, options?, callback?)
    let opts: Opts | undefined
    if (isObject(rest[i])) opts = rest[i++] as Opts
    else if (rest[i] == null && typeof rest[i + 1] === 'function') i++
    const given = typeof rest[i] === 'function' ? rest[i] as (...a: unknown[]) => void : undefined
    const callback = given && defaults.contain ? defaults.contain(`execFile ${file} callback`, given) : given
    if (raw.pool && !opts?.shell) return containChild(raw.pool.execFile(file, args, fill(opts), callback) as cp.ChildProcess, defaults.contain)
    return containChild(underUmask(() => (raw.execFile as unknown as (...a: unknown[]) => cp.ChildProcess)(
      file, args, fill(opts), ...(callback ? [callback] : []),
    )), defaults.contain)
  }) as typeof cp.execFile
  // util.promisify(execFile) resolves { stdout, stderr }, as node's own does.
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = (file: string, ...rest: unknown[]) =>
    new Promise((resolve, reject) => {
      ;(execFile as unknown as (...a: unknown[]) => void)(file, ...rest, (error: (Error & Record<string, unknown>) | null, stdout: unknown, stderr: unknown) => {
        if (error) reject(Object.assign(error, { stdout, stderr }))
        else resolve({ stdout, stderr })
      })
    })

  // execFileSync(file, args?, options?)
  const execFileSync = ((file: string, ...rest: unknown[]) => {
    const args = Array.isArray(rest[0]) ? rest[0] as string[] : []
    const opts = isObject(rest[0]) ? rest[0] : isObject(rest[1]) ? rest[1] : undefined
    return underUmask(() => raw.execFileSync(file, args, fill(opts) as cp.ExecFileSyncOptions))
  }) as typeof cp.execFileSync

  // execSync(command, options?)
  const execSync = ((command: string, opts?: Opts) =>
    underUmask(() => raw.execSync(command, fill(isObject(opts) ? opts : undefined) as cp.ExecSyncOptions))) as typeof cp.execSync

  // Bun.spawn(argv, options?) or Bun.spawn({ cmd, ...options })
  const bunSpawn = (argv: string[] | Opts, opts?: Record<string, unknown>): unknown => {
    if (!raw.bunSpawn) throw new Error('Bun.spawn is not available in this runtime')
    const call = raw.bunSpawn as unknown as (...a: unknown[]) => unknown
    if (Array.isArray(argv)) return underUmask(() => call(argv, fill(opts as Opts | undefined)))
    return underUmask(() => call(fill(argv)))
  }

  return { spawn, execFile, execFileSync, execSync, bunSpawn: bunSpawn as DaemonChildSpawn['bunSpawn'] }
}

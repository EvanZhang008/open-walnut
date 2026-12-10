/**
 * The server's short-lived child processes, started off its event loop: node's execFile, exec and
 * spawn by name, so moving a caller here is changing its import.
 *
 * Design note
 * -----------
 * Why: starting a process holds the thread that starts it until the child has exec'd. On a Mac
 * short of CPU and memory that is 100 to 400 ms a start, off the CPU, inside posix_spawn
 * (2026-12-10, 00:00 to 07:00Z: 23.7 s of the loop thread in `spawn` over 125 stall records; git
 * status, vm_stat, sysctl, ssh, lsof, the protected reader). On Linux with a high open-file limit,
 * about 30 ms a start (the child closes every descriptor up to it). On the server's thread each
 * one freezes every request.
 *
 * How: every call goes to ONE process-wide spawn pool (src/providers/spawn-pool.ts, the same one the
 * in-process daemon runtime uses for its children, its own instance with no umask): a Worker thread
 * that starts the child, reads its output and tells its end. Only the starting moves; timeouts,
 * kill on deadline, maxBuffer, encoding, env, cwd, AbortSignal and the error shapes are node's,
 * because the thread runs node's own execFile and spawn with the caller's options. The pool's
 * thread keeps the process alive while a call waits (a CLI command that awaits git must not end
 * early) and never otherwise.
 *
 * What differs from node, and what callers must not rely on:
 *   - `child.pid` is known from the child's 'spawn' event, not on return (kill a detached child's
 *     group with killChildGroup, src/core/process-group-kill.ts: the pool's thread signals it);
 *   - a timeout counts from the call; the time a start waited its turn on the thread is spent;
 *   - spawn's stdout and stderr are fed by the thread with back-pressure (a full stream pauses the
 *     child's pipe there), and 'close' follows the end of every stream read from. Still, a child
 *     the server owns for long (the agent CLI, a session host, an ssh tunnel, an audio pipe) stays
 *     on node's own spawn: if the pool's thread dies, a streamed child is ended with it. Those are
 *     held by tests/core/spawn-off-thread-ratchet.test.ts's allowlist with their reasons;
 *   - a `stdio` that cannot go to the thread (a stream, an 'ipc' channel, a descriptor of this
 *     process, which its caller may close the moment spawn returns) starts on this thread, as
 *     before, through node's own.
 * A thread that keeps dying trips a breaker: starts go back to this thread for a while (serverPool).
 * Context: a callback and every listener run in the caller's async context (AsyncLocalStorage),
 * as node's do.
 *
 * Tests: when a test replaced node:child_process (vi.mock), these functions call the replacement on
 * this thread, so its fakes still see every start; any other run (the server, a test with real
 * children) uses the pool. Under Node without a Worker global (not the server), they are node's own.
 */
import * as cp from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { createSpawnPool, type SpawnPool } from '../providers/spawn-pool.js'

type Opts = Record<string, unknown>
type Callback = (error: Error | null, stdout: unknown, stderr: unknown) => void

/**
 * The real module, past any vi.mock (vitest replaces imports, never require). Read only under
 * vitest: in the compiled file import.meta.url is no file URL, and createRequire throws on it.
 */
let realChildProcess: typeof cp | null = null

/** A test replaced this function of node:child_process: call that one, on this thread. */
function replacedForTest(name: 'execFile' | 'spawn' | 'exec'): boolean {
  if (!process.env.VITEST) return false
  realChildProcess ??= createRequire(import.meta.url)('node:child_process') as typeof cp
  return cp[name] !== realChildProcess[name]
}

let pool: SpawnPool | null = null

function report(what: string, err: unknown): void {
  // Logged lazily: the logger's own imports reach modules that start children through here.
  void import('../logging/index.js').then(({ log }) => {
    log.web.warn(what, { error: err instanceof Error ? err.message : String(err), code: (err as { code?: unknown })?.code })
  }).catch(() => undefined)
}

/**
 * A thread that keeps dying (it cannot load, or something kills it) would fail every git, ssh and
 * ps call: after DEATHS_TO_TRIP deaths within DEATH_WINDOW_MS, starts go back to this thread, as
 * before this helper, for TRIPPED_MS, then the pool is tried again.
 */
const DEATHS_TO_TRIP = 3
const DEATH_WINDOW_MS = 60_000
const TRIPPED_MS = 5 * 60_000
let deaths: number[] = []
let trippedUntil = 0

function noteDeath(err: unknown): void {
  if ((err as { code?: unknown })?.code !== 'POOL_WORKER_DIED') return
  const now = Date.now()
  deaths = [...deaths.filter((t) => now - t < DEATH_WINDOW_MS), now]
  if (deaths.length < DEATHS_TO_TRIP) return
  deaths = []
  trippedUntil = now + TRIPPED_MS
  report('spawn-off-thread: the pool thread keeps ending; children start on the event loop for a while', Object.assign(new Error(`${DEATHS_TO_TRIP} deaths in ${DEATH_WINDOW_MS / 1000} s`), { code: 'POOL_TRIPPED' }))
}

function serverPool(): SpawnPool | null {
  if (typeof Worker === 'undefined' || Date.now() < trippedUntil) return null
  pool ??= createSpawnPool({
    umask: null,
    keepAliveWhileBusy: true,
    onError: (err) => { noteDeath(err); report('spawn-off-thread: pool error', err) },
    onLag: (info) => report('spawn-off-thread: the pool thread came late; its children\'s output and timeouts waited', Object.assign(new Error(`late ${info.lateMs} ms, ${info.children} children, ${info.queued} queued, last ${info.last?.what ?? 'none'}`), { code: 'POOL_LAG' })),
  })
  return pool
}

const isObject = (v: unknown): v is Opts => !!v && typeof v === 'object' && !Array.isArray(v)

/** The caller's env, as node would read it now (the pool's thread has its own copy of process.env). */
const withEnv = (opts: Opts | undefined): Opts => ({ ...(opts ?? {}), env: opts?.env ?? process.env })

/** (file, args?, options?, callback?): any of the three may be left out, as node's execFile allows. */
function execFileArgs(rest: unknown[]): { args: string[]; opts: Opts | undefined; callback: Callback | undefined } {
  let i = 0
  let args: string[] = []
  if (Array.isArray(rest[0])) args = rest[i++] as string[]
  else if (rest[0] == null && rest.length > 1) i++
  let opts: Opts | undefined
  if (isObject(rest[i])) opts = rest[i++] as Opts
  else if (rest[i] == null && typeof rest[i + 1] === 'function') i++
  const callback = typeof rest[i] === 'function' ? rest[i] as Callback : undefined
  return { args, opts, callback }
}

/**
 * A `stdio` that stays on this thread: a stream or an 'ipc' channel (they cannot cross), a fourth
 * entry or more, and a descriptor of this process (a caller may close it as soon as spawn returns,
 * before the pool's thread has started the child, which would then get whatever file took the
 * number: local-daemon.ts closes the prewarm's stderr log that way).
 */
function stdioStaysHere(stdio: unknown): boolean {
  if (stdio == null || typeof stdio === 'string') return stdio === 'ipc'
  if (!Array.isArray(stdio) || stdio.length > 3) return true
  return stdio.some((s) => s === 'ipc' || (typeof s === 'number' && s > 2) || (s != null && typeof s !== 'string' && typeof s !== 'number'))
}

function offThreadExecFile(file: string, ...rest: unknown[]): cp.ChildProcess {
  const { args, opts, callback } = execFileArgs(rest)
  const p = replacedForTest('execFile') ? null : serverPool()
  if (p) {
    try { return p.execFile(file, args, withEnv(opts), callback) as unknown as cp.ChildProcess } catch (err) {
      report('spawn-off-thread: execFile could not be handed to the pool; started on this thread', err)
    }
  }
  // As the caller called it: a test's fake sees the very arguments it was given.
  return (cp.execFile as unknown as (...a: unknown[]) => cp.ChildProcess)(file, ...rest)
}

function offThreadSpawn(command: string, ...rest: unknown[]): cp.ChildProcess {
  const args = Array.isArray(rest[0]) ? rest[0] as string[] : []
  const opts = isObject(rest[0]) ? rest[0] : isObject(rest[1]) ? rest[1] : undefined
  const p = replacedForTest('spawn') || stdioStaysHere(opts?.stdio) ? null : serverPool()
  if (p) {
    try { return p.spawn(command, args, withEnv(opts)) as unknown as cp.ChildProcess } catch (err) {
      report('spawn-off-thread: spawn could not be handed to the pool; started on this thread', err)
    }
  }
  return (cp.spawn as unknown as (...a: unknown[]) => cp.ChildProcess)(command, ...rest)
}

/** exec(command, options?, callback?): node's own is execFile of the command under a shell. */
function offThreadExec(command: string, ...rest: unknown[]): cp.ChildProcess {
  const opts = isObject(rest[0]) ? rest[0] : undefined
  const callback = (typeof rest[0] === 'function' ? rest[0] : rest[1]) as Callback | undefined
  if (replacedForTest('exec')) return (cp.exec as unknown as (...a: unknown[]) => cp.ChildProcess)(command, ...rest)
  return offThreadExecFile(command, [], { ...(opts ?? {}), shell: opts?.shell ?? true }, callback)
}

/**
 * util.promisify of these resolves { stdout, stderr } and rejects with them on the error, as node's.
 * A test's replacement is promisified its own way (its own promisify.custom, if it has one).
 */
function promisified(run: (...a: unknown[]) => cp.ChildProcess, name: 'execFile' | 'exec') {
  return (...a: unknown[]) => {
    if (replacedForTest(name)) return (promisify(cp[name]) as unknown as (...x: unknown[]) => Promise<unknown>)(...a)
    let child: cp.ChildProcess | undefined
    const promise = new Promise((resolve, reject) => {
      child = run(...a, (error: (Error & Opts) | null, stdout: unknown, stderr: unknown) => {
        if (error) reject(Object.assign(error, { stdout, stderr }))
        else resolve({ stdout, stderr })
      })
    }) as Promise<unknown> & { child?: cp.ChildProcess }
    promise.child = child
    return promise
  }
}
;(offThreadExecFile as unknown as Record<symbol, unknown>)[promisify.custom] = promisified(offThreadExecFile as never, 'execFile')
;(offThreadExec as unknown as Record<symbol, unknown>)[promisify.custom] = promisified(offThreadExec as never, 'exec')

/** node's execFile, started off the event loop. */
export const execFile = offThreadExecFile as unknown as typeof cp.execFile
/** node's exec (the command under /bin/sh), started off the event loop. */
export const exec = offThreadExec as unknown as typeof cp.exec
/** node's spawn for a child that exits with bounded output, started off the event loop (see the head). */
export const spawn = offThreadSpawn as unknown as typeof cp.spawn

/** @internal Tests: the pool's calls still waiting, and a fresh pool for the next test. */
export const __offThreadPoolForTest = {
  pending: () => pool?.pending ?? 0,
  reset: () => { pool?.close(); pool = null; deaths = []; trippedUntil = 0 },
  /** Ends the pool's thread as a crash would. */
  killThread: () => { (pool as { __terminateWorkerForTest?: () => void } | null)?.__terminateWorkerForTest?.() },
  tripped: () => Date.now() < trippedUntil,
}

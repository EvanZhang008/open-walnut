/**
 * Child processes started off the main thread, for a daemon runtime inside a server's process
 * (experiment in_process_daemon). Starting a process blocks the thread that starts it until the
 * child has exec'd: measured with Bun 1.4.4, about 30 ms a start on Linux with an open-file limit of
 * 32768 (2.5 ms at 4096: the child closes every descriptor up to it) and 3 to 130 ms on a loaded
 * Mac. On the server's thread each one holds every request; in this pool's thread (one Worker) none.
 *
 * Two shapes, the ones the runtime starts all the time:
 *   - execFile(file, args, options, callback): a helper (git, ps, mkfifo). The callback gets what
 *     node's gives (error with code/killed/signal, stdout, stderr); the returned object stands in for
 *     the ChildProcess: pid once started, kill(), stdin write/end and its 'error', 'spawn', 'exit',
 *     'close', 'error' (a start that failed: 'error' then 'close', never 'exit', as from node).
 *     `signal` (an AbortSignal) is honoured here: an abort kills the child and answers AbortError.
 *   - spawnDetached(command, args, options): a session's CLI, whose stdio are descriptors this
 *     process opened (a descriptor is the process's, so the pool's thread passes it on as it is).
 *     Resolves once started, with its pid; 'exit' follows when it ends.
 *   - spawn(command, args, options): node's spawn for a child whose output is read (the server's
 *     git, ssh, a reader; src/lib/spawn-off-thread.ts): stdout and stderr are Readables fed by the
 *     thread, a full one pausing the child's pipe there; stdin a Writable; 'spawn', 'error', 'exit'
 *     and 'close' (after the streams read from have ended) come in node's order. Unlike node, `pid`
 *     is known only from 'spawn' on: killGroup() signals a detached child's group on the thread.
 * The umask a child gets is set by a shell in front of it (`umask 077; exec ...`), never by the
 * pool: a umask is the whole process's, and the server's own thread runs meanwhile.
 *
 * The pool's thread survives its children: a child's EPIPE goes to the caller's `stdin.on('error')`
 * (dropped when none, never thrown), any other stray throw to onError. Should the thread end anyway,
 * what still waits is answered POOL_WORKER_DIED (see giveUp), onError hears it, and the next call
 * starts a new thread; a detached child that runs on is followed by its pid until it ends (see
 * followLost). A message of the thread that cannot be read is told to onError; the thread runs on.
 *
 * The Worker's code is the text in spawn-pool-worker.ts, loaded from a blob: no build entry of its own.
 */
import { AsyncResource } from 'node:async_hooks'
import { trackWorker } from '../lib/worker-census.js'
import { EventEmitter } from 'node:events'
import fsp from 'node:fs/promises'
import { Readable, Writable } from 'node:stream'
import { WORKER_SOURCE } from './spawn-pool-worker.js'

type Signal = NodeJS.Signals | number
type Callback = (error: Error | null, stdout: unknown, stderr: unknown) => void
type Send = (msg: Record<string, unknown>) => void

interface Pending {
  child: PooledChild; callback?: Callback; started?: () => void; failed?: (error: Error) => void; unwatch?: () => void
  /** A streamed spawn(): an answer the thread will not give still ends its streams and tells 'close'. */
  streamed?: true
  /** It leads its own group (detached): a kill on the thread's death ends the group, never only its leader. */
  group?: boolean
  /** Its cell in the shared pid table (pidSlots): the thread writes the pid there the moment it started it. */
  slot?: number
  /**
   * The caller's async context (AsyncLocalStorage): what the thread answers arrives in a message
   * handler, which would otherwise run every callback and listener in whatever context the handler
   * was made in (node runs a child's in its caller's).
   */
  scope: AsyncResource
}
const inScope = (p: Pending, fn: () => void) => p.scope.runInAsyncScope(fn)

/** Text crosses as it is; bytes as a compact copy (a Buffer's view would clone its whole slab). */
const bytesOf = (chunk: unknown): unknown =>
  ArrayBuffer.isView(chunk) ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice() : String(chunk)

/** A pooled child's stdin: write/end reach the child; its 'error' (EPIPE) comes back here. */
export class PooledStdin extends EventEmitter {
  constructor(private readonly send: Send, private readonly id: number) { super() }
  write(chunk: unknown): boolean { this.send({ op: 'stdin', id: this.id, data: bytesOf(chunk) }); return true }
  end(chunk?: unknown): this { if (chunk != null) this.write(chunk); this.send({ op: 'stdin-end', id: this.id }); return this }
  /** As a stream's: nothing more reaches the child (its stdin is closed). */
  destroy(): this { return this.end() }
}

/** What a pooled child shows the caller (the parts of a ChildProcess the runtime uses). */
export class PooledChild extends EventEmitter {
  pid: number | undefined = undefined
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  /** Its end is known (or it never started): kill() has nothing to reach. */
  ended = false
  /** Its pool's thread is gone while it runs on: kill() signals its pid itself. */
  lost = false
  /** A streamed spawn()'s piped output; null for execFile (its output comes to the callback). */
  stdout: Readable | null = null
  stderr: Readable | null = null
  /** A streamed spawn() whose stdin is not piped has none (set to null, as node's). */
  stdin: PooledStdin | Writable
  constructor(private readonly send: Send, readonly id: number) { super(); this.stdin = new PooledStdin(send, id) }
  /** As node's: false for a child that already ended. */
  kill(signal: Signal = 'SIGTERM'): boolean {
    if (this.ended) return false
    if (this.lost) {
      if (!this.pid || this.pid <= 1) return false
      try { process.kill(this.pid!, signal); this.killed = true; return true } catch { return false }
    }
    this.killed = true
    this.send({ op: 'signal', id: this.id, signal })
    return true
  }
  /**
   * Signals the group a detached child leads, on the pool's thread, which knows its pid the moment
   * it starts (this side hears it a message later); one still waiting its turn never starts.
   */
  killGroup(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (!this.detached) return this.kill(signal)
    if (this.ended) return false
    if (this.lost) {
      if (!this.pid || this.pid <= 1) return false
      try { process.kill(-this.pid, signal); this.killed = true; return true } catch { return false }
    }
    this.killed = true
    this.send({ op: 'signal-group', id: this.id, signal })
    return true
  }
  /** Started detached (a streamed spawn, or spawnDetached's): it leads its own group. */
  detached = false
  /** Set by the pool: whether this child may hold the process alive (keepAliveWhileBusy). */
  onRef: ((held: boolean) => void) | null = null
  ref(): this { this.onRef?.(true); return this }
  unref(): this { this.onRef?.(false); return this }
}


/** One blob for every Worker this process starts (a pool's next one after a death too). */
let workerUrl: string | null = null

/** Options that cross to the pool's thread: plain values only (no streams, no AbortSignal, no functions). */
function plainOptions(options: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(options ?? {})) {
    if (v === undefined || typeof v === 'function' || k === 'signal') continue
    if (k === 'env' && v && typeof v === 'object') {
      out.env = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'string'))
      continue
    }
    out[k] = v
  }
  return out
}

function errorFrom(e: Record<string, unknown>): Error {
  return Object.assign(new Error(String(e.message ?? 'child process failed')), Object.fromEntries(Object.entries(e).filter(([k, v]) => k !== 'message' && v !== undefined)))
}
const poolError = (message: string, code: string) => Object.assign(new Error(message), { code })
const abortError = (signal: AbortSignal) =>
  Object.assign(new Error('The operation was aborted', { cause: signal.reason }), { name: 'AbortError', code: 'ABORT_ERR' })
/** Bytes cross the thread as a plain Uint8Array: a caller of encoding 'buffer' gets a Buffer, as from node. */
const asBuffer = (v: unknown) => (v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v)
const emitError = (target: EventEmitter, error: Error) => { if (target.listenerCount('error') > 0) target.emit('error', error) }

/** How often a lost child (see followLost) is checked for its end. */
export const LOST_POLL_MS = 1000

/**
 * A streamed child or helper the pool ends gets SIGKILL this long after its SIGTERM: from this side
 * only when its thread died (the dead thread reaps nothing, so the pid stays the child's), from the
 * retiring thread when the pool closed (it reaps the child, and its timer checks the child is still
 * there). A live thread reaps it, so this side never arms one then (a fault): the pid may be another's.
 */
export const POOL_KILL_GRACE_MS = 2_000

/**
 * A signal handed to the pool's thread (kill(), killGroup()) is answered by it once handled. One not
 * answered this long, while the thread told nothing and made no start progress meanwhile, means the
 * thread is stalled: it is ended as at a death (died), so its children are lost (unreaped: their pids
 * stay their own) and the signal goes to the pid from this side, the one path where this side signals
 * a child the thread started. A single start took up to 1,359 ms on a loaded host (2026-12-15); a thread
 * that tells anything or makes start progress in the wait gets another one. This holds for a thread
 * between starts (its progress even); one inside a start gets POOL_START_STALL_MS.
 */
export const POOL_KILL_ACK_MS = 1_500

/**
 * How long a thread may stay inside one start (its progress odd: begun, not over) while a signal
 * waits for its answer before it is taken as stalled in that start and ended as at a death. A single
 * start took up to 1,359 ms on a loaded host (2026-12-15); one not over in 10 s is stuck in it. Counted
 * from when this side first saw that start running (the signal's send at the latest), so a start is
 * never ended before it held the thread this long; its progress moving (the start over) starts the
 * wait anew, by what the thread is doing then. A thread ended inside a start leaves that start's
 * caller POOL_WORKER_DIED; its child, when its pid is already in its cell, is lost and followed (died).
 */
export const POOL_START_STALL_MS = 10_000

/**
 * Starts a caller gave up waiting for (startOverdue) while the thread made no progress at all since
 * each was called (the progress cell did not move), in a row: the thread is alive but does not work
 * (stalled). A thread that is only slow (busy with the starts before) moves the cell and never
 * counts. The pool is then not trusted for POOL_TRIPPED_MS, as after deaths, and told POOL_STALLED once.
 * After that it takes one call to try; given up on with no progress too, it trips again at once.
 */
export const POOL_OVERDUE_TO_TRIP = 3

/**
 * The shared pid table's size: one cell per call in flight. The thread writes a child's pid into the
 * call's cell in the same turn it started it, so a death of the thread before its 'spawn' message is
 * read still names the child (died). A call made while every cell is taken has none (told once,
 * POOL_SLOTS_FULL): a thread death before its 'spawn' is read then loses that child, and its start
 * cannot be withdrawn (spawnDetached's onWithdraw). One more cell after them is the thread's
 * progress (PROGRESS): it adds one as each start begins and as it is over.
 */
const PID_SLOTS = 1024
const PROGRESS = PID_SLOTS

/**
 * What a withdraw of a detached start found in its cell: 'withdrawn' (the thread had not begun it,
 * and now never will: the call rejects POOL_WITHDRAWN, its caller starts it elsewhere); 'starting'
 * (the thread is making it now, or the call has no cell: its answer follows); 'answered' (the thread
 * started it, its pid is in the cell: the call resolves started now; or the call is already over).
 */
export type StartState = 'withdrawn' | 'starting' | 'answered'

/** A thread that ends this often within the window is not trusted for a while (SpawnPool.available). */
export const POOL_DEATHS_TO_TRIP = 3
export const POOL_DEATH_WINDOW_MS = 60_000
export const POOL_TRIPPED_MS = 5 * 60_000

/**
 * Linux: has `pid` ended? Its /proc stat says Z (a zombie: ended, not reaped) or X, or is gone; a
 * different start time than first seen is a new process under a reused pid. `null`: unknown.
 */
async function procEnded(pid: number, seen: { start?: string }): Promise<boolean | null> {
  let stat: string
  try { stat = await fsp.readFile(`/proc/${pid}/stat`, 'utf8') } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ESRCH' ? true : null
  }
  // "pid (comm) state ppid ...": comm may hold spaces and parens, so fields count from the last ')'.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const state = fields[0]
  const start = fields[19] // field 22, starttime
  if (state === 'Z' || state === 'X') return true
  if (seen.start === undefined) seen.start = start
  return seen.start !== start
}

export interface SpawnPool {
  /** node's execFile, started on the pool's thread. */
  execFile(file: string, args: string[], options: Record<string, unknown> | undefined, callback?: Callback): PooledChild
  /**
   * A child whose stdio are descriptors (or 'ignore'), detached: resolves started, with its pid.
   * `start.onWithdraw` gets a withdraw(), which says what it found (StartState).
   */
  spawnDetached(command: string, args: string[], options: Record<string, unknown>, start?: { onWithdraw?: (withdraw: () => StartState) => void }): Promise<PooledChild>
  /**
   * node's spawn for a short child whose output is read, started on the pool's thread (see the head).
   * `start.line`: the line it waits its turn in (default: its program's name); lines take turns.
   */
  spawn(command: string, args: string[], options: Record<string, unknown> | undefined, start?: { line?: string }): PooledChild
  /** Children still followed. */
  readonly pending: number
  /**
   * False while the pool's thread keeps ending (POOL_DEATHS_TO_TRIP deaths within
   * POOL_DEATH_WINDOW_MS, then for POOL_TRIPPED_MS): a caller that has a start of its own on its
   * thread uses that meanwhile. Told to onError once a trip (POOL_TRIPPED). After a trip as stalled
   * (POOL_STALLED) also false while the one call it then takes to try is not over.
   */
  readonly available: boolean
  /**
   * The thread's progress now (see PROGRESS), to hand to startOverdue later; undefined without a
   * shared buffer.
   */
  progress(): number | undefined
  /**
   * A caller gave up waiting for a start it handed to the pool, made when the progress was `since`:
   * counted only when it has not moved since; POOL_OVERDUE_TO_TRIP counted in a row with no start
   * heard between trip the pool (POOL_STALLED).
   */
  startOverdue(since?: number): void
  /**
   * Closes the pool: what still waits is answered POOL_CLOSED, helpers are killed, detached children
   * run on (no longer followed; the next runtime adopts them by pid). The thread stays, holding
   * nothing open (unref'd), only to reap those children as they end, then closes itself: ended
   * at once, it would leave each of them a zombie of this process.
   */
  close(): void
  /** @internal Tests only: ends the pool's thread as a crash would. */
  __terminateWorkerForTest(): void
  /**
   * @internal Tests only: holds the pool's thread (now, in its next detached start right after the
   * claim, or right after it wrote that start's pid) until the returned call; 'gate': every detached
   * start waits right after its claim, the returned call lets `n` through (none: all from then on).
   */
  __stallWorkerForTest(where?: 'now' | 'next-start' | 'after-pid' | 'gate'): (n?: number) => void
  /** @internal Tests only: the thread's next streamed start throws right after the child started. */
  __faultNextStartForTest(): void
}

export interface SpawnPoolOptions {
  umask: number | null
  onError?: (err: unknown) => void
  /** The pool's thread came late to its own turn (>= 1 s): its children's output and timeouts waited. */
  onLag?: (info: { lateMs: number; children: number; queued: number; last: { what: string; ms: number; at: number } | null }) => void
  /** @internal How a lost child's end is checked (default: 'proc' on Linux, 'ps' elsewhere); tests pick one. */
  endCheck?: 'proc' | 'ps'
  /** @internal The breaker's clock (default Date.now); tests drive it. */
  now?: () => number
  /**
   * The thread keeps this process alive while a call waits (as node's own children do), and lets
   * it end once none does. Off (the daemon runtime's pool): the thread never holds the process.
   */
  keepAliveWhileBusy?: boolean
}

export function createSpawnPool(opts: SpawnPoolOptions = { umask: null }): SpawnPool {
  let worker: Worker | null = null
  let nextId = 0
  /** The thread's recent deaths, and until when it is not trusted (available). */
  let deaths: number[] = []
  let trippedUntil = 0
  const clock = opts.now ?? Date.now
  /** The shared pid table (PID_SLOTS cells, 0: not started; then PROGRESS), and its free cells. Null without SharedArrayBuffer. */
  const pidSlots = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4 * (PID_SLOTS + 1))) : null
  const freeSlots = pidSlots ? Array.from({ length: PID_SLOTS }, (_, i) => PID_SLOTS - 1 - i) : []
  let slotsFullTold = false
  const takeSlot = (): number | undefined => {
    const slot = freeSlots.pop()
    if (slot !== undefined) Atomics.store(pidSlots!, slot, 0)
    else if (pidSlots && !slotsFullTold) {
      slotsFullTold = true
      report(poolError(`more than ${PID_SLOTS} calls of the spawn pool in flight: a call past that has no pid cell (a thread death before its start is heard loses that child; its start cannot be withdrawn)`, 'POOL_SLOTS_FULL'))
    }
    return slot
  }
  /** Cells of starts withdrawn (spawnDetached onWithdraw), by call: free again once the thread answered or died. */
  const withdrawn = new Map<number, number>()
  const freeWithdrawn = (id: number) => {
    const slot = withdrawn.get(id)
    if (slot === undefined) return
    withdrawn.delete(id)
    Atomics.store(pidSlots!, slot, 0)
    freeSlots.push(slot)
  }
  /** Starts given up on in a row with no progress (startOverdue), and since when; none once a start is heard. */
  let overdue = { n: 0, since: 0 }
  /**
   * Tripped as stalled, and no start heard since: once POOL_TRIPPED_MS is over the pool takes one
   * call (`probeId`) and is not available for another until that one is over; if it too is given
   * up on with no progress, the pool trips again at once (not after POOL_OVERDUE_TO_TRIP more).
   */
  let probing = false
  let probeId: number | null = null
  const probe = (id: number) => { if (probing && probeId === null) probeId = id }
  const trip = (at: number, error: Error) => {
    if (at >= trippedUntil) report(error)
    trippedUntil = at + POOL_TRIPPED_MS
    probing = true
    probeId = null
  }
  /** Its cell is free again once this side knows the pid (or the call is over). */
  const releaseSlot = (p: Pending) => {
    if (p.slot === undefined) return
    Atomics.store(pidSlots!, p.slot, 0)
    freeSlots.push(p.slot)
    p.slot = undefined
  }
  /** The pid the thread wrote for a call it started, else 0. */
  const pidWritten = (p: Pending): number => (p.slot !== undefined && pidSlots ? Atomics.load(pidSlots, p.slot) : 0)
  /**
   * SIGTERM now; with `hard`, SIGKILL after POOL_KILL_GRACE_MS (a script that traps TERM ends too):
   * only after a thread death (died), which leaves the child unreaped, so its pid cannot be another's
   * then. Never a pid <= 1.
   */
  const endTarget = (pid: number, group: boolean | undefined, hard: boolean) => {
    if (!(pid > 1)) return
    const target = group ? -pid : pid
    try { process.kill(target, 'SIGTERM') } catch { return }
    if (!hard) return
    const t = setTimeout(() => { try { process.kill(target, 'SIGKILL') } catch { /* gone */ } }, POOL_KILL_GRACE_MS)
    ;(t as { unref?: () => void }).unref?.()
  }
  const pending = new Map<number, Pending>()
  /** Messages heard from the current thread (any answer, its lag too). */
  let heard = 0
  /** Signals handed to the thread and not answered yet (POOL_KILL_ACK_MS), by their ack number. */
  let lastAck = 0
  const signalsOut = new Map<number, { w: Worker; child: PooledChild; signal: Signal; group: boolean; t?: ReturnType<typeof setTimeout> }>()
  /** Threads ended by died(): their children are unreaped for good (a closed pool's retiring thread still reaps). */
  const deadThreads = new WeakSet<Worker>()
  const progressNow = () => (pidSlots ? Atomics.load(pidSlots, PROGRESS) : 0)
  /**
   * The progress cell when the current thread began: a thread that died inside a start left it odd,
   * so whether the thread is inside one is counted from here (odd since its beginning: inside).
   */
  let progressBase = 0
  const insideStart = (progress: number) => ((progress - progressBase) & 1) === 1
  /** The start the thread is inside (its progress value) and when this side first saw it running. */
  let inStart = { progress: 0, at: 0 }
  const startSeenAt = (progress: number) => {
    if (inStart.progress !== progress) inStart = { progress, at: clock() }
    return inStart.at
  }
  const watchSignal = (ack: number, seen: { heard: number; progress: number }) => {
    if (insideStart(seen.progress)) startSeenAt(seen.progress)
    const t: ReturnType<typeof setTimeout> = setTimeout(() => {
      const out = signalsOut.get(ack)
      if (!out) return
      if (worker === out.w) {
        // Behind but working (it told something, or a start began or ended): it gets there.
        if (heard !== seen.heard || progressNow() !== seen.progress) { watchSignal(ack, { heard, progress: progressNow() }); return }
        if (insideStart(seen.progress)) {
          // Inside one start: a slow one is no stall until it held the thread POOL_START_STALL_MS.
          if (clock() - startSeenAt(seen.progress) < POOL_START_STALL_MS) { watchSignal(ack, seen); return }
          died(out.w, `it stayed inside one start over ${POOL_START_STALL_MS / 1000} s with a signal unanswered: it is stalled in that start`)
        } else died(out.w, `it did not answer a signal within ${POOL_KILL_ACK_MS / 1000} s, and told nothing meanwhile: it is stalled`)
      }
      signalsOut.delete(ack)
      // Its thread died: a child that runs on is lost, signalled by its pid now (died told the rest).
      if (deadThreads.has(out.w) && out.child.lost && !out.child.ended) { try { if (out.group) out.child.killGroup(out.signal as NodeJS.Signals); else out.child.kill(out.signal) } catch { /* gone */ } }
    }, POOL_KILL_ACK_MS)
    ;(t as { unref?: () => void }).unref?.()
    const out = signalsOut.get(ack)
    if (out) out.t = t
  }
  const send: Send = (msg) => {
    const w = worker
    if (!w) return
    if (msg.op === 'signal' || msg.op === 'signal-group') {
      const child = pending.get(msg.id as number)?.child
      if (child) {
        const ack = ++lastAck
        signalsOut.set(ack, { w, child, signal: msg.signal as Signal, group: msg.op === 'signal-group' })
        watchSignal(ack, { heard, progress: progressNow() })
        msg = { ...msg, ack }
      }
    }
    w.postMessage(msg)
  }
  const report = (err: unknown) => { try { opts.onError?.(err) } catch { /* the reporter's own */ } }
  const endCheck = opts.endCheck ?? (process.platform === 'linux' ? 'proc' : 'ps')

  /**
   * Detached children whose pool thread died while they ran. Only that thread could reap one, so
   * when it ends it stays a zombie of this process, and kill(pid, 0) (the daemon's own check of a
   * pid) still says it lives. So the pool watches them itself, every LOST_POLL_MS while there are
   * any (an unref'd clock), with a check that counts a zombie as ended (Linux: /proc/<pid>/stat;
   * elsewhere `ps -o stat=`, run through this pool, never on this thread), and tells 'exit' then
   * 'close' (code and signal null: unknown). Nothing here can reap the zombie (JS has no waitpid):
   * its process-table entry stays until this process exits, holding nothing but its pid.
   */
  const lost = new Map<PooledChild, { start?: string }>()
  let lostClock: ReturnType<typeof setInterval> | null = null
  let checking = false
  let checkFailureTold = false
  const unfollow = (child: PooledChild) => {
    lost.delete(child)
    if (!lost.size && lostClock) { clearInterval(lostClock); lostClock = null }
  }
  const psEnded = (pid: number) => new Promise<boolean | null>((resolve) => {
    pool.execFile('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }, (error, stdout) => {
      const out = String(stdout ?? '').trim()
      // ps exits 1 with nothing printed for a pid that is not there.
      if (error) resolve((error as { code?: unknown }).code === 1 && !out ? true : null)
      else resolve(out.startsWith('Z'))
    })
  })
  const checkLost = async () => {
    if (checking) return
    checking = true
    try {
      await Promise.all([...lost].map(async ([child, seen]) => {
        const ended = endCheck === 'proc' ? await procEnded(child.pid!, seen) : await psEnded(child.pid!)
        if (!lost.has(child)) return // closed meanwhile
        if (ended === null) {
          if (!checkFailureTold) { checkFailureTold = true; report(poolError(`the spawn pool could not check whether lost child ${child.pid} ended; it checks again`, 'POOL_LOST_CHECK_FAILED')) }
          return
        }
        if (!ended) return
        unfollow(child)
        child.ended = true
        try {
          child.emit('exit', null, null)
          child.emit('close', null, null)
        } catch (err) { report(err) }
      }))
    } catch (err) { report(err) } finally { checking = false }
  }
  const followLost = (child: PooledChild) => {
    lost.set(child, {})
    if (lostClock) return
    lostClock = setInterval(() => { void checkLost() }, LOST_POLL_MS)
    ;(lostClock as { unref?: () => void }).unref?.()
  }
  /** The call is no longer followed (`ended`: its end is known, or it never started). */
  /** Bytes a streamed child's stream took in that its reader has not yet made room for (acked on read()). */
  const unacked = new WeakMap<Readable, number>()
  /** keepAliveWhileBusy: the thread is ref'd exactly while a call waits. */
  let held = false
  const unrefd = new Set<number>()
  const hold = () => {
    const want = !!opts.keepAliveWhileBusy && pending.size > unrefd.size
    if (!worker || want === held) return
    held = want
    const w = worker as unknown as { ref?: () => void; unref?: () => void }
    if (want) w.ref?.()
    else w.unref?.()
  }
  /** A streamed child's end: its output streams end, then 'close' (as node's, after its stdio). */
  const closeStreamed = (child: PooledChild, code: number | null, signal: NodeJS.Signals | null) => {
    // 'close' waits for each stream read from (data, pipe, an iterator, readline) to end, so its
    // last chunk and 'end' come first; one nobody read from is not waited for (it would never end).
    const ends: Promise<unknown>[] = []
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue
      stream.push(null)
      if (stream.readableEnded || stream.destroyed || stream.readableFlowing === null) continue
      ends.push(new Promise((resolve) => { stream.once('end', resolve); stream.once('close', resolve) }))
    }
    // A listener's throw is reported, never an unhandled rejection (a runtime may exit on one).
    void Promise.all(ends).then(() => { try { child.emit('close', code, signal) } catch (err) { report(err) } })
  }
  const settle = (id: number, p: Pending, ended: boolean) => {
    if (id === probeId) probeId = null
    releaseSlot(p)
    pending.delete(id)
    unrefd.delete(id)
    hold()
    p.unwatch?.()
    if (ended) p.child.ended = true
  }

  /**
   * Answers a call the pool's thread will not answer (the pool closed, the thread died, a throw
   * there). A helper (execFile) still running is killed and its callback gets the error. A detached
   * child not yet started rejects. One already started runs on: the thread can no longer tell its
   * end, so it gets 'error' (unless `quiet`), kill() then signals its pid directly, and the pool
   * follows the pid itself (followLost) to tell its 'exit' when it ends. Not after close() (`quiet`):
   * a closed pool follows nothing, and its detached children run on for the next runtime to adopt.
   * `hard`: the thread died (endTarget).
   */
  const giveUp = (id: number, p: Pending, error: Error, quiet = false, hard = false) => {
    const { child } = p
    const running = child.pid !== undefined
    // A streamed child its caller let go of (unref'd: a gc left to finish) runs on, as from node.
    const leftToRun = p.streamed && unrefd.has(id)
    settle(id, p, !(p.failed && running))
    if (p.failed && running) {
      child.lost = true
      if (!quiet) { followLost(child); emitError(child, error) }
      return
    }
    // A live thread (close, a fault) reaps the child: its own SIGKILL is the guarded one, at close.
    if (running && !leftToRun) endTarget(child.pid!, p.group, hard)
    if (p.failed) { p.failed(error); return }
    emitError(child, error)
    p.callback?.(error, '', '')
    // For one left to run, 'close' means it is no longer followed (it runs on, unwatched).
    if (p.streamed) closeStreamed(child, null, null)
  }

  const done = (id: number, p: Pending, m: Record<string, unknown>) => {
    settle(id, p, true)
    const { child } = p
    const error = m.error ? errorFrom(m.error as Record<string, unknown>) : null
    const stdout = asBuffer(m.stdout)
    const stderr = asBuffer(m.stderr)
    if (m.spawnFailed) {
      // As from node: 'error', then 'close' with the negative errno; never 'exit'.
      const errno = (error as { errno?: unknown } | null)?.errno
      child.exitCode = typeof errno === 'number' ? errno : null
      if (error) emitError(child, error)
      p.callback?.(error, stdout, stderr)
      child.emit('close', child.exitCode, null)
      return
    }
    child.exitCode = (m.exitCode as number | null) ?? null
    child.signalCode = (m.signalCode as NodeJS.Signals | null) ?? null
    child.emit('exit', child.exitCode, child.signalCode)
    p.callback?.(error, stdout, stderr)
    child.emit('close', child.exitCode, child.signalCode)
  }

  const onMessage = (event: MessageEvent) => {
    const m = event.data as Record<string, unknown> & { id: number }
    heard++
    // The thread answers: a trial after a stall trip (probing) is over, whichever call it answered.
    probing = false
    if (m.op === 'ack') {
      const out = signalsOut.get(m.ack as number)
      if (out) { clearTimeout(out.t); signalsOut.delete(m.ack as number) }
      return
    }
    if (m.op === 'lag') {
      try { opts.onLag?.(m as never) } catch { /* the reporter's own */ }
      return
    }
    // A withdrawn start's answer: its cell is free again (the thread is past it).
    if (withdrawn.has(m.id)) { freeWithdrawn(m.id); return }
    const p = pending.get(m.id)
    if (p) inScope(p, () => dispatch(m, p))
    else dispatch(m, p)
  }
  const dispatch = (m: Record<string, unknown> & { id: number }, p: Pending | undefined) => {
    try {
      if (m.op === 'fault') {
        // A throw while starting this call answers it; any other is only told.
        if (p && p.child.pid === undefined) {
          // Started before the throw: the child runs, and the table names it, as at a death (died).
          const pid = pidWritten(p)
          if (pid > 1) heardStart(p, pid)
          giveUp(m.id, p, errorFrom(m.error as Record<string, unknown>))
        }
        else report(errorFrom(m.error as Record<string, unknown>))
        return
      }
      if (!p) return
      // Already heard from its cell (a withdraw that found the pid): told once.
      if (m.op === 'spawn') { if (p.child.pid === undefined) heardStart(p, m.pid as number) }
      else if (m.op === 'done') done(m.id, p, m)
      else if (m.op === 'failed') {
        settle(m.id, p, true)
        p.failed?.(errorFrom(m.error as Record<string, unknown>))
      } else if (m.op === 'error') emitError(p.child, errorFrom(m.error as Record<string, unknown>))
      else if (m.op === 'stdin-error') { if (p.child.stdin) emitError(p.child.stdin, errorFrom(m.error as Record<string, unknown>)) }
      else if (m.op === 'out') {
        const data = m.data as Uint8Array
        const stream = m.fd === 2 ? p.child.stderr : p.child.stdout
        // A full stream pauses the child's pipe on the thread until it is read again (read() below).
        // Taken in with room to spare: acked now; past the stream's mark: acked once it is read (read()).
        if (stream && !stream.destroyed) {
          if (stream.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength))) send({ op: 'stdio-ack', id: m.id, fd: m.fd, bytes: data.byteLength })
          else unacked.set(stream, (unacked.get(stream) ?? 0) + data.byteLength)
        }
      } else if (m.op === 'child-exit') {
        p.child.exitCode = (m.code as number | null) ?? null
        p.child.signalCode = (m.signal as NodeJS.Signals | null) ?? null
        p.child.emit('exit', p.child.exitCode, p.child.signalCode)
      } else if (m.op === 'child-close') {
        settle(m.id, p, true)
        // A start that failed closes with the negative errno as its code, as node's does.
        closeStreamed(p.child, (m.code as number | null) ?? p.child.exitCode, (m.signal as NodeJS.Signals | null) ?? p.child.signalCode)
      } else if (m.op === 'exit') {
        settle(m.id, p, true)
        p.child.exitCode = (m.code as number | null) ?? null
        p.child.signalCode = (m.signal as NodeJS.Signals | null) ?? null
        p.child.emit('exit', p.child.exitCode, p.child.signalCode)
        p.child.emit('close', p.child.exitCode, p.child.signalCode)
      }
    } catch (err) { report(err) }
  }

  /** The thread ended (or a message of it was lost): answer everything, start anew on the next call. */
  const died = (w: Worker, why: string) => {
    if (worker !== w) return
    worker = null
    deadThreads.add(w)
    try { w.terminate() } catch { /* already gone */ }
    // A dead thread starts nothing more: the cells of the starts withdrawn from it are free.
    for (const id of [...withdrawn.keys()]) freeWithdrawn(id)
    const error = poolError(`the spawn pool's thread ended (${why}); the next call starts a new one`, 'POOL_WORKER_DIED')
    // Told first: a caller that starts again from its error callback meets a reporter that already knows.
    report(error)
    const at = clock()
    deaths = [...deaths.filter((t) => at - t < POOL_DEATH_WINDOW_MS), at]
    if (deaths.length >= POOL_DEATHS_TO_TRIP) {
      deaths = []
      trippedUntil = at + POOL_TRIPPED_MS
      report(poolError(`the spawn pool's thread ended ${POOL_DEATHS_TO_TRIP} times in ${POOL_DEATH_WINDOW_MS / 1000} s; callers start on their own thread for ${POOL_TRIPPED_MS / 60_000} min`, 'POOL_TRIPPED'))
    }
    for (const [id, p] of [...pending]) inScope(p, () => {
      try {
        // Started by the thread, its 'spawn' never read: the child runs, and this side knows it.
        const pid = p.child.pid === undefined ? pidWritten(p) : 0
        if (pid > 1) heardStart(p, pid)
        giveUp(id, p, error, false, true)
      } catch (err) { report(err) }
    })
  }

  /** The thread started this call's child (pid): told as its 'spawn' would have been. */
  const heardStart = (p: Pending, pid: number) => {
    overdue = { n: 0, since: 0 }
    probing = false
    releaseSlot(p)
    p.child.pid = pid
    p.child.emit('spawn')
    p.started?.()
  }

  const ensure = () => {
    if (worker) return
    let w: Worker
    try {
      workerUrl ??= URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'application/javascript' }))
      w = trackWorker('spawn-pool', new Worker(workerUrl))
    } catch (err) {
      // Thrown on to the call; told here (once a trip), so a caller that then starts on its own thread
      // is not silent; and the pool is not trusted for POOL_TRIPPED_MS, as after deaths.
      const at = clock()
      if (at >= trippedUntil) report(poolError(`the spawn pool could not start its thread: ${err instanceof Error ? err.message : String(err)}; callers start on their own thread for ${POOL_TRIPPED_MS / 60_000} min`, 'POOL_START_FAILED'))
      trippedUntil = at + POOL_TRIPPED_MS
      throw err
    }
    ;(w as unknown as { unref?: () => void }).unref?.()
    held = false
    w.onmessage = onMessage
    w.addEventListener('error', (e) => { e.preventDefault(); died(w, `error: ${(e as ErrorEvent).message}`) })
    // One unreadable message is told, never the end of a thread every child depends on.
    w.addEventListener('messageerror', () => report(poolError("a message of the spawn pool's thread could not be read; the call it answered may wait on", 'POOL_MESSAGE_UNREADABLE')))
    w.addEventListener('close', () => died(w, 'it closed'))
    worker = w
    progressBase = progressNow()
    if (pidSlots) w.postMessage({ op: 'init', pids: pidSlots.buffer })
  }

  /** An abort kills the child (with its killSignal) and answers AbortError, as node's does. */
  const watchAbort = (id: number, child: PooledChild, options: Record<string, unknown> | undefined) => {
    const signal = options?.signal as AbortSignal | undefined
    if (!signal) return undefined
    const onAbort = AsyncResource.bind(() => {
      child.kill((options?.killSignal as Signal | undefined) ?? 'SIGTERM')
      const error = abortError(signal)
      emitError(child, error)
      const p = pending.get(id)
      if (p?.callback) { const callback = p.callback; p.callback = undefined; callback(error, '', '') }
    })
    signal.addEventListener('abort', onAbort, { once: true })
    return () => signal.removeEventListener('abort', onAbort)
  }

  /** A start the thread cannot be handed (a value that does not cross) throws here, followed by nothing. */
  const sendStart = (id: number, msg: Record<string, unknown>) => {
    const child = pending.get(id)?.child
    // A child unref'd by its caller no longer holds the process, as node's.
    if (child) child.onRef = (held) => { if (!pending.has(id)) return; if (held) unrefd.delete(id); else unrefd.add(id); hold() }
    try { send(msg) } catch (err) {
      const p = pending.get(id)
      if (p) settle(id, p, true)
      throw err
    }
  }

  const pool: SpawnPool = {
    execFile(file, args, options, callback) {
      const id = ++nextId
      const child = new PooledChild(send, id)
      const signal = options?.signal as AbortSignal | undefined
      if (signal?.aborted) {
        // Aborted before it began: nothing runs, and the answer comes on the next tick.
        child.ended = true
        process.nextTick(() => { const error = abortError(signal); emitError(child, error); callback?.(error, '', '') })
        return child
      }
      ensure()
      const slot = takeSlot()
      probe(id)
      pending.set(id, { child, callback, slot, scope: new AsyncResource('SpawnPoolCall'), unwatch: watchAbort(id, child, options) })
      hold()
      sendStart(id, { op: 'execFile', id, file, args, options: plainOptions(options), umask: opts.umask, at: Date.now(), slot })
      return child
    },
    spawn(command, args, options, start) {
      const id = ++nextId
      const child = new PooledChild(send, id)
      // stdio as node reads it: one word for all three, or one entry each ('pipe' when left out).
      const raw = options?.stdio
      const stdio = [0, 1, 2].map((i) => (typeof raw === 'string' ? raw : Array.isArray(raw) ? raw[i] : undefined) ?? 'pipe')
      const piped = (i: number) => stdio[i] === 'pipe' || stdio[i] === 'overlapped'
      // A stream the caller destroys while the child runs is let go of on the thread too.
      const letGo = (fd: number) => (error: Error | null, callback: (error?: Error | null) => void) => {
        if (pending.has(id)) send({ op: 'stdio-destroy', id, fd })
        callback(error)
      }
      const stdin = piped(0) ? new Writable({
        write(chunk: Buffer, _encoding, callback) { send({ op: 'stdin', id, data: bytesOf(chunk) }); callback() },
        final(callback) { send({ op: 'stdin-end', id }); callback() },
        destroy: letGo(0),
      }) : null
      ;(child as { stdin: unknown }).stdin = stdin
      const readable = (fd: number) => {
        const stream: Readable = new Readable({
          read() {
            const bytes = unacked.get(stream)
            if (!bytes) return
            unacked.delete(stream)
            if (pending.has(id)) send({ op: 'stdio-ack', id, fd, bytes })
          },
          destroy: letGo(fd),
        })
        return stream
      }
      child.stdout = piped(1) ? readable(1) : null
      child.stderr = piped(2) ? readable(2) : null
      const signal = options?.signal as AbortSignal | undefined
      if (signal?.aborted) {
        child.ended = true
        process.nextTick(() => { emitError(child, abortError(signal)); closeStreamed(child, null, null) })
        return child
      }
      ensure()
      child.detached = options?.detached === true
      const slot = takeSlot()
      probe(id)
      pending.set(id, { child, streamed: true, group: child.detached, slot, scope: new AsyncResource('SpawnPoolCall'), unwatch: watchAbort(id, child, options) })
      hold()
      sendStart(id, { op: 'spawn', id, command, args, options: { ...plainOptions(options), stdio }, umask: opts.umask, at: Date.now(), slot, ...(start?.line ? { line: start.line } : {}) })
      return child
    },
    spawnDetached(command, args, options, start) {
      const signal = options.signal as AbortSignal | undefined
      if (signal?.aborted) return Promise.reject(abortError(signal))
      ensure()
      const id = ++nextId
      const child = new PooledChild(send, id)
      // It leads its own group (the options' `detached`): killGroup() signals the group, on the thread.
      child.detached = options.detached === true
      return new Promise((resolve, reject) => {
        const slot = takeSlot()
        probe(id)
        pending.set(id, { child, started: () => resolve(child), failed: reject, slot, scope: new AsyncResource('SpawnPoolCall'), unwatch: watchAbort(id, child, options) })
        hold()
        // Withdrawn only while its cell still says the thread has not begun it (0 -> -2; the thread
        // claims it 0 -> -1 right before its start): then it never starts there. The cell stays
        // taken until the thread answers or dies. A pid there: started, told now (its 'spawn' may
        // wait behind this side's own turn).
        start?.onWithdraw?.(() => {
          const p = pending.get(id)
          if (!p || p.child.pid !== undefined) return 'answered'
          if (p.slot === undefined || !pidSlots) return 'starting'
          const was = Atomics.compareExchange(pidSlots, p.slot, 0, -2)
          if (was > 1) { inScope(p, () => heardStart(p, was)); return 'answered' }
          if (was !== 0) return 'starting'
          withdrawn.set(id, p.slot)
          p.slot = undefined
          settle(id, p, true)
          inScope(p, () => p.failed!(poolError('the caller withdrew this start before the pool\'s thread began it', 'POOL_WITHDRAWN')))
          return 'withdrawn'
        })
        send({ op: 'spawnDetached', id, command, args, options: plainOptions(options), umask: opts.umask, slot })
      })
    },
    progress() { return pidSlots ? Atomics.load(pidSlots, PROGRESS) : undefined },
    startOverdue(since) {
      // The thread began or ended a start since this call: busy, not stalled.
      if (since !== undefined && pidSlots && Atomics.load(pidSlots, PROGRESS) !== since) { overdue = { n: 0, since: 0 }; return }
      const at = clock()
      if (overdue.n === 0) overdue.since = at
      overdue.n++
      if (overdue.n < POOL_OVERDUE_TO_TRIP && !probing) return
      const n = overdue.n
      const forMs = at - overdue.since
      overdue = { n: 0, since: 0 }
      trip(at, poolError(`the spawn pool's thread did not start ${n} call(s) in a row in time, with no progress since each was made (over ${Math.round(forMs / 1000)} s): it is stalled; callers start on their own thread for ${POOL_TRIPPED_MS / 60_000} min`, 'POOL_STALLED'))
    },
    get pending() { return pending.size },
    get available() { return clock() >= trippedUntil && probeId === null },
    close() {
      const w = worker
      worker = null
      // The streamed children let go of (unref'd) run on; every other streamed child and helper the
      // thread started ends with the pool, the ones whose start this side has not heard of yet too.
      const keep = [...unrefd].filter((id) => pending.get(id)?.streamed)
      const error = poolError('the spawn pool closed', 'POOL_CLOSED')
      // A detached start not heard of yet may be under way on the thread: it is answered by the
      // thread ('spawn': it runs on, for the next runtime; 'failed': it never ran), never guessed here.
      const inFlight = new Map<number, Pending>()
      for (const [id, p] of [...pending]) {
        if (w && p.failed && p.child.pid === undefined) { inFlight.set(id, p); continue }
        inScope(p, () => { try { giveUp(id, p, error, true) } catch { /* the caller's own */ } })
      }
      for (const child of [...lost.keys()]) unfollow(child)
      if (!w) return
      ;(w as unknown as { unref?: () => void }).unref?.()
      held = false
      // Nothing else it says is heard any more (worker is null: died() ignores its close).
      w.onmessage = inFlight.size === 0 ? null : (event: MessageEvent) => {
        const m = event.data as Record<string, unknown> & { id: number }
        const p = inFlight.get(m.id)
        if (!p || (m.op !== 'spawn' && m.op !== 'failed')) return
        inFlight.delete(m.id)
        if (inFlight.size === 0) w.onmessage = null
        inScope(p, () => {
          try {
            if (m.op === 'spawn') { heardStart(p, m.pid as number); settle(m.id, p, false); p.child.lost = true }
            else { settle(m.id, p, true); p.failed!(errorFrom(m.error as Record<string, unknown>)) }
          } catch (err) { report(err) }
        })
      }
      // A thread that ends before it answered them: its pid table still says which ones it started.
      if (inFlight.size) w.addEventListener('close', () => {
        for (const [id, p] of [...inFlight]) {
          inFlight.delete(id)
          inScope(p, () => {
            try {
              const pid = pidWritten(p)
              if (pid > 1) { heardStart(p, pid); settle(id, p, false); p.child.lost = true }
              else { settle(id, p, true); p.failed!(error) }
            } catch (err) { report(err) }
          })
        }
      })
      try { w.postMessage({ op: 'retire', keep }) } catch {
        try { w.terminate() } catch { /* gone */ }
        for (const [id, p] of inFlight) inScope(p, () => { try { giveUp(id, p, error, true) } catch { /* the caller's own */ } })
      }
    },
    __terminateWorkerForTest() { worker?.terminate() },
    __stallWorkerForTest(where = 'now') {
      ensure()
      const cell = new Int32Array(new SharedArrayBuffer(4))
      worker!.postMessage({ op: 'test-stall', where, cell: cell.buffer })
      return (n) => {
        if (where === 'gate' && n !== undefined) Atomics.add(cell, 0, n)
        else Atomics.store(cell, 0, 1 << 30)
        Atomics.notify(cell, 0)
      }
    },
    __faultNextStartForTest() { ensure(); worker!.postMessage({ op: 'test-fault-next' }) },
  }
  return pool
}

/**
 * The terminal copy of the log: the colored line every log call writes to stderr besides its JSON
 * line in the log file (subsystem.ts). It is the copy a person watching a terminal reads, or the
 * file a launcher redirects stderr to.
 *
 * Two modes:
 *   - direct (the default): process.stderr.write per line, as always. A CLI command, a test, a
 *     server someone runs in a terminal.
 *   - queued: the long-running server whose stderr is not a terminal (useQueuedTerminalLogUnlessTty,
 *     called by commands/web.ts once its stop signals are handled). On bun a write to a file or a
 *     pipe is a synchronous write(2) on the event loop thread, one per log line: 2026-12-15, in a
 *     1,392 ms hold after a wake, 135 of 368 CPU samples were that write (stderr a regular file
 *     launchd redirects to). Why each write was slow then is not known.
 *
 * Queued, a line is copied into a shared ring (SharedArrayBuffer, RING_BYTES) with no system call,
 * and a writer thread (an eval Worker, as src/lib/sqlite.ts starts its workers, so the compiled
 * binary needs no worker file) writes it to fd 2 with blocking writes, in order, partial writes and
 * a full pipe (EAGAIN) handled. The writer looks at the ring again 10 ms after a write, backing off
 * to 200 ms while it stays empty (Atomics.wait with a timeout); the loop thread wakes it early
 * (Atomics.notify, a system call) only when the ring is a quarter full. So a line reaches the file
 * within 200 ms. The writer does not
 * need the event loop: the lines logged just before a hang reach the file while the loop is held,
 * and a later SIGKILL loses only what the writer had not written yet.
 *
 * Who writes: a lock word in the ring says whether the writer thread or the loop thread is writing
 * (0 free, 1 writer, 2 loop). Only its holder writes and moves the read index, so no byte is written
 * twice or out of order. The loop thread takes it to write everything left synchronously: at
 * 'exit' (then keeps it: from there every line is direct), at an uncaught exception, before the
 * server re-raises a stop signal, and when the writer dies. It waits for the writer to finish the
 * chunk it is writing (at most 1 MiB), never a fixed time, and gives up after EXIT_LOCK_WAIT_MS
 * (a write that blocks that long: a pipe nobody reads); what is left then stays with the writer,
 * which may still write it after later direct lines, or not at all. The loop's own writes there
 * are blocking writes too: on a blocking pipe nobody reads, they wait as a direct write did.
 *
 * A full ring: the loop thread never waits for the writer. The line goes to an overflow list in
 * memory (still no system call) that moves into the ring as it drains, on later log calls and on a
 * short timer; order holds. With stderr taking writes nothing is lost: 100,000 lines in one turn
 * all arrive. Only when more than OVERFLOW_MAX_BYTES wait (stderr stuck: a pipe whose reader
 * stopped) the oldest waiting lines go, and a line in their place says how many and why.
 *
 * What can still be lost from this copy: a SIGKILL, an OOM kill or a native crash loses what the
 * writer had not written (normally nothing, at most the ring plus the overflow when stderr was
 * behind); a reader that is gone (EPIPE) ends the copy; another write failure (EIO) drops that
 * chunk and says so. A writer that fails to start or dies puts the process back on direct writes,
 * said once on stderr; a chunk it was writing when it died may be written twice. The JSON log file
 * (logger.ts) is flushed by the loop every 2 s, so a hang that ends in SIGKILL loses up to its last
 * 2 s there. Overflow moves into the ring only on the loop: a hang right after a burst bigger than
 * the ring keeps the burst's tail in memory until the hang ends. A line written to stderr outside
 * the logger (console.error, process.stderr.write) is not in the ring, so it can land before a log
 * line made just before it, or, rarely, between two chunks of one queued line.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import tty from 'node:tty'
import { Worker } from 'node:worker_threads'
import { trackWorker } from '../lib/worker-census.js'
import { removeTreeSync } from '../utils/remove-tree.js'

export type TerminalLogMode = 'direct' | 'queued'

const STDERR_FD = 2
/** The ring, in bytes (a power of two). */
export const RING_BYTES = 4 * 1024 * 1024
/** Lines waiting beyond the ring, in bytes; past it the oldest go. */
export const OVERFLOW_MAX_BYTES = 32 * 1024 * 1024
/** How often waiting overflow is moved into the ring. */
const OVERFLOW_TICK_MS = 5
/** The longest the loop thread waits for the writer to give up the ring at exit. */
const EXIT_LOCK_WAIT_MS = 2_000

// The ring's control words (Int32Array indexes).
const C_WRITE = 0 // bytes put in, mod 2^31 (the loop thread)
const C_READ = 1 // bytes written out, mod 2^31 (the lock holder)
const C_LOCK = 2 // 0 free, 1 the writer thread, 2 the loop thread
const C_CLOSED = 3 // 1: stderr's reader is gone
const C_SLEEP = 4 // 1: the writer waits on C_WRITE (worth a notify)
const C_LOST = 5 // lines in chunks a write failure dropped, not yet said
const CONTROL_WORDS = 8
const LOCK_WRITER = 1
const LOCK_LOOP = 2
const MASK = 0x7fffffff

/**
 * The writer thread. It takes the lock for one chunk at a time, so the loop thread can take over
 * between chunks. Kept self-contained: it is an eval string.
 */
const WRITER_WORKER = String.raw`
const { workerData } = require('node:worker_threads')
const fs = require('node:fs')
const data = new Uint8Array(workerData.data)
const ctl = new Int32Array(workerData.control)
const fd = workerData.fd
const cap = data.length
const MASK = 0x7fffffff
const CHUNK = 1 << 20
const pause = new Int32Array(new SharedArrayBuffer(4))
const sleep = (ms) => { Atomics.wait(pause, 0, 0, ms) }
const release = () => { Atomics.store(ctl, 2, 0); Atomics.notify(ctl, 2) }
let fails = 0
// An empty ring is looked at again after idle ms: 10 after a write, doubling to 200 while nothing
// comes. The loop thread wakes the writer early only for a ring a quarter full (a burst), so a log
// call costs no system call; a line waits 200 ms at most.
let idle = 10
for (;;) {
  Atomics.store(ctl, 4, 1)
  const w = Atomics.load(ctl, 0)
  if (w === Atomics.load(ctl, 1)) {
    Atomics.wait(ctl, 0, w, idle)
    Atomics.store(ctl, 4, 0)
    idle = Math.min(idle * 2, 200)
    continue
  }
  Atomics.store(ctl, 4, 0)
  idle = 10
  const held = Atomics.compareExchange(ctl, 2, 0, 1)
  if (held !== 0) { Atomics.wait(ctl, 2, held); continue }
  const r = Atomics.load(ctl, 1)
  const end = Atomics.load(ctl, 0)
  if (Atomics.load(ctl, 3) === 1) { Atomics.store(ctl, 1, end); release(); continue }
  const at = r & (cap - 1)
  const len = Math.min((end - r) & MASK, cap - at, CHUNK)
  try {
    const n = fs.writeSync(fd, data, at, len)
    Atomics.store(ctl, 1, (r + n) & MASK)
    fails = 0
    release()
  } catch (err) {
    const code = err && err.code
    if (code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR') { release(); sleep(10); continue }
    if (code === 'EPIPE' || code === 'EBADF' || code === 'ECONNRESET') {
      Atomics.store(ctl, 3, 1)
      Atomics.store(ctl, 1, Atomics.load(ctl, 0))
      release()
      continue
    }
    // The log lines in the lost chunk: a drop note in it carries its own count forward.
    let lines = 0
    for (const l of new TextDecoder().decode(data.slice(at, at + len)).split('\n')) {
      const told = /^\[logging\] the terminal copy of the log dropped (\d+) line/.exec(l)
      if (told) lines += Number(told[1])
      else if (l) lines++
    }
    Atomics.add(ctl, 5, lines)
    Atomics.store(ctl, 1, (r + len) & MASK)
    release()
    sleep(Math.min(25 * 2 ** fails++, 5000))
  }
}
`

interface Waiting {
  bytes: Uint8Array
  /** Log lines in it (1), or for a drop note the lines it tells of. */
  lines: number
  note: boolean
}

/** What a moved overflow entry is replaced by, so its bytes are not held until compaction. */
const MOVED: Waiting = { bytes: new Uint8Array(0), lines: 0, note: false }

interface Ring {
  data: Uint8Array
  ctl: Int32Array
  fd: number
  worker: Worker | null
  /** Lines waiting beyond the ring: overflow[oHead] is the oldest (an index, so taking one is not a copy of the rest). */
  overflow: Waiting[]
  oHead: number
  /** Bytes of overflow[oHead] already moved into the ring. */
  headMoved: number
  overflowBytes: number
  overflowMax: number
  timer: ReturnType<typeof setTimeout> | null
  /** The loop thread holds the lock for good (after 'exit'). */
  kept: boolean
}

/** Bump on any change to SinkState's shape: a copy of another version stays direct. */
export const TERMINAL_SINK_VERSION = 2

interface SinkState {
  version: number
  mode: TerminalLogMode
  ring: Ring | null
  exitHooked: boolean
}

// One sink per process, on globalThis: an external plugin is bundled with its own COPY of src/logging
// (integration-loader.ts inlines src/ imports), and a copy with its own state would stay direct in the
// queued server, or keep a second ring out of order with this one. A copy that finds a sink of another
// version (another shape) leaves it alone and writes direct.
const SINK_KEY = Symbol.for('open-walnut.terminalLogSink')
const found = (globalThis as { [SINK_KEY]?: SinkState })[SINK_KEY]
const foreign = found !== undefined && found.version !== TERMINAL_SINK_VERSION
const S: SinkState = foreign
  ? { version: TERMINAL_SINK_VERSION, mode: 'direct', ring: null, exitHooked: true }
  : ((globalThis as { [SINK_KEY]?: SinkState })[SINK_KEY] ??= { version: TERMINAL_SINK_VERSION, mode: 'direct', ring: null, exitHooked: false })

const encoder = new TextEncoder()
let scratch = new Uint8Array(64 * 1024)

function encode(text: string): Uint8Array {
  if (scratch.length < text.length * 3) scratch = new Uint8Array(text.length * 3)
  const { written } = encoder.encodeInto(text, scratch)
  return scratch.subarray(0, written)
}

function droppedNote(lines: number, why: string): string {
  return `[logging] the terminal copy of the log dropped ${lines} line${lines === 1 ? '' : 's'}: ${why}\n`
}

/** Copies `src` into the ring if it fits whole; never waits. */
function putInRing(ring: Ring, src: Uint8Array): boolean {
  const cap = ring.data.length
  const w = Atomics.load(ring.ctl, C_WRITE)
  const used = (w - Atomics.load(ring.ctl, C_READ)) & MASK
  if (cap - used < src.length) return false
  const at = w & (cap - 1)
  const first = Math.min(src.length, cap - at)
  ring.data.set(src.subarray(0, first), at)
  if (first < src.length) ring.data.set(src.subarray(first), 0)
  Atomics.store(ring.ctl, C_WRITE, (w + src.length) & MASK)
  // A burst: wake the writer now rather than at its next look (a notify is a system call, so not per line).
  if (used + src.length >= cap / 4 && Atomics.load(ring.ctl, C_SLEEP) === 1) Atomics.notify(ring.ctl, C_WRITE)
  return true
}

/**
 * Encodes `text` straight into the ring when it surely fits before the ring's end (UTF-8 is at most
 * 3 bytes a UTF-16 unit): one copy, not two. A line that would wrap goes through putInRing, which
 * splits its bytes exactly at the end.
 */
function encodeIntoRing(ring: Ring, text: string): boolean {
  const cap = ring.data.length
  const w = Atomics.load(ring.ctl, C_WRITE)
  const used = (w - Atomics.load(ring.ctl, C_READ)) & MASK
  const at = w & (cap - 1)
  const room = Math.min(cap - used, cap - at)
  if (room < text.length * 3) return false
  const n = encoder.encodeInto(text, ring.data.subarray(at, at + room)).written
  Atomics.store(ring.ctl, C_WRITE, (w + n) & MASK)
  if (used + n >= cap / 4 && Atomics.load(ring.ctl, C_SLEEP) === 1) Atomics.notify(ring.ctl, C_WRITE)
  return true
}

/** Moves waiting overflow into the ring, oldest first, as far as it has room (a piece may go in part). */
function moveOverflow(ring: Ring): void {
  const cap = ring.data.length
  while (ring.oHead < ring.overflow.length) {
    const head = ring.overflow[ring.oHead]!
    const rest = head.bytes.subarray(ring.headMoved)
    const free = cap - ((Atomics.load(ring.ctl, C_WRITE) - Atomics.load(ring.ctl, C_READ)) & MASK)
    if (free === 0) break
    const take = Math.min(free, rest.length)
    putInRing(ring, rest.subarray(0, take))
    ring.overflowBytes -= take
    if (take < rest.length) { ring.headMoved += take; break }
    ring.overflow[ring.oHead] = MOVED
    ring.oHead++
    ring.headMoved = 0
  }
  if (ring.oHead === ring.overflow.length) {
    ring.overflow = []
    ring.oHead = 0
  } else {
    if (ring.oHead > 4096 && ring.oHead * 2 > ring.overflow.length) {
      ring.overflow = ring.overflow.slice(ring.oHead)
      ring.oHead = 0
    }
    scheduleOverflow(ring)
  }
}

function scheduleOverflow(ring: Ring): void {
  if (ring.timer) return
  ring.timer = setTimeout(() => { ring.timer = null; if (S.ring === ring && !ring.kept) moveOverflow(ring) }, OVERFLOW_TICK_MS)
  // Never what keeps a process alive: an idle process's overflow goes out with the exit drain.
  ring.timer.unref?.()
}

/** Past the bound: the oldest whole waiting lines go (not one partly in the ring), and a note takes their place. */
function dropOldestOverflow(ring: Ring): void {
  const from = ring.oHead + (ring.headMoved > 0 ? 1 : 0)
  const keep = ring.overflowMax * 0.75
  let n = from
  let lines = 0
  while (n < ring.overflow.length && ring.overflowBytes > keep) {
    const e = ring.overflow[n]!
    ring.overflowBytes -= e.bytes.length
    lines += e.lines
    n++
  }
  if (lines === 0) return
  const max = ring.overflowMax >= 1024 * 1024 ? `${Math.round(ring.overflowMax / (1024 * 1024))} MB` : `${Math.round(ring.overflowMax / 1024)} KB`
  const why = `more than ${max} waited for stderr, which was not taking writes`
  const note = encoder.encode(droppedNote(lines, why))
  ring.overflow.splice(from, n - from, { bytes: note, lines, note: true })
  ring.overflowBytes += note.length
}

function enqueue(ring: Ring, text: string, lines: number, note: boolean): void {
  if (ring.oHead < ring.overflow.length) moveOverflow(ring)
  if (ring.oHead === ring.overflow.length && encodeIntoRing(ring, text)) return
  const bytes = encode(text)
  if (ring.oHead === ring.overflow.length && putInRing(ring, bytes)) return
  ring.overflow.push({ bytes: bytes.slice(), lines, note })
  ring.overflowBytes += bytes.length
  if (ring.overflowBytes > ring.overflowMax) dropOldestOverflow(ring)
  scheduleOverflow(ring)
}

/** Write one finished line (newline included) to the terminal copy of the log. */
export function writeTerminalLine(line: string): void {
  if (S.mode === 'direct') {
    process.stderr.write(line)
    return
  }
  const ring = S.ring!
  if (Atomics.load(ring.ctl, C_CLOSED) === 1) return
  if (Atomics.load(ring.ctl, C_LOST) > 0) {
    const lost = Atomics.exchange(ring.ctl, C_LOST, 0)
    enqueue(ring, droppedNote(lost, 'stderr refused a write'), lost, true)
  }
  enqueue(ring, line, 1, false)
}

function sleepSync(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { /* no wait: go on at once */ }
}

/** Writes `buf` whole with blocking writes; false when stderr is gone or the deadline passed. */
function writeAllSync(fd: number, buf: Uint8Array, deadline: number): boolean {
  let off = 0
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off, buf.length - off)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if ((code === 'EAGAIN' || code === 'EWOULDBLOCK' || code === 'EINTR') && Date.now() < deadline) { sleepSync(5); continue }
      return false
    }
  }
  return true
}

/**
 * The loop thread takes the ring (waiting only for the writer's chunk in progress) and writes
 * everything left: the ring, then the overflow. `keep`: hold the ring for good (exit). `force`: the
 * writer is dead, its hold means nothing.
 */
function drainSync(ring: Ring, opts: { keep: boolean; force?: boolean }): void {
  if (ring.kept) return
  const deadline = Date.now() + EXIT_LOCK_WAIT_MS
  if (opts.force) {
    Atomics.store(ring.ctl, C_LOCK, LOCK_LOOP)
  } else {
    for (;;) {
      const held = Atomics.compareExchange(ring.ctl, C_LOCK, 0, LOCK_LOOP)
      if (held === 0) break
      const left = deadline - Date.now()
      if (left <= 0) return // the writer is stuck in one write: what is left stays with it
      Atomics.wait(ring.ctl, C_LOCK, held, left)
    }
  }
  if (ring.timer) { clearTimeout(ring.timer); ring.timer = null }
  try {
    if (Atomics.load(ring.ctl, C_CLOSED) === 1) {
      Atomics.store(ring.ctl, C_READ, Atomics.load(ring.ctl, C_WRITE))
      ring.overflow = []
      ring.oHead = 0
      ring.overflowBytes = 0
      ring.headMoved = 0
      return
    }
    const cap = ring.data.length
    let r = Atomics.load(ring.ctl, C_READ)
    const w = Atomics.load(ring.ctl, C_WRITE)
    while (r !== w) {
      const at = r & (cap - 1)
      const len = Math.min((w - r) & MASK, cap - at)
      if (!writeAllSync(ring.fd, ring.data.subarray(at, at + len), deadline)) { Atomics.store(ring.ctl, C_CLOSED, 1); return }
      r = (r + len) & MASK
      Atomics.store(ring.ctl, C_READ, r)
    }
    const lost = Atomics.exchange(ring.ctl, C_LOST, 0)
    const tail: Uint8Array[] = lost > 0 ? [encoder.encode(droppedNote(lost, 'stderr refused a write'))] : []
    for (let i = ring.oHead; i < ring.overflow.length; i++) tail.push(i === ring.oHead ? ring.overflow[i]!.bytes.subarray(ring.headMoved) : ring.overflow[i]!.bytes)
    ring.overflow = []
    ring.oHead = 0
    ring.overflowBytes = 0
    ring.headMoved = 0
    for (const b of tail) if (!writeAllSync(ring.fd, b, deadline)) { Atomics.store(ring.ctl, C_CLOSED, 1); return }
  } finally {
    if (opts.keep) {
      ring.kept = true
    } else {
      Atomics.store(ring.ctl, C_LOCK, 0)
      Atomics.notify(ring.ctl, C_LOCK)
    }
  }
}

/**
 * Write everything queued, synchronously, on the loop thread: for an uncaught exception's exit and a
 * signal path that ends the process at once. The writer goes on afterwards. A no-op in direct mode.
 */
export function flushTerminalLogSync(): void {
  if (S.mode !== 'queued' || !S.ring) return
  drainSync(S.ring, { keep: false })
}

function onExit(): void {
  if (S.mode !== 'queued' || !S.ring) return
  drainSync(S.ring, { keep: true })
  // Even when the drain gave up (the writer stuck in one write): no timer moves overflow any more.
  S.ring.kept = true
  if (S.ring.timer) { clearTimeout(S.ring.timer); S.ring.timer = null }
  // Lines from exit listeners after this one: no turn is left, and the ring is the loop's for good.
  S.mode = 'direct'
}

function noteDirect(text: string): void {
  try { process.stderr.write(text) } catch { /* stderr itself is gone */ }
}

/** The writer thread stopped: write what it left, and every later line, directly. Said once. */
function fallBack(ring: Ring, why: string): void {
  if (S.ring !== ring || S.mode !== 'queued') return
  drainSync(ring, { keep: true, force: true })
  S.mode = 'direct'
  noteDirect(`[logging] the terminal log writer thread stopped (${why}); log lines are written directly from here\n`)
}

export interface QueuedOptions {
  fd?: number
  ringBytes?: number
  overflowMaxBytes?: number
  /** Tests: the writer's source, or a starter that throws. */
  workerSource?: string
  startWorker?: (source: string, workerData: unknown) => Worker
}

function startRing(opts: QueuedOptions): Ring {
  const ringBytes = opts.ringBytes ?? RING_BYTES
  if (ringBytes & (ringBytes - 1) || ringBytes > 1 << 30) throw new Error('the ring size must be a power of two up to 1 GiB')
  const data = new SharedArrayBuffer(ringBytes)
  const control = new SharedArrayBuffer(CONTROL_WORDS * 4)
  const ring: Ring = {
    data: new Uint8Array(data), ctl: new Int32Array(control), fd: opts.fd ?? STDERR_FD, worker: null,
    overflow: [], oHead: 0, headMoved: 0, overflowBytes: 0, overflowMax: opts.overflowMaxBytes ?? OVERFLOW_MAX_BYTES,
    timer: null, kept: false,
  }
  const start = opts.startWorker ?? ((source, workerData) => trackWorker('terminal-sink', new Worker(source, { eval: true, execArgv: [], workerData })))
  const worker = start(opts.workerSource ?? WRITER_WORKER, { data, control, fd: ring.fd })
  worker.unref()
  worker.on('error', (err) => fallBack(ring, `error: ${err instanceof Error ? err.message : String(err)}`))
  worker.on('exit', (code) => fallBack(ring, `exit ${code}`))
  ring.worker = worker
  return ring
}

/** Switch modes. Leaving queued writes what is left first. */
export function setTerminalLogMode(next: TerminalLogMode, opts: QueuedOptions = {}): void {
  if (foreign || next === S.mode) return
  if (next === 'direct') {
    const ring = S.ring
    if (ring) {
      drainSync(ring, { keep: true })
      S.ring = null
      void ring.worker?.terminate()
    }
    S.mode = 'direct'
    return
  }
  let ring: Ring
  try {
    ring = startRing(opts)
  } catch (err) {
    noteDirect(`[logging] the terminal log writer thread did not start (${err instanceof Error ? err.message : String(err)}); log lines are written directly\n`)
    return
  }
  S.ring = ring
  S.mode = 'queued'
  if (!S.exitHooked) {
    S.exitHooked = true
    process.on('exit', onExit)
  }
}

export function terminalLogMode(): TerminalLogMode {
  return S.mode
}

/**
 * For the long-running server, once, before it boots: queued, unless stderr is a terminal (a person
 * watching reads each line as it happens, and a terminal write is not the slow one).
 */
export function useQueuedTerminalLogUnlessTty(isTty: boolean = tty.isatty(STDERR_FD)): TerminalLogMode {
  setTerminalLogMode(isTty ? 'direct' : 'queued')
  return S.mode
}

/**
 * `walnut __selftest` (src/binary/selftest.ts): a ring and writer thread of its own, onto a temp file,
 * through the same start as the server's. Resolves with what it wrote, or throws.
 */
export async function terminalWriterSelftest(lines = 1_000): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-terminal-writer-'))
  const file = path.join(dir, 'out.log')
  const fd = fs.openSync(file, 'a')
  const ring = startRing({ fd, ringBytes: 64 * 1024 })
  // Its own ring: a death of this writer is not the process's sink.
  let failed: unknown = null
  ring.worker!.removeAllListeners('exit').removeAllListeners('error').on('error', (err) => { failed = err })
  try {
    const want: string[] = []
    for (let i = 0; i < lines; i++) {
      const line = `selftest line ${i}\n`
      want.push(line)
      enqueue(ring, line, 1, false)
    }
    const deadline = Date.now() + 10_000
    while (ring.oHead < ring.overflow.length || Atomics.load(ring.ctl, C_READ) !== Atomics.load(ring.ctl, C_WRITE)) {
      if (failed) throw failed instanceof Error ? failed : new Error(String(failed))
      if (Date.now() > deadline) throw new Error('the writer thread did not drain its ring in 10 s')
      moveOverflow(ring)
      await new Promise((r) => setTimeout(r, 5))
    }
    const got = fs.readFileSync(file, 'utf8')
    if (got !== want.join('')) throw new Error(`wrote ${got.length} bytes, expected ${want.join('').length}`)
    return `${lines} lines through a writer thread`
  } finally {
    if (ring.timer) clearTimeout(ring.timer)
    await ring.worker!.terminate()
    fs.closeSync(fd)
    removeTreeSync(dir)
  }
}

/** Tests: back to direct with no ring (its writer stopped), whatever state the last test left. */
export async function _resetTerminalLogForTesting(): Promise<void> {
  const ring = S.ring
  S.ring = null
  S.mode = 'direct'
  if (ring) {
    if (ring.timer) clearTimeout(ring.timer)
    await ring.worker?.terminate()
  }
}

/** Tests: the ring's state. */
export function _terminalLogStateForTesting(): { ringBytes: number; overflowLines: number; overflowBytes: number; closed: boolean; lost: number; workerAlive: boolean } | null {
  const ring = S.ring
  if (!ring) return null
  return {
    ringBytes: (Atomics.load(ring.ctl, C_WRITE) - Atomics.load(ring.ctl, C_READ)) & MASK,
    overflowLines: ring.overflow.length - ring.oHead,
    overflowBytes: ring.overflowBytes,
    closed: Atomics.load(ring.ctl, C_CLOSED) === 1,
    lost: Atomics.load(ring.ctl, C_LOST),
    workerAlive: ring.worker !== null && S.mode === 'queued',
  }
}

/** Tests: stop the writer thread as a crash would (its 'exit' then puts the process on direct writes). */
export function _killTerminalWriterForTesting(): Promise<number> | undefined {
  return S.ring?.worker?.terminate()
}

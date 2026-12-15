/**
 * Small state files written off the thread: one queue per file, the newest content only.
 *
 * Why: the trigger store wrote each trigger's state file (and its set, triggers.json) with
 * writeFileSync + renameSync on the daemon's one thread, which in a server that runs the daemon
 * runtime in its own process is the web server's. 2026-12-09 on the Mac the kernel made opens and
 * renames slow (a nearly full disk, swap, security agents): one trigger tick held every route
 * 6.6 s for 8 state writes, another 7.3 s for 11, 98% of the samples in writeFileSync/renameSync.
 * Now:
 *
 *   - `write(file, w)`: the newest content of `file`. One write in flight per file, in order;
 *     every change asked for meanwhile is written once after it, the newest only (coalesced). A
 *     write is a temp file and a rename, on fs.promises: the thread only queues it. Resolves when
 *     the write that covers this call ended: true when the file landed. `sameMtimeAs`: once it
 *     landed, the file takes that file's mtime (the trigger store's shared copy).
 *   - `remove(file)`: an unlink in the same queue, after the writes asked for before it.
 *   - `unsaved(file)`: what the file will hold once its queue drains (null: a removal is queued),
 *     undefined when nothing is queued or in flight; `pendingSince(file)`: when that was asked.
 *     Readers ask them first: the newest wins over the file.
 *   - `landed({ match, timeoutMs })`: resolves true once everything asked for before the call (of
 *     the files `match` takes) has ended, false at the time limit. A reply that promises the change
 *     is on disk (a configure, a claim, an ack) waits for it, never for good.
 *   - `flushSync()`: the stop and exit paths. The newest content of every file still queued or in
 *     flight is written now, synchronously, so a restart loses nothing. The async write of that file
 *     is given up first (a generation check before its rename, and its temps unlinked so a rename
 *     already in the kernel's hands finds nothing to move), whatever the sync write then does.
 *   - `abandon()`: a zombie's stop (its dir is a successor's now): everything queued is dropped and
 *     every write in flight given up, and nothing is written after.
 *   - A wedged file pool (file-pool-deadline.ts, the registry writer's rule): a write in flight past
 *     deadlineMs whose pool does not answer a probe is made synchronously, and so is every write
 *     after it until the stuck one ends. A pool that answers means a slow disk: the write is left to
 *     finish, never turned into a synchronous write on this thread.
 *   - Temp names carry the pid, this writer's own tag and a counter: two processes on one dir, two
 *     writers in one process (a runtime stopped and started again inside its server), or a given-up
 *     write and the next one, never write or rename each other's temp. A slot is kept until every
 *     write of its file has physically ended, so a given-up write is always given up by the same
 *     generation. `sweepStaleTemps` removes what a killed process left (below).
 *   - A failed write is logged (`failMsg`) and not retried: the caller's in-memory state stays
 *     authoritative, and its next change writes again. A crash between a change and its write
 *     (SIGKILL, power) loses that change; callers that let something out on the strength of a
 *     save wait for it (daemon-trigger-runs.ts: a fire goes once its state is on disk).
 *
 * daemon-trigger-store.ts imports createStateFileWriter. The factory body references NOTHING at
 * module scope; every helper arrives through deps.
 */

export interface StateFileWriterDeps {
  fs: typeof import('node:fs')
  dirname: (p: string) => string
  log: (level: 'info' | 'warn', msg: string, meta: Record<string, unknown>) => void
  now?: () => number
  /** This process: its temp files are its own. Default process.pid. */
  pid?: number
  /** A write in flight longer than this probes the pool, and is made synchronously if it is wedged. Default 2000. */
  deadlineMs?: number
  /** The deadline rule (file-pool-deadline.ts armFilePoolDeadline), shared with the registry writer and the log. */
  armDeadline: typeof import('./file-pool-deadline.js').armFilePoolDeadline
}

export interface StateFileWrite {
  text: string
  /** Make the file's directory first (recursive, 0700). */
  mkdir: boolean
  /** The warning a failed write logs, and its fields. */
  failMsg: string
  meta: Record<string, unknown>
  /** Once landed, the file takes this file's mtime (best effort: skipped when that file is not there). */
  sameMtimeAs?: string
}

export interface StateFileWriter {
  write(file: string, w: StateFileWrite): Promise<boolean>
  remove(file: string): Promise<boolean>
  unsaved(file: string): string | null | undefined
  pendingSince(file: string): number | undefined
  landed(opts?: { match?: (file: string) => boolean; timeoutMs?: number }): Promise<boolean>
  /** Writes what is still queued or in flight (of the files `match` takes, default all), now; returns how many files it wrote. */
  flushSync(match?: (file: string) => boolean): number
  abandon(): void
  /** Files with a write queued or in flight. */
  pending(): number
  stats(): { async: number; sync: number; requests: number; coalesced: number }
}

export function createStateFileWriter(deps: StateFileWriterDeps): StateFileWriter {
  const fs = deps.fs
  const fsp = deps.fs.promises
  const now = deps.now ?? (() => Date.now())
  const pid = typeof deps.pid === 'number' && deps.pid > 0 ? deps.pid : process.pid
  const deadlineMs = typeof deps.deadlineMs === 'number' && deps.deadlineMs > 0 ? deps.deadlineMs : 2000

  type Op = ({ kind: 'write'; w: StateFileWrite } | { kind: 'remove' }) & { at: number }
  type Waiter = (ok: boolean) => void
  /** `progressAt`: when this write started or one of its own pool calls last came back. */
  type Flight = { op: Op; gen: number; temps: string[]; waiters: Waiter[]; answered: boolean; cancel: (() => void) | null; progressAt: number }
  /**
   * `running`: async writes of this file not physically ended yet (the live one and any given up).
   * `rewrite`: content a synchronous write put on disk while a removal of the file it could not give
   * up was still running (an unlink in the pool's hands): written again once that removal ends.
   */
  type Slot = { file: string; next: Op | null; nextWaiters: Waiter[]; flight: Flight | null; gen: number; running: Set<Flight>; rewrite: Op | null; rewriteWaiters: Waiter[] }

  const slots = new Map<string, Slot>()
  const toStart = new Set<Slot>()
  /**
   * At most this many writes in the file pool at once (each is a few pool calls), the rest wait in
   * order: the pool's other threads stay free for the rest of the process, and the deadline's probe
   * is not queued behind a burst of this writer's own calls (2026-12-09: 11 files in one tick).
   */
  const MAX_FLIGHTS = 2
  let flying = 0
  const waiting = new Set<Slot>()
  /** Writes past their deadline with the pool wedged, not ended yet: writes are made here meanwhile. */
  const stuck = new Set<Flight>()
  let scheduled = false
  let closed = false
  let tempSeq = 0
  /** This writer's own part of its temp names: another writer of this process never takes one of its temps. */
  const tag = Math.random().toString(36).slice(2, 8) || 'w'
  let slowLoggedAt = 0
  const counts = { async: 0, sync: 0, requests: 0, coalesced: 0 }

  const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))
  const codeOf = (err: unknown) => (err as { code?: string } | null)?.code

  function slotOf(file: string): Slot {
    let slot = slots.get(file)
    if (!slot) { slot = { file, next: null, nextWaiters: [], flight: null, gen: 0, running: new Set(), rewrite: null, rewriteWaiters: [] }; slots.set(file, slot) }
    return slot
  }

  /** Forgotten only once nothing is queued and no write of it runs, a given-up one included. */
  function release(slot: Slot): void {
    if (slot.flight || slot.next || slot.running.size || slot.rewrite) return
    if (slots.get(slot.file) === slot) slots.delete(slot.file)
  }

  function answer(waiters: Waiter[], ok: boolean): void {
    for (const w of waiters) { try { w(ok) } catch { /* a waiter's own error is its own */ } }
  }

  function answerFlight(flight: Flight, ok: boolean): void {
    if (flight.answered) return
    flight.answered = true
    answer(flight.waiters, ok)
  }

  function enqueue(file: string, op: Op): Promise<boolean> {
    counts.requests++
    if (closed) return Promise.resolve(false)
    const slot = slotOf(file)
    if (slot.next) counts.coalesced++
    slot.next = op
    const done = new Promise<boolean>((resolve) => { slot.nextWaiters.push(resolve) })
    toStart.add(slot)
    if (!scheduled) {
      scheduled = true
      // A microtask: the changes of this turn share one write per file.
      Promise.resolve().then(startQueued)
    }
    return done
  }

  function startQueued(): void {
    scheduled = false
    const ready = [...toStart]
    toStart.clear()
    for (const slot of ready) tryStart(slot)
  }

  /** A removal of this file given up but still in the pool's hands: nothing else of it starts before it ends. */
  function removalRunning(slot: Slot): boolean {
    for (const f of slot.running) if (f.op.kind === 'remove') return true
    return false
  }

  function tryStart(slot: Slot): void {
    if (slot.flight || !slot.next) return
    // The pool is wedged: written here, as every write was before this writer (a removal still in the
    // pool's hands then leaves a rewrite).
    if (stuck.size) { writeSlotNow(slot); return }
    if (removalRunning(slot)) return
    if (flying >= MAX_FLIGHTS) { waiting.add(slot); return }
    waiting.delete(slot)
    startFlight(slot)
  }

  /** The writes waiting for a place in the pool, in order. */
  function pump(): void {
    for (const slot of [...waiting]) {
      if (flying >= MAX_FLIGHTS && !stuck.size) return
      waiting.delete(slot)
      tryStart(slot)
    }
  }

  /** The newest op of a slot: the queued one, else the one in flight. */
  function newest(slot: Slot): Op | null {
    return slot.next ?? (slot.flight && !slot.flight.answered ? slot.flight.op : null) ?? slot.rewrite
  }

  // ── The async write ──

  /** False when the write was given up for a synchronous one (it holds newer content), or failed. */
  async function writeAsync(slot: Slot, flight: Flight): Promise<boolean> {
    const givenUp = () => flight.gen !== slot.gen
    const step = <T>(p: Promise<T>): Promise<T> => p.finally(() => { flight.progressAt = now() })
    const file = slot.file
    if (flight.op.kind === 'remove') {
      if (givenUp()) return false
      try { await step(fsp.unlink(file)) } catch (err) { if (codeOf(err) !== 'ENOENT') { deps.log('warn', 'state file remove failed', { file, error: errMsg(err) }); return false } }
      return true
    }
    const w = flight.op.w
    const tmp = `${file}.${pid}-${tag}-${++tempSeq}.tmp`
    flight.temps.push(tmp)
    try {
      if (w.mkdir) await step(fsp.mkdir(deps.dirname(file), { recursive: true, mode: 0o700 }))
      await step(fsp.writeFile(tmp, w.text, { mode: 0o600 }))
      if (givenUp()) { await fsp.unlink(tmp).catch(() => {}); return false }
      await step(fsp.rename(tmp, file))
    } catch (err) {
      // flushSync unlinked the temp under a rename already asked for: it wrote newer.
      if (givenUp()) return false
      deps.log('warn', w.failMsg, { ...w.meta, error: errMsg(err) })
      await fsp.unlink(tmp).catch(() => {})
      return false
    }
    if (w.sameMtimeAs) {
      try {
        const at = await fsp.stat(w.sameMtimeAs)
        if (!givenUp()) await fsp.utimes(file, at.atime, at.mtime)
      } catch { /* not there (yet): this file keeps its own */ }
    }
    return true
  }

  function startFlight(slot: Slot): void {
    const op = slot.next as Op
    const flight: Flight = { op, gen: slot.gen, temps: [], waiters: slot.nextWaiters, answered: false, cancel: null, progressAt: now() }
    slot.next = null
    slot.nextWaiters = []
    slot.flight = flight
    slot.running.add(flight)
    flying++
    counts.async++
    const ended = (ok: boolean) => {
      if (flight.cancel) { flight.cancel(); flight.cancel = null }
      slot.running.delete(flight)
      flying--
      stuck.delete(flight)
      answerFlight(flight, ok)
      if (slot.flight === flight) slot.flight = null
      // A removal it could not give up has ended: what a synchronous write put there goes again.
      if (slot.rewrite && !removalRunning(slot) && !slot.flight) {
        if (!slot.next) slot.next = slot.rewrite
        slot.nextWaiters.push(...slot.rewriteWaiters)
        slot.rewrite = null
        slot.rewriteWaiters = []
      }
      // The place it frees goes to the writes already waiting first, in their order.
      if (waiting.size && slot.next) waiting.add(slot)
      else tryStart(slot)
      pump()
      release(slot)
    }
    writeAsync(slot, flight).then(ended, (err) => {
      deps.log('warn', 'state file write threw', { file: slot.file, error: errMsg(err) })
      ended(false)
    })
    arm(slot, flight)
  }

  function slow(file: string, waitedMs: number): void {
    const t = now()
    if (t - slowLoggedAt < 60_000) return
    slowLoggedAt = t
    deps.log('warn', 'state file write slow: the file pool answers, so the write is left to finish', { file, waitedMs })
  }

  function arm(slot: Slot, flight: Flight): void {
    flight.cancel = deps.armDeadline({
      fsp,
      deadlineMs,
      onSlow: (waitedMs) => slow(slot.file, waitedMs),
      onWedged() {
        flight.cancel = null
        if (!slot.running.has(flight)) return
        // The probe waited, but one of this write's own pool calls came back within the deadline: the
        // pool is busy (a queue of slow calls), not wedged. Left to finish, and watched again.
        if (now() - flight.progressAt < deadlineMs) { slow(slot.file, deadlineMs); arm(slot, flight); return }
        stuck.add(flight)
        // Every write waiting for a place is made here too (the cap does not hold while stuck).
        pump()
        if (slot.flight !== flight || flight.answered) return
        deps.log('warn', 'state file write: the file pool did not answer; writing synchronously', { file: slot.file, waitedMs: deadlineMs })
        writeSlotNow(slot)
      },
    })
  }

  // ── The synchronous write (stop, exit, a wedged pool) ──

  /** Every async write of the slot given up: a newer generation, and their temps gone. */
  function giveUpAsync(slot: Slot): void {
    slot.gen++
    for (const f of slot.running) for (const t of f.temps) { try { fs.unlinkSync(t) } catch { /* renamed or none */ } }
  }

  /** One file's newest content written here, after the async writes of it are given up. */
  function writeNow(slot: Slot, op: Op): boolean {
    counts.sync++
    giveUpAsync(slot)
    if (op.kind === 'remove') {
      slot.rewrite = null
      const owed = slot.rewriteWaiters
      slot.rewriteWaiters = []
      answer(owed, true)
      try { fs.unlinkSync(slot.file) } catch (err) { if (codeOf(err) !== 'ENOENT') { deps.log('warn', 'state file remove failed', { file: slot.file, error: errMsg(err) }); return false } }
      return true
    }
    const w = op.w
    const tmp = `${slot.file}.${pid}.sync.tmp`
    try {
      if (w.mkdir) fs.mkdirSync(deps.dirname(slot.file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(tmp, w.text, { mode: 0o600 })
      fs.renameSync(tmp, slot.file)
    } catch (err) {
      try { fs.unlinkSync(tmp) } catch { /* renamed or none */ }
      deps.log('warn', w.failMsg, { ...w.meta, error: errMsg(err) })
      return false
    }
    // An unlink of this file already in the pool's hands may still land after this: written again then.
    slot.rewrite = removalRunning(slot) ? { ...op, at: now() } : null
    if (w.sameMtimeAs) {
      try {
        const at = fs.statSync(w.sameMtimeAs)
        fs.utimesSync(slot.file, at.atime, at.mtime)
      } catch { /* not there: this file keeps its own */ }
    }
    return true
  }

  /** The slot's newest op written now; the write in flight and the queued one are both answered by it. */
  function writeSlotNow(slot: Slot): boolean {
    const op = newest(slot)
    if (!op) return false
    waiting.delete(slot)
    const flight = slot.flight
    const waiters = slot.nextWaiters
    slot.next = null
    slot.nextWaiters = []
    slot.flight = null
    const ok = writeNow(slot, op)
    if (flight) answerFlight(flight, ok)
    answer(waiters, ok)
    // No removal under it any more: what was owed for the rewrite is on disk.
    if (!slot.rewrite && slot.rewriteWaiters.length) { const owed = slot.rewriteWaiters; slot.rewriteWaiters = []; answer(owed, ok) }
    release(slot)
    return true
  }

  function flushSync(match?: (file: string) => boolean): number {
    if (closed) return 0
    let n = 0
    for (const slot of [...slots.values()]) {
      if (match && !match(slot.file)) continue
      toStart.delete(slot)
      if (writeSlotNow(slot)) n++
    }
    return n
  }

  function abandon(): void {
    closed = true
    toStart.clear()
    waiting.clear()
    for (const slot of [...slots.values()]) {
      giveUpAsync(slot)
      slot.rewrite = null
      const owed = slot.rewriteWaiters
      slot.rewriteWaiters = []
      answer(owed, false)
      const waiters = slot.nextWaiters
      const flight = slot.flight
      slot.next = null
      slot.nextWaiters = []
      slot.flight = null
      if (flight) answerFlight(flight, false)
      answer(waiters, false)
      release(slot)
    }
  }

  function unsaved(file: string): string | null | undefined {
    const slot = slots.get(file)
    const op = slot ? newest(slot) : null
    if (!op) return undefined
    return op.kind === 'remove' ? null : op.w.text
  }

  function pendingSince(file: string): number | undefined {
    const slot = slots.get(file)
    return (slot ? newest(slot) : null)?.at
  }

  function landed(opts: { match?: (file: string) => boolean; timeoutMs?: number } = {}): Promise<boolean> {
    const waits: Promise<boolean>[] = []
    for (const slot of slots.values()) {
      if (opts.match && !opts.match(slot.file)) continue
      if (slot.next) waits.push(new Promise<boolean>((resolve) => { slot.nextWaiters.push(resolve) }))
      else if (slot.flight && !slot.flight.answered) {
        const flight = slot.flight
        waits.push(new Promise<boolean>((resolve) => { flight.waiters.push(resolve) }))
      } else if (slot.rewrite) waits.push(new Promise<boolean>((resolve) => { slot.rewriteWaiters.push(resolve) }))
    }
    if (!waits.length) return Promise.resolve(true)
    // False when a write it waited for failed, as when it did not end in time.
    const all = Promise.all(waits).then((oks) => oks.every(Boolean))
    if (!opts.timeoutMs) return all
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), opts.timeoutMs)
      const t = timer as unknown as { unref?: () => void }
      if (typeof t.unref === 'function') t.unref()
      void all.then((ok) => { clearTimeout(timer); resolve(ok) })
    })
  }

  function pending(): number {
    let n = 0
    // A given-up write still in the pool counts: it may yet make a dir or a temp file.
    for (const slot of slots.values()) if (newest(slot) || slot.running.size) n++
    return n
  }

  return {
    write: (file, w) => enqueue(file, { kind: 'write', w, at: now() }),
    remove: (file) => enqueue(file, { kind: 'remove', at: now() }),
    unsaved,
    pendingSince,
    landed,
    flushSync,
    abandon,
    pending,
    stats: () => ({ ...counts }),
  }
}

/**
 * The temp files writes left in `dir` (a process killed between a temp's write and its rename):
 * `<name>.<pid>[.-]<anything>.tmp` of a name `isTarget` takes, older than `olderThanMs`, unlinked.
 * All on fs.promises, so a caller on the event loop's thread only queues it. A younger one may be
 * another process's write still out (two processes on one dir in a handover): left alone. Never
 * rejects; resolves with how many it removed.
 */
export async function sweepStaleTemps(opts: {
  fsp: typeof import('node:fs').promises
  join: (dir: string, name: string) => string
  dir: string
  isTarget: (name: string) => boolean
  olderThanMs?: number
  now?: () => number
}): Promise<number> {
  const olderThanMs = opts.olderThanMs ?? 10 * 60_000
  const now = opts.now ?? (() => Date.now())
  let names: string[] = []
  try { names = await opts.fsp.readdir(opts.dir) } catch { return 0 }
  let removed = 0
  for (const name of names) {
    const m = /^(.+?)\.\d+(?:[.-][A-Za-z0-9.-]*)?\.tmp$/.exec(name)
    if (!m || !opts.isTarget(m[1]!)) continue
    const file = opts.join(opts.dir, name)
    try {
      const st = await opts.fsp.stat(file)
      if (now() - st.mtimeMs < olderThanMs) continue
      await opts.fsp.unlink(file)
      removed++
    } catch { /* gone meanwhile, or not ours to remove */ }
  }
  return removed
}

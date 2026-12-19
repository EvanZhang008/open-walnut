/**
 * The daemon log's writer, one for both twins: lines are queued and appended by one async write
 * at a time, every line queued meanwhile going out in the next one.
 *
 * Why: logMsg did one appendFileSync per line on the daemon's thread. In a server that runs the
 * daemon runtime in its own process (in_process_daemon) that thread is the web server's, and a
 * session start logs a dozen lines (2026-11-21 stall investigation: an append among the
 * synchronous fs calls seen in D state on the server's thread).
 *
 *   - `append(line, urgent)`: queued; at most one write in flight, in order. An urgent line (an
 *     error) is written synchronously at once when no write is in flight, else right after the
 *     one in flight lands: never ahead of the lines before it. Not in a server's process
 *     (`urgentSync: false`): there it is queued like any other line.
 *   - `flushSync()`: the exit paths (a crash guard, the exit cleanup, a server's shutdown bail):
 *     the batch still in flight, then what is queued, written now, synchronously, so the last
 *     words of a dying process are on disk in order. The batch in flight may land a second time
 *     after it: a repeated line after an exit is better than a gap before it.
 *   - The queue is capped (maxQueuedBytes, in UTF-8 bytes): past it, lines are counted and
 *     dropped, and the count is written in their place once the writer catches up.
 *   - The async appends go to the file held open (an appendFile on its handle), checked by device
 *     and inode before each batch and let go after IDLE_CLOSE_MS without one. Why (2026-12-19): an
 *     append that opens and closes the file writes the file's last 16 KB page to disk at every
 *     close on macOS (measured: 200-byte appends to a 5 MB file, 16.2 KB each by the kernel's
 *     count), and the process manager inside the Mac's server appended about 60,000 batches a day:
 *     about 1 GB written for 20 MB of lines, none of it named by the server's disk-write ledger.
 *     Held, the kernel writes the page once for many appends (the server's own log, 2026-12-15).
 *     The synchronous paths (an urgent line, a wedged pool, an exit) still append by path.
 *   - A wedged file pool never silences the log (the log is how that incident is diagnosed): an
 *     append in flight past deadlineMs (2 s) whose pool does not answer a probe either
 *     (file-pool-deadline.ts, the registry writer's rule) is written again synchronously with
 *     the queue behind it, in order, and every line after it is written synchronously until the
 *     stuck append ends (its batch may then land a second time). A pool that answers means a
 *     slow disk: the append is left to finish, never turned into a sync write on this thread.
 *
 * Imported by daemon-standalone.ts (createLogAppender). The factory body references NOTHING at module scope; every helper arrives through deps.
 */

export interface LogAppenderDeps {
  fs: typeof import('node:fs')
  file: string
  /** Default 4 MiB. */
  maxQueuedBytes?: number
  /** An append in flight longer than this probes the pool (and is made synchronously when it is wedged). Default 2000. */
  deadlineMs?: number
  /** The deadline rule (file-pool-deadline.ts armFilePoolDeadline), shared with the registry writer. */
  armDeadline: typeof import('./file-pool-deadline.js').armFilePoolDeadline
  /**
   * Whether an urgent line is written synchronously (default true). false: it is queued like any
   * other line. A runtime inside a server's process passes false (daemon-standalone.ts): its
   * thread is the web server's, and 2026-12-15 a stall flight record of the Mac's server had
   * 917 ms of one hold in this appendFileSync (writeQueuedSync < append < logMsg < errorFrame).
   * The exit paths (flushSync) and a wedged pool still write synchronously.
   */
  urgentSync?: boolean
  /**
   * Each append's bytes, for the disk-write ledger of the process it runs in (a server's:
   * observability/disk-writes.ts noteDiskAppend, which counts an append at what it costs the disk).
   */
  noteWrite?: (file: string, bytes: number) => void
  /** The same for an append that opened and closed the file (the synchronous paths): a server notes it at its page. */
  noteAppend?: (file: string, bytes: number) => void
  /** How long the held file stays open with no append. Default 60 s. */
  idleCloseMs?: number
}

export interface LogAppender {
  append(line: string, urgent?: boolean): void
  flushSync(): void
  /** Resolves once everything queued before the call is written (tests). */
  drained(): Promise<void>
}

export function createLogAppender(deps: LogAppenderDeps): LogAppender {
  const fs = deps.fs
  const max = deps.maxQueuedBytes && deps.maxQueuedBytes > 0 ? deps.maxQueuedBytes : 4 * 1024 * 1024
  let queue: string[] = []
  let queuedBytes = 0
  let dropped = 0
  const deadlineMs = typeof deps.deadlineMs === 'number' && deps.deadlineMs > 0 ? deps.deadlineMs : 2000
  const urgentSync = deps.urgentSync !== false
  const noteWrite = deps.noteWrite || function () {}
  const noteAppend = deps.noteAppend || function () {}
  const idleCloseMs = typeof deps.idleCloseMs === 'number' && deps.idleCloseMs > 0 ? deps.idleCloseMs : 60_000
  /** Appends `text` synchronously (the exit paths, an urgent line, a wedged pool); a failure loses the lines. */
  function appendNowSync(text: string): void {
    try { fs.appendFileSync(deps.file, text); noteAppend(deps.file, Buffer.byteLength(text)) } catch { /* as append */ }
  }
  type Handle = Awaited<ReturnType<typeof fs.promises.open>>
  /** The file the async appends go to, held open, and which file it is. */
  let held: { fh: Handle; dev: number; ino: number } | null = null
  /** Appends on the held handle now (a wedged pool's append and the next one can overlap). */
  let using = 0
  /** An open of the file in progress: a second asker waits for it, so no handle is opened twice and lost. */
  let opening: Promise<Handle> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  /** Lets the held file go: closed now when no append uses it, else by the last one that does. */
  function letGo(): void {
    const was = held
    held = null
    if (was && using === 0) void was.fh.close().catch(() => {})
    else if (was) retired.push(was.fh)
  }
  /** Handles let go while an append still used them: closed once none does. */
  let retired: Handle[] = []
  function closeRetired(): void {
    if (using > 0 || retired.length === 0) return
    const all = retired
    retired = []
    for (const fh of all) void fh.close().catch(() => {})
  }
  /** The held handle while the path still names its file (a log removed or replaced is opened again). */
  async function heldHandle(): Promise<Handle> {
    if (opening) return opening
    const now = await fs.promises.stat(deps.file).catch(() => null)
    if (held && now && now.dev === held.dev && now.ino === held.ino) return held.fh
    if (opening) return opening
    letGo()
    opening = (async () => {
      const fh = await fs.promises.open(deps.file, 'a')
      try {
        const st = await fh.stat()
        held = { fh, dev: st.dev, ino: st.ino }
      } catch (err) {
        await fh.close().catch(() => {})
        throw err
      }
      return fh
    })()
    try { return await opening } finally { opening = null }
  }
  /**
   * One async append of `text`: to the held file; by path only when the file could not be opened
   * (a write that failed on the handle loses its lines, as an append by path always did: written
   * again, a part already in would be twice in the log).
   */
  async function appendAsync(text: string): Promise<void> {
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
    let fh: Handle | null = null
    try { fh = await heldHandle() } catch { /* no handle: by path below */ }
    try {
      if (!fh) {
        await fs.promises.appendFile(deps.file, text)
        noteAppend(deps.file, Buffer.byteLength(text))
        return
      }
      using++
      try {
        await fs.promises.appendFile(fh, text)
        noteWrite(deps.file, Buffer.byteLength(text))
      } catch (err) {
        if (held && held.fh === fh) letGo()
        throw err
      } finally {
        using--
        closeRetired()
      }
    } finally {
      idleTimer = setTimeout(() => { idleTimer = null; if (using === 0) letGo() }, idleCloseMs)
      const t = idleTimer as unknown as { unref?: () => void }
      if (typeof t.unref === 'function') t.unref()
    }
  }
  let inFlight: Promise<void> | null = null
  /** The append in flight went past its deadline with the pool wedged: lines are written here until it ends. */
  let stuck = false
  /** The text of the write in flight, until it lands (flushSync writes it again). */
  let inFlightText: string | null = null
  /** An urgent line is queued behind the write in flight: the rest goes synchronously after it. */
  let urgentQueued = false
  let scheduled = false
  let idle: Array<() => void> = []

  function take(): string {
    let text = queue.join('')
    if (dropped > 0) {
      text += JSON.stringify({ ts: new Date().toISOString(), level: 'warn', msg: 'log lines dropped: the log could not keep up', dropped }) + '\n'
      dropped = 0
    }
    queue = []
    queuedBytes = 0
    return text
  }

  function writeQueuedSync(): void {
    urgentQueued = false
    if (queue.length === 0 && dropped === 0) return
    appendNowSync(take())
  }

  /** No async append is waited for: none in flight, or the one in flight is stuck. */
  function free(): boolean { return !inFlight || stuck }

  function pump(): void {
    if (!free()) return
    if (stuck || urgentQueued) writeQueuedSync()
    if (queue.length === 0 && dropped === 0) {
      const waiting = idle
      idle = []
      for (const resolve of waiting) resolve()
      return
    }
    const text = take()
    inFlightText = text
    let cancel: (() => void) | null = null
    const flight: Promise<void> = appendAsync(text).catch(() => { /* a log write that fails loses its lines, as before */ })
      .then(() => {
        if (cancel) cancel()
        if (inFlight === flight) { inFlightText = null; inFlight = null; stuck = false }
        pump()
      })
    inFlight = flight
    cancel = deps.armDeadline({
      fsp: fs.promises,
      deadlineMs,
      onWedged() {
        cancel = null
        if (inFlight !== flight) return
        stuck = true
        // The batch in flight, then the queue, now and in order; then a line saying why.
        const again = inFlightText || ''
        inFlightText = null
        const rest = queue.length > 0 || dropped > 0 ? take() : ''
        urgentQueued = false
        const why = JSON.stringify({ ts: new Date().toISOString(), level: 'warn', msg: 'log: the file pool did not answer; writing synchronously', waitedMs: deadlineMs }) + '\n'
        appendNowSync(again + rest + why)
        pump()
      },
    })
  }

  function append(line: string, urgent?: boolean): void {
    const size = Buffer.byteLength(line)
    if (queuedBytes + size > max) { dropped++; return }
    queue.push(line)
    queuedBytes += size
    if (urgent && urgentSync) {
      if (!free()) { urgentQueued = true; return }
      writeQueuedSync()
      return
    }
    if (!free() || scheduled) return
    // A microtask: the lines of this turn go out in one write.
    scheduled = true
    Promise.resolve().then(() => { scheduled = false; pump() })
  }

  function flushSync(): void {
    const before = inFlightText
    inFlightText = null
    urgentQueued = false
    const text = (before || '') + (queue.length > 0 || dropped > 0 ? take() : '')
    // The exit: the held file goes too (a runtime inside a server ends without the process).
    if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
    letGo()
    if (!text) return
    appendNowSync(text)
  }

  function drained(): Promise<void> {
    if (free() && !scheduled && queue.length === 0) return Promise.resolve()
    return new Promise<void>((resolve) => { idle.push(resolve) })
  }

  return { append, flushSync, drained }
}

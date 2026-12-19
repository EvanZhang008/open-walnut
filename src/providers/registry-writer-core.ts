/**
 * The session registry's writer (sessions.json, the write-ahead inventory of live CLIs), one for
 * both twins.
 *
 * Why: every registry write was a synchronous writeFile + fsync + rename (+ a dir fsync for a
 * managed service) on the daemon's one thread, once per start, per session end and per stop. In a
 * server that runs the daemon runtime in its own process (in_process_daemon) that thread is the
 * web server's: ten sessions ending together held every route for 94 to 199 ms, nearly all of it
 * in fsync and rename (2026-11-21 stall investigation). Now:
 *
 *   - `request()`: a change to remember. Writes are coalesced: one write in flight at a time, and
 *     every change asked for meanwhile is written once after it, from the latest inventory. The
 *     write runs on fs.promises, so the thread only queues it.
 *   - `durable(strict)`: resolves once a write that took the inventory AFTER this call is on disk.
 *     The write-ahead rule (a spawned CLI is in the registry before its start answers ok, so a
 *     crash never loses it) awaits this. `strict` (a managed service, and the handover) rejects
 *     when the write could not be made durable, as the synchronous write threw.
 *   - `writeSync()`: one synchronous write now, for a process that exits before an await could
 *     finish (a server's shutdown bail, the exit cleanup). Its own temp is written and fsynced
 *     first; only then is an async write already begun given up (a generation check before its
 *     rename, and its temp file unlinked so a rename already in the kernel's hands finds nothing
 *     to move), and the temp renamed. A sync write that fails gives nothing up and answers no one.
 *   - A wedged file pool (2026-08-15: open() on a FIFO with no writer held pool threads for hours;
 *     a dead mount does the same) never hangs a write: an async write still in flight after
 *     asyncDeadlineMs (2 s) whose pool does not answer a probe either (file-pool-deadline.ts) is
 *     made synchronously, as every write was before this writer, and every write after it too
 *     until the stuck one ends. So a stop, an update's strict write and a start's write-ahead
 *     always finish. A pool that answers means a slow disk: the write is left to finish, never
 *     turned into a multi-second fsync on the (possibly the web server's) thread.
 *   - Temp names carry the pid: a zombie daemon's exit write never unlinks or renames its
 *     successor's temp (two processes on one dir).
 *   - `hold()`: a stop that reaps without blocking writes the registry once and keeps it: the
 *     reaped CLIs' exits must not drop them from it (the next daemon reads the sessions it may
 *     resume there). Every later request is ignored; a `writeSync()` before the hold's write
 *     finished writes the held inventory.
 *   - `requestLater()`: a change that only moves a mark the next runtime starts from (a finished
 *     turn's stderr offset, a cron cursor), never which CLIs live or how to reach them. It rides
 *     the next write anything else asks for, or is written laterMs (5 min) after the first such
 *     mark, or by the exit's write (`writeSync` with unlessClean writes it: the file is not clean
 *     while one waits). Why (2026-12-19): the registry holds every live CLI's inline command line
 *     (4.6 MB for 14 sessions on the maintainer's Mac), and each finished turn of each session
 *     moved its stderr mark and rewrote all of it with an fsync, the largest writer of the server
 *     that its disk-write ledger did not name. A crash loses at most laterMs of marks: the next
 *     runtime then quotes a little older stderr, or replays a few more bytes of cron metadata.
 *   - Each live CLI's inline command line rides a file of its own (`packArgs`, the args files):
 *     the entry's `args` is the argv the CLI runs (its content values as the files it read them
 *     from, cli-argv-files-core.ts) and `argsFile` names `<sha>.json` in the args dir (the argv
 *     files' `registry/` subdir: an older sweep never removes a directory, a temp cleaner of the
 *     registry's own dir never sees it), which holds the inline args the process manager keeps. Written once per session
 *     (content-addressed, fsynced, never rewritten) beside the first registry write that carries
 *     the args, which still carries them inline; every write after the file landed carries only
 *     the small entry, and a registry never names an args file that is not on disk. Why (2026-12-19): the
 *     inline args are about 300 KB a session (its settings with their hook scripts, its prompt),
 *     4.6 MB for 14 sessions on the maintainer's Mac, written whole with an fsync at every start,
 *     stop and mark: 1.4 to 2.3 GB a day. An older process manager reads `args` and runs it as it
 *     is (the CLI reads a path for each content flag); a newer one puts the inline args back from
 *     `argsFile` (daemon-core.ts readRegistry), or keeps `args` when that file is gone.
 *   - An inventory that is, byte for byte, the last one this process put in the file is not
 *     written again while the file still is that write's (same inode, size and mtime): the ask is
 *     answered as on disk. The registry holds every live CLI's whole command line (1.4 MB for 7
 *     sessions on the maintainer's Mac, 2026-12-10), and a change that changed nothing, or one
 *     taken back before its write began, rewrote all of it. `spawnedAt` is each session's first
 *     write here, not the time of every write, so an unchanged inventory is the same text.
 *
 * daemon-core.ts (daemon-standalone.ts) imports createRegistryWriter. The factory body
 * references NOTHING at module scope; every helper arrives through deps.
 */

/** The session fields the registry records (daemon-core.ts CoreSessionData, a subset). */
export interface RegistrySessionLike {
  state: string
  pid: number | null
  startTime?: string | null
  pipePath?: string
  jsonlPath?: string
  pgidPath?: string
  cwd?: string
  args?: string[]
  parented?: boolean
  mode?: string
  pendingCtrl?: unknown
  budgetGracefulStop?: boolean
  turnRetry?: unknown
  bootId?: string | null
  cliVersion?: string | null
  cronMetadataOrigin?: unknown
  cronMetadataCursor?: unknown
  stderrStartOffset?: number
  stderrAtLastResult?: number
}

export interface RegistryWriterDeps {
  fs: typeof import('node:fs')
  dirname: (p: string) => string
  file: string
  sessions: { entries(): IterableIterator<[string, RegistrySessionLike]> } | Map<string, RegistrySessionLike>
  now: () => number
  /** A managed service: a write that cannot be made durable is an error, not a warning. */
  strict: () => boolean
  log: (level: 'info' | 'warn' | 'error', msg: string, meta: Record<string, unknown>) => void
  /** Called with the moment each write starts (tests, the stall bench). */
  onWrite?: (kind: 'async' | 'sync' | 'hold') => void
  /** This process: its temp files are its own. Default process.pid. */
  pid?: number
  /** An async write in flight longer than this probes the pool, and is made synchronously if it is wedged. Default 2000. */
  asyncDeadlineMs?: number
  /** The deadline rule (file-pool-deadline.ts armFilePoolDeadline), shared with the log appender. */
  armDeadline: typeof import('./file-pool-deadline.js').armFilePoolDeadline
  /** How long a mark asked for with requestLater may wait for a write of its own. Default 5 min. */
  laterMs?: number
  /** Arms the requestLater wait (tests; default an unref'd setTimeout). */
  later?: (fn: () => void, ms: number) => { cancel(): void }
  /** Each file write's bytes, for the disk-write ledger of the process it runs in (observability/disk-writes.ts). */
  noteWrite?: (file: string, bytes: number) => void
  /**
   * A session's recorded (inline) args as the registry stores them: the argv its CLI runs, and
   * the args file (`name`, its `text`) that holds the inline form. Null keeps them inline (no
   * content value rode a file, or a file the CLI read is not there). Asked once per args array.
   */
  packArgs?: (args: string[]) => PackedArgs | null
  /** Where the args files live (registryArgsDir of the argv files' dir); required with packArgs. */
  argsDir?: string
}

/** A session's args as the registry stores them (RegistryWriterDeps.packArgs). */
export interface PackedArgs {
  /** The argv the CLI runs, program first: what an older process manager reads and re-runs. */
  spawned: string[]
  /** The args file's name in sessions-args/ (content-addressed) and its text ({ v: 1, args }). */
  name: string
  text: string
}

/** The args files' folder: a subdir of the CLI argv files' dir (cli-argv-files-core.ts deps.dir). */
export function registryArgsDir(argvDir: string): string {
  return argvDir + '/registry'
}

export interface RegistryWriter {
  request(): void
  /** A mark only the next runtime starts from: written with the next write, laterMs after, or at the exit. */
  requestLater(): void
  durable(strict?: boolean): Promise<void>
  writeSync(opts?: { strict?: boolean; unlessClean?: boolean }): void
  hold(): Promise<void>
  readonly held: boolean
  /** Args files already on disk (the registry a start read named them): written over by no one. */
  argsFilesOnDisk(names: Iterable<string>): void
  /** `async` and `sync`: writes made. `same`: async writes not made because the file already was that inventory. `later`: requestLater calls. */
  stats(): { async: number; sync: number; requests: number; same: number; later: number }
}

export function createRegistryWriter(deps: RegistryWriterDeps): RegistryWriter {
  const fs = deps.fs
  const fsp = deps.fs.promises
  const file = deps.file
  const pid = typeof deps.pid === 'number' && deps.pid > 0 ? deps.pid : process.pid
  const tmp = file + '.' + pid + '.tmp'
  const syncTmp = file + '.' + pid + '.sync.tmp'
  const deadlineMs = typeof deps.asyncDeadlineMs === 'number' && deps.asyncDeadlineMs > 0 ? deps.asyncDeadlineMs : 2000
  const laterMs = typeof deps.laterMs === 'number' && deps.laterMs >= 0 ? deps.laterMs : 5 * 60_000
  const armLater = deps.later || function (fn: () => void, ms: number) {
    const t = setTimeout(fn, ms) as unknown as { unref?: () => void }
    if (t && typeof t.unref === 'function') t.unref()
    return { cancel() { clearTimeout(t as unknown as ReturnType<typeof setTimeout>) } }
  }
  const noteWrite = deps.noteWrite || function () {}
  const argsDir = deps.argsDir || registryArgsDir(deps.dirname(file) + '/argv')
  /** packArgs's answer per args array (a session's args never change in place). */
  const packed = new WeakMap<string[], PackedArgs | null>()
  /** Args files known to be on disk, and the ones the inventory needs that are not yet. */
  const argsOnDisk = new Set<string>()
  const argsPending = new Map<string, string>()
  /** The args files the last inventory named (the sweep keeps them). */
  let argsNamed = new Set<string>()
  let argsWriting = false
  let lastArgsSweep = 0
  function packOf(args: string[]): PackedArgs | null {
    if (!deps.packArgs || !deps.argsDir || !Array.isArray(args)) return null
    if (packed.has(args)) return packed.get(args) as PackedArgs | null
    let p: PackedArgs | null = null
    try { p = deps.packArgs(args) } catch { p = null }
    packed.set(args, p)
    return p
  }
  /** Writes the args files the inventory needs (once each: temp, fsync, rename), off the thread; then sweeps old ones. */
  async function writeArgsFiles(): Promise<void> {
    if (argsWriting || argsPending.size === 0) return
    argsWriting = true
    let wrote = false
    try {
      for (const [name, text] of [...argsPending]) {
        const target = argsDir + '/' + name
        try {
          // Content-addressed: a file of this name holds this text already (another runtime wrote it).
          // Touched, so the sweep's age counts from this use.
          await fsp.stat(target)
          const at = new Date(deps.now())
          await fsp.utimes(target, at, at).catch(() => {})
        } catch {
          try {
            await fsp.mkdir(argsDir, { recursive: true, mode: 0o700 })
            const part = target + '.' + pid + '.tmp'
            const fh = await fsp.open(part, 'w', 0o600)
            try { await fh.writeFile(text); await fh.sync() } finally { await fh.close().catch(() => {}) }
            await fsp.rename(part, target)
            // The name is on disk before a registry names it: a power loss never leaves one pointing at nothing.
            const dirFh = await fsp.open(argsDir, 'r')
            try { await dirFh.sync() } catch { /* a filesystem that refuses a directory fsync */ } finally { await dirFh.close().catch(() => {}) }
            noteWrite(target, Buffer.byteLength(text))
          } catch (err) {
            deps.log('warn', 'registry args file not written; the session stays inline in the registry', { name, error: (err as Error)?.message || String(err) })
            argsPending.delete(name)
            continue
          }
        }
        argsPending.delete(name)
        argsOnDisk.add(name)
        wrote = true
      }
    } finally {
      argsWriting = false
    }
    // The files written are named from the next write on; it is asked so it comes soon.
    if (wrote && !held) request()
    if (deps.now() - lastArgsSweep >= ARGS_SWEEP_EVERY_MS) { lastArgsSweep = deps.now(); await sweepArgsFiles() }
  }
  const ARGS_SWEEP_EVERY_MS = 60 * 60_000
  const ARGS_KEEP_MS = 24 * 60 * 60_000
  /** Args files this process never knew and no one used for a day go (a rollback's registry names none of them). */
  async function sweepArgsFiles(): Promise<void> {
    let names: string[] = []
    try { names = await fsp.readdir(argsDir) } catch { return }
    for (const name of names) {
      if (argsNamed.has(name) || argsPending.has(name) || argsOnDisk.has(name) || !name.endsWith('.json')) continue
      try {
        const st = await fsp.stat(argsDir + '/' + name)
        if (deps.now() - st.mtimeMs < ARGS_KEEP_MS) continue
        await fsp.unlink(argsDir + '/' + name)
        argsOnDisk.delete(name)
      } catch { /* gone, or not ours to remove */ }
    }
  }
  type Waiter = { strict: boolean; resolve: () => void; reject: (err: unknown) => void }
  /** One async write: its batch is answered once, by it, by a sync write that covers it, or at its deadline. */
  type Flight = { batch: Waiter[]; strict: boolean; answered: boolean; cancel: (() => void) | null; answer: (err: unknown) => void }
  let waiters: Waiter[] = []
  /** The async write running now (at most one per process: they share the temp file). */
  let inFlight: Flight | null = null
  /** A write past its deadline that has not ended: the pool is wedged, writes are made here until it ends. */
  let stuck: Flight | null = null
  /** Called once no async write runs (it ended, or it went past its deadline). */
  let idle: Array<() => void> = []
  let scheduled = false
  /** A change asked for since the last write took its inventory. */
  let dirty = false
  /** The last write finished and nothing was asked for since (writeSync's unlessClean). */
  let clean = false
  /** Bumped by every synchronous write once its temp is on disk: an async write begun before it never renames. */
  let gen = 0
  /** The generation of the last synchronous write that landed. */
  let landedGen = 0
  let held = false
  let heldBody: string | null = null
  let holdDone = false
  let holding: Promise<void> | null = null
  const counts = { async: 0, sync: 0, requests: 0, same: 0, later: 0 }
  /** A mark asked for with requestLater that no write has taken yet, and its wait. */
  let laterDue = false
  let laterWait: { cancel(): void } | null = null
  /** A write takes the inventory now: the marks waiting are in it. */
  function tookLater(): void {
    laterDue = false
    if (laterWait) { laterWait.cancel(); laterWait = null }
  }
  /** When each live session was first written here: its `spawnedAt` in every later write. */
  const firstWritten = new Map<string, string>()
  /** The last inventory this process put in the file, the file as that write left it (null: unknown), and whether its directory was synced. */
  let landed: { text: string; stamp: string | null; strict: boolean } | null = null
  const stampOf = (st: { ino: number | bigint; size: number | bigint; mtimeMs: number }): string => st.ino + ':' + st.size + ':' + st.mtimeMs

  function body(): string {
    // Every write takes its inventory here: the marks requestLater left are in it.
    tookLater()
    const out: Record<string, unknown> = {}
    const named = new Set<string>()
    const now = new Date(deps.now()).toISOString()
    const live = new Set<string>()
    for (const [sid, s] of deps.sessions.entries()) {
      if (s.state !== 'running' || !s.pid) continue
      live.add(sid)
      let spawnedAt = firstWritten.get(sid)
      if (!spawnedAt) { spawnedAt = now; firstWritten.set(sid, spawnedAt) }
      out[sid] = {
        pid: s.pid,
        startTime: s.startTime,
        pipePath: s.pipePath,
        jsonlPath: s.jsonlPath,
        pgidPath: s.pgidPath,
        cwd: s.cwd,
        // The argv the CLI runs, with its inline form in its args file once that is on disk; inline until then.
        ...argsFields(s.args, named),
        spawnedAt,
        parented: s.parented,
        mode: s.mode,
        pendingCtrl: s.pendingCtrl || undefined,
        ...(s.budgetGracefulStop ? { budgetGracefulStop: true } : {}),
        // Carry the retry streak across daemon restarts (budget continuity).
        turnRetry: s.turnRetry || undefined,
        // Supervision identity: a pid+startTime pair only proves identity within one boot,
        // and a resume needs the CLI version it recorded.
        bootId: s.bootId || undefined,
        cliVersion: s.cliVersion || undefined,
        cronMetadataOrigin: s.cronMetadataOrigin,
        // Where the cron tracker stood, as the tailer last kept it (not at every line: an entry that
        // is otherwise the same stays the same text). Absent in an entry an older daemon wrote.
        cronMetadataCursor: s.cronMetadataCursor,
        // Where this process's stderr begins, and where it stood at its last finished turn: the
        // next daemon quotes only what came after as a death's cause (daemon-core.ts reapSession).
        ...(typeof s.stderrStartOffset === 'number' ? { stderrStartOffset: s.stderrStartOffset } : {}),
        ...(typeof s.stderrAtLastResult === 'number' ? { stderrAtLastResult: s.stderrAtLastResult } : {}),
      }
    }
    for (const sid of [...firstWritten.keys()]) if (!live.has(sid)) firstWritten.delete(sid)
    argsNamed = named
    if (argsPending.size > 0) void writeArgsFiles()
    return JSON.stringify({ version: 1, sessions: out })
  }

  /** A session's `args` (and `argsFile`) as this write stores them. */
  function argsFields(args: string[] | undefined, named: Set<string>): { args: string[] | undefined; argsFile?: string } {
    const p = args ? packOf(args) : null
    if (!p) return { args }
    if (argsOnDisk.has(p.name)) { named.add(p.name); return { args: p.spawned, argsFile: p.name } }
    argsPending.set(p.name, p.text)
    return { args }
  }

  function current(): string { return held && heldBody !== null ? heldBody : body() }

  /** writeFile(tmp) -> fsync -> rename(tmp) (-> dir fsync when strict), on fs.promises. False: a sync write went first. */
  async function writeAsync(text: string, strict: boolean, myGen: number): Promise<boolean> {
    // The file already is this inventory, by this process's own last write: nothing to write.
    if (landed && landed.text === text && landed.stamp !== null && (landed.strict || !strict)) {
      const was = landed
      let now: string | null = null
      try { now = stampOf(await fsp.stat(file)) } catch { /* gone or unreadable: written */ }
      // Counted as `same`, not as a write: `async` stays the writes that reached the disk.
      if (now === was.stamp && landed === was && myGen === gen) { counts.same++; counts.async--; return true }
    }
    let stamp: string | null = null
    const fh = await fsp.open(tmp, 'w', 0o600)
    try {
      await fh.writeFile(text)
      noteWrite(file, Buffer.byteLength(text))
      try { await fh.sync() } catch (err) { if (strict) throw err }
      // The temp's own inode, size and mtime: the rename keeps all three, so they name this write's file.
      try { stamp = stampOf(await fh.stat()) } catch { /* no stamp: the next write is made */ }
    } finally {
      await fh.close().catch(() => {})
    }
    // A synchronous write went first: it holds a newer inventory, so this one is dropped.
    if (myGen !== gen) { await fsp.unlink(tmp).catch(() => {}); return false }
    try { await fsp.rename(tmp, file) } catch (err) {
      // writeSync unlinked the temp file under a rename already asked for: it wrote newer.
      if ((err as { code?: string }).code === 'ENOENT' && myGen !== gen) return false
      throw err
    }
    // No synchronous write landed since (gen): the file is this text.
    const mine: NonNullable<typeof landed> | null = myGen === gen ? { text, stamp, strict: false } : null
    if (mine) landed = mine
    if (strict) {
      const dir = await fsp.open(deps.dirname(file), 'r')
      try { await dir.sync() } finally { await dir.close().catch(() => {}) }
      if (mine && landed === mine) mine.strict = true
    }
    return true
  }

  /**
   * One synchronous write: the temp written and fsynced first, and only then the async write in
   * flight given up (gen) and the rename made. null when it landed, else the error; a failure
   * before the rename leaves the async write alone (it still lands, or fails and says so).
   */
  function writeNow(text: string, strict: boolean): Error | null {
    counts.sync++
    if (deps.onWrite) deps.onWrite('sync')
    const asError = (err: unknown) => err instanceof Error ? err : new Error(String(err))
    let stamp: string | null = null
    try {
      fs.writeFileSync(syncTmp, text, { mode: 0o600 })
      noteWrite(file, Buffer.byteLength(text))
      try {
        const fd = fs.openSync(syncTmp, 'r+')
        try {
          fs.fsyncSync(fd)
          try { stamp = stampOf(fs.fstatSync(fd)) } catch { /* no stamp: the next write is made */ }
        } finally { fs.closeSync(fd) }
      } catch (error) { if (strict) throw error }
    } catch (err) {
      try { fs.unlinkSync(syncTmp) } catch { /* none */ }
      return asError(err)
    }
    const myGen = ++gen
    // An async rename already asked for: without its temp file it moves nothing over this write.
    try { fs.unlinkSync(tmp) } catch { /* none */ }
    // Whatever happens next, the file is no longer the last write remembered.
    landed = null
    try {
      fs.renameSync(syncTmp, file)
      landed = { text, stamp, strict: false }
      if (strict) {
        const directory = fs.openSync(deps.dirname(file), 'r')
        try { fs.fsyncSync(directory) } finally { fs.closeSync(directory) }
        landed.strict = true
      }
    } catch (err) {
      try { fs.unlinkSync(syncTmp) } catch { /* renamed or none */ }
      return asError(err)
    }
    landedGen = myGen
    return null
  }

  function settle(batch: Waiter[], strict: boolean, err: unknown): void {
    if (err === undefined) { for (const w of batch) w.resolve(); return }
    deps.log('warn', 'registry persist failed', { error: (err as Error)?.message || String(err) })
    for (const w of batch) {
      if (w.strict || strict) w.reject(err)
      else w.resolve()
    }
  }

  function wentIdle(): void {
    const waiting = idle
    idle = []
    for (const go of waiting) go()
  }

  /** Starts one async write of `text` for `batch`; resolves when it is on disk, rejects when it could not be. */
  function startFlight(text: string, strict: boolean, batch: Waiter[]): Promise<void> {
    counts.async++
    const myGen = gen
    let done!: { resolve: () => void; reject: (err: unknown) => void }
    const result = new Promise<void>((resolve, reject) => { done = { resolve, reject } })
    const flight: Flight = {
      batch, strict, answered: false, cancel: null,
      answer(err: unknown) {
        if (flight.answered) return
        flight.answered = true
        // The deadline stays armed until the write ends: a flight a writeSync answered while the
        // pool is wedged still turns into `stuck` there, so later requests are not left behind it.
        settle(batch, strict, err)
        if (err === undefined && !dirty && !laterDue && waiters.length === 0 && !inFlight) clean = true
        if (err === undefined) done.resolve()
        else done.reject(err)
      },
    }
    inFlight = flight
    const ended = (err: unknown) => {
      if (flight.cancel) { flight.cancel(); flight.cancel = null }
      if (inFlight === flight) inFlight = null
      if (stuck === flight) stuck = null
      // inFlight is cleared before the waiters hear: what they do next sees no write in flight.
      flight.answer(err)
      wentIdle()
      kick()
    }
    writeAsync(text, strict, myGen).then(
      (wrote) => ended(wrote || landedGen > myGen ? undefined : new Error('registry write given up for a synchronous write that failed')),
      (err) => ended(err === undefined ? new Error('registry write failed') : err),
    )
    let slowLogged = false
    flight.cancel = deps.armDeadline({
      fsp,
      deadlineMs,
      onSlow(waitedMs) {
        // The pool answers: the disk is slow. The write is left to finish (no fsync on this thread).
        if (slowLogged) return
        slowLogged = true
        deps.log('warn', 'registry write slow: the file pool answers, so the write is left to finish', { waitedMs })
      },
      onWedged() {
        flight.cancel = null
        if (inFlight !== flight) return
        // The file pool does not answer (a wedged thread): this write, and every one until it
        // ends, is made here, as before the async writer.
        inFlight = null
        stuck = flight
        deps.log('warn', 'registry write: the file pool did not answer; writing synchronously', { waitedMs: deadlineMs })
        if (!flight.answered) {
          const err = writeNow(current(), strict)
          if (err) dirty = true
          else if (held) holdDone = true
          flight.answer(err === null ? undefined : err)
        }
        wentIdle()
        kick()
      },
    })
    return result
  }

  function kick(): void {
    if (scheduled || inFlight || held) return
    if (!dirty && waiters.length === 0) return
    scheduled = true
    // A microtask, not a timer: every change made in this turn shares the write, and fake timers
    // in tests never hold it.
    Promise.resolve().then(run)
  }

  function run(): void {
    scheduled = false
    if (inFlight || held) return
    if (!dirty && waiters.length === 0) return
    const batch = waiters
    waiters = []
    dirty = false
    clean = false
    const strict = deps.strict() || batch.some((w) => w.strict)
    if (stuck) {
      // The pool is still wedged: written here (a failure answers the batch, never retried in a loop).
      const err = writeNow(body(), strict)
      settle(batch, strict, err === null ? undefined : err)
      if (err === null && !dirty && !laterDue && waiters.length === 0) clean = true
      return
    }
    if (deps.onWrite) deps.onWrite('async')
    startFlight(body(), strict, batch).catch(() => { /* answered through the batch */ })
  }

  function request(): void {
    counts.requests++
    if (held) return
    dirty = true
    clean = false
    kick()
  }

  function requestLater(): void {
    counts.later++
    if (held) return
    laterDue = true
    clean = false
    if (laterWait) return
    laterWait = armLater(() => {
      laterWait = null
      if (!laterDue || held) return
      dirty = true
      kick()
    }, laterMs)
  }

  function durable(strict?: boolean): Promise<void> {
    if (held) return holding || Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      waiters.push({ strict: strict === true, resolve, reject })
      clean = false
      kick()
    })
  }

  function writeSync(opts?: { strict?: boolean; unlessClean?: boolean }): void {
    if (held && holdDone) return
    if (opts && opts.unlessClean && clean && !inFlight && !scheduled) return
    const strict = opts && typeof opts.strict === 'boolean' ? opts.strict : deps.strict()
    const err = writeNow(current(), strict)
    if (err) {
      deps.log('warn', 'registry persist failed', { error: err.message })
      // Not clean, and no one told it is on disk: a later write takes it again.
      dirty = true
      clean = false
      if (!stuck) kick()
      if (strict) throw err
      return
    }
    if (held) { holdDone = true; return }
    // What the waiters asked for is in this write, and so is what the write in flight took.
    const batch = waiters
    waiters = []
    dirty = false
    if (inFlight) inFlight.answer(undefined)
    clean = !inFlight && !laterDue
    for (const w of batch) w.resolve()
  }

  function hold(): Promise<void> {
    if (holding) return holding
    held = true
    heldBody = body()
    const batch = waiters
    waiters = []
    const strict = deps.strict()
    if (deps.onWrite) deps.onWrite('hold')
    holding = new Promise<void>((resolve, reject) => {
      const fail = (err: unknown) => { if (strict) reject(err); else resolve() }
      const go = () => {
        // A writeSync of the held inventory went first: it is on disk.
        if (holdDone) { settle(batch, strict, undefined); resolve(); return }
        if (stuck) {
          const err = writeNow(heldBody as string, strict)
          if (err === null) holdDone = true
          settle(batch, strict, err === null ? undefined : err)
          if (err === null) resolve(); else fail(err)
          return
        }
        startFlight(heldBody as string, strict, batch).then(() => { holdDone = true; resolve() }, fail)
      }
      if (inFlight) idle.push(go)
      else go()
    })
    return holding
  }

  return {
    request,
    requestLater,
    durable,
    writeSync,
    hold,
    get held() { return held },
    argsFilesOnDisk(names: Iterable<string>) { for (const n of names) argsOnDisk.add(n) },
    stats: () => ({ async: counts.async, sync: counts.sync, requests: counts.requests, same: counts.same, later: counts.later }),
  }
}

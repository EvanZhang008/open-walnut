/**
 * Host resume: how a daemon wakes a stopped session of its own host without a
 * Walnut server (docs/plan/walnut-trigger.md, "Delivered on the host").
 *
 * The idle reaper stops a quiet CLI after two hours, so a trigger that fires
 * overnight almost always finds its session stopped. The server resumes it
 * (`start --resume`) when it claims the fire; while it is away the fire used to
 * wait for it (2026-10-09: one fire waited six hours on a host). The daemon
 * spawned that CLI and can spawn it again, with the same command:
 *   - a **resume record** per session, `<dir>/<sid>.json` (mode 0600, beside the
 *     trigger state, so a reboot keeps it): the last spawn's argv, cwd and
 *     permission mode, written at every spawn and again when the session ends or
 *     its mode changes. The in-memory record has the same and wins while the
 *     daemon that spawned it runs; this file covers a daemon restart or a reboot.
 *     Kept until nothing has touched it for half a year, however many there are: a count drops
 *     sessions of a busy host that are still used (300 lasted five days on one), and a session
 *     without its record can be refused its stop and its messages. The argv is most of it (about
 *     260 KB, the settings and the prompt), so a record untouched for 30 days gives up its argv and
 *     goes on naming the session's Walnut, task and folder. A running session's is kept whole
 *     whatever its age, since it is the one record of who started it last once the daemon restarts.
 *   - **resumeArgs**: that argv turned into a resume of the same conversation,
 *     the way the server builds one: `--resume <sid>`, no `--session-id` and no
 *     `--fork-session` (the CLI refuses `--session-id` with `--resume` unless it
 *     forks), the permission mode the session has now, and the bypass
 *     capability without the bare flag that would select bypass on its own.
 *
 * Imported by daemon-standalone.ts (createHostResume). The factory body references NOTHING at module scope; every side effect arrives through deps.
 */

export interface ResumeRecord {
  v: 1
  sid: string
  args: string[]
  cwd: string
  /** Walnut's mode id (bypass, plan, accept, default, auto, dontAsk). */
  mode?: string
  /** The Walnut data dir and task the spawn was for, when the server said. */
  home?: string
  task?: string
  /** The last stop carried out on it here (StopMark). */
  stop?: StopMark
  at: number
}

/**
 * A stop carried out on a session here, by its id, and what it found running: null when nothing was,
 * absent when it could not be told. Kept in the record, so the same stop asked again, also of a
 * restarted daemon, is known from new work (daemon-session-stop.ts).
 */
export interface StopMark {
  id: string
  /** This host's clock. */
  at: number
  found?: { pid: number; startTime: string | null; bootId?: string } | null
}

export interface HostResumeDeps {
  fs: typeof import('node:fs')
  path: typeof import('node:path')
  /** Directory for <sid>.json. */
  dir: string
  now: () => number
  log: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void
  /** Walnut mode id → `claude --permission-mode` value (MODE_CLI). */
  modeCli: Readonly<Record<string, string>>
  /** Does `sid` run here now? Its record is never dropped, nor read as too old. */
  live: (sid: string) => boolean
  /** Does `live` know every running session yet? A prune waits for it: before the boot adopted them, all count as running. Default yes. */
  liveKnown?: () => boolean
}

export interface HostResume {
  /** Keep (or refresh) a session's resume record. Never throws. */
  remember(sid: string, rec: { args: string[]; cwd: string; mode?: string; home?: string; task?: string }): void
  /** A session's resume record with its command, or null when there is none, it gave its command up, or it does not read back whole. */
  recall(sid: string): ResumeRecord | null
  /** The Walnut and task of a session's latest spawn, for as long as its record is kept; null when there is none. */
  originOf(sid: string): { home?: string; task?: string } | null
  /** Drop records nothing touched for half a year, and the command of those untouched for 30 days, never a running session's. How many went. */
  prune(): Promise<number>
  /**
   * Keep the stop about to be carried out; the first time a stop looked stands. In the session's record, or
   * beside where that would be when there is none (a session of another engine has no command to keep here).
   */
  noteStop(sid: string, mark: StopMark): void
  stopOf(sid: string): StopMark | null
  /** The argv that resumes `sid` in `mode`, built from the last spawn's argv. */
  resumeArgs(args: readonly string[], sid: string, mode?: string): string[]
  /** The argv with a chosen mode named in it, so a resume keeps that mode. */
  pinMode(args: readonly string[], mode: string): string[]
}

export function createHostResume(deps: HostResumeDeps): HostResume {
  const { fs, path, dir } = deps
  const SID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
  const MAX_RECORD_BYTES = 512 * 1024
  /** Half a year untouched (its last start, end or mode change). Age is the only reason a record goes. */
  const KEEP_MS = 183 * 24 * 60 * 60 * 1000
  /** How long a record keeps the command itself. */
  const COMMAND_KEEP_MS = 30 * 24 * 60 * 60 * 1000
  /** A record this small has no command worth taking out, so a prune does not open it. */
  const SMALL_RECORD_BYTES = 4 * 1024
  /** A prune looks at every record, so it runs on the first write and then once a day. */
  const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000
  let prunedAt: number | null = null

  function fileOf(sid: string): string {
    return path.join(dir, sid + '.json')
  }

  function stringArray(v: unknown): v is string[] {
    return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')
  }

  /** Replace `file` in one step, with `mtimeMs` as its time when given. Throws, leaving the old file. */
  function put(file: string, text: string, mtimeMs?: number): void {
    const tmp = file + '.tmp'
    try {
      fs.writeFileSync(tmp, text, { mode: 0o600 })
      if (mtimeMs !== undefined) fs.utimesSync(tmp, mtimeMs / 1000, mtimeMs / 1000)
      fs.renameSync(tmp, file)
    } catch (err) {
      try { fs.unlinkSync(tmp) } catch { /* nothing to clean */ }
      throw err
    }
  }

  function remember(sid: string, rec: { args: string[]; cwd: string; mode?: string; home?: string; task?: string }): void {
    if (!SID_RE.test(sid) || !stringArray(rec.args) || typeof rec.cwd !== 'string' || !rec.cwd) return
    // A write that names no Walnut (a session this daemon adopted after a
    // restart ends, or changes mode) keeps the one the record already names:
    // that is the proof resumeForTrigger reads for a backfilled journal line.
    const named = typeof rec.home === 'string' && rec.home !== ''
    const prev = named ? null : originOf(sid)
    const stop = stopOf(sid)
    const home = named ? rec.home : prev?.home
    const task = typeof rec.task === 'string' && rec.task ? rec.task : prev?.task
    const body: ResumeRecord = {
      v: 1,
      sid,
      args: rec.args.slice(),
      cwd: rec.cwd,
      ...(typeof rec.mode === 'string' && rec.mode ? { mode: rec.mode } : {}),
      ...(home ? { home } : {}),
      ...(task ? { task } : {}),
      ...(stop ? { stop } : {}),
      at: deps.now(),
    }
    let text = JSON.stringify(body)
    if (text.length > MAX_RECORD_BYTES) {
      deps.log('warn', 'host resume: spawn command too large to keep', { sid, bytes: text.length })
      // Who started it is still kept: the record of an earlier start may name another Walnut.
      text = JSON.stringify({ ...body, args: [] })
    }
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      put(fileOf(sid), text)
    } catch (err) {
      deps.log('warn', 'host resume: could not keep the spawn command', { sid, error: (err as Error).message })
      return
    }
    if (deps.liveKnown && !deps.liveKnown()) return
    if (prunedAt === null || deps.now() - prunedAt >= PRUNE_EVERY_MS) { prunedAt = deps.now(); void prune() }
  }

  /** The record as it stands on disk, its command perhaps given up (`args` empty), or null. */
  function read(sid: string): ResumeRecord | null {
    if (!SID_RE.test(sid)) return null
    try {
      const rec = JSON.parse(fs.readFileSync(fileOf(sid), 'utf8')) as Partial<ResumeRecord>
      if (rec?.v !== 1 || rec.sid !== sid || typeof rec.cwd !== 'string' || !rec.cwd || typeof rec.at !== 'number') return null
      if (!Array.isArray(rec.args) || !rec.args.every((x) => typeof x === 'string')) return null
      return rec as ResumeRecord
    } catch {
      return null
    }
  }

  function within(rec: ResumeRecord, ms: number): boolean {
    return deps.now() - rec.at <= ms || deps.live(rec.sid)
  }

  function recall(sid: string): ResumeRecord | null {
    const rec = read(sid)
    return rec && rec.args.length > 0 && within(rec, COMMAND_KEEP_MS) ? rec : null
  }

  function originOf(sid: string): { home?: string; task?: string } | null {
    const rec = read(sid)
    if (!rec || !within(rec, KEEP_MS)) return null
    return { ...(rec.home ? { home: rec.home } : {}), ...(rec.task ? { task: rec.task } : {}) }
  }

  /** The mark of a session that has no record. A prune takes it by age, as every file here. */
  function markFileOf(sid: string): string {
    return path.join(dir, sid + '.stop.json')
  }

  function readMark(sid: string): Partial<StopMark> | undefined {
    if (!SID_RE.test(sid)) return undefined
    try { return JSON.parse(fs.readFileSync(markFileOf(sid), 'utf8')) as Partial<StopMark> } catch { return undefined }
  }

  function stopOf(sid: string): StopMark | null {
    const stop = read(sid)?.stop ?? readMark(sid)
    if (!stop || typeof stop.id !== 'string' || typeof stop.at !== 'number') return null
    const f = stop.found
    const known = f === null || (!!f && typeof f.pid === 'number' && (f.startTime === null || typeof f.startTime === 'string'))
    return { id: stop.id, at: stop.at, ...(known ? { found: f } : {}) }
  }

  function noteStop(sid: string, mark: StopMark): void {
    if (!SID_RE.test(sid) || stopOf(sid)?.id === mark.id) return
    const rec = read(sid)
    try {
      if (!rec) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      put(rec ? fileOf(sid) : markFileOf(sid), JSON.stringify(rec ? { ...rec, stop: mark } : mark))
    } catch (err) {
      deps.log('warn', 'host resume: could not keep the stop of a session', { sid, stopRequestId: mark.id, error: (err as Error).message })
    }
  }

  /** The record without its command, its time kept: the age goes on from the last real touch. */
  function dropCommand(file: string, sid: string, mtimeMs: number): void {
    const rec = read(sid)
    if (!rec || rec.args.length === 0) return
    put(file, JSON.stringify({ ...rec, args: [] }), mtimeMs)
  }

  // One record at a time, off the loop between them: a busy host keeps thousands.
  async function prune(): Promise<number> {
    let names: string[]
    try { names = await fs.promises.readdir(dir) } catch { return 0 }
    let removed = 0
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const sid = name.slice(0, -'.json'.length)
      const file = path.join(dir, name)
      let seen: { mtimeMs: number; size: number }
      try { seen = await fs.promises.stat(file) } catch { continue }
      const age = deps.now() - seen.mtimeMs
      if (age <= COMMAND_KEEP_MS || deps.live(sid)) continue
      if (age <= KEEP_MS && seen.size <= SMALL_RECORD_BYTES) continue
      try {
        // Written again since the look (a start, an end): it is young now.
        if (fs.statSync(file).mtimeMs !== seen.mtimeMs) continue
        if (age > KEEP_MS) { fs.unlinkSync(file); removed++ } else dropCommand(file, sid, seen.mtimeMs)
      } catch { /* gone already, or not writable now: the next prune looks again */ }
    }
    return removed
  }

  /** Remove `flag` and, when it takes one, its value; every occurrence. */
  function drop(args: string[], flag: string, takesValue: boolean): void {
    for (let i = args.indexOf(flag); i >= 0; i = args.indexOf(flag)) args.splice(i, takesValue ? 2 : 1)
  }

  function setValue(args: string[], flag: string, value: string): void {
    const i = args.indexOf(flag)
    if (i >= 0 && i + 1 < args.length) args[i + 1] = value
    else {
      if (i >= 0) args.splice(i, 1)
      args.push(flag, value)
    }
  }

  function resumeArgs(source: readonly string[], sid: string, mode?: string): string[] {
    const args = source.slice()
    drop(args, '--session-id', true)
    drop(args, '--fork-session', false)
    // Bypass CAPABILITY only. The bare --dangerously-skip-permissions also
    // SELECTS bypass and outranks --permission-mode, so keeping it would resume
    // a plan/accept/default session in full-trust bypass.
    drop(args, '--dangerously-skip-permissions', false)
    if (!args.includes('--allow-dangerously-skip-permissions')) args.splice(1, 0, '--allow-dangerously-skip-permissions')
    const cli = typeof mode === 'string' ? deps.modeCli[mode] : undefined
    // An unnamed start keeps no mode flag: adding one from a preview would
    // override current engine/project policy on an offline resume.
    if (cli && (source.includes('--permission-mode') || source.includes('--fork-session'))) setValue(args, '--permission-mode', cli)
    setValue(args, '--resume', sid)
    return args
  }

  /** A mode someone chose (a live mode change) rides the args from then on, so a
   *  resume of an unnamed start never falls back to the engine's settings. */
  function pinMode(source: readonly string[], mode: string): string[] {
    const args = source.slice()
    const cli = deps.modeCli[mode]
    if (cli && args.length > 0) setValue(args, '--permission-mode', cli)
    return args
  }

  return { remember, recall, originOf, prune, noteStop, stopOf, resumeArgs, pinMode }
}

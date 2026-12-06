/**
 * Idle stops a session's owner refused, kept across server restarts, so the idle reap keeps the
 * interval it states (session-health-monitor.ts reapIdleSession).
 *
 * A refusal is the daemon's answer, not a blip: 2026-10-28 one CLI whose start time the daemon
 * never recorded was asked every 30 s for over a day, so a refused process is asked again only
 * after IDLE_REAP_RETRY_BACKOFF_MS. That memory lived in the monitor alone, and the production
 * server restarts with each deploy (about every 20 minutes): 2026-12-06, a log line said "asking
 * again later, retryInMinutes 30" and the next server asked 5 to 25 minutes later, all day.
 *
 * Two kinds of refusal:
 *  - passing (a turn, cron, recent output, a read that failed under load, an older daemon's
 *    words without the code): asked again after 30 minutes, and said each time;
 *  - lasting (what the daemon read disproves the process is the session's CLI, idleStopRefusalLasts):
 *    the same answer while that process lives, so it is asked again after
 *    IDLE_REAP_LASTING_BACKOFF_MS (a daemon update that can prove it gets its turn then), and said
 *    once per process, not on every ask.
 * A new process of the session (another pid) is asked at once.
 *
 * Kept in `cache/idle-stop-declined.json` (never synced, per machine), written after each change
 * a reap makes and read once at the first tick. A file that cannot be read starts empty: the
 * worst case is one early ask, as before.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'

/** After a passing refusal, the same process is not asked again for this long. */
export const IDLE_REAP_RETRY_BACKOFF_MS = 30 * 60_000
/** After a lasting refusal (identity unprovable), the same process is not asked again for this long. */
export const IDLE_REAP_LASTING_BACKOFF_MS = 6 * 60 * 60_000
/** A lasting refusal is remembered this long (so it is said once per process), a passing one until its backoff ends. */
const LASTING_KEEP_MS = 7 * 24 * 60 * 60_000
/** The most refusals kept: one per session the reap asked about. */
const MAX_ENTRIES = 1000

interface Entry {
  /** The process asked about. */
  pid: number
  /** When it last refused (ms). */
  at: number
  /** The refusal stands while that process lives. */
  lasting: boolean
  /** A lasting refusal of this pid was said already (kept when a later passing one replaces it). */
  said?: boolean
}

interface DeclinedFile { v: 1; sessions: Record<string, Entry> }

export interface NotedRefusal {
  /** Whether to say it: every passing refusal, a lasting one only the first time for its process. */
  say: boolean
  /** When the same process is asked again. */
  retryInMs: number
}

export class IdleStopDeclined {
  private entries = new Map<string, Entry>()
  private loading: Promise<void> | null = null
  private file: string | null = null
  private saving: Promise<void> = Promise.resolve()
  private readonly fileOverride: string | null | undefined

  /** `file`: where to keep them; omitted, IDLE_STOP_DECLINED_FILE (none in a test's constants: memory only). */
  constructor(file?: string | null) { this.fileOverride = file }

  /** Read what earlier servers kept, once (every later call is the same promise). Never throws. */
  load(now: number = Date.now()): Promise<void> {
    this.loading ??= (async () => {
      let file = this.fileOverride
      if (file === undefined) {
        try { file = (await import('../../constants.js')).IDLE_STOP_DECLINED_FILE ?? null } catch { file = null }
      }
      this.file = file ?? null
      if (!this.file) return
      let data: DeclinedFile | null = null
      try { data = JSON.parse(await fsp.readFile(this.file, 'utf8')) as DeclinedFile } catch { /* none yet, or unreadable */ }
      for (const [sid, e] of Object.entries(data?.sessions ?? {})) {
        // What this process saw already wins over the file.
        if (this.entries.has(sid) || !validEntry(e) || e.at > now) continue
        this.entries.set(sid, { pid: e.pid, at: e.at, lasting: e.lasting, ...(e.said === true ? { said: true } : {}) })
      }
      // What no longer holds leaves the file too.
      if (this.prune(now) > 0) await this.save()
    })()
    return this.loading
  }

  /** Whether the owner's refusal of `pid`'s idle stop still stands at `now`. */
  holds(sid: string, pid: number | undefined, now: number): boolean {
    const e = this.entries.get(sid)
    if (!e || typeof pid !== 'number' || e.pid !== pid) return false
    return now - e.at < backoffOf(e)
  }

  /**
   * The owner refused `pid`'s idle stop at `now`; kept on disk before this resolves. A passing
   * refusal of a pid still under a lasting hold (another path asked) keeps the hold, and what was
   * said of a pid stays said.
   */
  async note(sid: string, pid: number, lasting: boolean, now: number = Date.now()): Promise<NotedRefusal> {
    const before = this.entries.get(sid)
    const samePid = before !== undefined && before.pid === pid
    const said = samePid && before.said === true
    if (!lasting && samePid && before.lasting && now - before.at < IDLE_REAP_LASTING_BACKOFF_MS) {
      return { say: true, retryInMs: IDLE_REAP_LASTING_BACKOFF_MS - (now - before.at) }
    }
    this.entries.set(sid, { pid, at: now, lasting, ...(said || lasting ? { said: true } : {}) })
    this.prune(now)
    await this.save()
    return { say: !(lasting && said), retryInMs: lasting ? IDLE_REAP_LASTING_BACKOFF_MS : IDLE_REAP_RETRY_BACKOFF_MS }
  }

  /** The session was stopped: nothing of it is held any more. */
  async clear(sid: string): Promise<void> {
    if (!this.entries.delete(sid)) return
    await this.save()
  }

  /** prune, and write the file when it dropped something (a tick's end). */
  async tidy(now: number): Promise<void> {
    if (this.prune(now) > 0) await this.save()
  }

  /** Drop what no longer holds or need be remembered; at most MAX_ENTRIES, newest kept. How many went. */
  prune(now: number): number {
    const before = this.entries.size
    for (const [sid, e] of this.entries) {
      if (now - e.at >= (e.lasting || e.said ? LASTING_KEEP_MS : IDLE_REAP_RETRY_BACKOFF_MS)) this.entries.delete(sid)
    }
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = [...this.entries].sort((a, b) => a[1].at - b[1].at).slice(0, this.entries.size - MAX_ENTRIES)
      for (const [sid] of oldest) this.entries.delete(sid)
    }
    return before - this.entries.size
  }

  /** Write the file (one write at a time, temp file and rename). Never throws. */
  private save(): Promise<void> {
    const file = this.file
    if (!file) return this.saving
    this.saving = this.saving.then(async () => {
      const body = JSON.stringify({ v: 1, sessions: Object.fromEntries(this.entries) } satisfies DeclinedFile)
      const tmp = `${file}.${process.pid}.tmp`
      try {
        await fsp.mkdir(path.dirname(file), { recursive: true })
        await fsp.writeFile(tmp, body)
        await fsp.rename(tmp, file)
      } catch {
        await fsp.rm(tmp, { force: true }).catch(() => {})
      }
    })
    return this.saving
  }
}

/**
 * Whether a daemon's refusal stands for as long as that process lives: the daemon read the
 * process's start time and command line and they do not prove it is the CLI it started
 * (`code: 'IDENTITY_UNKNOWN'`). Asking again in minutes gets the same answer, so the idle reap
 * asks such a process again only hours later. Every other refusal can change soon: a turn, cron,
 * recent output, a read that failed under load, and an older daemon's words without the code
 * (it may be updated minutes later to one that proves the process).
 */
export function idleStopRefusalLasts(reply: Record<string, unknown> | null | undefined): boolean {
  return !!reply && typeof reply === 'object' && reply.code === 'IDENTITY_UNKNOWN'
}

function backoffOf(e: Entry): number {
  return e.lasting ? IDLE_REAP_LASTING_BACKOFF_MS : IDLE_REAP_RETRY_BACKOFF_MS
}

function validEntry(e: unknown): e is Entry {
  if (!e || typeof e !== 'object') return false
  const r = e as Record<string, unknown>
  return typeof r.pid === 'number' && Number.isSafeInteger(r.pid) && r.pid > 1
    && typeof r.at === 'number' && Number.isFinite(r.at) && typeof r.lasting === 'boolean'
    && (r.said === undefined || typeof r.said === 'boolean')
}

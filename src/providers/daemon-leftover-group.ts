/**
 * A session's process group left without its leader: the CLI exited (by itself, or on a stop's
 * SIGINT) while processes it started live on in its group (an MCP server, a background shell, a
 * tool's child). A stop used to refuse such a group for good ("process group still exists without
 * its original leader; stop confirmation is pending") and nothing else ever ended it on a service
 * host, so every later stop and restart of the session was refused too (2026-12-14: a restart of a
 * session whose resume failed with exit 1 was refused 0.4 s after the CLI's exit).
 *
 * A stop now ends such a group when it is proven the session's own, and answers so a restart can go
 * ahead when it is not, signalling nothing then. The proof, all first-hand:
 *  - the group's id is the CLI's recorded pid and the `.pgid` file the daemon wrote at spawn;
 *  - every member started no earlier than the CLI (two seconds of slack);
 *  - one member started no later than this daemon watched the CLI exit (`exitWatchedAt`, set only
 *    where the exit was seen as it happened: never by a death found late, nor by a stop). That member
 *    was in the group then, and a group id is not reused while it has a member, so the group never
 *    emptied since: a group of the same id made later (the id reused) has only later members.
 * Start times are epoch times with no time zone in them where the host can give one (Linux /proc,
 * macOS libproc); ps's lstart text is the last resort, printed in this process's own zone and refused
 * within an hour of a daylight saving change. Then SIGTERM, a bounded wait, the proof read again,
 * SIGKILL, a bounded wait, all before a deadline set when the stop arrived, under the server's 10 s
 * wait for the answer.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts) for the stop
 * (daemon-session-stop.ts). psGroupMembers is also the ACP worker's and the budget pause's group
 * reader, and parsePgid every reader's of a `.pgid` file.
 */
import fs from 'node:fs'
import type { execFile } from 'node:child_process'
import type { DaemonLog } from './daemon-module-deps.js'
import { readProcStartTime } from './daemon-core.js'
import { libprocStartEpochSec } from './proc-start-time.js'
import { psProgram } from '../utils/ps-program.js'

/** A `.pgid` file's text: the group id the daemon wrote at spawn, or null when it holds none. */
export function parsePgid(text: string): number | null {
  const t = text.trim()
  return /^\d+$/.test(t) && Number(t) > 1 && Number.isSafeInteger(Number(t)) ? Number(t) : null
}

/** A `.pgid` file's group id, read async; null when it is missing or holds none. */
export function readPgidFile(file: string): Promise<number | null> {
  return fs.promises.readFile(file, 'utf-8').then(parsePgid, () => null)
}

/** One member of a process group: its pid, its start (ps lstart, C locale, spaces collapsed) and command line. */
export interface GroupMember { pid: number; start: string; command: string }

/** This process's own time zone, which ps is asked to print in so its lstart reads back here. */
const ownZone = (): string | undefined => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined } catch { return undefined } }

/** The members of one process group; null when ps gives no answer. `run` and `env`: the runtime's own (daemon-child-spawn.ts). */
export function psGroupMembers(pgid: number, run: typeof execFile, env: NodeJS.ProcessEnv, timeoutMs = 5_000): Promise<GroupMember[] | null> {
  const zone = ownZone()
  const psEnv = { ...env, LANG: 'C', LC_ALL: 'C', ...(zone ? { TZ: zone } : {}) }
  return new Promise((resolve) => {
    run(psProgram(env), ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'lstart=', '-o', 'command='], { timeout: timeoutMs, maxBuffer: 16 << 20, env: psEnv }, (error, stdout) => {
      if (error) return resolve(null)
      const out: GroupMember[] = []
      for (const line of String(stdout).split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line)
        if (m && Number(m[2]) === pgid && Number(m[1]) > 1) out.push({ pid: Number(m[1]), start: m[3]!.replace(/\s+/g, ' '), command: m[4]! })
      }
      resolve(out)
    })
  })
}

/** This host's boot time in epoch seconds (Linux /proc/stat btime), or null where there is none. */
export async function hostBootTimeSec(readFile: (file: string, encoding: 'utf-8') => Promise<string> = fs.promises.readFile): Promise<number | null> {
  try {
    const btime = /^btime\s+(\d+)$/m.exec(await readFile('/proc/stat', 'utf-8'))
    return btime ? Number(btime[1]) : null
  } catch { return null }
}

/** Linux clock ticks since boot as epoch ms (USER_HZ is 100 on every Linux ABI); null when they cannot be told. */
export function ticksToMs(ticks: string | null | undefined, bootTimeSec: number | null): number | null {
  return ticks && /^\d+$/.test(ticks) && bootTimeSec !== null ? bootTimeSec * 1000 + Number(ticks) * 10 : null
}

/** Whether `ms` is within an hour of a daylight saving change here: a local wall time there may name two instants. */
export function nearZoneChange(ms: number): boolean {
  return new Date(ms - 3_600_000).getTimezoneOffset() !== new Date(ms + 3_600_000).getTimezoneOffset()
}

/** ps lstart text (this process's zone) as epoch ms; null when it is not that shape or falls near a zone change. */
export function lstartMs(text: string): number | null {
  // Only ps's lstart shape: Date.parse reads a year into anything (`thread-of-77` is 1977).
  if (!/^\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(text)) return null
  const at = Date.parse(text)
  return Number.isFinite(at) && !nearZoneChange(at) ? at : null
}

/** A member's start in epoch ms: /proc, then libproc, then ps's lstart text; null when none can say. */
export function memberStartMs(m: GroupMember, bootTimeSec: number | null): number | null {
  const proc = readProcStartTime(fs, m.pid)
  if (proc !== undefined) return ticksToMs(proc, bootTimeSec)
  const sec = libprocStartEpochSec(m.pid)
  if (sec !== undefined) return sec === null ? null : sec * 1000
  return lstartMs(m.start)
}

/** Whether members with these starts are provably the leftover of a CLI started at `startMs` and seen exit at `goneMs`. Pure. */
export function leftoverGroupVerdict(starts: Array<number | null>, startMs: number | null, goneMs: number | null): { ours: true } | { ours: false; why: string } {
  if (starts.length === 0) return { ours: false, why: 'no_members_listed' }
  if (startMs === null) return { ours: false, why: 'cli_start_unknown' }
  if (goneMs === null) return { ours: false, why: 'exit_not_watched' }
  if (starts.some((at) => at === null)) return { ours: false, why: 'member_start_unread' }
  const known = starts as number[]
  if (known.some((at) => at < startMs - 2_000)) return { ours: false, why: 'member_older_than_cli' }
  // No slack here: lstart and libproc truncate to whole seconds, which only moves a start earlier.
  if (!known.some((at) => at <= goneMs)) return { ours: false, why: 'no_member_from_before_exit' }
  return { ours: true }
}

/** When the daemon watched the CLI exit: epoch ms, 'unreaped' (not yet reaped), or null (not watched). */
export type ExitSeen = number | 'unreaped' | null

/** The exit a registry entry's reap watched as it happened (`exitWatchedAt`), never one found late or a stop's. */
export function exitSeenOf(session: { state: string; exitWatchedAt?: number }): ExitSeen {
  if (session.state !== 'dead') return 'unreaped'
  return typeof session.exitWatchedAt === 'number' ? session.exitWatchedAt : null
}

export interface LeftoverGroupDeps {
  isProcessGroupAlive: (pgid: number) => boolean
  killProcessGroup: (pid: number, signal: NodeJS.Signals) => unknown
  groupMembers: (pgid: number, timeoutMs: number) => Promise<GroupMember[] | null>
  bootTimeSec: () => Promise<number | null>
  /** Default memberStartMs (tests stub it). */
  startOf?: (m: GroupMember, bootTimeSec: number | null) => number | null
  readPgidFile: (file: string) => Promise<number | null>
  setTimeout: (fn: () => void, ms: number) => unknown
  logMsg: DaemonLog
}

/** What the stop answers with (beside stopped: true). */
export type LeftoverAnswer =
  | { noop: true; reason: 'already_exited' }
  | { reason: 'leftover_group_ended'; endedPids: number[] }
  | { noop: true; reason: 'leftover_group_not_proven' | 'leftover_group_survived'; detail: string; leftoverPids: number[] }

export interface LeftoverSession {
  sid: string
  pid: number
  /** The recorded start (Linux clock ticks), and the daemon's own spawn time where it spawned it this life. */
  startTime: string | null | undefined
  spawnTs?: number
  pgidPath: string
  exitSeen: () => ExitSeen
  /** False once the registry entry is replaced or gone: nothing more is signalled then. */
  isCurrent: () => boolean
}

/** How long a stop may take from its arrival: under the server's 10 s wait for the answer. */
export const LEFTOVER_STOP_BUDGET_MS = 8_000

export function createDaemonLeftoverGroup(deps: LeftoverGroupDeps) {
  const { isProcessGroupAlive, killProcessGroup, groupMembers, bootTimeSec, readPgidFile, setTimeout, logMsg } = deps
  const startOf = deps.startOf ?? memberStartMs
  const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

  /** End the leaderless group of `s` when it is proven the session's own, before `deadline`; never signal it otherwise. */
  async function endLeftoverGroup(s: LeftoverSession, deadline: number): Promise<LeftoverAnswer> {
    const left = () => deadline - Date.now()
    const waitGone = async (ms: number): Promise<boolean> => {
      const until = Date.now() + Math.max(0, Math.min(ms, left()))
      while (isProcessGroupAlive(s.pid)) {
        if (Date.now() >= until) return false
        await sleep(100)
      }
      return true
    }
    let lastPids: number[] = []
    const notProven = (reason: 'leftover_group_not_proven' | 'leftover_group_survived', detail: string): LeftoverAnswer => {
      logMsg('warn', 'stop: the leftover process group is not ended; the stop answers so a restart can go ahead', { sid: s.sid, pgid: s.pid, reason, detail, leftoverPids: lastPids })
      return { noop: true, reason, detail, leftoverPids: lastPids }
    }
    // A CLI just gone is reaped by its exit handler or the 1 s orphan poll, which times the exit: a
    // quarter of what is left waits for it.
    const reapBy = Date.now() + Math.max(0, left()) / 4
    while (s.exitSeen() === 'unreaped' && s.isCurrent() && Date.now() < reapBy) await sleep(100)
    const prove = async (): Promise<'gone' | 'ours' | string> => {
      if (!isProcessGroupAlive(s.pid)) return 'gone'
      // The members first, so an answer that leaves them names them.
      const members = await groupMembers(s.pid, Math.max(500, Math.min(3_000, left())))
      if (!isProcessGroupAlive(s.pid)) return 'gone'
      if (members === null) return 'members_unread'
      lastPids = members.map((m) => m.pid)
      if (await readPgidFile(s.pgidPath) !== s.pid) return 'pgid_file_mismatch'
      if (!s.isCurrent()) return 'record_changed'
      const boot = await bootTimeSec()
      const seen = s.exitSeen()
      const cliStart = typeof s.spawnTs === 'number' ? s.spawnTs : ticksToMs(s.startTime, boot)
      const verdict = leftoverGroupVerdict(members.map((m) => startOf(m, boot)), cliStart, typeof seen === 'number' ? seen : null)
      return verdict.ours ? 'ours' : verdict.why
    }
    if (left() <= 0) return notProven('leftover_group_not_proven', 'out_of_time')
    const first = await prove()
    if (first === 'gone') return { noop: true, reason: 'already_exited' }
    if (first !== 'ours') return notProven('leftover_group_not_proven', first)
    logMsg('info', 'stop: ending the CLI\'s leftover process group (its leader is gone)', { sid: s.sid, pgid: s.pid, pids: lastPids })
    const ended = lastPids
    // The window from the read above to this signal is the time of one sync step: for another group
    // to hold this id here, every member read a moment ago must have exited and the pid space wrapped
    // round to this id since, which no host does in that time.
    killProcessGroup(s.pid, 'SIGTERM')
    if (await waitGone(Math.min(3_000, left() - 2_000))) return { reason: 'leftover_group_ended', endedPids: ended }
    // Read again before the SIGKILL: only a group still proven the session's own is signalled.
    const again = left() > 1_000 ? await prove() : 'out_of_time'
    if (again === 'gone') return { reason: 'leftover_group_ended', endedPids: ended }
    if (again !== 'ours') return notProven('leftover_group_survived', `after SIGTERM: ${again}`)
    killProcessGroup(s.pid, 'SIGKILL')
    if (await waitGone(1_500)) return { reason: 'leftover_group_ended', endedPids: ended }
    return notProven('leftover_group_survived', 'after SIGKILL')
  }

  return { endLeftoverGroup }
}

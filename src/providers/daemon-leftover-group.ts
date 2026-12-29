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
 *  - or, for an exit nobody watched (the server was down or restarted since), one member is the
 *    session's own CLI itself (cli-owner-core.ts cliIn: it runs this session id, in this config dir,
 *    with the session id the server put in its environment). That is a launcher that ended while the CLI
 *    it ran lives on (2026-12-29): the CLI holds the transcript, so every start is refused until it ends.
 * A stop asks it for any such group. With no stop it is asked only while a CLI of the session is still in
 * the group (`endLeftCli`): after an exit the server watched, at a server's start, and by a start that
 * finds the group in its way (daemon-session-start.ts).
 * Start times come from the daemon's async start-time reader (Linux clock ticks, zone-free) or from
 * ps's lstart text printed in this process's own zone, refused within an hour of a daylight saving
 * change. Both are whole seconds rounded down, so the member that predates the exit must predate it
 * by a whole second. Then SIGTERM, a bounded wait, the proof read again,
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
import type { CliInGroup } from './cli-owner-core.js'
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

/**
 * One member of a process group: its pid, its start (ps lstart, C locale, spaces collapsed), the same
 * text as ps printed it (`startText`, the budget pause's recorded form) and its command line.
 */
export interface GroupMember { pid: number; start: string; startText: string; command: string }

/** This process's own time zone, which ps is asked to print in so its lstart reads back here. */
const ownZone = (): string | undefined => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined } catch { return undefined } }

/**
 * The members of one process group; null when ps gives no answer. `run` and `env`: the runtime's own
 * (daemon-child-spawn.ts). ps prints in this process's own zone, so `start` reads back here, unless
 * `envZone` keeps the env's (the budget pause's recorded text, which an older server compares as is).
 */
export function psGroupMembers(pgid: number, run: typeof execFile, env: NodeJS.ProcessEnv, timeoutMs = 5_000, opts: { envZone?: boolean } = {}): Promise<GroupMember[] | null> {
  const zone = opts.envZone ? undefined : ownZone()
  const psEnv = { ...env, LANG: 'C', LC_ALL: 'C', ...(zone ? { TZ: zone } : {}) }
  return new Promise((resolve) => {
    run(psProgram(env), ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'lstart=', '-o', 'command='], { timeout: timeoutMs, maxBuffer: 16 << 20, env: psEnv }, (error, stdout) => {
      if (error) return resolve(null)
      const out: GroupMember[] = []
      for (const line of String(stdout).split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line)
        if (m && Number(m[2]) === pgid && Number(m[1]) > 1) out.push({ pid: Number(m[1]), start: m[3]!.replace(/\s+/g, ' '), startText: m[3]!, command: m[4]! })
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

/**
 * A member's start in epoch ms from the daemon's async start-time reader (`read`): Linux clock ticks
 * against the boot time; elsewhere the lstart text ps printed in this process's zone. null: unread.
 */
export async function memberStartMs(m: GroupMember, bootTimeSec: number | null, read: (pid: number) => Promise<string | null>): Promise<number | null> {
  const t = await read(m.pid)
  if (t === null) return null
  return /^\d+$/.test(t) ? ticksToMs(t, bootTimeSec) : lstartMs(m.start)
}

/** The CLI's start in epoch ms: the daemon's own spawn time, else its recorded start (ticks or lstart text). */
export function cliStartMs(spawnTs: number | undefined, startTime: string | null | undefined, bootTimeSec: number | null): number | null {
  if (typeof spawnTs === 'number') return spawnTs
  if (!startTime) return null
  return /^\d+$/.test(startTime) ? ticksToMs(startTime, bootTimeSec) : lstartMs(startTime)
}

/**
 * Whether members with these starts are provably the leftover of a CLI started at `startMs` and seen exit
 * at `goneMs`. `ownCli`: a member is the session's own CLI, which stands in for the watched exit. Pure.
 */
export function leftoverGroupVerdict(starts: Array<number | null>, startMs: number | null, goneMs: number | null, ownCli = false): { ours: true } | { ours: false; why: string } {
  if (starts.length === 0) return { ours: false, why: 'no_members_listed' }
  // The session's own CLI in the group is proof enough without its launcher's start time, which a server
  // that no longer lists the session cannot tell; a start it knows is still held against every member.
  if (startMs === null && !ownCli) return { ours: false, why: 'cli_start_unknown' }
  if (goneMs === null && !ownCli) return { ours: false, why: 'exit_not_watched' }
  if (starts.some((at) => at === null)) return { ours: false, why: 'member_start_unread' }
  const known = starts as number[]
  if (startMs !== null && known.some((at) => at < startMs - 2_000)) return { ours: false, why: 'member_older_than_cli' }
  if (ownCli || goneMs === null) return { ours: true }
  // Every start here is whole seconds rounded down (lstart; Linux ticks over a whole-second boot
  // time), so a start may read up to a second early: a member that started just after the exit (a
  // reused id) could read as before it. It counts only a whole second before the watched exit.
  if (!known.some((at) => at + 1_000 <= goneMs)) return { ours: false, why: 'no_member_from_before_exit' }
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
  /** The members that are the person's own and get no signal (daemon-process-groups.ts keptMembers); null when unread. */
  lookAtGroup: (pgid: number) => Promise<{ kept: number[] } | null>
  groupMembers: (pgid: number, timeoutMs: number) => Promise<GroupMember[] | null>
  bootTimeSec: () => Promise<number | null>
  /** The daemon's async start-time reader (daemon-core createAsyncStartTimeReader). */
  readStartTimeAsync: (pid: number) => Promise<string | null>
  /** Whether `pid` is gone (kill 0: ESRCH); a member gone since the listing is skipped. */
  pidGone?: (pid: number) => boolean
  readPgidFile: (file: string) => Promise<number | null>
  /** The session's CLIs in the group, and which of them a Walnut server started (cli-owner-core.ts cliIn); null when unread. */
  cliIn: (sid: string, pgid: number, timeoutMs: number) => Promise<CliInGroup | null>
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
  /** The recorded start (Linux clock ticks, or lstart text elsewhere), and the daemon's own spawn time where it spawned it this life. */
  startTime: string | null | undefined
  spawnTs?: number
  pgidPath: string
  exitSeen: () => ExitSeen
  /** False once the registry entry is replaced or gone: nothing more is signalled then. */
  isCurrent: () => boolean
}

/** What a registry entry says of its leftover group. `isCurrent`: the entry is still the session's. */
export function leftoverOf(sid: string, session: { pid: number | null; startTime?: string | null; spawnTs?: number; pgidPath: string; state: string; exitWatchedAt?: number }, isCurrent: () => boolean): LeftoverSession {
  return { sid, pid: session.pid ?? 0, startTime: session.startTime, spawnTs: session.spawnTs, pgidPath: session.pgidPath, exitSeen: () => exitSeenOf(session), isCurrent }
}

/** How long a CLI's children get to end by themselves after its exit (an MCP server whose stdin closed). */
export const LEFTOVER_EXIT_GRACE_MS = 2_000

/** What the session's own CLI in the group answers instead: how the group relates to the launcher's exit and start. */
const OWN_CLI_ANSWERS: ReadonlySet<string> = new Set(['exit_not_watched', 'cli_start_unknown', 'no_member_from_before_exit'])

/** How long a stop may take from its arrival: under the server's 10 s wait for the answer. */
export const LEFTOVER_STOP_BUDGET_MS = 8_000

export function createDaemonLeftoverGroup(deps: LeftoverGroupDeps) {
  const { isProcessGroupAlive, killProcessGroup, lookAtGroup, groupMembers, bootTimeSec, readPgidFile, cliIn, readStartTimeAsync, setTimeout, logMsg } = deps
  const pidGone = deps.pidGone ?? ((pid: number) => { try { process.kill(pid, 0); return false } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' } })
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
      logMsg('warn', 'the leftover process group is not ended', { sid: s.sid, pgid: s.pid, reason, detail, leftoverPids: lastPids })
      return { noop: true, reason, detail, leftoverPids: lastPids }
    }
    // A CLI just gone is reaped by its exit handler or the 1 s orphan poll, which times the exit: a
    // quarter of what is left waits for it.
    const reapBy = Date.now() + Math.max(0, left()) / 4
    while (s.exitSeen() === 'unreaped' && s.isCurrent() && Date.now() < reapBy) await sleep(100)
    const prove = async (): Promise<'gone' | 'ours' | string> => {
      if (!isProcessGroupAlive(s.pid)) return 'gone'
      // The members first, so an answer that leaves them names them.
      const listed = await groupMembers(s.pid, Math.max(500, Math.min(3_000, left())))
      const kept = (await lookAtGroup(s.pid))?.kept ?? []
      if (!isProcessGroupAlive(s.pid)) return 'gone'
      if (listed === null) return 'members_unread'
      const members = listed.filter((m) => !kept.includes(m.pid))
      lastPids = members.map((m) => m.pid)
      // A process under the CLI's own pid leads a group of that id again: not the CLI's leftover.
      if (members.some((m) => m.pid === s.pid)) return 'leader_pid_reused'
      if (await readPgidFile(s.pgidPath) !== s.pid) return 'pgid_file_mismatch'
      const boot = await bootTimeSec()
      const starts: Array<number | null> = []
      for (const m of members) {
        const at = await memberStartMs(m, boot, readStartTimeAsync)
        // Gone since the listing (it died on the SIGTERM): it is no member to judge. A live one unread fails.
        if (at === null && pidGone(m.pid)) continue
        starts.push(at)
      }
      if (!s.isCurrent()) return 'record_changed'
      if (!isProcessGroupAlive(s.pid)) return 'gone'
      const seen = s.exitSeen()
      const judge = (ownCli: boolean) => leftoverGroupVerdict(starts, cliStartMs(s.spawnTs, s.startTime, boot), typeof seen === 'number' ? seen : null, ownCli)
      let verdict = judge(false)
      if (!verdict.ours && OWN_CLI_ANSWERS.has(verdict.why)) {
        const cli = await cliIn(s.sid, s.pid, Math.max(500, Math.min(3_000, left())))
        if (!s.isCurrent()) return 'record_changed'
        if (left() <= 0) return 'out_of_time'
        if (cli?.ours.some((pid) => lastPids.includes(pid))) verdict = judge(true)
      }
      return verdict.ours ? 'ours' : verdict.why
    }
    if (left() <= 0) return notProven('leftover_group_not_proven', 'out_of_time')
    const first = await prove()
    if (first === 'gone') return { noop: true, reason: 'already_exited' }
    if (first !== 'ours') return notProven('leftover_group_not_proven', first)
    logMsg('info', 'ending the CLI\'s leftover process group (its leader is gone)', { sid: s.sid, pgid: s.pid, pids: lastPids })
    const ended = lastPids
    // The window from the read above to this signal is the time of one sync step: for another group
    // to hold this id here, every member read a moment ago must have exited and the pid space wrapped
    // round to this id since, which no host does in that time.
    await killProcessGroup(s.pid, 'SIGTERM')
    if (await waitGone(Math.min(3_000, left() - 2_000))) return { reason: 'leftover_group_ended', endedPids: ended }
    // Read again before the SIGKILL: only a group still proven the session's own is signalled.
    const again = left() > 1_000 ? await prove() : 'out_of_time'
    if (again === 'gone') return { reason: 'leftover_group_ended', endedPids: ended }
    if (again !== 'ours') return notProven('leftover_group_survived', `after SIGTERM: ${again}`)
    await killProcessGroup(s.pid, 'SIGKILL')
    if (await waitGone(1_500)) return { reason: 'leftover_group_ended', endedPids: ended }
    return notProven('leftover_group_survived', 'after SIGKILL')
  }

  /**
   * With no stop asked: end the group only while a CLI of this session is still in it, which holds the
   * transcript and has every start refused. A job the session left running stands in nobody's way and
   * ends with a stop. null: no such CLI.
   */
  async function endLeftCli(s: LeftoverSession): Promise<LeftoverAnswer | null> {
    const deadline = Date.now() + LEFTOVER_STOP_BUDGET_MS
    if (!s.isCurrent() || !isProcessGroupAlive(s.pid)) return null
    if (!(await cliIn(s.sid, s.pid, 3_000))?.running.length) return null
    return endLeftoverGroup(s, deadline)
  }

  /**
   * endLeftCli in the session's own order (`inTurn`: its start gate), so a start or a stop asked meanwhile
   * goes before or after it, never beside it. After a watched exit (`graceMs`), and at a server's start for
   * the exits it missed.
   */
  function endLeftCliInTurn(s: LeftoverSession, inTurn: (work: () => Promise<unknown>) => Promise<unknown>, graceMs = 0): void {
    setTimeout(() => {
      if (!s.isCurrent() || !isProcessGroupAlive(s.pid)) return
      void inTurn(() => endLeftCli(s))
        .catch((error) => logMsg('warn', 'the leftover process group could not be judged', { sid: s.sid, pgid: s.pid, error: (error as Error)?.message }))
    }, graceMs)
  }

  return { endLeftoverGroup, endLeftCli, endLeftCliInTurn }
}

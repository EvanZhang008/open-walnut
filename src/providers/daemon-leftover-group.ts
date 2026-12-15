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
 *  - every member started no earlier than the CLI (a second of slack: ps prints whole seconds);
 *  - one member started no later than the daemon watched the CLI exit. That member was in the
 *    group then, and a group id is not reused while it has a member, so the group never emptied
 *    since: a group of the same id made later (the id reused) has only later members. A death the
 *    daemon did not watch (found late by a reconcile) gives no such time, so nothing is proven.
 * Then SIGTERM, a bounded wait, the proof read again, SIGKILL, a bounded wait. The whole path keeps
 * within a deadline under the server's 10 s wait for a stop's answer.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts) for the stop
 * (daemon-session-stop.ts); psGroupMembers is also the ACP worker's group reader (acp-daemon.ts).
 */
import fs from 'node:fs'
import type { execFile } from 'node:child_process'
import type { DaemonLog } from './daemon-module-deps.js'
import { FOUND_LATE } from './daemon-core.js'

/** One member of a process group: its pid, its start (ps lstart, C locale, spaces collapsed) and command line. */
export interface GroupMember { pid: number; start: string; command: string }

/** The members of one process group; null when ps gives no answer. `run` and `env`: the runtime's own (daemon-child-spawn.ts). */
export function psGroupMembers(pgid: number, run: typeof execFile, env: NodeJS.ProcessEnv, timeoutMs = 5_000): Promise<GroupMember[] | null> {
  return new Promise((resolve) => {
    run('ps', ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'lstart=', '-o', 'command='], { timeout: timeoutMs, maxBuffer: 16 << 20, env: { ...env, LC_ALL: 'C' } }, (error, stdout) => {
      if (error) return resolve(null)
      const out: GroupMember[] = []
      for (const line of String(stdout).split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line)
        if (m && Number(m[2]) === pgid) out.push({ pid: Number(m[1]), start: m[3]!.replace(/\s+/g, ' '), command: m[4]! })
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

/**
 * The CLI's start in epoch ms from its recorded start time: ps lstart text (macOS), or Linux clock
 * ticks since boot (USER_HZ is 100 on every Linux ABI). null when it cannot be told.
 */
export function cliStartMs(startTime: string | null | undefined, bootTimeSec: number | null): number | null {
  if (!startTime) return null
  if (/^\d+$/.test(startTime)) return bootTimeSec === null ? null : bootTimeSec * 1000 + Number(startTime) * 10
  // Only ps's lstart shape: Date.parse reads a year into anything (`thread-of-77` is 1977).
  if (!/^\w{3} \w{3} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(startTime)) return null
  const at = Date.parse(startTime)
  return Number.isFinite(at) ? at : null
}

/** Whether `members` are provably the leftover of the CLI that started at `startMs` and was seen gone at `goneMs`. Pure. */
export function leftoverGroupVerdict(members: GroupMember[], startMs: number | null, goneMs: number | null): { ours: true } | { ours: false; why: string } {
  if (members.length === 0) return { ours: false, why: 'no_members_listed' }
  if (startMs === null) return { ours: false, why: 'cli_start_unknown' }
  if (goneMs === null) return { ours: false, why: 'exit_not_watched' }
  const starts = members.map((m) => cliStartMs(m.start, null) ?? NaN)
  if (starts.some((at) => !Number.isFinite(at))) return { ours: false, why: 'member_start_unread' }
  if (starts.some((at) => at < (Math.floor(startMs / 1000) - 1) * 1000)) return { ours: false, why: 'member_older_than_cli' }
  if (!starts.some((at) => at <= Math.floor(goneMs / 1000) * 1000)) return { ours: false, why: 'no_member_from_before_exit' }
  return { ours: true }
}

/** When the daemon watched the CLI exit: epoch ms, 'unreaped' (not yet reaped), or null (not watched, or not ours). */
export type ExitSeen = number | 'unreaped' | null

/** When this daemon watched the CLI of a registry entry exit: its reap's time, when the reap watched the death. */
export function exitSeenOf(session: { state: string; exitedAt: number | null; exitReason: string | null }): ExitSeen {
  if (session.state !== 'dead') return 'unreaped'
  const reason = session.exitReason ?? ''
  // A death found late, or a reap of a pid that was not ours (daemon-core.ts reapSession), gives no time the group was seen.
  if (typeof session.exitedAt !== 'number' || FOUND_LATE.test(reason) || /not-ours|pid-recycled|previous-boot|identity-unknown/.test(reason)) return null
  return session.exitedAt
}

export interface LeftoverGroupDeps {
  isProcessGroupAlive: (pgid: number) => boolean
  killProcessGroup: (pid: number, signal: NodeJS.Signals) => unknown
  groupMembers: (pgid: number, timeoutMs: number) => Promise<GroupMember[] | null>
  bootTimeSec: () => Promise<number | null>
  readPgidFile: (file: string) => Promise<number | null>
  setTimeout: (fn: () => void, ms: number) => unknown
  logMsg: DaemonLog
  /** The whole path's budget (default 8 s, under the server's 10 s wait). */
  budgetMs?: number
}

/** What the stop answers with (beside stopped: true). */
export type LeftoverAnswer =
  | { noop: true; reason: 'already_exited' }
  | { reason: 'leftover_group_ended'; endedPids: number[] }
  | { noop: true; reason: 'leftover_group_not_proven' | 'leftover_group_survived'; detail: string; leftoverPids: number[] }

export interface LeftoverSession {
  sid: string
  pid: number
  startTime: string | null | undefined
  pgidPath: string
  exitSeen: () => ExitSeen
  /** False once the registry entry is replaced or gone: nothing more is signalled then. */
  isCurrent: () => boolean
}

export function createDaemonLeftoverGroup(deps: LeftoverGroupDeps) {
  const { isProcessGroupAlive, killProcessGroup, groupMembers, bootTimeSec, readPgidFile, setTimeout, logMsg } = deps
  const budgetMs = deps.budgetMs ?? 8_000
  const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

  /** End the leaderless group of `s` when it is proven the session's own; never signal it otherwise. */
  async function endLeftoverGroup(s: LeftoverSession): Promise<LeftoverAnswer> {
    const deadline = Date.now() + budgetMs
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
    // A CLI just gone is reaped by its exit handler or the 1 s orphan poll: that reap times the exit.
    while (s.exitSeen() === 'unreaped' && s.isCurrent() && left() > 6_000) await sleep(100)
    const prove = async (): Promise<'gone' | 'ours' | string> => {
      if (!isProcessGroupAlive(s.pid)) return 'gone'
      // The members first, so an answer that leaves them names them.
      const members = await groupMembers(s.pid, Math.max(500, Math.min(3_000, left())))
      if (!isProcessGroupAlive(s.pid)) return 'gone'
      if (members === null) return 'members_unread'
      lastPids = members.map((m) => m.pid)
      if (await readPgidFile(s.pgidPath) !== s.pid) return 'pgid_file_mismatch'
      if (!s.isCurrent()) return 'record_changed'
      const seen = s.exitSeen()
      const verdict = leftoverGroupVerdict(members, cliStartMs(s.startTime, await bootTimeSec()), typeof seen === 'number' ? seen : null)
      return verdict.ours ? 'ours' : verdict.why
    }
    const first = await prove()
    if (first === 'gone') return { noop: true, reason: 'already_exited' }
    if (first !== 'ours') return notProven('leftover_group_not_proven', first)
    logMsg('info', 'stop: ending the CLI\'s leftover process group (its leader is gone)', { sid: s.sid, pgid: s.pid, pids: lastPids })
    const ended = lastPids
    killProcessGroup(s.pid, 'SIGTERM')
    if (await waitGone(3_000)) return { reason: 'leftover_group_ended', endedPids: ended }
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

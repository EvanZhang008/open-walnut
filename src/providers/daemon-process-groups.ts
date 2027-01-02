/**
 * The session daemon's process-group helpers: a CLI is spawned detached, so its pid is its
 * group's id, and kill(-pid) reaches the CLI and every MCP server it started. The signal, the
 * liveness probe, the session's three-step kill ladder, and the running-group scan the exit
 * ladder polls without the event loop.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts); its callers (stop,
 * the idle scan, the CLI owner, the usage budget, the exit reap) hold these names as they did.
 * Every pid it signals comes from those callers, which prove the process is theirs first. The
 * code is the runtime's as it was; deps carry the runtime's own names (its timers and its
 * execFileSync, whose children get the runtime's env and umask).
 *
 * A group can hold a process that is the person's, not the session's: a terminal service (shpool)
 * their shell start-up file starts when it finds none, from a shell the session's CLI ran. It lands
 * in the CLI's group, and the first SIGINT of a stop (or of the idle reap, or of the clean-up after
 * an exit) ended it and every terminal open in it (2026-12-23). So each signal looks at the process
 * table first and leaves alone what keptMembers names; the others get it one by one, and a group with
 * only such members left reads as gone, or it would hold off every later start. The look is off the
 * loop, so killProcessGroup is awaited: a wait for the exit starts once the signal went out. A table
 * nobody can read leaves what the last look said, and without one the signal goes to the CLI alone.
 */
import fs from 'node:fs'
import { psProgram } from '../utils/ps-program.js'
import type { ChildProcessFns } from './daemon-child-spawn.js'
import type { DaemonLog } from './daemon-module-deps.js'

export interface DaemonProcessGroupsDeps {
  logMsg: DaemonLog
  /** The runtime's own timers (daemon-runtime-timers.ts): its stop() clears them. */
  setTimeout: (fn: () => void, ms: number) => unknown
  execFileSync: ChildProcessFns['execFileSync']
  execFile: ChildProcessFns['execFile']
  /** Tests stub these: the signal (never a real one there) and the process table. */
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void
  processTable?: () => Promise<ProcessRow[] | null>
  processTableNow?: () => ProcessRow[] | null
}

/** One process: `name` = its program, `tty` = it has a controlling terminal, `zombie` = it ended, not reaped yet. */
export interface ProcessRow { pid: number; ppid: number; pgid: number; tty: boolean; zombie: boolean; name: string }

/** One `-o` per field: a list of blank headers after one `-o` is a single column on older Linux (procps-ng 3.3.10). */
export const PROCESS_TABLE_ARGS = ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'tty=', '-o', 'stat=', '-o', 'comm='] as const

/** What ps prints for PROCESS_TABLE_ARGS; no terminal is `?` on Linux and `??` on macOS, whose comm is a path. Pure. */
export function parseProcessRows(text: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S.*?)\s*$/.exec(line)
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), tty: !/^[?-]+$/.test(m[4]), zombie: m[5].startsWith('Z'), name: m[6].slice(m[6].lastIndexOf('/') + 1) })
  }
  return rows
}

/** One `/proc/<pid>/stat`: after "<pid> (<comm>) " come state, ppid, pgrp, session, tty_nr. Pure. */
export function statRow(pid: string, raw: string): ProcessRow {
  const f = raw.slice(raw.lastIndexOf(')') + 2).split(' ')
  return { pid: Number(pid), ppid: Number(f[1]), pgid: Number(f[2]), tty: Number(f[4]) !== 0, zombie: f[0] === 'Z', name: raw.slice(raw.indexOf('(') + 1, raw.lastIndexOf(')')) }
}

/**
 * Programs that hold a person's terminals open. By name, since nothing else tells one from a job the
 * session left in the background with a terminal of its own, which must end with the session.
 */
const TERMINAL_SERVICE = /^(?:shpool|tmux(?:: server)?|screen|zellij)$/i

/**
 * The members of group `pgid` to leave alone, and the others. Kept: a terminal service (TERMINAL_SERVICE)
 * that runs on its own (its parent is not in the group) or has a terminal open below it, with what
 * descends from it. The same program as a client, under the session's shell, is not one. Zombies are in neither. Pure.
 */
export function keptMembers(rows: readonly ProcessRow[], pgid: number): { kept: number[]; others: number[] } {
  const members = rows.filter((r) => r.pgid === pgid && !r.zombie)
  const named = members.filter((r) => r.pid !== pgid && TERMINAL_SERVICE.test(r.name))
  if (named.length === 0) return { kept: [], others: members.map((r) => r.pid) }
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const below = (pid: number, top: number): boolean => {
    const seen = new Set<number>()
    for (let at: number | undefined = pid; at !== undefined && !seen.has(at); at = byPid.get(at)?.ppid) { if (at === top) return true; seen.add(at) }
    return false
  }
  const services = named.filter((s) => byPid.get(s.ppid)?.pgid !== pgid || rows.some((r) => r.tty && r.pgid !== pgid && below(r.pid, s.pid)))
  const isKept = (r: ProcessRow) => services.some((s) => below(r.pid, s.pid))
  return { kept: members.filter(isKept).map((r) => r.pid), others: members.filter((r) => !isKept(r)).map((r) => r.pid) }
}

/** Every process: from /proc on Linux, from one `ps` elsewhere; null when that does not answer. */
export async function readProcessTable(execFile: ChildProcessFns['execFile']): Promise<ProcessRow[] | null> {
  const names = await fs.promises.readdir('/proc').catch(() => null)
  if (names) {
    const pids = names.filter((name) => /^\d+$/.test(name))
    const rows: ProcessRow[] = []
    for (let i = 0; i < pids.length; i += 128) {
      await Promise.all(pids.slice(i, i + 128).map(async (pid) => {
        try { rows.push(statRow(pid, await fs.promises.readFile(`/proc/${pid}/stat`, 'utf-8'))) } catch { /* gone meanwhile */ }
      }))
    }
    return rows.length > 0 ? rows : null
  }
  return new Promise((resolve) => {
    execFile(psProgram(), [...PROCESS_TABLE_ARGS], { encoding: 'utf-8', timeout: 3000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      const rows = error ? [] : parseProcessRows(String(stdout))
      resolve(rows.length > 0 ? rows : null)
    })
  })
}

export function createDaemonProcessGroups(deps: DaemonProcessGroupsDeps) {
  const { logMsg, setTimeout, execFileSync, execFile } = deps
  const send = deps.kill ?? ((pid: number, signal: NodeJS.Signals | 0) => { process.kill(pid, signal) })
  const processTable = deps.processTable ?? (() => readProcessTable(execFile))
  const processTableNow = deps.processTableNow ?? readProcessTableNow

  // ── Process group helpers ──
  // Claude is spawned with detached:true, so pid === PGID.
  // kill(-pid) sends signal to the entire process group (Claude + MCP servers).

  /** What the last look at a group said, while the group lives. `at`: when it was taken (or last asked for). */
  const looks = new Map<number, { kept: number[]; others: number[]; at: number }>()
  const LOOK_AGAIN_MS = 1000
  /** Groups being looked at in the background. */
  const looking = new Set<number>()

  const answers = (target: number): boolean => {
    try { send(target, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
  }

  /**
   * Send a signal to a session's process group, all but the members that are the person's own
   * (keptMembers). Resolves once it went out: true if a process took it. Await it before waiting for the exit.
   */
  async function killProcessGroup(pid: number, signal: NodeJS.Signals): Promise<boolean> {
    // pid ≤ 1 can only be corrupted bookkeeping (a stale registry/pgid file).
    // kill(-1, sig) does NOT throw — POSIX broadcasts it to every process the
    // user can signal; on 2026-08-09 that tore down an entire GUI session.
    if (!Number.isInteger(pid) || pid <= 1 || !answers(-pid)) return false
    return signalMembers(pid, signal, await lookAtGroup(pid) ?? await lookAtGroup(pid) ?? looks.get(pid) ?? null)
  }

  /** killProcessGroup for the isolated-dir exit, whose process ends before anything async: its look holds the loop. */
  function killProcessGroupNow(pid: number, signal: NodeJS.Signals): boolean {
    if (!Number.isInteger(pid) || pid <= 1 || !answers(-pid)) return false
    const rows = processTableNow()
    return signalMembers(pid, signal, rows ? keptMembers(rows, pid) : looks.get(pid) ?? null)
  }

  function signalMembers(pgid: number, signal: NodeJS.Signals, look: { kept: number[]; others: number[] } | null): boolean {
    // Nobody to spare: the whole group in one call, a member forked since the look included.
    const targets = !look ? [pgid] : look.kept.length === 0 ? [-pgid] : look.others
    if (!look) logMsg('warn', 'group signal: the process table could not be read; only the CLI is signalled', { pgid, signal })
    else if (look.kept.length > 0) logMsg('info', 'group signal: a terminal service of the person is left alone', { pgid, signal, kept: look.kept, signalled: look.others })
    let sent = false
    for (const target of targets) { try { send(target, signal); sent = true } catch { /* gone since the look */ } }
    return sent
  }

  /**
   * The group's members now, split by keptMembers; null when the process table cannot be read. A read
   * that finds only the person's own is done twice: a child forked while the first went on, by a parent
   * gone before its own row was read, is in neither place.
   */
  async function lookAtGroup(pid: number): Promise<{ kept: number[]; others: number[] } | null> {
    const read = async () => { const rows = await processTable().catch(() => null); return rows && keptMembers(rows, pid) }
    let look = await read()
    if (look && look.kept.length > 0 && look.others.length === 0) look = await read()
    for (const pgid of looks.keys()) if (!answers(-pgid)) looks.delete(pgid)
    if (look && answers(-pid)) looks.set(pid, { ...look, at: Date.now() })
    return look
  }

  /** Whether a process of the session is still alive in the group: the person's own members do not count. */
  function isProcessGroupAlive(pid: number): boolean {
    if (!Number.isSafeInteger(pid) || pid <= 1) return false
    try {
      send(-pid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    }
    return !onlyKeptLeft(pid)
  }

  /**
   * The latest look found only the person's own members left. Until one says so the group counts as
   * alive. With the CLI gone, asking takes a new look in the background once the last is a second old,
   * so an answer either way never stands for long.
   */
  function onlyKeptLeft(pid: number): boolean {
    if (answers(pid)) return false
    const look = looks.get(pid)
    if ((!look || Date.now() - look.at >= LOOK_AGAIN_MS) && !looking.has(pid)) {
      looking.add(pid)
      void lookAtGroup(pid).finally(() => looking.delete(pid))
    }
    return !!look && look.others.length === 0 && look.kept.some(answers)
  }

  /** readProcessTable, holding the loop: only the isolated-dir exit's ladder and its checks (a slim image has no ps). */
  function readProcessTableNow(): ProcessRow[] | null {
    const rows: ProcessRow[] = []
    try {
      if (fs.existsSync('/proc/self/stat')) {
        for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
          try { rows.push(statRow(pid, fs.readFileSync(`/proc/${pid}/stat`, 'utf-8'))) } catch { /* gone meanwhile */ }
        }
      } else rows.push(...parseProcessRows(String(execFileSync(psProgram(), [...PROCESS_TABLE_ARGS], { encoding: 'utf-8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }))))
    } catch { return null }
    return rows.length > 0 ? rows : null
  }

  /**
   * 3-phase kill sequence for a process group:
   *   1. SIGINT  → wait 5s (graceful shutdown, on-stop hooks)
   *   2. SIGTERM → wait 2s (forceful but clean)
   *   3. SIGKILL → nuclear (guaranteed death)
   */
  function killSessionProcessGroup(pid: number, sid: string) {
    const steps: Array<[NodeJS.Signals, number]> = [['SIGINT', 5000], ['SIGTERM', 2000], ['SIGKILL', 0]]
    // Each wait starts once its signal went out: a slow look must not let the next one overtake it.
    const step = async (i: number): Promise<void> => {
      if (i === steps.length || !isProcessGroupAlive(pid)) return
      const [signal, wait] = steps[i]
      logMsg(signal === 'SIGKILL' ? 'warn' : 'info', `kill sequence: ${signal}`, { sid, pid })
      await killProcessGroup(pid, signal)
      if (wait > 0) setTimeout(() => { void step(i + 1) }, wait)
    }
    void step(0)
  }

  /** Block the thread without spinning the event loop (cleanup() has no timers). */
  function sleepSync(ms: number) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  }

  /**
   * The groups in `pids` that still have a running member of the session's. A zombie does not
   * count: the exit ladder blocks the event loop, so the daemon never reaps its own
   * dead CLIs while it waits, and kill(-pgid, 0) keeps answering for their zombies
   * (every isolated-dir exit used to wait out the whole 7s ladder). One read per poll;
   * when the table cannot be read, kill(-pgid, 0) decides alone.
   */
  function runningGroupsSync(pids: number[]): number[] {
    const alive = pids.filter(isProcessGroupAlive)
    const rows = alive.length > 0 ? processTableNow() : null
    return rows ? alive.filter((pid) => keptMembers(rows, pid).others.length > 0) : alive
  }

  /** The process groups with a member that is not a zombie; null when the process table cannot be read. */
  function runningGroupIdsSync(): Set<number> | null {
    const rows = processTableNow()
    return rows && new Set(rows.filter((r) => !r.zombie).map((r) => r.pgid))
  }

  return { killProcessGroup, killProcessGroupNow, lookAtGroup, isProcessGroupAlive, killSessionProcessGroup, sleepSync, runningGroupsSync, runningGroupIdsSync }
}

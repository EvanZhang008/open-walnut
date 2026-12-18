/**
 * Signals a test sends to a process group, sent only while that group is still the test's own.
 *
 * A test that starts a group leader (a child spawned `detached`, a detached run's wrapper) ends
 * what is left of its group when it is done. A group's id is its leader's pid, and a pid is given
 * to another process once its group is empty: a signal sent to a pid the test wrote down, minutes
 * after that process ended, can reach another program's whole group (another test's child, a
 * session's shell). 2026-12-18 (review): three test files sent SIGKILL at afterAll to the group
 * of every pid they had ever started, with only `pid > 1` in front.
 *
 * A group is the test's own when
 *   - its leader is a child this process started whose end this process has not seen (a pid
 *     stays its process's own until its parent reaps it, and the runtime tells a child's end
 *     right as it reaps it: long before the pid counter comes round again), or
 *   - a process has the pid now and its command line names the test's own temp folder (`marker`):
 *     a wrapper some other process of the test started, which names its run's files there.
 * Any other pid gets no signal.
 *
 * `killGroup` is the group signal a test hands the code under test as its `deps.killGroup`: that
 * code chooses the pid. Besides the two cases above it reaches what a child of this process left
 * in its group after it was reaped, while no process has that pid (the code under test stops what
 * a shell left behind at the shell's exit: the group's id is not given away while the group has
 * members). A cleanup long after never relies on that (`killAll` does not).
 *
 * Every signal a test sends to a negative pid goes through here: the guard is
 * tests/setup/group-signal-ownership-guard.test.ts.
 */
import fs from 'node:fs'
import { execFileSync, spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

/** The command line of the process that has `pid` now; '' when none has it, or it ended and is not reaped. */
export function commandLineOf(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 1) return ''
  try {
    return process.platform === 'linux'
      ? fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      : execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { return '' }
}

const unreaped = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null
const noSuchGroup = (pid: number): Error => Object.assign(new Error(`kill ESRCH: no process group ${pid} of this test`), { code: 'ESRCH', errno: -3, syscall: 'kill' })

export interface OwnGroups {
  /** node's spawn; a child started `detached` (it leads its own group) is remembered. */
  spawn(cmd: string, args: string[], opts: SpawnOptions): ChildProcess
  /** Remembers a group leader this process started. */
  started<T extends ChildProcess>(child: T): T
  /** Remembers a group leader another process of the test started (its command line names `marker`). */
  leader(pid: number): void
  /** Whether the group `pid` leads is this test's own right now. */
  owns(pid: number): boolean
  /** Signals that group when it is this test's own; false: nothing was sent. */
  signal(pid: number, signal: NodeJS.Signals): boolean
  /** For the code under test (`deps.killGroup`): throws ESRCH, as the system does, for a group that is not this test's own. */
  killGroup(pid: number, signal: NodeJS.Signals | 0): void
  /** A test file's cleanup: SIGKILL to every remembered group that is still this test's own. Returns how many it signalled. */
  killAll(): number
}

/** `marker`: a path only this test's processes name on their command line (its temp folder). */
export function ownGroups(marker: string): OwnGroups {
  if (marker.length < 8) throw new Error(`ownGroups: "${marker}" is too short to tell this test's processes from any other`)
  // The last child this process started with each pid, and the leaders other processes started.
  const children = new Map<number, ChildProcess>()
  const leaders = new Set<number>()
  const owns = (pid: number): boolean => {
    if (!Number.isInteger(pid) || pid <= 1) return false
    const child = children.get(pid)
    if (child && unreaped(child)) return true
    return commandLineOf(pid).includes(marker)
  }
  /** What a child of this process left in its group: it was reaped, and no process has its pid now. */
  const leftByOwn = (pid: number): boolean => {
    const child = children.get(pid)
    if (!child || unreaped(child)) return false
    try { process.kill(pid, 0); return false } catch (err) { return (err as NodeJS.ErrnoException).code === 'ESRCH' }
  }
  const started = <T extends ChildProcess>(child: T): T => {
    if (typeof child.pid === 'number' && child.pid > 1) children.set(child.pid, child)
    return child
  }
  const signal = (pid: number, sig: NodeJS.Signals): boolean => {
    if (!owns(pid)) return false
    try { process.kill(-pid, sig); return true } catch { return false }
  }
  return {
    spawn: (cmd, args, opts) => {
      const child = nodeSpawn(cmd, args, opts)
      return opts.detached === true ? started(child) : child
    },
    started,
    leader: (pid) => { if (Number.isInteger(pid) && pid > 1) leaders.add(pid) },
    owns,
    signal,
    killGroup: (pid, sig) => {
      // 0 only asks whether the group has a member: nothing is sent.
      if (sig === 0) { if (pid > 1) process.kill(-pid, 0); return }
      if (!owns(pid) && !leftByOwn(pid)) throw noSuchGroup(pid)
      process.kill(-pid, sig)
    },
    killAll: () => {
      let n = 0
      for (const pid of new Set([...children.keys(), ...leaders])) if (signal(pid, 'SIGKILL')) n++
      return n
    },
  }
}

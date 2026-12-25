import fsp from 'node:fs/promises'
import path from 'node:path'
import { removeTree } from '../utils/remove-tree.js'

/**
 * How long the ephemeral launcher waits for its server to write ephemeral.json. A child that dies
 * is caught at once, so this only bounds a slow but healthy start: on a loaded machine a cold boot
 * takes well over 15 s, and killing it then wasted the whole snapshot copy.
 *
 * 90 seconds by default. WALNUT_EPHEMERAL_START_SECONDS raises it for a start known to be slow (a
 * copy of a large data dir on a busy machine); capped at 15 minutes, anything unreadable keeps the
 * default. 2026-12-17: a server on a copy of real data was not up after 90 s on a machine at load
 * 67, while the same copy's server booted in 3 s minutes later.
 */
export const DEFAULT_EPHEMERAL_START_SECONDS = 90
const MAX_EPHEMERAL_START_SECONDS = 15 * 60

export function ephemeralStartTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.WALNUT_EPHEMERAL_START_SECONDS?.trim()
  const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : NaN
  const chosen = seconds > 0 ? Math.min(seconds, MAX_EPHEMERAL_START_SECONDS) : DEFAULT_EPHEMERAL_START_SECONDS
  return chosen * 1000
}

const LOG_NAME_RE = /^open-walnut-.*\.log$/
const TAIL_BYTES = 64 * 1024
const LINE_CHARS = 400

/**
 * What the launcher says about a server that did not start, read before it removes the server's
 * runtime dir (its log goes with it): the last lines of the server's own log there, or that it wrote
 * none, and whether its process still runs. 2026-12-17: a launch that timed out said only "timed out
 * waiting for child to start (90s)", and the log that could say why was removed with the dir.
 */
export async function failedStartLines(runtimeDir: string, childAlive: boolean, lines = 15): Promise<string[]> {
  const out = [`ephemeral: the server process ${childAlive ? 'was still running' : 'had ended (or ps did not answer)'} when the launcher gave up`]
  let names: string[] = []
  try { names = (await fsp.readdir(runtimeDir)).filter((n) => LOG_NAME_RE.test(n)).sort() } catch { /* no dir: no log */ }
  const name = names.at(-1)
  if (!name) return [...out, `ephemeral: the server wrote no log in ${runtimeDir} (it stopped before its first log line)`]
  const file = path.join(runtimeDir, name)
  let text = ''
  try {
    const fh = await fsp.open(file, 'r')
    try {
      const { size } = await fh.stat()
      const start = Math.max(0, size - TAIL_BYTES)
      const buf = Buffer.alloc(size - start)
      await fh.read(buf, 0, buf.length, start)
      text = buf.toString('utf8')
    } finally { await fh.close() }
  } catch (err) {
    return [...out, `ephemeral: could not read the server's log ${file}: ${err instanceof Error ? err.message : String(err)}`]
  }
  const tail = text.split('\n').filter((l) => l.trim() !== '').slice(-lines)
  return [
    ...out,
    `ephemeral: the last ${tail.length} lines of the server's log (${file}, removed with its dir):`,
    ...tail.map((l) => `  ${l.length > LINE_CHARS ? `${l.slice(0, LINE_CHARS)}...` : l}`),
  ]
}

/**
 * How long the launcher waits for a server it gave up on to end, after SIGTERM and after SIGKILL.
 * The SIGTERM wait outlasts the server's own shutdown (up to 6 s of remote retirement, its stop,
 * 5 s for its isolated daemon, 20 s to remove its dirs), so a kill never cuts it short and leaves
 * its daemon running.
 */
export const GIVE_UP_TERM_WAIT_MS = 40_000
export const GIVE_UP_KILL_WAIT_MS = 5_000

// The server leads a process group of its own (spawned detached): its signals and its liveness are
// the group's, so a worker or daemon it started that writes into the snapshot ends with it.
const signalled = (target: number): boolean => {
  try { process.kill(target, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
}
// The group while it has a member, and the pid itself (one that leads no group of its own).
const groupAlive = (pid: number): boolean => signalled(-pid) || signalled(pid)
// Sent only while the group has a member (endedWithin looks first): a group id is not given to
// another group while one process of it lives.
const signalGroup = (pid: number, sig: NodeJS.Signals): void => {
  try { process.kill(-pid, sig) } catch { /* the group is gone */ }
}
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function endedWithin(pid: number, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (groupAlive(pid)) {
    if (Date.now() >= until) return false
    await sleep(100)
  }
  return true
}

/**
 * A server the launcher gave up on, ended before its snapshot goes: SIGTERM to its process group,
 * then SIGKILL, each waited for, then the snapshot removed (a few tries). Removed while the server
 * still ran, the snapshot came back in part: the server kept writing its stores while it shut down
 * (2026-12-19: a start that timed out at a load of 65 left 722 files, 127 MB, of the user's data
 * copy, with no control file and out of the registry). True when the snapshot is gone: only then
 * may the launcher drop its registry row, which is how a later reaper finds it otherwise.
 * `pid` 0: the server already ended (the launcher saw its exit), so nothing is signalled and a pid
 * used again since is never touched.
 */
export async function endServerThenRemove(
  pid: number,
  dir: string,
  opts: { termWaitMs?: number, killWaitMs?: number, tries?: number } = {},
): Promise<boolean> {
  if (pid > 1 && groupAlive(pid)) {
    signalGroup(pid, 'SIGTERM')
    if (!(await endedWithin(pid, opts.termWaitMs ?? GIVE_UP_TERM_WAIT_MS))) {
      signalGroup(pid, 'SIGKILL')
      await endedWithin(pid, opts.killWaitMs ?? GIVE_UP_KILL_WAIT_MS)
    }
  }
  const tries = opts.tries ?? 3
  for (let i = 0; i < tries; i++) {
    try { await removeTree(dir) } catch { /* a file written meanwhile: try again */ }
    try { await fsp.access(dir) } catch { return true }
    await sleep(200)
  }
  return false
}

/**
 * What an engine started in its own group and left: an MCP server that does not end with its stdin, a helper of it.
 * They run in the worker's process group, and once the worker is gone nobody can tell that group from a later one
 * with the same id, so nothing ever ended them: a stopped session left them for good, while Claude Code's stop ends
 * its whole group (daemon-session-stop.ts). So the worker ends them itself, as its last act: while it lives, the
 * group of its own pid can only be its own. A terminal service of the person's in the group is left alone, as
 * everywhere (daemon-process-groups.ts keptMembers), and so is a program in a
 * group of its own (OpenCode's shell tool starts each command in one).
 */
import { execFile } from 'node:child_process'
import { keptMembers, readProcessTable } from '../daemon-process-groups.js'

/** How long they get to end by themselves after SIGTERM, then after SIGKILL. */
const TERM_WAIT_MS = 2_000
const KILL_WAIT_MS = 500

const alive = (pid: number, group = false): boolean => {
  try { process.kill(group ? -pid : pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH' }
}

/** End every other member of this process's own group. Nothing when it leads none, or the process table cannot be read. */
export async function endOwnGroup(): Promise<void> {
  if (!alive(process.pid, true)) return
  for (const [signal, wait] of [['SIGTERM', TERM_WAIT_MS], ['SIGKILL', KILL_WAIT_MS]] as const) {
    // Read again before each signal: a program forked meanwhile is in it, one that ended is not.
    const rows = await readProcessTable(execFile)
    // The read itself may run a `ps` in this group: gone by now.
    const left = rows ? keptMembers(rows, process.pid).others.filter((pid) => pid !== process.pid && alive(pid)) : []
    if (left.length === 0) return
    for (const pid of left) { try { process.kill(pid, signal) } catch { /* gone since the read */ } }
    const until = Date.now() + wait
    while (left.some((pid) => alive(pid)) && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
  }
}

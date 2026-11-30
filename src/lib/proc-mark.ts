/**
 * A process as Linux /proc tells it, read synchronously (a few small procfs reads, microseconds): its state and start
 * time (/proc/<pid>/stat), the boot it belongs to (/proc/sys/kernel/random/boot_id) and this process's pid namespace
 * (/proc/self/ns/pid). Everything is null where there is no /proc (macOS) or the process is gone. Shared by the
 * instance lock (core/instance-lock.ts) and the trial start's process mark (core/trial-start/process.ts).
 */
import fs from 'node:fs'

export interface ProcStat {
  /** Field 3: R, S, D, Z (a zombie: exited, not reaped yet), X (dead), T, ... */
  state: string
  /** Field 22: when it started, in clock ticks since boot. */
  startTicks: string
}

export function linuxProcStat(pid: number): ProcStat | null {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    // The command name (field 2) may hold spaces and parentheses: the fields after its last ')' are plain.
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    return rest[0] && rest[19] ? { state: rest[0], startTicks: rest[19] } : null
  } catch {
    return null
  }
}

export function linuxBootId(): string | null {
  if (process.platform !== 'linux') return null
  try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null } catch { return null }
}

/** This process's pid namespace (`pid:[4026531836]`): pids are comparable only inside one. */
export function linuxPidNamespace(): string | null {
  if (process.platform !== 'linux') return null
  try { return fs.readlinkSync('/proc/self/ns/pid') } catch { return null }
}

/** What tells a process from a later one that got its pid: its boot id and start ticks (`<boot>:<ticks>`), or null. */
export function linuxStartMark(pid: number): string | null {
  const st = linuxProcStat(pid)
  const boot = st ? linuxBootId() : null
  return st && boot ? `${boot}:${st.startTicks}` : null
}

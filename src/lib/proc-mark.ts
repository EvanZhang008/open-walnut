/**
 * A process as Linux /proc tells it, read synchronously (a few small procfs reads, microseconds): its state and start
 * time (/proc/<pid>/stat), the boot it belongs to (/proc/sys/kernel/random/boot_id) and this process's pid namespace
 * (/proc/self/ns/pid), and whether it is dying (linuxDying). Everything is null where there is no /proc (macOS) or the process is gone. Shared by the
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

const PF_EXITING = 0x4
const SIGKILL_BIT = 1n << 8n

/**
 * Whether process `pid` is dying: SIGKILL is pending for it (it never runs its own code again, but a thread inside the
 * kernel, an fsync under heavy disk load say, finishes that call first, and the pid answers meanwhile) or the kernel is
 * already exiting it. False for a process that runs on; null off Linux or when /proc cannot tell.
 */
export function linuxDying(pid: number, read: (p: string) => string | null = readProc): boolean | null {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null
  const status = read(`/proc/${pid}/status`)
  const stat = read(`/proc/${pid}/stat`)
  if (status === null || stat === null) return null
  const mask = (k: string): bigint => { try { return BigInt(`0x${new RegExp(`^${k}:\\s*([0-9a-f]+)$`, 'm').exec(status)?.[1] ?? '0'}`) } catch { return 0n } }
  const flags = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[6]) || 0
  return ((mask('SigPnd') | mask('ShdPnd')) & SIGKILL_BIT) !== 0n || (flags & PF_EXITING) !== 0
}

function readProc(p: string): string | null {
  try { return fs.readFileSync(p, 'utf8') } catch { return null }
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

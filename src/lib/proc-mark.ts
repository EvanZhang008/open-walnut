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

/** How /proc is read: a file's text, a dir's names, null when it is not there. Tests hand their own. */
export interface ProcReader {
  read(p: string): string | null
  list(dir: string): string[] | null
}

const procReader: ProcReader = {
  read: (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } },
  list: (d) => { try { return fs.readdirSync(d) } catch { return null } },
}

/** How many threads of process `pid` are left (/proc/<pid>/task), or null off Linux or when it is gone. */
export function linuxTaskCount(pid: number, proc: ProcReader = procReader): number | null {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null
  return proc.list(`/proc/${pid}/task`)?.length ?? null
}

/**
 * Whether process `pid` is dying: every thread of it is on its way out, though the pid still answers. SIGKILL is
 * pending for the process (a kill), or each thread left either has SIGKILL pending (an exit_group sends it to the
 * others) or is exiting already. A thread inside a call that must finish (an fsync under heavy disk load) ends that
 * call first: the main thread there reads D, or the main thread exited (Z) while a pool thread is still in it. It never
 * runs its own code again. False for a process that runs on, a main thread that ended alone while others work included;
 * null off Linux or when /proc cannot tell.
 */
export function linuxDying(pid: number, proc: ProcReader = procReader): boolean | null {
  if (process.platform !== 'linux' || !Number.isInteger(pid) || pid <= 0) return null
  const mask = (status: string, k: string): bigint => { try { return BigInt(`0x${new RegExp(`^${k}:\\s*([0-9a-f]+)$`, 'm').exec(status)?.[1] ?? '0'}`) } catch { return 0n } }
  const flags = (stat: string): number => Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[6]) || 0
  const status = proc.read(`/proc/${pid}/status`)
  if (status === null) return null
  if ((mask(status, 'ShdPnd') & SIGKILL_BIT) !== 0n) return true
  const tids = proc.list(`/proc/${pid}/task`)
  if (!tids?.length) return null
  let read = 0
  for (const tid of tids) {
    const tStatus = proc.read(`/proc/${pid}/task/${tid}/status`)
    const tStat = proc.read(`/proc/${pid}/task/${tid}/stat`)
    // A thread that ended between the list and the read is out already.
    if (tStatus === null || tStat === null) continue
    read++
    if ((mask(tStatus, 'SigPnd') & SIGKILL_BIT) === 0n && (flags(tStat) & PF_EXITING) === 0) return false
  }
  // No thread could be read (all ended meanwhile, or /proc hides them): it cannot tell.
  return read > 0 ? true : null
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

/**
 * One line a minute in the server log with how loaded the machine is, so a slow page or a late
 * trigger can be put next to the machine's load minute by minute ("machine load": load average,
 * cores, the machine's CPU use, this server's own, and the processes that used the most CPU in
 * that minute, by name).
 *
 * 2026-12-15, the user's Mac: keys over budget went from 0.4% to 14% of keys from 16Z on, and the
 * log held two load readings for the whole day (the server start's and none after), so machine
 * load could not be told apart from a build or the page's own state.
 *
 * Cost: one `ps` a minute, started off the loop (src/lib/spawn-off-thread.ts: a start holds the
 * thread that starts it 100 to 400 ms on a loaded Mac), its time column being CPU used so far, so
 * two of them a minute apart give what each process used in between, on macOS and Linux alike; a
 * parse of its lines, and two os calls. Nothing runs when the minute's `ps` is still out, and the
 * first `ps` is the timer's first tick, not the server's start (that tick's line has no busiest).
 *
 * unseenPct is the machine's busy CPU that no process in both readings accounts for: processes
 * that started and ended within the minute, and what `ps` cannot see (macOS lists no kernel_task;
 * in a container os.cpus() is the host's and `ps -A` only the container's). Linux ps TIME is whole
 * seconds, about a second a busy process either way.
 */
import os from 'node:os'
import { execFile } from '../lib/spawn-off-thread.js'
import { log } from '../logging/index.js'

export const MACHINE_LOAD_EVERY_MS = 60_000
/** Processes named in a line: the busiest, by summed CPU of every process with the name. */
export const MACHINE_LOAD_TOP = 5
/** A name under this share of one core in the minute is not named. */
export const MACHINE_LOAD_MIN_PCT = 5

export interface ProcCpu { pid: number; cpuSec: number; name: string }

/** `ps` TIME, `[[dd-]hh:]mm:ss[.cc]`, as seconds; null when it reads otherwise. */
export function parseCpuTime(text: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text.trim())
  if (!m) return null
  const [, d, h, min, s] = m
  return Number(d ?? 0) * 86_400 + Number(h ?? 0) * 3600 + Number(min) * 60 + Number(s)
}

/** A Linux kernel thread's name: one slash, not a path (`ksoftirqd/3`, `kworker/u96:2-events`). */
const KERNEL_THREAD = /^[\w:+-][\w:.+-]*\/[\w:.+-]+$/

/**
 * `ps -A -o pid= -o time= -o comm=` lines (one -o each: Linux ps reads blank-headed columns joined by a comma as one header).
 * The name is a path's last part (macOS prints the path, absolute or relative); a Linux kernel
 * thread keeps its slash (`ksoftirqd/3`, `kworker/u96:2-events`).
 */
export function parsePsCpu(text: string): ProcCpu[] {
  const out: ProcCpu[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const cpuSec = parseCpuTime(m[2]!)
    if (cpuSec === null) continue
    const path = m[3]!
    const name = KERNEL_THREAD.test(path) ? path : path.slice(path.lastIndexOf('/') + 1)
    out.push({ pid: Number(m[1]), cpuSec, name: (name || path).slice(0, 48) })
  }
  return out
}

/** CPU seconds the processes seen in `now` used since `prev` (a process new since then counts from 0). */
export function seenCpuSec(prev: ReadonlyMap<number, number>, now: readonly ProcCpu[]): number {
  let sec = 0
  for (const p of now) {
    const used = p.cpuSec - (prev.get(p.pid) ?? 0)
    if (used > 0) sec += used
  }
  return sec
}

/**
 * The names that used the most CPU between two readings `elapsedSec` apart, as `name:percent of
 * one core` (a process that started in between counts from 0, one that ended is not seen).
 */
export function busiestBetween(prev: ReadonlyMap<number, number>, now: readonly ProcCpu[], elapsedSec: number, top = MACHINE_LOAD_TOP, minPct = MACHINE_LOAD_MIN_PCT): string[] {
  if (!(elapsedSec > 0)) return []
  const byName = new Map<string, number>()
  for (const p of now) {
    const used = p.cpuSec - (prev.get(p.pid) ?? 0)
    if (used > 0) byName.set(p.name, (byName.get(p.name) ?? 0) + used)
  }
  return [...byName]
    .map(([name, sec]) => [name, Math.round((sec / elapsedSec) * 100)] as const)
    .filter(([, pct]) => pct >= minPct)
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([name, pct]) => `${name}:${pct}`)
}

export interface CpuTotals { idle: number; total: number }
function cpuTotals(): CpuTotals {
  let idle = 0
  let total = 0
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v
    idle += c.times.idle
  }
  return { idle, total }
}

export function psCpu(): Promise<ProcCpu[] | null> {
  return new Promise((resolve) => {
    try {
      execFile('ps', ['-A', '-o', 'pid=', '-o', 'time=', '-o', 'comm='], { timeout: 10_000, maxBuffer: 8 << 20, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
        (err, stdout) => resolve(err ? null : parsePsCpu(String(stdout))))
    } catch { resolve(null) }
  })
}

export interface MachineLoadDeps {
  ps: () => Promise<ProcCpu[] | null>
  cpu: () => CpuTotals
  write: (line: Record<string, unknown>) => void
}
const realDeps: MachineLoadDeps = { ps: psCpu, cpu: cpuTotals, write: (line) => log.web.info('machine load', line) }

/** Starts the minute line (off in the test runner and on Windows); returns its stop. */
export function startMachineLoadLog(everyMs = MACHINE_LOAD_EVERY_MS, deps: MachineLoadDeps = realDeps): () => void {
  if (process.platform === 'win32' && deps === realDeps) return () => {}
  // The last process reading, with the machine's CPU and the time it was taken at.
  let prevProcs: { procs: Map<number, number>; at: number; cpu: CpuTotals } | null = null
  let stopped = false
  let prevCpu = deps.cpu()
  let prevOwn = process.cpuUsage()
  let prevOwnAt = performance.now()
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      const procs = await deps.ps()
      const at = performance.now()
      const cpu = deps.cpu()
      const own = process.cpuUsage()
      const dt = cpu.total - prevCpu.total
      const ownMs = (own.user - prevOwn.user + own.system - prevOwn.system) / 1000
      const [load1, load5] = os.loadavg()
      const line: Record<string, unknown> = {
        load1: Math.round(load1! * 10) / 10,
        load5: Math.round(load5! * 10) / 10,
        cores: os.cpus().length,
        // The machine's CPU in use over the minute, all cores (100 = every core busy).
        cpuPct: dt > 0 ? Math.round((1 - (cpu.idle - prevCpu.idle) / dt) * 100) : null,
        // This server's process, in share of one core.
        serverPct: at > prevOwnAt ? Math.round((ownMs / (at - prevOwnAt)) * 100) : null,
      }
      if (procs && prevProcs) {
        // Both sides from the same two readings (a minute whose ps failed is in neither).
        const elapsed = (at - prevProcs.at) / 1000
        line.busiest = busiestBetween(prevProcs.procs, procs, elapsed)
        const span = cpu.total - prevProcs.cpu.total
        const busySec = (span - (cpu.idle - prevProcs.cpu.idle)) / 1000
        if (elapsed > 0 && span > 0) line.unseenPct = Math.max(0, Math.round(((busySec - seenCpuSec(prevProcs.procs, procs)) / elapsed) * 100))
      }
      if (procs) prevProcs = { procs: new Map(procs.map((p) => [p.pid, p.cpuSec])), at, cpu }
      prevCpu = cpu
      prevOwn = own
      prevOwnAt = at
      if (!stopped) deps.write(line)
    } catch (err) {
      log.web.debug('machine load line failed', { error: err instanceof Error ? err.message : String(err) })
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => { void tick() }, everyMs)
  timer.unref?.()
  return () => { stopped = true; clearInterval(timer) }
}

/** How long the CPU is read for at a start whose load is high. */
export const START_CPU_READ_MS = 5_000
/** On macOS a start is overloaded only with this much of the CPU in use (idle under the deploy queue's DQ_BUSY_IDLE). */
export const START_BUSY_CPU_PCT = 80

export interface StartLoadDeps {
  load1: () => number
  cores: () => number
  cpu: () => CpuTotals
  platform: NodeJS.Platform
  wait: (ms: number) => Promise<void>
  warn: (line: Record<string, unknown>) => void
  info: (line: Record<string, unknown>) => void
}
const realStartDeps: StartLoadDeps = {
  load1: () => os.loadavg()[0]!,
  cores: () => os.cpus().length,
  cpu: cpuTotals,
  platform: process.platform,
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.() }),
  warn: (line) => log.web.warn('machine heavily overloaded at server start', line),
  info: (line) => log.web.info('high load at server start, with CPU to spare', line),
}

/**
 * One line for a start with a load over 2 per core. On macOS it is a warning only when the CPU is busy
 * too, read over the start's first seconds (a warning as well when it cannot be read); elsewhere at once.
 *
 * macOS counts every runnable thread as load, and its lowest-priority threads may use only the
 * efficiency cores: once those are full they queue there while performance cores, which run the
 * server, stand idle. 2026-12-28, 14 cores, at a load of 70: 53 of about 80 runnable threads had the
 * lowest priority, the 4 efficiency cores were 100% busy, the 10 performance cores 60%. Of the 63
 * starts over the load line in the logs of 12-27 and 12-28, 47 had under 80% of the CPU in use in the minute after.
 */
export async function logStartLoad(deps: StartLoadDeps = realStartDeps): Promise<void> {
  const load = deps.load1()
  const cores = deps.cores()
  if (!(load > cores * 2)) return
  const line = { load1: Math.round(load), cores }
  if (deps.platform !== 'darwin') { deps.warn(line); return }
  const from = deps.cpu()
  await deps.wait(START_CPU_READ_MS)
  const to = deps.cpu()
  const span = to.total - from.total
  const pct = span > 0 ? (1 - (to.idle - from.idle) / span) * 100 : null
  ;(pct === null || pct >= START_BUSY_CPU_PCT ? deps.warn : deps.info)({ ...line, cpuPct: pct === null ? null : Math.round(pct) })
}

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
 * Cost: one `ps` a minute in a child process (its time column is CPU used so far, so two of them a
 * minute apart give what each process used in between, on macOS and Linux alike), a parse of its
 * lines, and two os calls. Nothing runs when the minute's `ps` is still out.
 */
import os from 'node:os'
import { execFile } from 'node:child_process'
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

/** `ps -A -o pid= -o time= -o comm=` lines (one -o each: Linux ps reads `pid=,time=` as one header); the name is the command's last path part (macOS prints the whole path). */
export function parsePsCpu(text: string): ProcCpu[] {
  const out: ProcCpu[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const cpuSec = parseCpuTime(m[2]!)
    if (cpuSec === null) continue
    const path = m[3]!
    out.push({ pid: Number(m[1]), cpuSec, name: path.slice(path.lastIndexOf('/') + 1).slice(0, 48) || path.slice(0, 48) })
  }
  return out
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

interface CpuTotals { idle: number; total: number }
function cpuTotals(): CpuTotals {
  let idle = 0
  let total = 0
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v
    idle += c.times.idle
  }
  return { idle, total }
}

function psCpu(): Promise<ProcCpu[] | null> {
  return new Promise((resolve) => {
    try {
      execFile('ps', ['-A', '-o', 'pid=', '-o', 'time=', '-o', 'comm='], { timeout: 10_000, maxBuffer: 8 << 20, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
        (err, stdout) => resolve(err ? null : parsePsCpu(String(stdout))))
    } catch { resolve(null) }
  })
}

/** Starts the minute line (off in the test runner and on Windows); returns its stop. */
export function startMachineLoadLog(everyMs = MACHINE_LOAD_EVERY_MS): () => void {
  if (process.platform === 'win32') return () => {}
  let prevProcs: Map<number, number> | null = null
  let prevAt = 0
  let prevCpu = cpuTotals()
  let prevOwn = process.cpuUsage()
  let prevOwnAt = performance.now()
  let busy = false
  let first = true
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      const procs = await psCpu()
      const at = performance.now()
      const cpu = cpuTotals()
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
      if (procs && prevProcs) line.busiest = busiestBetween(prevProcs, procs, (at - prevAt) / 1000)
      if (procs) { prevProcs = new Map(procs.map((p) => [p.pid, p.cpuSec])); prevAt = at }
      prevCpu = cpu
      prevOwn = own
      prevOwnAt = at
      // The first tick only sets the readings a minute is measured from.
      if (!first) log.web.info('machine load', line)
      first = false
    } catch (err) {
      log.web.debug('machine load line failed', { error: err instanceof Error ? err.message : String(err) })
    } finally {
      busy = false
    }
  }
  void tick()
  const timer = setInterval(() => { void tick() }, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

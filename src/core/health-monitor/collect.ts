/**
 * What goes into each minute's row.
 *
 *  - Taps on the metrics registry (observability/metrics.ts): a counter sums its
 *    minute, a latency keeps its minute's max. Only the names below are kept, so
 *    a busy registry costs one Map lookup per observation.
 *  - A tap on warn/error log lines: one count per kind (signature.ts), kept
 *    apart from the row (log-store in engine.ts), plus the row's totals.
 *  - Gauges read at the minute's end: disk, open files, memory pressure, RSS,
 *    what the process wrote to disk in the minute,
 *    the SSH certificate, and gauges other modules set (the status check).
 *
 * Every read is async or a cheap in-memory getter: this runs on the server's
 * one event loop.
 */

import fsp from 'node:fs/promises'
import { addObserveTap } from '../observability/metrics.js'
import { setLogLevelTap } from '../../logging/subsystem.js'
import { POD_WAIT_METRIC } from '../pods/pod-wait-metric.js'
import { POD_UNSAVED_METRIC } from '../pods/unsaved-metric.js'
import { seriesKeyOf } from './evaluate.js'
import { signatureKey } from './signature.js'
import { USAGE_COUNTERS } from '../usage-watch/counters.js'
import { HOST_BUSY_METRIC, HOST_BUSY_PACED_METRIC } from '../hosts/busy-count.js'
import { HOST_SHELL_BROKEN_METRIC } from '../hosts/shell-broken-count.js'
import { LINKS_CUT_METRIC } from '../hosts/links-cut-count.js'
import type { MinuteRow } from './types.js'
import { STALL_MACHINE_METRIC, STALL_OWN_METRIC } from '../stall-cause.js'
import { lastDiskReadingWasFirst, processDiskBytesWrittenSinceLast } from '../observability/disk-writes.js'
import { heldRoomBytes } from '../wake-reserve.js'
import { noteDiskMinute } from '../observability/disk-burst.js'

const GiB = 1024 ** 3

/** A resumed CLI's start on a machine short of memory (delivery-latency.ts resumeMachineShare). */
export const RESUME_MACHINE_METRIC = 'send.delivery.resume.machine'
/** A live send's wait while the machine starved this server (delivery-latency.ts starvedMs). */
export const LIVE_MACHINE_METRIC = 'send.delivery.live.machine'

/**
 * What this server's process wrote to disk in the minute, in MB (the kernel's count for the
 * process, observability/disk-writes.ts). The engine sums a day of it (DISK_WRITTEN_DAY_METRIC).
 */
export const DISK_WRITTEN_METRIC = 'process.disk_written_mb'
/** The last 24 hours of DISK_WRITTEN_METRIC, in GB: what the `disk.written` alarm reads. */
export const DISK_WRITTEN_DAY_METRIC = 'process.disk_written_gb_24h'

/** Registry counters kept as `<name>{labels}` sums (the real-use recorder's too: usage-watch/record.ts). */
const COUNTERS = new Set(['host.link.lost', HOST_BUSY_METRIC, HOST_BUSY_PACED_METRIC, HOST_SHELL_BROKEN_METRIC, LINKS_CUT_METRIC, POD_UNSAVED_METRIC, ...USAGE_COUNTERS])

/** Registry latencies kept as a minute max, under the health key their labels map to. */
function maxKeyOf(name: string, labels: Record<string, string> | undefined): string | null {
  if (name === 'eventloop.delay.max') return 'eventloop.delay.max'
  if (name === STALL_OWN_METRIC || name === STALL_MACHINE_METRIC || name === POD_WAIT_METRIC) return name
  if (name === 'session.delivery') {
    const p = labels?.path
    if (labels?.cause === 'machine') {
      if (p === 'resume') return RESUME_MACHINE_METRIC
      return p === 'stdin' || p === 'mid-turn' ? LIVE_MACHINE_METRIC : null
    }
    if (p === 'stdin' || p === 'mid-turn') return 'send.delivery.live'
    if (p === 'resume') return 'send.delivery.resume'
  }
  return null
}

/** Label sets that pick a health series in maxKeyOf, for healthSeriesNamesOf. */
const LABEL_PROBES: ReadonlyArray<Record<string, string> | undefined> = [
  undefined,
  ...['stdin', 'mid-turn', 'resume'].flatMap((path): Array<Record<string, string>> => [{ path }, { path, cause: 'machine' }]),
]

/**
 * The names of every health series a registry metric or gauge lands under (its
 * labels left out). The guard test that ties each alarm's log lines to it
 * (tests/core/health-monitor/log-line-owners.test.ts) reads this.
 */
export function healthSeriesNamesOf(name: string): string[] {
  const out = new Set<string>()
  if (COUNTERS.has(name)) out.add(name)
  for (const labels of LABEL_PROBES) {
    const k = maxKeyOf(name, labels)
    if (k) out.add(k)
  }
  if (out.size === 0) out.add(name) // a gauge (reportGauge) is its own series
  return [...out]
}

/** The most kinds of log line one minute keeps; the rest count under `log.other`. */
const MAX_SIGNATURES_PER_MINUTE = 200

export interface SignatureCount { level: 'warn' | 'error'; n: number; sample: string }

export interface GaugeReaders {
  dataDir: string
  statfs?: (p: string) => Promise<{ bavail: number; bsize: number; blocks: number; bfree: number }>
  /** Bytes of it Walnut only keeps for a wake: free, for the alarm (wake-reserve.ts). */
  heldRoom?: (p: string) => Promise<number>
  fdCount?: () => Promise<number | null>
  memoryPressure?: () => 'normal' | 'warn' | 'critical' | null
  sshCertExpiring?: () => Promise<boolean | null>
  rssBytes?: () => number
  /** Bytes the process wrote to disk since this was last asked (null: the kernel does not say). */
  diskWrittenSinceLast?: () => Promise<number | null>
}

async function defaultFdCount(): Promise<number | null> {
  try {
    return (await fsp.readdir(process.platform === 'linux' ? '/proc/self/fd' : '/dev/fd')).length
  } catch { return null }
}

export class MinuteCollector {
  private sums = new Map<string, number>()
  private maxes = new Map<string, number>()
  private sticky = new Map<string, number>()
  private sigs = new Map<string, SignatureCount>()
  private warns = 0
  private errors = 0
  private untap: Array<() => void> = []

  constructor(private readonly readers: GaugeReaders) {}

  /** Attach the taps. */
  start(): void {
    this.untap.push(addObserveTap((name, value, labels) => this.observe(name, value, labels)))
    setLogLevelTap((level, subsystem, message) => this.logLine(level, subsystem, message))
    this.untap.push(() => setLogLevelTap(null))
  }

  stop(): void {
    for (const u of this.untap.splice(0)) u()
  }

  observe(name: string, value: number, labels: Record<string, string> | undefined): void {
    if (COUNTERS.has(name)) {
      const k = seriesKeyOf(name, labels)
      this.sums.set(k, (this.sums.get(k) ?? 0) + value)
      return
    }
    const mk = maxKeyOf(name, labels)
    if (mk) {
      const prev = this.maxes.get(mk)
      if (prev === undefined || value > prev) this.maxes.set(mk, value)
    }
  }

  logLine(level: 'warn' | 'error' | 'fatal', subsystem: string, message: string): void {
    const lvl = level === 'warn' ? 'warn' : 'error'
    if (lvl === 'warn') this.warns++
    else this.errors++
    let key = signatureKey(subsystem, message)
    if (!this.sigs.has(key) && this.sigs.size >= MAX_SIGNATURES_PER_MINUTE) key = 'log.other'
    const s = this.sigs.get(key)
    if (s) {
      s.n++
      if (lvl === 'error') s.level = 'error'
    } else {
      this.sigs.set(key, { level: lvl, n: 1, sample: `${subsystem}: ${String(message).slice(0, 300)}` })
    }
  }

  /** A gauge another module sets; it rides every row until set again. */
  setGauge(key: string, value: number | null): void {
    if (value === null || !Number.isFinite(value)) this.sticky.delete(key)
    else this.sticky.set(key, value)
  }

  /** The gauges set by other modules, by key. */
  gaugeKeys(): string[] {
    return [...this.sticky.keys()]
  }

  /**
   * Close the minute starting at `t`: the row, and the log kinds counted in it.
   * `extra` adds gauges the engine owns (restarts, shutdown cut-offs).
   */
  async closeMinute(t: number, extra: Record<string, number> = {}): Promise<{ row: MinuteRow; sigs: Map<string, SignatureCount> }> {
    const v: Record<string, number> = {}
    for (const [k, n] of this.sums) v[k] = n
    for (const [k, n] of this.maxes) v[k] = round(n)
    for (const [k, n] of this.sticky) v[k] = n
    v['log.warn'] = this.warns
    v['log.error'] = this.errors
    const sigs = this.sigs
    this.sums = new Map()
    this.maxes = new Map()
    this.sigs = new Map()
    this.warns = 0
    this.errors = 0
    Object.assign(v, extra, await this.readGauges())
    return { row: { t, v }, sigs }
  }

  private async readGauges(): Promise<Record<string, number>> {
    const r = this.readers
    const out: Record<string, number> = {}
    try {
      const st = await (r.statfs ?? ((p: string) => fsp.statfs(p)))(r.dataDir)
      const total = st.blocks * st.bsize
      if (total > 0) {
        const room = await (r.heldRoom ?? heldRoomBytes)(r.dataDir)
        const free = st.bavail * st.bsize + room
        out['disk.free_gb'] = round(free / GiB)
        // df's used %: used / (used + available to a user)
        const used = (st.blocks - st.bfree) * st.bsize - room
        out['disk.used_pct'] = round((used / (used + free)) * 100)
      }
    } catch { /* no disk reading this minute */ }
    try {
      const fd = await (r.fdCount ?? defaultFdCount)()
      if (fd !== null) out['process.fd'] = fd
    } catch { /* none */ }
    try {
      const lvl = r.memoryPressure?.() ?? null
      if (lvl) out['memory.pressure'] = lvl === 'critical' ? 2 : lvl === 'warn' ? 1 : 0
    } catch { /* none */ }
    try {
      const exp = await r.sshCertExpiring?.()
      if (exp !== null && exp !== undefined) out['ssh.cert.expiring'] = exp ? 1 : 0
    } catch { /* none */ }
    try {
      const bytes = await (r.diskWrittenSinceLast ?? processDiskBytesWrittenSinceLast)()
      if (bytes !== null) {
        out[DISK_WRITTEN_METRIC] = round(bytes / (1024 * 1024))
        // A burst says what it wrote while it can still be seen (disk-burst.ts); never waited for here.
        // Only for this process's own count: a reader handed in (a test's) is no minute of this process.
        // The first reading is the process's whole life (its start's writes), not a minute.
        if (!r.diskWrittenSinceLast && !lastDiskReadingWasFirst()) void noteDiskMinute(bytes).catch(() => {})
      }
    } catch { /* none */ }
    try {
      out['process.rss_mb'] = Math.round((r.rssBytes ?? (() => process.memoryUsage.rss()))() / (1024 * 1024))
    } catch { /* none */ }
    return out
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10
}

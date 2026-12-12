/**
 * Every signal this process sends is logged with what it reached: the target's start time and
 * command line, read before the signal goes out, and the code that sent it.
 *
 * 2026-12-10 to 12-12, a dev host: five Claude CLIs Walnut ran ended on a SIGTERM that no stop of
 * Walnut's asked for (no stop or idle reap logged, no OOM, no update; their debug logs show the
 * CLI's own graceful shutdown). Nothing on the host records who sends a signal, so the sender
 * could not be named. With this, a signal the process manager sends to a pid that is no longer
 * its own (a recorded id the kernel has since given to a CLI) shows in its log as `signal sent`
 * with that CLI's command line and the stack that sent it; a CLI that ends on a signal with no
 * such line was signalled by another process.
 *
 * It wraps `process.kill` once per process (installSignalAudit), so every caller is covered,
 * whatever helper it goes through. Existence probes (signal 0) are not logged. Only Linux has the
 * target read (two small /proc files); elsewhere the line names the pid and the stack only.
 */

type Log = (level: string, msg: string, data?: Record<string, unknown>) => void

export interface SignalAuditDeps {
  readFileSync: (p: string, enc: 'utf-8') => string
  platform: string
  log: Log
  now?: () => number
}

/** What a pid names right now: its start time (clock ticks since boot), parent, group and command line. */
export interface SignalTarget {
  startTime: string | null
  ppid: number | null
  pgid: number | null
  command: string | null
}

const COMMAND_MAX = 200
/** More lines than this in a minute are counted, not written (a loop that signals). */
const LINES_PER_MINUTE = 120
const AUDITED = Symbol.for('walnut.signal-audit')

/** Linux: /proc/<pid>/stat fields after the command (which may hold spaces and parens), and its cmdline. */
export function readSignalTarget(pid: number, deps: Pick<SignalAuditDeps, 'readFileSync' | 'platform'>): SignalTarget | null {
  if (deps.platform !== 'linux' || !Number.isSafeInteger(pid) || pid <= 0) return null
  let stat: string
  try { stat = deps.readFileSync(`/proc/${pid}/stat`, 'utf-8') } catch { return null }
  const close = stat.lastIndexOf(')')
  if (close < 0) return null
  // After "pid (comm) ": state(3) ppid(4) pgrp(5) ... starttime(22).
  const f = stat.slice(close + 2).trim().split(/\s+/)
  const num = (s: string | undefined) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : null)
  let command: string | null = null
  try {
    command = deps.readFileSync(`/proc/${pid}/cmdline`, 'utf-8').split('\0').filter(Boolean).join(' ').slice(0, COMMAND_MAX) || null
  } catch { /* gone in between */ }
  return { startTime: f[19] ?? null, ppid: num(f[1]), pgid: num(f[2]), command }
}

/** The frames of the code that called process.kill, this module's own left out. */
function callerFrames(): string[] {
  const stack = new Error().stack ?? ''
  return stack.split('\n').slice(1)
    .map((l) => l.trim().replace(/^at /, ''))
    .filter((l) => l && !l.includes('daemon-signal-audit'))
    .slice(0, 4)
}

/**
 * Wrap `proc.kill` so every signal it sends (not the 0 probe) is logged. Once per process: a second
 * call (a runtime started again in the same server) changes nothing.
 */
export function installSignalAudit(proc: { kill: (pid: number, signal?: string | number) => boolean }, deps: SignalAuditDeps): boolean {
  const holder = proc as unknown as Record<symbol, unknown>
  if (holder[AUDITED]) return false
  const original = proc.kill.bind(proc)
  const now = deps.now ?? Date.now
  let windowStart = 0
  let lines = 0
  let dropped = 0
  const audited = (pid: number, signal?: string | number): boolean => {
    if (signal === 0 || signal === '0') return original(pid, signal)
    const target = readSignalTarget(Math.abs(pid), deps)
    const sig = signal ?? 'SIGTERM'
    let error: string | undefined
    try {
      return original(pid, signal)
    } catch (err) {
      error = (err as NodeJS.ErrnoException).code ?? String(err)
      throw err
    } finally {
      try {
        const t = now()
        if (t - windowStart >= 60_000) {
          if (dropped > 0) deps.log('warn', 'signal sent: lines not written in the last minute', { dropped })
          windowStart = t; lines = 0; dropped = 0
        }
        if (++lines <= LINES_PER_MINUTE) {
          deps.log('info', 'signal sent', {
            pid: Math.abs(pid), group: pid < 0, signal: sig, ...(error ? { error } : {}),
            target, by: callerFrames(),
          })
        } else dropped++
      } catch { /* the log never stops a signal */ }
    }
  }
  proc.kill = audited
  holder[AUDITED] = true
  return true
}

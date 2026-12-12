/**
 * Every signal this process sends through `process.kill` is logged with what it reached: the
 * target's start time, read before the signal goes out, and the code that sent it; its command
 * line follows in a second line, read after.
 *
 * 2026-12-10 to 12-12, a dev host: five Claude CLIs Walnut ran ended on a SIGTERM that no stop of
 * Walnut's asked for (no stop or idle reap logged, no OOM, no update; their debug logs show the
 * CLI's own graceful shutdown). Nothing on the host records who sends a signal, so the sender
 * could not be named. With this, a signal the process manager sends to a pid that is no longer
 * its own (a recorded id the kernel has since given to a CLI) shows in its log as `signal sent`
 * with that process's start time and the stack that sent it.
 *
 * What it covers: every call of `process.kill` in this process after installSignalAudit, whatever
 * helper it goes through. What it does not: `ChildProcess.kill` and the timeouts of `execFile` or
 * `spawn` (Node signals those children itself, not through `process.kill`), anything sent before
 * the install or by another process (the process manager being replaced during a handover, a
 * shell command, a test runner). So a CLI that ends on a signal with no line naming its pid and
 * start time was signalled by one of those, not by a `process.kill` here.
 *
 * Before the signal only /proc/<pid>/stat and /proc/<pid>/status are read (readProcStartTime, the
 * one start-time reader: status tells a thread from a process): neither waits on the target, where
 * /proc/<pid>/cmdline takes the target's memory lock and can hang on a process stuck in the
 * kernel, the kind a stop signals. The command line is read
 * asynchronously after the signal, off the event loop, with credentials masked (a reused pid's
 * argv may hold a token). Existence probes (signal 0) are not logged. Linux only for the target;
 * elsewhere the line names the pid and the stack.
 */
import { withoutCredentials } from '../core/credential-text.js'
import { readProcStartTime } from './daemon-core.js'

type Log = (level: string, msg: string, data?: Record<string, unknown>) => void

export interface SignalAuditDeps {
  fs: { readFileSync: (p: string, enc: 'utf-8') => string; existsSync: (p: string) => boolean }
  /** Asynchronous read of a small file (the target's command line, after the signal). */
  readFile: (p: string) => Promise<string>
  platform: string
  log: Log
  now?: () => number
}

const COMMAND_MAX = 200
const FRAMES = 8
/** More lines than this in a minute are counted, not written (a loop that signals). */
const LINES_PER_MINUTE = 120
const AUDITED = Symbol.for('walnut.signal-audit')

/** The audit's state on the process: the deps a later runtime in the same process replaces. */
interface AuditState { deps: SignalAuditDeps }

/** A target's start time (clock ticks since boot, `thread-of-<tgid>` for a thread), Linux only. */
export function signalTargetStartTime(pid: number, deps: Pick<SignalAuditDeps, 'fs' | 'platform'>): string | null {
  if (deps.platform !== 'linux' || !Number.isSafeInteger(pid) || pid <= 0) return null
  try {
    return readProcStartTime(deps.fs as Parameters<typeof readProcStartTime>[0], pid) ?? null
  } catch { return null }
}

/** A /proc cmdline as one line, credentials masked, at most COMMAND_MAX characters. */
export function commandLineText(raw: string): string | null {
  const joined = raw.split('\0').filter(Boolean).join(' ')
  return joined ? withoutCredentials(joined).slice(0, COMMAND_MAX) : null
}

/**
 * Wrap `proc.kill` so every signal it sends (not the 0 probe) is logged. Once per process: a later
 * call (a runtime started again in the same server) only hands the audit its own log, so the lines
 * go to the runtime that runs now, never to a stopped one's sink.
 */
export function installSignalAudit(proc: { kill: (pid: number, signal?: string | number) => boolean }, deps: SignalAuditDeps): boolean {
  const holder = proc as unknown as Record<symbol, AuditState | undefined>
  const installed = holder[AUDITED]
  if (installed) { installed.deps = deps; return false }
  const state: AuditState = { deps }
  const original = proc.kill.bind(proc)
  let windowStart = 0
  let lines = 0
  let dropped = 0
  const audited = (pid: number, signal?: string | number): boolean => {
    if (signal === 0 || signal === '0') return original(pid, signal)
    const d = state.deps
    const target = Math.abs(pid)
    const startTime = signalTargetStartTime(target, d)
    // The frames of the code that called kill, this wrapper left out (named, so it holds in the
    // compiled binary too, where file names are gone).
    const trace: { stack?: string } = {}
    try { Error.captureStackTrace(trace, audited) } catch { /* no stack */ }
    const sig = signal ?? 'SIGTERM'
    let error: string | undefined
    try {
      return original(pid, signal)
    } catch (err) {
      error = (err as NodeJS.ErrnoException).code ?? String(err)
      throw err
    } finally {
      try {
        const t = (d.now ?? Date.now)()
        if (t - windowStart >= 60_000) {
          if (dropped > 0) d.log('warn', 'signal sent: lines not written in the last minute', { dropped })
          windowStart = t; lines = 0; dropped = 0
        }
        if (++lines <= LINES_PER_MINUTE) {
          const by = (trace.stack ?? '').split('\n').slice(1).map((l) => l.trim().replace(/^at /, '')).filter(Boolean).slice(0, FRAMES)
          d.log('info', 'signal sent', { pid: target, group: pid < 0, signal: sig, ...(error ? { error } : {}), startTime, by })
          if (startTime && !error) {
            d.readFile(`/proc/${target}/cmdline`).then((raw) => {
              const command = commandLineText(raw)
              if (command) d.log('info', 'signal sent: target command line', { pid: target, startTime, command })
            }, () => { /* gone since */ })
          }
        } else dropped++
      } catch { /* the log never stops a signal */ }
    }
  }
  proc.kill = audited
  holder[AUDITED] = state
  return true
}

/**
 * A `host_exec` run's id, chosen by the CALLER before the call leaves this process.
 *
 * 2026-11-03: a session on another host called host_exec on the Mac; under load the
 * Mac's answer missed the gateway's 20 s and the call came back
 * `hub_timeout: primary server timed out`, with no job id, although the command had
 * started there. Its output was lost and host_exec_read had nothing to read. With the
 * id picked here and sent as `job_id`, the server runs the job under it (and answers
 * a second call with the same id from the same task with that run, never a new one),
 * so a lost answer still leaves an id to read.
 *
 * Used by every client that sends an op: the `walnut` CLI and the MCP stdio server on
 * any host (wn-cli.ts, walnut-mcp-stdio.ts, bundled into the daemon; the source twin's
 * small CLI mirrors it), and the Mac's own CLI (src/commands/tools.ts). A Walnut server
 * older than the field refuses it as an unknown key before anything runs (refusedRunId):
 * the client then calls once more without it, and that server picks the id.
 *
 * `hub_unreachable` is not a lost answer: the call never reached the server, so nothing
 * ran (awayLines says so, and that a job started before keeps running).
 */
import { randomUUID } from 'node:crypto'

/** Ops whose run a lost answer must not lose: the op, its id field, and the op that reads the run. */
const RUN_OPS: Record<string, { field: string; prefix: string; read: string; copy?: true }> = {
  host_exec: { field: 'job_id', prefix: 'hx-', read: 'host_exec_read' },
  host_exec_pinned: { field: 'job_id', prefix: 'hx-', read: 'host_exec_read' },
  // A copy between two hosts runs on the server (core/hosts/host-copy.ts), so its read names no host.
  host_copy: { field: 'copy_id', prefix: 'hc-', read: 'host_copy_result', copy: true },
}

/**
 * A write the caller made idempotent by its own run id: host_exec and host_exec_pinned with a
 * `job_id` set. The server answers a repeated id with the run it already has, and a target daemon
 * refuses a duplicate id with `job_exists` (its on-disk recall) after a restart, so the same call
 * under the same id may go to a later server run, or be sent again after a lost answer, without a
 * second run. Never a copy (`copy`): its id lives only in the server's memory.
 * The one place both sides read: the daemon's relay (gateway-core.ts relayMayResendTo) and the
 * session clients' lost-call rule (lost-call-follow.ts recoverLostCall).
 */
export function idempotentByRunId(name: string | undefined, args: Record<string, unknown> | undefined): boolean {
  if (typeof name !== 'string' || !Object.hasOwn(RUN_OPS, name)) return false
  const op = RUN_OPS[name]
  if (op.copy) return false
  const given = args?.[op.field]
  return typeof given === 'string' && given.length > 0
}

/** The ops whose calls carry a caller-picked run id (callerRunId writes it). */
export const RUN_ID_OPS: readonly string[] = Object.keys(RUN_OPS)

/**
 * The body fields that hold a caller-picked run id: a new one on every call of the same request, so a
 * repeat count of a refusal leaves them out (handled-failure.ts requestPrint).
 */
export const RUN_ID_FIELDS: ReadonlySet<string> = new Set(Object.values(RUN_OPS).map((o) => o.field))

/** The ops `idempotentByRunId` may say yes for (the guard test reads this list). */
export const RUN_ID_IDEMPOTENT_OPS: readonly string[] = Object.entries(RUN_OPS).filter(([, o]) => !o.copy).map(([n]) => n)

/** The run's id for this call (the caller's own when it gave one), written into `args`; null for an op with none. */
export function callerRunId(name: string, args: Record<string, unknown>, newId: () => string = randomUUID): string | null {
  const op = Object.hasOwn(RUN_OPS, name) ? RUN_OPS[name] : undefined
  if (!op) return null
  const given = args[op.field]
  if (typeof given === 'string' && given) return given
  const id = `${op.prefix}${newId()}`
  args[op.field] = id
  return id
}

/**
 * Whether `message` is a Walnut server refusing the run id as an unknown argument (one older
 * than it): nothing ran, and the same call without the id is what that server takes.
 */
export function refusedRunId(name: string, message: string): boolean {
  const op = Object.hasOwn(RUN_OPS, name) ? RUN_OPS[name] : undefined
  if (!op || !message.includes(`Invalid arguments for ${name}:`)) return false
  return new RegExp(`Unrecognized keys?: [^;]*"${op.field}"`).test(message)
}

/** The ops whose jobs keep running while the server is away: host_exec_read, _stop and _list name a job or a host. */
const JOB_OPS = new Set(['host_exec_read', 'host_exec_stop', 'host_exec_list'])

/**
 * What a caller is told when its call never left: the server could not be reached (`hub_unreachable`),
 * or this host's daemon socket refused the connection (`missed` names it). Nothing ran, and jobs
 * started before still run. Every op's answer ends with the detour line.
 */
export function awayLines(name: string, args: Record<string, unknown>, missed = 'the Walnut server'): string[] {
  return [...runAwayLines(name, args, missed), detourLine(name)]
}

function runAwayLines(name: string, args: Record<string, unknown>, missed: string): string[] {
  const host = String(args.host ?? 'that host')
  const short = missed === 'the Walnut server' ? 'the server' : missed
  if (Object.hasOwn(RUN_OPS, name) && RUN_OPS[name].copy) return [`walnut: ${name} did not reach ${missed}, so nothing was copied; call it again once ${short} answers.`]
  if (Object.hasOwn(RUN_OPS, name)) return [`walnut: ${name} did not reach ${missed}, so nothing ran on ${host}; call it again once ${short} answers.`]
  if (!JOB_OPS.has(name)) return []
  const log = typeof args.job_id === 'string' ? ` (host-exec/${args.job_id}.log)` : ''
  return [`walnut: a job host_exec already started on ${host} keeps running meanwhile, and its log stays in your task's directory there${log}; read it once ${short} answers.`]
}

/**
 * The one line that keeps an agent off Walnut's files while an op is out of reach (2026-11-26,
 * issue #23: an agent whose mail ops answered hub_unreachable read the mail cache with shell, and
 * the mail it read came with no untrusted-data frame). Said where the agent decides it.
 */
export function detourLine(name: string): string {
  return `walnut: do not get what ${name} gives another way meanwhile (Walnut's database, cache or data files, curl to its HTTP routes): `
    + 'that skips its checks, and mail or other outside text would reach you without its untrusted-data frame. If it stays unreachable, tell the user so.'
}

/**
 * When a session's daemon got no op list from its Walnut server: plugin ops (mail, calendar) live
 * there only, so their absence from a list says nothing about whether they exist.
 */
export function catalogAwayLines(): string[] {
  return [
    "walnut: this session's Walnut server did not answer, so a plugin's ops (mail, calendar and others) are missing from this list, not absent: their account may well be set up.",
    detourLine('a plugin op'),
  ]
}

/** A socket error from before the request was written (nothing listens there): the call never left. */
export function neverSent(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EACCES' || code === 'ENOTSOCK'
}

/**
 * The request went out and its socket broke with no answer: this host's Walnut stopped or died under
 * it (a deploy on the leader's own machine, an update of a host's). The call may have run, as one that
 * comes back `hub_timeout` may, so it is recovered by the same rule (lost-call-follow.ts). Not a call
 * its caller cancelled, nor one whose whole time ran out (`NO_REPLY`: no wait is left to follow it in).
 */
export function brokeAfterSend(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return !neverSent(err) && code !== 'cancelled' && code !== NO_REPLY
}

/** The code of a request whose own time ran out with no answer (wn-cli.ts WalnutCliTimeoutError). */
export const NO_REPLY = 'NO_REPLY'
/** The code of a line the host call entry took whose answer was lost: it was sent (neverSent says no). */
export const ENTRY_LOST = 'ENTRY_LOST'
/** The code of an answer on the gateway's socket that could not be read. */
export const BAD_ANSWER = 'BAD_ANSWER'

/**
 * Of what brokeAfterSend counts, the gateway's own socket ended, so the process manager that held the
 * call's relay went with it. Not a lost call entry (it may be another process than the manager) nor an
 * answer that could not be read (the manager is there): their relay may still be on its way.
 */
export function gatewayEnded(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return brokeAfterSend(err) && code !== ENTRY_LOST && code !== BAD_ANSWER
}

/** Take the run id back out of `args` (for a server older than it, which refused it). */
export function dropRunId(name: string, args: Record<string, unknown>): void {
  if (Object.hasOwn(RUN_OPS, name)) delete args[RUN_OPS[name].field]
}

/** Single-quoted for a POSIX shell. */
function shellWord(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * What a caller is told when the call's answer did not come back (`hub_timeout`, its own
 * timeout, a socket that closed): the run may have started, under this id, and how to read it.
 */
export function lostRunLines(name: string, args: Record<string, unknown>, runId: string): string[] {
  const op = Object.hasOwn(RUN_OPS, name) ? RUN_OPS[name] : undefined
  if (!op) return []
  if (op.copy) {
    return [
      `walnut: ${name} may have started as copy ${runId}: do not start it again. Read it first:`,
      `  walnut tools call ${op.read} ${shellWord(JSON.stringify({ [op.field]: runId, wait_ms: 10_000 }))}`,
      `walnut: (if that read says unknown_copy, the copy never reached the Walnut server: call ${name} again)`,
    ]
  }
  // A call that waited for something: the read waits for the same, over the run's output from its
  // start (2026-11-05 review: the read without it waited for the job's end, not the line).
  const waited = args.wait_for && typeof args.wait_for === 'object' ? { offset: 0, wait_for: args.wait_for } : null
  const waitMs = waited && typeof args.wait_ms === 'number' && args.wait_ms > 0 ? Math.min(args.wait_ms, 600_000) : 10_000
  const read = JSON.stringify({ host: args.host, [op.field]: runId, ...(waited ?? {}), wait_ms: waitMs })
  return [
    `walnut: ${name} may have started on ${String(args.host)} as job ${runId}: do not run it again. Read it first:`,
    `  walnut tools call ${op.read} ${shellWord(read)}`,
    // unknown_job is final (2026-11-22: a loop read a job that never reached the Mac 80 times): the
    // step that converges is the same call with its id, which answers the run or runs it once.
    `walnut: (if that read says unknown_job, the run never reached ${String(args.host)} and no later read finds it: stop reading, and send this ${name} call again with "${op.field}":"${runId}", which runs it at most once; host_exec_list ${shellWord(JSON.stringify({ host: args.host }))} lists this task's jobs there)`,
  ]
}

/** The signals a caller stops a CLI with: its own timeout (SIGTERM), a ^C, a closed terminal. */
const STOP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const
type StopSignal = typeof STOP_SIGNALS[number]
/** The part of `process` namedOnSignal uses (a test hands a stand-in). */
export interface SignalProc {
  once(sig: StopSignal, fn: () => void): unknown
  removeListener(sig: StopSignal, fn: () => void): unknown
  kill(pid: number, sig: StopSignal): unknown
  pid: number
}

/**
 * While a run's call is out, a stop signal prints the lines that name the run (lostRunLines)
 * before the process ends by that signal, as a lost answer does (2026-11-04 review: a CLI its
 * caller's timeout stopped printed nothing, and its job was found only through host_exec_list).
 * Returns what takes the handlers off once the call has its answer.
 */
export function namedOnSignal(name: string, args: Record<string, unknown>, runId: string | null,
  write: (text: string) => void = (t) => { process.stderr.write(t) }, proc: SignalProc = process as unknown as SignalProc): () => void {
  if (!runId) return () => {}
  return linesOnSignal(lostRunLines(name, args, runId), write, proc)
}

/** The same for any lines (a lost call's, while the CLI follows it with op_result). */
export function linesOnSignal(lines: readonly string[],
  write: (text: string) => void = (t) => { process.stderr.write(t) }, proc: SignalProc = process as unknown as SignalProc): () => void {
  if (!lines.length) return () => {}
  const handlers = STOP_SIGNALS.map((sig) => [sig, () => { write(`${lines.join('\n')}\n`); off(); proc.kill(proc.pid, sig) }] as const)
  const off = () => { for (const [sig, fn] of handlers) proc.removeListener(sig, fn) }
  for (const [sig, fn] of handlers) proc.once(sig, fn)
  return off
}

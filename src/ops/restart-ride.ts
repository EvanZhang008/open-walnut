/**
 * A read the Walnut server's own restart cut short, sent again to the next server.
 *
 * A server that begins its stop (a deploy, an update) answers the host calls it still holds
 * 503 `server_restarting` (core/hosts/host-exec-target.ts hostAwayError): the host is fine, only
 * this server is going. A call relayed by a host's daemon is held by that daemon for the next
 * server (providers/gateway-core.ts relayWaitsOutServerStop); a call that reached the server over
 * HTTP itself (a Mac session's `walnut tools call`, `open-walnut mcp`) got that answer as final.
 * 2026-12-01: in the day after that answer shipped, 75 host_exec_read long-polls were cut at 31 of
 * 33 restarts of one Mac's server; 53 of them had come over HTTP and ended server_restarting, each
 * a read the next server would have answered seconds later.
 *
 * An op tagged readonly answered that way waits for the next server and goes again, within
 * RESTART_READ_RIDE_MS of the answer: running a read twice changes nothing. Its own wait
 * (`wait_ms`) is cut by the time already spent, so the call ends when its caller expects.
 * A write is answered as it was: the next server would run it a second time. A server too old
 * to say server_restarting (it said host_offline) is answered as before.
 *
 * Client processes only (the CLI, the MCP servers): inside a server an op's self-call must pass
 * the answer on, so the daemon that relayed it can hold it for the next server.
 */
import { executeOp, type ExecuteOpOptions, type OpOutcome } from './executor.js'
import { getOp, type WalnutOp } from './registry.js'
import { waitThroughRestart } from '../lib/wait-through-restart.js'

/** The error code a stopping server answers a call it cut short with. */
export const SERVER_RESTARTING_CODE = 'server_restarting'

/** How long after the restart answer a read waits for the next server (a deploy is down 7 to 60 s). */
export const RESTART_READ_RIDE_MS = 60_000

/** Ops a caller may send again across a server restart: the ones tagged readonly. */
export function ridesServerRestart(op: Pick<WalnutOp, 'tags'> | undefined): boolean {
  return op?.tags.readonly === true
}

/** The server said it is restarting and cut this call short. */
export function restartingAnswer(r: OpOutcome): boolean {
  return !r.ok && r.code === SERVER_RESTARTING_CODE
}

/**
 * While the next server comes up: the stopping one says so again, nothing listens yet, or the
 * stopping one closed the connection under the call. Only asked once a server said it restarts.
 */
function notBackYet(r: OpOutcome): boolean {
  return !r.ok && (restartingAnswer(r) || r.unreachable === true || (r.lost === true && r.result === undefined))
}

/**
 * How long a read waits when its call names no wait_ms, where the op's schema gives no default
 * (the server's own): a resend waits only what is left of it (argsWithWaitLeft). Every readonly
 * op that waits names its default here or in its schema (tests/ops/restart-ride.test.ts).
 */
const SERVER_DEFAULT_WAIT_MS: Record<string, (args: Record<string, unknown>) => number> = {
  // core/hosts/host-exec-jobs.ts readOn: no wait without wait_for, HOST_WAIT_MAX_MS with it.
  host_exec_read: (args) => args.wait_for !== undefined ? 60_000 : 0,
  // core/hosts/host-copy.ts copyResult: HOLD_MAX_MS.
  host_copy_result: () => 60_000,
  // core/hosts/host-mcp.ts hostMcpResult: no wait.
  host_mcp_result: () => 0,
}

/** The wait a call of `op` gets when it names none: the server's default, else its schema's, else unknown. */
export function defaultWaitMs(op: Pick<WalnutOp, 'name' | 'input'> | undefined, args: Record<string, unknown>): number | undefined {
  if (!op) return undefined
  const own = SERVER_DEFAULT_WAIT_MS[op.name]
  if (own) return own(args)
  const parsed = op.input.wait_ms?.safeParse(undefined)
  return parsed?.success && typeof parsed.data === 'number' ? parsed.data : undefined
}

/**
 * The call's wait less the time it already waited (never below 0): its own wait_ms, or with none
 * the wait it gets by default (`defaultMs`), so a resend never waits a whole default again.
 */
export function argsWithWaitLeft(args: Record<string, unknown>, spentMs: number, defaultMs?: number): Record<string, unknown> {
  const given = args.wait_ms
  const wait = typeof given === 'number' && Number.isFinite(given) ? given : given === undefined ? defaultMs : undefined
  if (wait === undefined || (given === undefined && wait <= 0)) return args
  return { ...args, wait_ms: Math.max(0, Math.round(wait - Math.max(0, spentMs))) }
}

export interface RestartRideDeps {
  execute?: typeof executeOp
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** The one line a person's terminal reads while it waits (never a script's captured output). */
  say?: (line: string) => void
  rideMs?: number
  /** This process's environment: a trigger check's call (WALNUT_CHECK_TOKEN) never rides. */
  env?: NodeJS.ProcessEnv
}

/** A person's terminal only: a script or an agent's shell parses stderr with the answer. */
function sayToTerminal(line: string): void {
  if (process.stderr.isTTY === true) process.stderr.write(line + '\n')
}

/**
 * executeOp, with a read cut by the server's restart sent again to the next server
 * (ridesServerRestart, restartingAnswer), paced by the one wait-through-restart helper
 * (lib/wait-through-restart.ts). Ends with the next server's answer, or with the newest
 * answer when no server answered within the ride.
 *
 * Never inside a trigger check (WALNUT_CHECK_TOKEN): its own limit (30 s by default) would end the
 * check before the ride, and "check timed out" would count against it at every deploy, where the
 * restart answer at once reads as the server away (trigger-check-core.ts, server_away).
 */
export async function executeOpRidingRestart(
  name: string,
  args: Record<string, unknown>,
  options: ExecuteOpOptions,
  deps: RestartRideDeps = {},
): Promise<OpOutcome> {
  const execute = deps.execute ?? executeOp
  const now = deps.now ?? Date.now
  const startedAt = now()
  const first = await execute(name, args, options)
  const op = getOp(name)
  if (!restartingAnswer(first) || !ridesServerRestart(op)) return first
  if ((deps.env ?? process.env).WALNUT_CHECK_TOKEN?.trim()) return first
  const defaultMs = defaultWaitMs(op, args)
  const deadline = now() + (deps.rideMs ?? RESTART_READ_RIDE_MS)
  const away = waitThroughRestart({ who: `walnut ${name}`, say: deps.say ?? sayToTerminal, deadline, now, ...(deps.sleep ? { sleep: deps.sleep } : {}) })
  let newest = first
  while (now() < deadline) {
    await away.lost('the Walnut server is restarting')
    if (now() >= deadline) break
    // The same call id: a read runs again freely (executor.ts), and op_result still names it.
    newest = await execute(name, argsWithWaitLeft(args, now() - startedAt, defaultMs), options)
    if (!notBackYet(newest)) return newest
  }
  return newest
}

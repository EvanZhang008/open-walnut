/**
 * A call's `wait_ms`: the wait an op gets when its call names none, and what is left of it after
 * time already spent. One helper for every caller that sends a call again or cuts its wait: a read
 * ridden across a server restart (restart-ride.ts), a lost read sent again by its client
 * (providers/lost-call-follow.ts), and a hold cut to its caller's wait (hold-clamp.ts).
 *
 * No runtime imports: the `walnut` CLI and its MCP server bundle it (daemon version hash lists).
 */
import type { WalnutOp } from './registry.js'

/**
 * How long an op waits when its call names no wait_ms, where the op's schema gives no default
 * (the server's own): a resend waits only what is left of it (argsWithWaitLeft), and a hold is cut
 * from it (hold-clamp.ts). Every readonly op that waits names its default here or in its schema
 * (tests/ops/restart-ride.test.ts).
 */
const SERVER_DEFAULT_WAIT_MS: Record<string, (args: Record<string, unknown>) => number> = {
  // ops/engine-switch.ts: "default 25000", the route's own.
  task_move: () => 25_000,
  task_switch_engine: () => 25_000,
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
  const parsed = op.input.wait_ms?.safeParse(undefined)
  return clientDefaultWaitMs(op.name, args, parsed?.success && typeof parsed.data === 'number' ? parsed.data : undefined)
}

/**
 * The same for a client that carries no op schema (the `walnut` CLI, its MCP server): the server's
 * own default, else the schema default it has (the MCP server's catalog), else unknown.
 */
export function clientDefaultWaitMs(name: string, args: Record<string, unknown>, schemaDefault?: number): number | undefined {
  const own = SERVER_DEFAULT_WAIT_MS[name]
  return own ? own(args) : schemaDefault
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

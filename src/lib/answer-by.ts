/**
 * When the caller of this request stops waiting for its answer (epoch ms, this
 * server's clock), so work that holds an answer can let go in time.
 *
 * 2026-11-03: a session on another host called host_exec on the Mac. Its call
 * crossed the host's gateway, which gives up at 20 s (gateway-core.ts
 * GATEWAY_HUB_TIMEOUT_MS), and came back `hub_timeout` at exactly 20 s, with no
 * job id, although host_exec holds a relayed answer for 14 s. The 14 s ran from
 * the start of host_exec; the way in (the relay frame, the op executor's loopback
 * call, the route) and the way back were not counted, and at load ~150 they took
 * the other 6 s. Now the relay notes when the request reached this server, the op
 * executor's self-call carries it as a header, and the route runs its work in this
 * scope, so a hold measures against the caller's real deadline.
 *
 * The header only ever SHORTENS a hold: a caller that sends a wrong one only cuts
 * its own answer short. Values outside a sane window are ignored.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export const ANSWER_BY_HEADER = 'x-walnut-answer-by'

/**
 * The longest one HTTP call to Walnut may hold before its route answers. The client runtimes cut a
 * request on their own clocks, whatever its signal says: Bun's fetch at 360 s, Node's (undici) at
 * 300 s with no headers yet. So the answer-by this client sends is at most this far out, and a route
 * that waits (a host_exec_read with wait_for, a subagent's answer, a trigger test) answers
 * "still running, read again" in time, as it does through a host's gateway. 2026-12-03: reads
 * that asked to wait 10 minutes were cut at 360 140 ms and counted lost ("timed out after 660000ms").
 * Guard: tests/unit/ops/client-hold-cap.test.ts.
 */
export const CLIENT_HOLD_MAX_MS = 290_000

/** A deadline further out than this is no deadline worth honouring (the longest hold is 10 min). */
const MAX_AHEAD_MS = 15 * 60_000
/** One already this far gone is a stale or a wrong clock, not a caller still waiting. */
const MAX_BEHIND_MS = 60_000

/**
 * A deadline and whether the call it belongs to is still being answered. AsyncLocalStorage hands
 * the store to everything created inside the scope, a socket or a timer that lives on after the
 * call included (a link dialled inside a relayed call carries it into every later relay of that
 * host): `live` ends with the call, so such leftovers see no deadline (the test-run scope,
 * src/core/test-run.ts, does the same).
 */
interface Scope { at: number; live: () => boolean }

const ambient = new AsyncLocalStorage<Scope>()

function liveScope(): Scope | undefined {
  const scope = ambient.getStore()
  return scope && scope.live() ? scope : undefined
}

/**
 * Run `fn` with the caller's deadline `at` (no scope when undefined), for as long as `fn` runs (to
 * its promise's end). Inside a live scope the earlier deadline holds, unless `fresh`: a request that
 * arrives on its own (a gateway relay, an HTTP request) is answered by its own deadline only. A link
 * dialled inside call A runs every later relay of that host in A's context, and while A still runs
 * its deadline would cut B's answer short (2026-11-03 review).
 */
export function withAnswerBy<T>(at: number | undefined, fn: () => T, opts: { fresh?: boolean } = {}): T {
  if (at === undefined || !Number.isFinite(at)) return opts.fresh ? ambient.exit(fn) : fn()
  const outer = opts.fresh ? undefined : liveScope()
  let open = true
  const scope: Scope = { at: outer ? Math.min(outer.at, at) : at, live: () => open }
  let out: T
  try {
    out = ambient.run(scope, fn)
  } catch (err) {
    open = false
    throw err
  }
  if (out instanceof Promise) return out.finally(() => { open = false }) as T
  open = false
  return out
}

/** The deadline of the call this code runs for, or undefined (none, or that call was answered). */
export function ambientAnswerBy(): number | undefined {
  return liveScope()?.at
}

/** A header value as a deadline, or undefined when it is missing or not a sane one. */
export function parseAnswerBy(raw: unknown, now = Date.now()): number | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string' || !/^\d{10,16}$/.test(value.trim())) return undefined
  const at = Number(value.trim())
  return at >= now - MAX_BEHIND_MS && at <= now + MAX_AHEAD_MS ? at : undefined
}

/**
 * The header a self-call carries, so the route it reaches knows the deadline too: the earlier of
 * the ambient one and `own`, the moment this call itself stops waiting (the op executor's
 * `now + timeoutMs`). 2026-11-30: a card write waited on model reads whose caps added up past the
 * op call's 10 s, so the caller gave up on a write that went on; with its own deadline sent on
 * every call, every route knows when its caller stops waiting.
 */
export function answerByHeader(own?: number): Record<string, string> {
  const ambientAt = ambientAnswerBy()
  const at = ambientAt === undefined ? own : own === undefined ? ambientAt : Math.min(ambientAt, own)
  return at !== undefined && Number.isFinite(at) ? { [ANSWER_BY_HEADER]: String(Math.floor(at)) } : {}
}

/**
 * Run a route's handler under the deadline its request carries (ANSWER_BY_HEADER), answered by that
 * deadline only (`fresh`). Return the handler's promise from `fn`: the scope is live while it runs.
 *
 * `routeMs`: how long the route itself waits before it answers a timeout. A route with such a limit
 * passes it, and the earlier of the two holds. 2026-12-24: a decision letter waited on three model
 * reads of 6 s each while the model did not answer; the inbox route gave up at its own 12 s, which
 * the reads did not know, so its sender was told it failed 6 s before the letter was sent.
 */
export function withCallerAnswerBy<T>(headers: Record<string, string | string[] | undefined>, fn: () => T, routeMs?: number): T {
  const caller = parseAnswerBy(headers[ANSWER_BY_HEADER])
  const own = routeMs === undefined ? undefined : Date.now() + routeMs
  return withAnswerBy(caller === undefined ? own : own === undefined ? caller : Math.min(caller, own), fn, { fresh: true })
}

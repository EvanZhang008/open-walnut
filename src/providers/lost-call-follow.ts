/**
 * A Walnut call whose answer did not come back (`hub_timeout`): what it did, read with op_result
 * by its call id (src/lib/op-call-id.ts), and, when this machine slept while the call was out,
 * the same call sent again under that id, once.
 *
 * The resend is what the lost-call lines tell a model to do by hand ("send the same call with its
 * id; it runs at most once"), done for it in the one case where the loss says nothing about the
 * call: the machine slept under it. A copy under the same id waits for a run still going, gets a
 * kept answer again, or runs again with every write it makes answered by the applied-ops ledger
 * instead of applied twice (src/ops/op-calls.ts runOnce, src/web/middleware/op-id.ts). It goes only
 * after op_result answered with where the call stands, so only to a server that keeps call ids
 * (an older one, which has no op_result, would run a copy twice), and never for a call still
 * running at the end of the follow. 2026-11-28: a task_update and a trigger_delete sent in a dark
 * wake came back hub_timeout at the next one; op_result said `lost`, and the model's own resend
 * under the id answered "applied" from the ledger.
 *
 * Used by the session's MCP server (walnut-mcp-stdio.ts) and the `walnut` CLI (wn-cli.ts).
 */
import type { GatewayResponse } from './gateway-core.js'
import { armAwake, awakeStopwatch, sleptSince } from '../lib/awake-deadline.js'

/**
 * How long a call whose answer did not come back is followed through op_result before it reads as
 * lost, counted awake. 2026-11-20: brief_write took 9 to 18 s on a busy Mac, past the gateway's
 * 10 s, and came back as a failure although the write went through; read on, it answers what the
 * call really did.
 */
export const LOST_FOLLOW_MS = 30_000
const LOST_POLL_MS = 1_000

/** Where op_result said the call stands, with no answer kept to give: a copy under its id runs it once. */
const RESEND_STATES: ReadonlySet<string> = new Set(['lost', 'unknown', 'applied'])

export type LostRead =
  /** The call ended: what it answered. */
  | { kind: 'done'; resp: GatewayResponse }
  /** It ended with no answer kept (`lost`), or this server holds only its writes, or nothing of it. */
  | { kind: 'ended'; state: string }
  /** Still running at the end of the follow, its answer not ours to read, or no answer to the read. */
  | null

export interface LostFollowDeps {
  /** One op_result read of `callId`, answered within `ms`; throws when nothing answered. */
  read: (callId: string, ms: number) => Promise<GatewayResponse>
  followMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** What a call whose answer was lost did, read with op_result until it ended or the follow ran its time. */
export async function followLostCall(callId: string, deps: LostFollowDeps): Promise<LostRead> {
  const followMs = deps.followMs ?? LOST_FOLLOW_MS
  const pollMs = deps.pollMs ?? LOST_POLL_MS
  const sleep = deps.sleep ?? pause
  const waited = awakeStopwatch()
  for (;;) {
    let read: GatewayResponse | null = null
    // A read ends within what is left of the follow, and waits for a server only inside it.
    try { read = await deps.read(callId, Math.max(1, followMs - waited.ms())) } catch { /* the daemon away: read as lost */ }
    if (!read) return null
    if (read.ok) {
      const b = (read.result ?? {}) as { state?: unknown; ok?: unknown; result?: unknown; message?: unknown; answer_withheld?: unknown }
      // Its answer is not ours to read: only where it stands.
      if (b.answer_withheld) return null
      if (b.state === 'done' && b.ok === true) return { kind: 'done', resp: { ok: true, result: (b.result !== undefined ? b.result : read.result) as Record<string, unknown> } }
      if (b.state === 'done' && b.ok === false) {
        return { kind: 'done', resp: { ok: false, error: { code: 'internal', message: typeof b.message === 'string' && b.message ? b.message : 'the call ran and failed' } } }
      }
      if (typeof b.state === 'string' && RESEND_STATES.has(b.state)) return { kind: 'ended', state: b.state }
      if (b.state !== 'running') return null
    } else if (read.error.code !== 'hub_timeout') return null
    if (waited.ms() + pollMs > followMs) return null
    await sleep(pollMs)
  }
}

/**
 * The same call sent again under its own id (`resend`), once: only when op_result said it ended
 * with no answer kept and this machine slept since `startedAt` (armAwake when the call went out).
 * Null when it is not sent again.
 */
export async function resendAcrossSleep(read: LostRead, startedAt: number, resend: () => Promise<GatewayResponse>): Promise<GatewayResponse | null> {
  if (read?.kind !== 'ended' || sleptSince(startedAt) <= 0) return null
  try { return await resend() } catch { return null }
}

/**
 * A call whose answer was lost while this machine slept, followed and, if it ended unanswered, sent
 * again under its id (the CLI's whole recovery). Null when the machine did not sleep under it, or
 * nothing came of it: the loss is told as before.
 */
export async function recoverAcrossSleep(startedAt: number, callId: string, deps: LostFollowDeps & { resend: () => Promise<GatewayResponse> }): Promise<GatewayResponse | null> {
  if (sleptSince(startedAt) <= 0) return null
  const read = await followLostCall(callId, deps)
  if (read?.kind === 'done') return read.resp
  return resendAcrossSleep(read, startedAt, deps.resend)
}

/** When a call goes out: what resendAcrossSleep and recoverAcrossSleep measure the sleep from. */
export function callStarted(): number {
  return armAwake()
}

/**
 * A Walnut call whose answer did not come back (`hub_timeout`): what it did, read with op_result
 * by its call id (src/lib/op-call-id.ts), and, when this machine slept while the call was out,
 * the same call sent again under that id, once.
 *
 * The resend is what the lost-call lines tell a model to do by hand ("send the same call with its
 * id; it runs at most once"), done for it in the one case where the loss says nothing about the
 * call: the machine slept under it. A copy under the same id runs again with every write it makes
 * answered by the applied-ops ledger instead of applied twice (src/ops/op-calls.ts runOnce,
 * src/web/middleware/op-id.ts), but only a write the ledger holds an answer for. So it goes only when
 * the server says, in op_result, that nothing of the call can apply twice:
 *  - `lost` with `writes_sent: 0` (and so none unanswered): it wrote nothing, so running it again
 *    writes nothing twice. A call that wrote is never sent again, even with every write answered:
 *    a re-run reads the state its first run changed and may take another branch, whose write has
 *    another op id and applies (review, 2026-11-29); its loss is told as before;
 *  - `unknown` with `held_since` earlier than the call left (less RESEND_SKEW_MS for another host's
 *    clock): every call that reached that server since then is held, so this one never ran there.
 * Nothing else: not `running`, not `applied` (a restart forgot the call, and which of its writes were
 * sent), and never on a server that does not say so (an older one, which has neither field). A
 * re-run the caller named by id is never followed. 2026-11-28: a task_update and a trigger_delete
 * sent in a dark wake came back hub_timeout at the next one; op_result said `lost`, and the model's
 * own resend under the id answered "applied" from the ledger.
 *
 * Used by the session's MCP server (walnut-mcp-stdio.ts) and the `walnut` CLI (wn-cli.ts).
 */
import type { GatewayResponse } from './gateway-core.js'
import { armAwake, awakeStopwatch, sleptSince, type AwakeMark } from '../lib/awake-deadline.js'

/**
 * How long a call whose answer did not come back is followed through op_result before it reads as
 * lost, counted awake. 2026-11-20: brief_write took 9 to 18 s on a busy Mac, past the gateway's
 * 10 s, and came back as a failure although the write went through; read on, it answers what the
 * call really did.
 */
export const LOST_FOLLOW_MS = 30_000
const LOST_POLL_MS = 1_000

/** How far another host's clock may be off when `held_since` is judged against when a call left. */
export const RESEND_SKEW_MS = 10_000

export type LostRead =
  /** The call ended: what it answered. */
  | { kind: 'done'; resp: GatewayResponse }
  /** It ended with no answer kept (`lost`), or the server holds nothing of it (`unknown`), with what it said. */
  | { kind: 'ended'; state: 'lost' | 'unknown'; sent?: number; unanswered?: number; heldSince?: number }
  /** Still running at the end of the follow, forgotten by a restart, its answer not ours to read, or no answer to the read. */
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
      const b = (read.result ?? {}) as { state?: unknown; ok?: unknown; result?: unknown; message?: unknown; answer_withheld?: unknown; writes_sent?: unknown; writes_unanswered?: unknown; held_since?: unknown }
      // Its answer is not ours to read: only where it stands.
      if (b.answer_withheld) return null
      if (b.state === 'done' && b.ok === true) return { kind: 'done', resp: { ok: true, result: (b.result !== undefined ? b.result : read.result) as Record<string, unknown> } }
      if (b.state === 'done' && b.ok === false) {
        return { kind: 'done', resp: { ok: false, error: { code: 'internal', message: typeof b.message === 'string' && b.message ? b.message : 'the call ran and failed' } } }
      }
      if (b.state === 'lost') return { kind: 'ended', state: 'lost', ...(typeof b.writes_sent === 'number' ? { sent: b.writes_sent } : {}), ...(typeof b.writes_unanswered === 'number' ? { unanswered: b.writes_unanswered } : {}) }
      if (b.state === 'unknown') {
        const at = typeof b.held_since === 'string' ? Date.parse(b.held_since) : NaN
        return { kind: 'ended', state: 'unknown', ...(Number.isFinite(at) ? { heldSince: at } : {}) }
      }
      if (b.state !== 'running') return null
    } else if (read.error.code !== 'hub_timeout') return null
    if (waited.ms() + pollMs > followMs) return null
    await sleep(pollMs)
  }
}

/** The server says a copy of the call under its id applies nothing twice (the header's two cases). */
export function resendIsSafe(read: LostRead, startedAt: AwakeMark): boolean {
  if (read?.kind !== 'ended') return false
  if (read.state === 'lost') return read.sent === 0 && read.unanswered === 0
  return read.heldSince !== undefined && read.heldSince < startedAt.wall - RESEND_SKEW_MS
}

/**
 * The same call sent again under its own id (`resend`), once: only when this machine slept since
 * `startedAt` (callStarted when the call went out) and the server says it is safe (resendIsSafe).
 * Null when it is not sent again.
 */
export async function resendAcrossSleep(read: LostRead, startedAt: AwakeMark, resend: () => Promise<GatewayResponse>): Promise<GatewayResponse | null> {
  if (!sleptSince(startedAt) || !resendIsSafe(read, startedAt)) return null
  try { return await resend() } catch { return null }
}

/**
 * A call whose answer was lost while this machine slept, followed and, if it ended unanswered, sent
 * again under its id (the CLI's whole recovery). Null when the machine did not sleep under it, or
 * nothing came of it: the loss is told as before.
 */
export async function recoverAcrossSleep(startedAt: AwakeMark, callId: string, deps: LostFollowDeps & { resend: () => Promise<GatewayResponse> }): Promise<GatewayResponse | null> {
  if (!sleptSince(startedAt)) return null
  const read = await followLostCall(callId, deps)
  if (read?.kind === 'done') return read.resp
  return resendAcrossSleep(read, startedAt, deps.resend)
}

/** When a call goes out: what resendAcrossSleep and recoverAcrossSleep measure the sleep from. */
export function callStarted(): AwakeMark {
  return armAwake()
}

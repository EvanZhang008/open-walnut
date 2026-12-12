/**
 * The leader's relay of a led ask (led-asks.ts): an ask the cloud companion made while it led the
 * asking host stays the companion's for its whole life, so once the Mac leads that host again its
 * routes do not answer such an id from their own store. They relay the call to the companion's
 * door (`POST /bridge/approvals`, web/routes/bridge-approvals.ts) with this Mac's machine
 * credential, and hand back what the companion's store answered.
 *
 * Authority never moves: nothing here reads or writes an approval. What this file decides is only
 * how an answer that did not come is told to the asker:
 *
 *   nothing left this Mac, or the door refused before its store was touched (`notRun`)
 *       503 `owner_unreachable` with `notRun: true`. The asker's command waits it out and reads
 *       again (lib/wait-through-restart.ts NO_ANSWER_NOW_CODES); never a 404, which it would
 *       read as "the ask is gone" and withdraw.
 *   the call left and no answer came (a timeout, a broken connection, a proxy's 5xx page), or an
 *   answer came that cannot be read (a 2xx whose body is not the door's: it was cut on the way)
 *       503 `owner_unreachable` without `notRun`: it may have run. A consume answered so is
 *       never sent again by the CLI (cli-core.ts: exit 3, ask again).
 *   the companion's store says it has no such ask (404 `not_found`)
 *       410 `ask_lost`: definite. The companion lost its data, or the ask aged out there; the
 *       asker stops waiting and asks again. (For a test run's view, the 404 as it is.)
 *   anything else the store answered (the view, a wrong token, already used, changed)
 *       handed back as it is.
 *
 * Every call has a deadline: a wait holds at most as long as the companion's own wait
 * (APPROVAL_WAIT_MAX_MS) plus a margin, every other op LED_RELAY_OP_MS, and the two ops the asking
 * command sends under its own short deadline (a consume, a withdrawal) what their route has left
 * of it (web/routes/approvals-relay.ts LED_ASKER_CHAIN_MS).
 *
 * Whether the companion answers now is kept here, in memory (ledOwnerReach): every relay says so,
 * and a drain of its journal that finished does (core/companion-journal-drain.ts). The fence reads
 * it: a mirror this leader cannot refresh holds none of its own asks back (led-mirror-effects.ts).
 */
import { APPROVAL_WAIT_MAX_MS, type ApprovalRequester } from './types.js'
import type { CloudApprovalsReply } from '../cloud-ingest.js'

/** The ops a route relays, one per approvals route that names an id. */
export const LED_RELAY_OPS = ['get', 'wait', 'consume', 'cancel', 'answer'] as const
export type LedRelayOp = (typeof LED_RELAY_OPS)[number]

/**
 * Every op of the companion's door: the routes' ops, and `tell`, which no route relays: the leader
 * asks the companion's store for the one telling of an answer before it tells the asking session
 * (led-mirror-effects.ts; answered `{ first }`).
 */
export const LED_DOOR_OPS = [...LED_RELAY_OPS, 'tell'] as const
export type LedDoorOp = (typeof LED_DOOR_OPS)[number]

/** Who the Mac judged the caller to be, for the two ops whose store compares it (a consume, a withdrawal with no token). */
export type LedRelayRequester = Pick<ApprovalRequester, 'host' | 'taskId' | 'sessionId' | 'identity' | 'check'>

export interface LedRelayCall {
  op: LedDoorOp
  id: string
  token?: string
  wait_ms?: number
  reader?: string
  digest?: string
  detail?: string
  reason?: string
  decision?: string
  device?: { name: string; kind: string }
  requester?: LedRelayRequester
  /**
   * A `cancel` with no token and no asker: the leader's store made an ask (`id`) from the same
   * asking write (`askKeyHash`, ask-again.ts) whose answer from the companion was lost, so nobody
   * holds this ask's wait token (led-mirror-effects.ts). The companion's store withdraws it only
   * when the hash is the ask's own.
   */
  duplicateOf?: { id: string; askKeyHash: string }
  /**
   * A `cancel` with no token and no asker: this ask was asked again for the leader's own ask `id`
   * (core/approvals/supersedes.ts), and the leader, which holds that ask and checked the claim,
   * says which of the two stays. `kept`: the asking command waits on the leader's ask; the
   * companion's store withdraws this one only while no wait with its token was seen. `denied`: the
   * person denied the step on the leader. The store withdraws only an ask that names that very ask.
   */
  earlier?: { id: string; how: 'kept' | 'denied' }
  /** The viewer's test-run label (core/test-run.ts): a test run reads and answers only its own asks. */
  viewer?: string
}

export interface LedRelayAnswer { status: number; body: Record<string, unknown> }

/** How long a relayed op that holds nothing may take. */
export const LED_RELAY_OP_MS = 8_000
/** The read of the asking host's name before a consume (web/routes/approvals-relay.ts ownersNameOfHost). */
export const LED_RELAY_NAME_MS = 2_000
/** What a relayed wait gets on top of the companion's own hold. */
export const LED_RELAY_WAIT_MARGIN_MS = 4_000

export const OWNER_UNREACHABLE_CODE = 'owner_unreachable'
export const ASK_LOST_CODE = 'ask_lost'

const NOT_RUN_WORDS = 'This approval was asked on the cloud companion while it led the asking host, and only the companion answers it. Nothing was run here. Do not make a new ask: read this one again in a moment.'
const MAYBE_RAN_WORDS = 'This approval was asked on the cloud companion while it led the asking host, and only the companion answers it. The companion did not answer in time, so this call may or may not have reached it. Do not make a new ask: read this one again in a moment.'

/** The ask's owner did not answer. `ran: 'no'`: proven that nothing ran there. */
export function ownerUnreachable(ran: 'no' | 'unknown'): LedRelayAnswer {
  return ran === 'no'
    ? { status: 503, body: { error: NOT_RUN_WORDS, code: OWNER_UNREACHABLE_CODE, notRun: true } }
    : { status: 503, body: { error: MAYBE_RAN_WORDS, code: OWNER_UNREACHABLE_CODE } }
}

/** The companion's store has no such ask: definite, with the id named. */
export function askLost(id: string): LedRelayAnswer {
  return {
    status: 410,
    body: {
      error: `Approval ${id} was asked on the cloud companion, and the companion no longer has it (its data was lost, or the ask aged out). It is not approved: do not take the step. Ask again if it is still needed.`,
      code: ASK_LOST_CODE,
    },
  }
}

/** The deadline of one relayed call. */
export function ledRelayDeadlineMs(call: Pick<LedRelayCall, 'op' | 'wait_ms'>): number {
  if (call.op !== 'wait') return LED_RELAY_OP_MS
  const hold = typeof call.wait_ms === 'number' && call.wait_ms >= 0 ? Math.min(APPROVAL_WAIT_MAX_MS, call.wait_ms) : APPROVAL_WAIT_MAX_MS
  return hold + LED_RELAY_WAIT_MARGIN_MS
}

/** What the asker hears for what the relay met (the table in the header). Pure. */
export function readRelayReply(call: Pick<LedRelayCall, 'id' | 'viewer'>, reply: CloudApprovalsReply): LedRelayAnswer {
  if (!reply.sent) return ownerUnreachable('no')
  if ('lost' in reply) return ownerUnreachable('unknown')
  const { status, body } = reply
  const coded = !!body && typeof body.code === 'string'
  // A 2xx is the door's own answer. One whose body cannot be read was cut on the way: the call ran
  // or may have (a consume may be spent), so never "nothing was run".
  if (status >= 200 && status < 300) return body ? { status, body } : ownerUnreachable('unknown')
  // Not the door's own answer (an older companion without the door, the experiment off there, its
  // credential check, a proxy): below 500 nothing ran; a 5xx page may hide a call that did.
  if (!coded) return ownerUnreachable(status < 500 ? 'no' : 'unknown')
  if (body!.notRun === true) return ownerUnreachable('no')
  // A test run that reads the person's ask is told "no such ask" too (store.ts visibleTo): that is
  // the answer of its own view, 404 as on the leader's store, and proves nothing about the ask.
  if (status === 404 && body!.code === 'not_found') return call.viewer ? { status, body: body! } : askLost(call.id)
  if (status >= 400 && status < 500) return { status, body: body! }
  return ownerUnreachable('unknown')
}

export type LedRelaySend = (call: Record<string, unknown>, opts: { timeoutMs: number }) => Promise<CloudApprovalsReply>

/**
 * Whether the companion that keeps the led asks answers this leader now: what its last contact
 * met. In memory only (a restart knows nothing until the first contact). `count` orders the two
 * marks, so two in one millisecond are still told apart.
 */
const reach = { count: 0, answered: 0, unreachable: 0, at: 0 }

/** The companion answered: a relay its store or its door answered, or a drain of its journal that finished. */
export function noteLedOwnerAnswered(now = Date.now()): void {
  reach.answered = ++reach.count
  reach.at = now
}

/** The companion did not answer a relay (`owner_unreachable`, whatever the reason). */
export function noteLedOwnerUnreachable(now = Date.now()): void {
  reach.unreachable = ++reach.count
  reach.at = now
}

/**
 * `unreachable`: the last contact with the companion got no answer, and none answered since.
 * `knownMsAgo`: how old that last contact is, null when there was none since this server started.
 */
export function ledOwnerReach(now = Date.now()): { unreachable: boolean; knownMsAgo: number | null } {
  return { unreachable: reach.unreachable > reach.answered, knownMsAgo: reach.count ? Math.max(0, now - reach.at) : null }
}

/** For tests: forget what the last contact met. */
export function _resetLedOwnerReachForTesting(): void {
  Object.assign(reach, { count: 0, answered: 0, unreachable: 0, at: 0 })
}

/**
 * Relay one op on a led ask to the companion that keeps it. Never rejects. `timeoutMs`: a deadline
 * shorter than the op's own (ledRelayDeadlineMs), for a call inside an asker's chain.
 */
export async function relayLedAsk(call: LedRelayCall, send?: LedRelaySend, timeoutMs?: number): Promise<LedRelayAnswer> {
  const post = send ?? (await import('../cloud-ingest.js')).postToCloudApprovals
  let reply: CloudApprovalsReply
  try {
    reply = await post({ ...call }, { timeoutMs: Math.min(ledRelayDeadlineMs(call), timeoutMs ?? Infinity) })
  } catch (err) {
    // The sender never rejects; one that did sent nothing we know of.
    reply = { sent: true, lost: err instanceof Error ? err.message : String(err) }
  }
  const answer = readRelayReply(call, reply)
  if (answer.status === 503 && answer.body.code === OWNER_UNREACHABLE_CODE) noteLedOwnerUnreachable()
  else noteLedOwnerAnswered()
  return answer
}

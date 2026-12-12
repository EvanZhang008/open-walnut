/**
 * An ask asked again in place of an earlier one of the same asker (2026-12-11: a push's ask was
 * made on the Mac, its command waited, and the Mac went away mid-wait; nobody could answer it, and
 * the wait ended "not approved").
 *
 * The earlier ask X is the leader's. While the leader is away and the cloud companion leads the
 * asking host, the companion cannot read or answer X, so it tells the waiting command to ask again
 * (core/leader/led-asks-gateway.ts askAgainRefusal). The command asks the same step again
 * (cli-core.ts), and the new ask Y, made in the companion's store, names X: `supersedes`, with a
 * proof that the asker held X's wait token (cli-token.ts supersedesProofOf). The command then waits
 * on Y alone. When the leader came back in that moment and the asking call reaches it instead, it
 * makes no Y: X is in its store and can be answered again, so it says so (ASK_IS_HERE) and the
 * command goes on waiting on X.
 *
 * Y's claim is only a claim until the store that made X reads it: that store withdraws X, bound to
 * Y, when all of this holds (notSupersededWhy), and withdraws nothing otherwise:
 *   - X is still waiting (an answer he already gave is never undone);
 *   - Y's asker is X's own (same-asker.ts: the task, and for a session known only by its host's
 *     word that very session on that host);
 *   - it is the same step: the same request line, the same context and the same kind of ask;
 *   - the proof is made from one of X's own wait tokens.
 * So a host, or a box that carries Y's state, that names an ask of another task, another session or
 * another step, or that never held X's token, withdraws nothing.
 *
 * One place reads the claim: the leader, when it takes the state of a Y the companion keeps
 * (led-mirror-effects.ts afterLedAskState calls cancelSupersededByLedAsk). X is the leader's own
 * ask; the companion's ask is not touched. The box that keeps Y never checks the claim (it does
 * not hold X) and never shows Y in X's place.
 */
import crypto from 'node:crypto'
import { log } from '../../logging/index.js'
import { ownerOfApprovalId } from './approval-owner.js'
import { askedDetail, waitTokenHashes } from './ask-again.js'
import { isApprovalId, supersedesProofOfHash } from './cli-token.js'
import { sameAsker } from './same-asker.js'
import type { ApprovalRecord } from './types.js'

/** What an asker says of the earlier ask its new one stands in for. */
export interface SupersedesClaim { id: string; proof: string }

/** The ask that makes the claim: a record of this store, or the view of one another box keeps. */
export type SupersedingAsk = Pick<ApprovalRecord, 'id' | 'what' | 'detail' | 'singleUse' | 'requester' | 'testRun'>

const PROOF = /^[0-9a-f]{64}$/

/**
 * The claim as an asker sent it (`supersedes`, `supersedes_proof`): undefined when it sent none,
 * `bad` when it is not an id of the leader's shape with a proof (an ask the companion keeps is
 * never asked again this way: its owner answers it whoever leads).
 */
export function supersedesOf(id: unknown, proof: unknown): SupersedesClaim | 'bad' | undefined {
  if (id === undefined && proof === undefined) return undefined
  if (!isApprovalId(id) || ownerOfApprovalId(id) !== 'mac' || typeof proof !== 'string' || !PROOF.test(proof)) return 'bad'
  return { id, proof }
}

/** The proof is made from one of the ask's own wait tokens; each compared in full. */
function proofHolds(earlier: ApprovalRecord, proof: string): boolean {
  const given = Buffer.from(proof, 'hex')
  if (given.length !== 32) return false
  return waitTokenHashes(earlier).reduce((hit, h) => {
    const own = Buffer.from(supersedesProofOfHash(h), 'hex')
    return (own.length === given.length && crypto.timingSafeEqual(own, given)) || hit
  }, false)
}

/**
 * The leader's answer to an ask made again for one its own store holds: 409, a definite refusal
 * that makes nothing. The asking command reads it as "not asked again" and waits on the ask it has.
 */
export const ASK_IS_HERE = 'ask_is_here'
export const ASK_IS_HERE_WORDS = 'The approval this asks again for is kept here, and this server answers now: nothing new was asked. Keep waiting on it.'

export type NotSuperseded = 'unknown' | 'ended' | 'another_asker' | 'another_step' | 'wrong_proof'

/** Why `by`'s claim does not withdraw `earlier`, or null when it does (see the header). Pure. */
export function notSupersededWhy(earlier: ApprovalRecord | undefined, claim: SupersedesClaim, by: SupersedingAsk): NotSuperseded | null {
  if (!earlier || earlier.id !== claim.id || earlier.id === by.id || earlier.owner) return 'unknown'
  if (earlier.status !== 'pending') return 'ended'
  if (!sameAsker(earlier.requester, by.requester)) return 'another_asker'
  if (earlier.what !== by.what || askedDetail(earlier) !== askedDetail(by)
    || (earlier.singleUse === true) !== (by.singleUse === true) || (earlier.testRun ?? null) !== (by.testRun ?? null)) return 'another_step'
  return proofHolds(earlier, claim.proof) ? null : 'wrong_proof'
}

/** What the withdrawn ask's record says, on every screen that lists it. */
export function supersededReason(byId: string): string {
  return `Asked again by its own command while your Mac was away (${byId})`
}

/**
 * The leader took the state of an ask the companion keeps that claims to stand in for one of the
 * leader's own: that one is withdrawn here when the claim holds. The ask's status decides nothing:
 * a Y he already answered still ends the X nobody waits on any more. Never throws.
 */
export async function cancelSupersededByLedAsk(m: { id: string; view: SupersedingAsk; supersedes?: SupersedesClaim }): Promise<NotSuperseded | 'canceled' | null> {
  if (!m.supersedes) return null
  try {
    const { getApproval, cancelInternal } = await import('./store.js')
    const earlier = await getApproval(m.supersedes.id)
    const why = notSupersededWhy(earlier, m.supersedes, m.view)
    if (why) {
      // `ended`: withdrawn on an earlier state of the same ask, or answered before this one came.
      if (why !== 'ended') log.web.warn('approvals: an ask the cloud companion keeps names an ask here as asked again and does not prove it; nothing is withdrawn', { approvalId: m.id, names: m.supersedes.id, why })
      return why
    }
    const out = await cancelInternal(m.supersedes.id, supersededReason(m.id), m.id)
    if (out.status !== 'canceled') return 'ended'
    log.web.info('approvals: an ask here was asked again on the cloud companion while this leader was away; withdrawn here', { approvalId: m.supersedes.id, askedAgainAs: m.id })
    return 'canceled'
  } catch (err) {
    log.web.warn('approvals: withdrawing an ask that was asked again on the cloud companion failed', { approvalId: m.id, error: err instanceof Error ? err.message : String(err) })
    return null
  }
}

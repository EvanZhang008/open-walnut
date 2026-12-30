/**
 * An ask asked again in place of an earlier one of the same asker (2026-12-11: a push's ask was
 * made on the Mac, its command waited, and the Mac went away mid-wait; nobody could answer it, and
 * the wait ended "not approved").
 *
 * The earlier ask X is the leader's. While the leader is away and the cloud companion leads the
 * asking host, the companion cannot read or answer X, so it tells the waiting command to ask again
 * (core/leader/led-asks-gateway.ts askAgainRefusal). The command asks the same step again
 * (cli-ask-again.ts), and the new ask Y, made in the companion's store, names X: `supersedes`, with
 * a proof that the asker held X's wait token (cli-token.ts supersedesProofOf). A command that got
 * Y's answer and found nothing wrong with it waits on Y alone from then on; any other command goes
 * on waiting on X (the answer was lost, Y failed its checks, the leader was back and said X is
 * kept there).
 *
 * Y's claim is only a claim until the store that made X reads it. It counts only when all of this
 * holds (claimProblem), whatever state either ask is in:
 *   - Y's asker is X's own (same-asker.ts: the task, and for a session known only by its host's
 *     word that very session on that host);
 *   - it is the same step: the same request line, the same context and the same kind of ask;
 *   - the proof is made from one of X's own wait tokens.
 * So a host, or a box that carries Y's state, that names an ask of another task, another session or
 * another step, or that never held X's token, changes nothing.
 *
 * Which of the two asks stays (settleOf). The command waits on exactly one of them, and each store
 * knows it only of its own ask:
 *   - the companion's store marks Y the first time a wait with Y's token reaches it (types.ts
 *     askerWaitedAt): the command took Y. Only then does the leader withdraw X, bound to Y. A Y its
 *     command never waited on (its answer was lost, or its own asker withdrew it) withdraws nothing;
 *   - the leader knows the command waits on X when a wait with X's token reaches it, or when it
 *     answered the asking write itself "this ask is kept here" (ASK_IS_HERE, noteAskIsHere). Then
 *     an open Y nobody waits on is withdrawn on the companion (led-mirror-effects.ts relays it),
 *     and the companion's store refuses that for a Y its command did take: the mark and the
 *     withdrawal are one locked write there (store.ts withdrawAskedAgain), so one of them holds.
 *     A command that holds Y's token and had not waited on it yet reads a Y withdrawn this way
 *     (earlierStands) as "go back to X" (cli-ask-again.ts), never as "not approved".
 * Both orders at the leader's return end the same: Y's state before the 409 or the wait on X (X
 * stays, then Y is withdrawn), or after it (Y is withdrawn as its state arrives).
 *
 * His answer to one of the two is his answer to the step:
 *   - he denied X: an open Y is withdrawn on the companion, whoever waits on it, saying that X
 *     stands and that he denied the step (earlierStands and deniedElsewhere). Every run that reads
 *     Y ends "denied" on that record: the run that asked again, and the same command run again,
 *     which holds only Y's saved request and would ask the step anew for a Y that only "ended".
 *     The step never runs on a later yes to Y;
 *   - he denied a Y nobody waits on: X is withdrawn, bound to Y and marked (deniedElsewhere), so
 *     the command that waits on X ends "denied" too;
 *   - he approved X while the command waits on Y: nobody approves Y in his place. Y stays, and X
 *     names it as the one to answer (askedAgainAs). Approved and already read by its command (so
 *     the command went on with X): an open Y nobody waits on is withdrawn;
 *   - he answered X on the companion while the leader was away (mac-asks-away.ts): the companion
 *     gives that same answer to Y, and the leader hears it for X too (ApprovalAnswer tappedAt). A yes
 *     is one yes: once Y has it and its command waits on Y, X's, not used, is withdrawn, and the
 *     other way round when the command waits on X or used it. A no
 *     stays on X, marked read, so its session is not told it a second time.
 *
 * One place reads the claim: the leader (led-mirror-effects.ts, on Y's state, on a wait on X, on
 * his answer to X, and on the 409). X is the leader's own ask; the companion's ask is changed only
 * by the companion's own store, through the relay. The box that keeps Y acts on the claim in one
 * case alone: while the leader is away and it holds a copy of X with X's proofs (mac-asks-away.ts),
 * a proven Y is listed in X's place, and his answer to X there, before or after Y, is Y's.
 */
import crypto from 'node:crypto'
import { log } from '../../logging/index.js'
import { ownerOfApprovalId } from './approval-owner.js'
import { askKeyHashOf, askedDetail, waitTokenHashes } from './ask-again.js'
import { isApprovalId, supersedesProofOfHash } from './cli-token.js'
import { sameAsker } from './same-asker.js'
import type { ApprovalRecord, ApprovalView } from './types.js'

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

/** The proofs an asker that holds one of the ask's wait tokens can give: the leader hands them to the cloud companion with its copy of the ask (replication/kinds/open-asks.ts). */
export function proofsOf(earlier: ApprovalRecord): string[] {
  return waitTokenHashes(earlier).map((h) => supersedesProofOfHash(h))
}

/** The proof is one of the ask's own; each compared in full. */
function proofHolds(proofs: readonly string[], proof: string): boolean {
  const given = Buffer.from(proof, 'hex')
  if (given.length !== 32) return false
  return proofs.reduce((hit, p) => {
    const own = Buffer.from(p, 'hex')
    return (own.length === given.length && crypto.timingSafeEqual(own, given)) || hit
  }, false)
}

/**
 * The leader's answer to an ask made again for one its own store holds: 409, a definite refusal
 * that makes nothing. The asking command reads it as "not asked again" and waits on the ask it has.
 */
export const ASK_IS_HERE = 'ask_is_here'
export const ASK_IS_HERE_WORDS = 'The approval this asks again for is kept here, and this server answers now: nothing new was asked. Keep waiting on it.'

export type ClaimProblem = 'unknown' | 'another_asker' | 'another_step' | 'wrong_proof'

/**
 * Why `by`'s claim on `earlier` is not its own asker's, or null when it is (see the header). The
 * state of neither ask is read: a claim is proven first, and only then acted on. `byDetail`: the
 * context `by` asked with, when `by` is a request and not a record (no envelope around it yet). Pure.
 */
export function claimProblem(earlier: ApprovalRecord | undefined, claim: SupersedesClaim, by: SupersedingAsk, byDetail: string | undefined = askedDetail(by)): ClaimProblem | null {
  return earlier ? claimProblemOf(earlier, proofsOf(earlier), claim, by, byDetail) : 'unknown'
}

/** The same from the ask's view and its proofs, for the box that holds a copy of it and no token (mac-asks-away.ts). Pure. */
export function claimProblemOf(earlier: ApprovalView, proofs: readonly string[], claim: SupersedesClaim, by: SupersedingAsk, byDetail: string | undefined = askedDetail(by)): ClaimProblem | null {
  if (earlier.id !== claim.id || earlier.id === by.id || earlier.owner) return 'unknown'
  if (!sameAsker(earlier.requester, by.requester)) return 'another_asker'
  if (earlier.what !== by.what || askedDetail(earlier) !== byDetail
    || (earlier.singleUse === true) !== (by.singleUse === true) || (earlier.testRun ?? null) !== (by.testRun ?? null)) return 'another_step'
  return proofHolds(proofs, claim.proof) ? null : 'wrong_proof'
}

/** The companion's ask Y as the leader holds it: its mirror (led-mirrors.ts LedMirror). */
export interface AskedAgain {
  id: string
  view: ApprovalView
  supersedes?: SupersedesClaim
  /** The hash of the write that asked Y (ask-again.ts). */
  askKeyHash?: string
  /** The companion's store no longer has it. */
  lost?: unknown
}

/** What the leader does about its own ask X and the ask Y asked again for it. */
export type Settle =
  /** Nothing: the claim does not hold (a ClaimProblem), nothing is left to do (`ended`), or nothing says yet which ask the command waits on (`not_taken`). */
  | { do: 'nothing'; why: ClaimProblem | 'ended' | 'not_taken' }
  /** X is withdrawn in the leader's store, bound to Y. `denied`: because he denied Y. `carried`: X's yes, not used, is Y's (see the header). */
  | { do: 'withdraw_earlier'; denied?: true; carried?: true }
  /** Y is withdrawn on the companion, through the relay. `kept`: its command waits on X. `denied`: he denied X. */
  | { do: 'withdraw_again'; how: 'kept' | 'denied' }
  /** X, denied, was read by its command on Y (see the header). */
  | { do: 'note_read' }
  /** X, approved, names Y as the one to answer. */
  | { do: 'name_again' }

/**
 * The decision, from X as the leader's store holds it and Y as its mirror says (see the header).
 * `waited`: a wait with X's own token reached this leader now. Pure.
 */
export function settleOf(earlier: ApprovalRecord | undefined, y: AskedAgain, seen: { waited?: boolean } = {}): Settle {
  if (!y.supersedes) return { do: 'nothing', why: 'unknown' }
  const problem = claimProblem(earlier, y.supersedes, y.view)
  if (problem || !earlier) return { do: 'nothing', why: problem ?? 'unknown' }
  const open = y.view.status === 'pending' && !y.lost
  const taken = !!y.view.askerWaitedAt
  // The command is known to wait on X: its wait came here, or this leader told its asking write that X is kept here.
  const waitsHere = seen.waited === true || (!!y.askKeyHash && !!earlier.hereKeyHashes?.includes(y.askKeyHash))
  switch (earlier.status) {
    case 'pending':
      if (taken) return { do: 'withdraw_earlier' }
      if (y.view.status === 'denied') return { do: 'withdraw_earlier', denied: true }
      return open && waitsHere ? { do: 'withdraw_again', how: 'kept' } : { do: 'nothing', why: open ? 'not_taken' : 'ended' }
    case 'denied':
      if (y.view.status === 'denied' && taken && earlier.answer?.tappedAt && !earlier.readAt) return { do: 'note_read' }
      return open ? { do: 'withdraw_again', how: 'denied' } : { do: 'nothing', why: 'ended' }
    case 'approved':
      if (y.view.status === 'approved' && taken && earlier.answer?.tappedAt && !earlier.consumedAt) return { do: 'withdraw_earlier', carried: true }
      // Both have the one yes and the command went on with X: Y's, not used, is withdrawn.
      if (y.view.status === 'approved' && !taken && !y.lost && !y.view.consumedAt && (waitsHere || earlier.consumedAt)) return { do: 'withdraw_again', how: 'kept' }
      if (!open) return { do: 'nothing', why: 'ended' }
      if (taken) return earlier.askedAgainAs ? { do: 'nothing', why: 'ended' } : { do: 'name_again' }
      // Read by its command already: the command went on with X.
      return waitsHere || earlier.consumedAt ? { do: 'withdraw_again', how: 'kept' } : { do: 'nothing', why: 'not_taken' }
    default:
      // X withdrawn by its own asker (not in Y's favour) or by its task's end: an open Y nobody waits on goes too.
      return earlier.status === 'canceled' && !earlier.supersededBy && open && !taken ? { do: 'withdraw_again', how: 'kept' } : { do: 'nothing', why: 'ended' }
  }
}

/** What the withdrawn ask's record says, on every screen that lists it. */
export function supersededReason(byId: string): string {
  return `Asked again by its own command while your Mac was away (${byId})`
}

/** The same for an ask withdrawn because he denied the same step as the other ask. */
export function deniedElsewhereReason(where: 'on your Mac' | 'on the cloud companion', otherId: string): string {
  return `Denied ${where} as the same step (${otherId})`
}

/** The same for the companion's ask whose command kept to the leader's. */
export function keptHereReason(earlierId: string): string {
  return `Its command waits on the ask on your Mac instead (${earlierId})`
}

/**
 * The leader settles its own ask against the ask asked again for it: what settleOf decides is done
 * here when it is a write of the leader's own store (X withdrawn, X names Y), and handed back when
 * it is the companion's to do (`withdraw_again`: led-mirror-effects.ts relays it). Never throws.
 */
export async function settleAskedAgain(y: AskedAgain, seen: { waited?: boolean } = {}): Promise<Settle> {
  if (!y.supersedes) return { do: 'nothing', why: 'unknown' }
  try {
    const { getApproval, cancelInternal, noteAskedAgain, noteAskerRead } = await import('./store.js')
    const earlier = await getApproval(y.supersedes.id)
    const s = settleOf(earlier, y, seen)
    if (s.do === 'nothing') {
      if (s.why !== 'ended' && s.why !== 'not_taken') log.web.warn('approvals: an ask the cloud companion keeps names an ask here as asked again and does not prove it; nothing is withdrawn', { approvalId: y.id, names: y.supersedes.id, why: s.why })
      return s
    }
    if (s.do === 'withdraw_earlier') {
      const reason = s.denied ? deniedElsewhereReason('on the cloud companion', y.id) : supersededReason(y.id)
      const out = await cancelInternal(y.supersedes.id, reason, y.id, { ...(s.denied ? { marks: ['deniedElsewhere'] } : {}), ...(s.carried ? { unspentYes: true } : {}) })
      if (out.status !== 'canceled') return { do: 'nothing', why: 'ended' }
      log.web.info('approvals: an ask here was asked again on the cloud companion while this leader was away; withdrawn here', { approvalId: y.supersedes.id, askedAgainAs: y.id, ...(s.denied ? { denied: true } : {}), ...(s.carried ? { carried: true } : {}) })
    }
    if (s.do === 'note_read') await noteAskerRead(y.supersedes.id)
    if (s.do === 'name_again') {
      await noteAskedAgain(y.supersedes.id, { askedAgainAs: y.id })
      log.web.info('approvals: an ask approved here was asked again on the cloud companion, whose ask its command waits on; it names that ask', { approvalId: y.supersedes.id, askedAgainAs: y.id })
    }
    return s
  } catch (err) {
    log.web.warn('approvals: settling an ask against the one asked again for it on the cloud companion failed', { approvalId: y.id, error: err instanceof Error ? err.message : String(err) })
    return { do: 'nothing', why: 'ended' }
  }
}

/**
 * The leader answered an asking write "the ask you ask again for is kept here" (ASK_IS_HERE): its
 * command goes on waiting on that ask, so an ask the cloud companion made from the same write has
 * nobody waiting on it. Noted on the leader's ask under the write's hash, only for a claim that
 * holds (a write that names an ask of another asker or step, or does not prove it, notes nothing),
 * and only on a leader that keeps mirrors of the companion's asks. True when it was noted. Never throws.
 */
export async function noteAskIsHere(earlier: ApprovalRecord, claim: SupersedesClaim, by: Omit<SupersedingAsk, 'id' | 'detail'> & { detail?: string }, askKey: string | undefined): Promise<boolean> {
  try {
    if (!askKey || claimProblem(earlier, claim, { ...by, id: '' }, by.detail)) return false
    // Only a leader that hears of the companion's asks has one to tell apart by it.
    if (!(await (await import('./led-mirrors.js')).keepsLedMirrors())) return false
    const { noteAskedAgain } = await import('./store.js')
    await noteAskedAgain(earlier.id, { hereKeyHash: askKeyHashOf(askKey) })
    return true
  } catch (err) {
    log.web.warn('approvals: noting that an ask asked again is kept here failed', { approvalId: earlier.id, error: err instanceof Error ? err.message : String(err) })
    return false
  }
}

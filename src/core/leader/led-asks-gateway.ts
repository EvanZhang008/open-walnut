/**
 * The four asker ops of an approval, as the backup gateway answers them while this box leads a
 * host (backup-gateway.ts; the asks themselves: core/approvals/led-asks.ts).
 *
 * `approval_request` is taken only when all of this holds, checked before anything runs:
 *   - the box takes led asks (its capability and the experiment);
 *   - it leads the asking host at the frame's epoch (backup-gateway.ts leadOf);
 *   - the Mac it stands in for drains the journal kind the hand-back uses, so a Mac that comes
 *     back can see the ask and reach it;
 *   - a session asks, one this box's copy places on that host, under the task its host names,
 *     and running;
 *   - or a session this box's copy does not hold (its host started it while the Mac was away),
 *     taken on the host's word: its Walnut server's frame names the session's task, its link said
 *     caller-proof-v1, and it saw the asking process inside the session (hostNamesOf). The ask's
 *     record marks the session and the task as the host's word (types.ts `hostWord`). A session the
 *     copy places on another host, or under another task than the frame names, is never taken;
 *   - for a single-use ask: the host's link said caller-proof-v1, and its Walnut server saw the
 *     asking process inside the session (the proof is verified).
 * Anything missing: this box takes nothing and answers as it always did (`needsPrimary`), so the
 * host keeps its own note of the step for the Mac (offline-host-core.ts holdAwayAsk).
 *
 * `approval_wait`, `approval_consume` and `approval_cancel` are answered for an id this box made
 * (approval-owner.ts), whoever leads the host by then: an ask's owner never changes, so a call
 * sent just before the Mac took the host back is still answered by the one store that can. An id
 * of the Mac's is never served here. The switch turned off does not end that: it stops new asks
 * only, and an ask this box still holds is served until it ends (`serves`, led-asks.ts
 * servesLedAsk); only an id its store does not hold is answered `needsPrimary` then, as before.
 *
 * A wait on an id of the Mac's, from a session on a host this box leads now (2026-12-11: the ask
 * was made on the Mac, the Mac went away mid-wait, and nobody could answer it): this box cannot
 * read or answer that ask, and says so in a way the waiting command acts on (askAgainRefusal):
 * `needs_leader`, as every such refusal, with `detail.ask_again`. The command then asks the same
 * step again, here, naming the Mac's ask it stands in for (core/approvals/supersedes.ts), and waits
 * on the new one. Said only where a new ask of that session would be considered at all: this box
 * takes led asks, leads the host at the frame's epoch, stands in for a Mac that takes the asks
 * back, and the host's link said it passes the answer on (ask-again-v1; an older Walnut server on
 * the host reads `needs_leader` as "took nothing" and would never show it). Anything missing: the
 * answer is `needsPrimary`, as before.
 *
 * The op runs through the registry on this box's own approvals routes, with a hold only this
 * process makes (relay-proof.ts holdLedAsk): the routes name an asker by it alone.
 */
import { CALLER_PROOF_CAPABILITY, isExternalCallerSid } from '../../providers/gateway-core.js'
import { ASK_AGAIN_CAPABILITY } from '../../providers/follower-gateway-core.js'
import { ownerOfApprovalId } from '../approvals/approval-owner.js'
import { isApprovalId } from '../approvals/cli-token.js'

export const LED_ASK_OPS = ['approval_request', 'approval_wait', 'approval_consume', 'approval_cancel'] as const
export type LedAskOp = (typeof LED_ASK_OPS)[number]

export function isLedAskOp(name: unknown): name is LedAskOp {
  return typeof name === 'string' && (LED_ASK_OPS as readonly string[]).includes(name)
}

export interface LedAskDeps {
  /** A new ask is taken now: the capability and the experiment (led-asks.ts takesLedAsks). Never asked of an ask that exists. */
  takes: () => Promise<boolean>
  /** This box serves the ask `id`: its own shape, and the switch on or the ask still in its store (led-asks.ts servesLedAsk). */
  serves: (id: unknown) => Promise<boolean>
  /** The Mac said it drains the hand-back's journal kind (companion-journal.ts macDrains, led-asks.ts LED_ASK_JOURNAL_KIND). */
  macTakesBack: () => Promise<boolean>
  /** What the host's link said in its hello (bridge-registry.ts bridgeHasCapability). */
  linkHas: (host: string, capability: string) => boolean
  /**
   * The hold the op's own calls carry (relay-proof.ts holdLedAsk), or undefined when none could be
   * kept. `hostNames`: the task the host's frame names for a session this box's copy lacks.
   */
  hold: (proof: unknown, sid: string, host: string, epoch: number, hostNames?: { taskId: string }) => string | undefined
}

export interface LedAskCall {
  host: string
  name: LedAskOp
  args: Record<string, unknown>
  payload: Record<string, unknown>
  callerSid: string
  /** The task the host's Walnut server names for the caller, when it does (frame.caller.taskId). */
  namedTaskId?: string
  /** The epoch this box leads the host at, when it does and the frame names the same one. */
  leadEpoch?: number
  /** The frame's own epoch, for an op on an ask this box made that it answers without the lead. */
  frameEpoch?: number
  sessions: () => Promise<Array<{ id: string; host: string; task_id?: string; process_status: string }>>
  aliasOf: (host: string) => string
  live: (status: string) => boolean
}

/** Whether this box answers a wait, consume or cancel of this id whoever leads: an ask it made and serves (the switch on, or the ask still held). */
export async function ownsLedAskCall(deps: LedAskDeps, name: LedAskOp, args: Record<string, unknown>): Promise<boolean> {
  return name !== 'approval_request' && ownerOfApprovalId(args.id) === 'companion' && await deps.serves(args.id)
}

const verified = (proof: unknown): boolean => !!proof && typeof proof === 'object' && (proof as { verified?: unknown }).verified === true

/**
 * What the host alone names of the caller: the task its frame gives for a session this box's copy
 * of the sessions does not hold, or undefined. Only with the host's own word that the asking process
 * runs inside that session (a verified proof over a link that says caller-proof-v1): the copy
 * cannot say the session runs, so the host's Walnut server must have seen it. A session the copy
 * holds is never named this way, whatever host or task the copy gives it. What is named this way
 * speaks for that one session on that host, never for the task: the store matches it to an ask
 * only as that same session (core/approvals/same-asker.ts), on a consume and a withdrawal too.
 */
function hostNamesOf(c: LedAskCall, known: boolean, proof: unknown): { taskId: string } | undefined {
  return !known && c.namedTaskId && verified(proof) ? { taskId: c.namedTaskId } : undefined
}

/** Why a wait on an ask of the Mac's is refused here, in `detail.why` beside `ask_again`. */
export const ASK_ON_MAC = 'ask_on_mac'

/**
 * A state, never an instruction: an agent reads these words as they are, inside the line the
 * waiting command says when a wait got no answer (lib/wait-through-restart.ts: an older command,
 * one whose step was not taken again, a second such answer in one run), and one that stopped the
 * command to run it again itself would make a second ask of the step.
 */
export const ASK_AGAIN_WORDS = 'This approval was asked on your Mac, which is away, and the cloud companion that leads meanwhile cannot read or answer it. '
  + 'The command that waits on it keeps waiting and, where it can, asks the step again on the cloud companion by itself, for the person to answer on their phone. '
  + 'There is nothing to do: leave the command running, and do not run it again.'

/**
 * The answer to a wait on an ask the Mac keeps (see the header): the code every "no leader now"
 * refusal has, so a command that does not know `ask_again` waits on as it always did.
 */
export function askAgainRefusal(): { ok: false; code: 'needs_leader'; message: string; detail: { why: typeof ASK_ON_MAC; ask_again: true } } {
  return { ok: false, code: 'needs_leader', message: ASK_AGAIN_WORDS, detail: { why: ASK_ON_MAC, ask_again: true } }
}

/** What "ask again" needs of the host and the Mac, beside this box taking led asks: the host's link passes the answer on, and the Mac takes the asks back. */
async function asksAgainFor(deps: Pick<LedAskDeps, 'linkHas' | 'macTakesBack'>, host: string): Promise<boolean> {
  return deps.linkHas(host, ASK_AGAIN_CAPABILITY) && await deps.macTakesBack()
}

/**
 * Whether this box, leading `host`, tells a session's wait on an ask of the Mac's to ask again
 * (planLedAsk, all of it that does not depend on the one call). The lead's claim says so
 * (backup-leader.ts takesWaits), and the host's process manager then hands this box the waits that
 * were in flight to the Mac the moment it grants the lead (providers/wait-hand-core.ts), instead
 * of holding each until its command's call ran out of time. False (the experiment off, no
 * capability, an older Walnut server on the host, a Mac that does not take the asks back): the
 * claim says nothing and the host hands nothing over, as before.
 */
export async function answersWaitsOnMacAsks(deps: Pick<LedAskDeps, 'takes' | 'linkHas' | 'macTakesBack'>, host: string): Promise<boolean> {
  return await deps.takes() && await asksAgainFor(deps, host)
}

/**
 * Whether this box takes the call: the hold its op carries (`callerProof`, absent for a wait or a
 * cancel by token from no session), or why not (logged; the caller hears `needsPrimary`, or, with
 * `askAgain`, askAgainRefusal).
 */
export async function planLedAsk(deps: LedAskDeps, c: LedAskCall): Promise<{ take: true; callerProof?: string } | { take: false; why: string; askAgain?: true }> {
  const no = (why: string) => ({ take: false as const, why })
  // Whether a NEW ask may be made here. An ask this box made is judged by `serves` below, never by this.
  const takes = await deps.takes()
  const session = !!c.callerSid && !isExternalCallerSid(c.callerSid)
  // The daemon's proof is its word only from a link that says it drops a caller's own (gateway-core.ts).
  const vouched = deps.linkHas(c.host, CALLER_PROOF_CAPABILITY)
  const proof = vouched ? c.payload.callerProof : undefined
  if (c.name !== 'approval_request') {
    if (ownerOfApprovalId(c.args.id) !== 'companion') {
      if (!takes) return no('off')
      // A session's wait on an ask of the Mac's, where its new ask would be considered (see the header).
      const askAgain = c.name === 'approval_wait' && isApprovalId(c.args.id) && session && c.leadEpoch !== undefined
        && await asksAgainFor(deps, c.host)
      return askAgain ? { ...no(ASK_ON_MAC), askAgain: true } : no('mac_id')
    }
    // An ask of this box's own: served while it is held, whatever the switch says now.
    if (!(await deps.serves(c.args.id))) return no('off')
    // Only a consume, and a withdrawal with no token, name an asker: a wait reads by its token alone.
    const namesAsker = c.name === 'approval_consume' || (c.name === 'approval_cancel' && !c.args.token)
    const epoch = c.leadEpoch ?? c.frameEpoch
    if (!namesAsker || !session || epoch === undefined) return { take: true }
    const known = (await c.sessions()).some((x) => x.id === c.callerSid)
    const token = deps.hold(proof, c.callerSid, c.host, epoch, hostNamesOf(c, known, proof))
    return { take: true, ...(token ? { callerProof: token } : {}) }
  }
  if (!takes) return no('off')
  if (c.leadEpoch === undefined) return no('no_lead')
  if (!(await deps.macTakesBack())) return no('mac_does_not_take_back')
  if (!session) return no('no_session')
  const s = (await c.sessions()).find((x) => x.id === c.callerSid)
  const hostNames = hostNamesOf(c, !!s, proof)
  if (!s) {
    // The host's word alone names this session: its frame must name the task and its proof must hold.
    if (!c.namedTaskId) return no('session_not_in_copy_and_host_names_no_task')
    if (!vouched) return no('session_not_in_copy_and_link_without_caller_proof')
    if (!hostNames) return no('session_not_in_copy_and_proof_not_verified')
  } else {
    if (c.aliasOf(s.host) !== c.host) return no('session_on_another_host')
    if (!s.task_id || (c.namedTaskId && c.namedTaskId !== s.task_id)) return no('session_task_differs')
    if (!c.live(s.process_status)) return no('session_not_running')
  }
  if (c.args.single_use === true) {
    if (!vouched) return no('link_without_caller_proof')
    if (!verified(proof)) return no('proof_not_verified')
  }
  const token = deps.hold(proof, c.callerSid, c.host, c.leadEpoch, hostNames)
  return token ? { take: true, callerProof: token } : no('hold_full')
}

/**
 * A refused `approval_request` that took nothing here: a cap (429), a session or a proof the route
 * did not accept (403), led asks turned off meanwhile, or the fence's "not now" (503, the last as
 * `led_not_now`: the Mac would hold such an ask, this box holds none). The caller hears
 * `needsPrimary`, so its host keeps the step for the Mac.
 *
 * Every other refusal is the answer, final, as the Mac gives it: the asker's own bad request (400),
 * and a fence refusal the Mac would not hold either (409: the person denied this step, it went
 * unanswered, the same ask is already on his devices). Answered "nothing taken", such a step would
 * be kept by its host and asked again once the Mac is back, past the person's own no.
 */
export function ledAskNotTaken(name: LedAskOp, r: { ok: boolean; status?: number }): boolean {
  return name === 'approval_request' && !r.ok && r.status !== undefined && [403, 429, 503].includes(r.status)
}

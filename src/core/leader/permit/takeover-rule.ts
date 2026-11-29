/**
 * The automatic takeover rule (design section 7), as a pure function of data, with no timers:
 * the automatic takeover (switch/takeover.ts) asks it before it takes over. A candidate may ask for the permission only when:
 *   1. a majority of the FIXED witness list answered that the old permission ran out
 *      on its own clock (grantable), never a majority of whoever answered; and
 *   2. its standby copy is provably no further behind than maxBehindMs. Proof is the
 *      holder's own progress stamp on the newest record: how far it had written then,
 *      plus one whole lease for what it may have written after the stamp. No stamp, or
 *      no stamp for the copy's own newest write, means no proof: refuse.
 */
import type { PermitParams, PermitReply } from './types.js'
import { genesisConfigId, majorityOf, sameList } from './types.js'
import { holderLeaseMs } from './rules.js'

export interface TakeoverRuleInput {
  /** The configured witness list. */
  list: string[]
  /** Its configuration id (PermitClient.config().cfg); default: the first configuration. */
  cfg?: string
  /**
   * A change left between its steps (PermitClient.config().joint, or a repair plan's pair):
   * the witnesses in that pair count, and the old permission must have run out on a majority
   * of each list. The candidate then finishes the change (repairChange) instead of a grant.
   */
  joint?: string[] | null
  /** Answers of one fresh read round. */
  reads: PermitReply[]
  /**
   * The candidate. A witness whose machine has the experiment off answers proposals only from the machines its record
   * is about (`onlyFor`): its ran-out record counts as ran out only for them (a grant of anyone else is refused there).
   */
  me?: string
  /**
   * The newest write in this machine's standby copy: its seq, and the stamp its writer
   * made for it (writtenAt on writtenBy's wall clock).
   */
  standby: { seq: number; writtenAt?: number; writtenBy?: string }
  params: PermitParams
  /** Design: 5 minutes. */
  maxBehindMs: number
}

export type TakeoverRuleAnswer = { ok: true; behindAtMostMs: number; reason: string } | { ok: false; reason: string }

/** Only a witness that serves this very configuration counts: one that moved to another list, or stands in the middle of a change, would refuse the grant anyway. */
function countedReads(input: Pick<TakeoverRuleInput, 'list' | 'cfg' | 'joint' | 'reads'>): { byWitness: Map<string, PermitReply>; lists: string[][] } {
  const byWitness = new Map<string, PermitReply>()
  const cfg = input.cfg ?? genesisConfigId(input.list)
  const joint = input.joint ?? null
  const lists = joint ? [input.list, joint] : [input.list]
  for (const r of input.reads) {
    const sameJoint = joint ? sameList(r.joint, joint) : !r.joint
    if (lists.some((l) => l.includes(r.witness)) && r.cfg === cfg && sameList(r.list, input.list) && sameJoint) byWitness.set(r.witness, r)
  }
  return { byWitness, lists }
}

/** Part 1 of the rule alone: a majority of the fixed list (of each list, during a change) answered that the old permission ran out. */
export function oldPermissionRanOut(input: Pick<TakeoverRuleInput, 'list' | 'cfg' | 'joint' | 'reads' | 'me'>): { ok: boolean; reason: string } {
  const { byWitness, lists } = countedReads(input)
  const notForMe = (r: PermitReply | undefined): boolean => !!r?.onlyFor && !(input.me !== undefined && r.onlyFor.includes(input.me))
  for (const l of lists) {
    const need = majorityOf(l)
    const ranOut = l.filter((w) => byWitness.get(w)?.grantable && !notForMe(byWitness.get(w))).length
    if (ranOut < need) {
      const off = l.filter((w) => notForMe(byWitness.get(w)))
      const why = off.length ? `; ${off.join(', ')} take${off.length === 1 ? 's' : ''} proposals only from ${[...new Set(off.flatMap((w) => byWitness.get(w)!.onlyFor!))].join(', ')} (the experiment switchable_leader is off on ${off.length === 1 ? 'its machine' : 'their machines'})` : ''
      return { ok: false, reason: `the old permission ran out on ${ranOut} of ${l.length} witnesses (${l.join(', ')}), ${need} needed${why}` }
    }
  }
  return { ok: true, reason: 'the old permission ran out on a majority of the witnesses' }
}

export function mayAskForTakeover(input: TakeoverRuleInput): TakeoverRuleAnswer {
  const ran = oldPermissionRanOut(input)
  if (!ran.ok) return { ok: false, reason: ran.reason }
  const { byWitness } = countedReads(input)
  // Any record a majority accepted is held (or a later one) by one of these answers, and each
  // witness keeps the highest stamp it ever took, so the highest stamp here is at least the
  // last real holder's, even under a contending grant that carries none or an older one.
  let newest = null as PermitReply['held']
  let p = null as PermitReply['progress']
  for (const r of byWitness.values()) {
    if (r.held && (!newest || r.held.number > newest.number)) newest = r.held
    for (const stamp of [r.progress, r.held?.progress]) if (stamp && (!p || stamp.seq > p.seq)) p = stamp
  }
  if (!newest) return { ok: true, behindAtMostMs: 0, reason: 'no machine ever held the permission' }
  if (!p) return { ok: false, reason: 'the last holder reported no progress: cannot prove how far behind the copy is' }
  let behind = holderLeaseMs(input.params)
  if (input.standby.seq < p.seq) {
    if (input.standby.writtenAt === undefined) return { ok: false, reason: 'the copy has no stamp for its newest write: cannot prove how far behind it is' }
    // Two wall clocks are never subtracted: minutes of offset would hide minutes of writes.
    if (!p.by || input.standby.writtenBy !== p.by) {
      return { ok: false, reason: 'the copy\'s newest write and the last stamp were made by different machines: their clocks do not compare' }
    }
    behind += Math.max(0, p.writtenAt - input.standby.writtenAt)
  }
  if (behind > input.maxBehindMs) {
    return { ok: false, reason: `the copy may be up to ${Math.round(behind / 1000)} s behind, the limit is ${Math.round(input.maxBehindMs / 1000)} s` }
  }
  return { ok: true, behindAtMostMs: behind, reason: 'the old permission ran out on a majority and the copy is close enough' }
}

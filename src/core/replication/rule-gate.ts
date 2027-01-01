/**
 * The one door a copy round sends a host's rows through: what a host may hold (host-private.ts) is asked again
 * before each thing sent, not once a round. A machine marked as one other people use while a copy goes out, or a
 * task made local, and the rest of the round is another list's: nothing more of it goes, and the caller starts that
 * target over by the new rule, so what is there already leaves right away.
 *
 * Every sender of task rows goes through `underRule` (tests/core/replication/rule-gate.test.ts holds a new one to
 * it); the file copies, which a host's daemon takes, ask `ruleWord` between their batches (host-replica.ts).
 */
import type { CloudReplicaReply } from '../cloud-ingest.js'
import { hostPrivacyNow, leavesOutPrivate, privacyForTarget, type HostPrivacy } from './host-private.js'
import { SEND_WITHDRAWN, type SendLeave } from './send-withdrawn.js'

/** A target starts over at most this often in a row; then it waits for the next round. What it took stays there. */
export const RULE_RESTARTS = 10
export const RULE_RESTLESS = 'what this host may keep changes faster than a round'

/** What the rule keeps off this target now, as one word ('' for a machine of the user's own, and for the companion). */
export async function ruleWord(target: { id: string; kind?: string }, privacy: () => Promise<HostPrivacy> = () => hostPrivacyNow()): Promise<string> {
  return target.kind !== undefined && !leavesOutPrivate({ kind: target.kind }) ? '' : (await privacyForTarget(await privacy(), target)).sig
}

type Send = { timeoutMs?: number } & SendLeave
interface Sends { id: string; kind: string; post(payload: Record<string, unknown>, opts?: Send): Promise<CloudReplicaReply> }

/**
 * `target` for a round whose list was made by `rule`: the word at that moment, never one read later. `now` reads
 * the word again: before a step is handed over and, when its way opens late, once more right before it is written.
 * `moved()`: it read another one, and nothing goes any more. A word that cannot be read fails the step.
 */
export function underRule<T extends Sends>(target: T, rule: () => Promise<string>, now: () => Promise<string>): { target: T; moved: () => boolean } {
  if (!leavesOutPrivate(target)) return { target, moved: () => false }
  let moved = false
  const stands = async (): Promise<boolean> => {
    if (!moved && await now() !== await rule()) moved = true
    return !moved
  }
  const post = async (payload: Record<string, unknown>, opts?: Send): Promise<CloudReplicaReply> => (
    await stands() ? target.post(payload, { ...opts, stillMay: stands }) : { ok: false, outcome: 'failed', error: SEND_WITHDRAWN }
  )
  return { target: { ...target, post }, moved: () => moved }
}

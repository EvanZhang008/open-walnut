/**
 * Which store an approvals route serves, and who asks on a box that keeps led asks
 * (core/approvals/led-asks.ts). Used by approvals-v1.ts for every route.
 *
 * One owner per ask, read from its id's shape (core/approvals/approval-owner.ts):
 *
 *   on the leader        its own ids: served from its store, as ever.
 *                        a led ask's id, with the experiment on in its settings: relayed to the
 *                        box that made it, after this server's own checks (approvals-relay.ts).
 *                        The ask lives there for its whole life; when that box does not answer
 *                        the caller hears 503 `owner_unreachable` (core/approvals/led-relay.ts),
 *                        never a 404, which would tell its waiting command that the ask is gone,
 *                        and it would withdraw. With the experiment off the id is unknown to its
 *                        store, as every unknown id (404), so off is today's answer exactly.
 *                        Off, with a mirror of that very ask (led-mirrors.ts holdsLedMirror): the
 *                        ask was taken while it was on and lives on that box until it ends, so
 *                        the call is relayed as with it on. The switch stops new asks only.
 *   on a follower        that takes no led asks and holds none: 503 `leader_only` on every
 *                        route, as ever.
 *                        that takes them: a led ask's id is served from its own store; a list
 *                        or a new ask with no id is its own too.
 *                        that took one and has the experiment off now: that ask's id is still
 *                        served from its store, and the list while one waits for the person
 *                        (led-asks.ts servesLedAsk, listsLedAsks); a new ask is not (`leader_only`).
 *                        An id of the leader's shape is
 *                        the leader's ask: every route on it
 *                        answers 503 `leader_only` in words that say the leader owns that ask
 *                        (LEADER_OWNS_WORDS), except that the person reads and answers one this
 *                        box holds a copy of (approvals-v1.ts `away`, core/approvals/mac-asks-away.ts):
 *                        his answer waits here for the leader's store. Never a 404, which its waiting command would read
 *                        as "the ask is gone", and never another ask shown in its place: an ask
 *                        here that says it was asked again for it is only a claim until the
 *                        leader checks it (core/approvals/supersedes.ts).
 *
 * A new ask on such a box comes only through its backup gateway while it leads the asking host
 * (core/leader/led-asks-gateway.ts): the asker is named by the gateway's own hold (relay-proof.ts
 * holdLedAsk), never by a header alone, and its session by this box's copy of the sessions; a
 * session the copy does not hold, by the host's own word in that hold, marked as such (ledAsker).
 */
import type { Request } from 'express'
import { isFollower, leaderAnswers } from '../../core/server-role.js'
import { requestOrigin } from '../middleware/request-origin.js'
import { hostOrigin } from '../../lib/caller-origin.js'
import { ownerOfApprovalId } from '../../core/approvals/approval-owner.js'
import { LEADER_ONLY_WORDS, ledAsksSwitchOn, listsLedAsks, servesLedAsk, takesLedAsks } from '../../core/approvals/led-asks.js'
import type { ApprovalRequester } from '../../core/approvals/types.js'
import type { AskerContext } from '../../core/approvals/asker-context.js'
import type { CallerProof } from '../../providers/gateway-core.js'
import { str } from './approvals-body.js'

export function header(req: Request, name: string): string | undefined {
  const raw = req.headers[name]
  const v = Array.isArray(raw) ? raw[0] : raw
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

export interface OwnerRefusal { status: 503; body: { error: string; code: 'leader_only'; owner?: 'leader' } }

const LEADER_ONLY: OwnerRefusal = { status: 503, body: { error: LEADER_ONLY_WORDS, code: 'leader_only' } }

/** What a box that keeps led asks says of an ask the leader made: it is the leader's, and nothing here reads or answers it. */
export const LEADER_OWNS_WORDS = 'This approval was asked on your Mac, which keeps it and does not answer right now. The cloud companion cannot read or answer it; it is answered on your Mac once it is back. '
  + 'The command that waits on it may have asked the step again meanwhile: that new ask is then in your list of approvals, and it is the one to answer.'

/** The same code as every follower's refusal (a waiting command reads it as "no answer now", never as a refusal), with `owner: 'leader'` for a client that tells the two apart. */
const LEADER_OWNS: OwnerRefusal = { status: 503, body: { error: LEADER_OWNS_WORDS, code: 'leader_only', owner: 'leader' } }

/** Who serves one approvals route: this server's store, the box that keeps the ask (by relay), or nobody here. */
export type OwnerRule = { own: true; led: boolean } | { own: false; relay: true } | { own: false; refusal: OwnerRefusal }

/** The leader hands a led ask's call to the box that keeps it: the switch on, or a mirror of that very ask held (it was taken while on). */
async function leaderRelays(id: string): Promise<boolean> {
  if (await ledAsksSwitchOn()) return true
  const { holdsLedMirror } = await import('../../core/approvals/led-mirrors.js')
  return holdsLedMirror(id)
}

/**
 * The one owner rule of every approvals route. `id`: the route's approval, or undefined for a
 * route with none: `noId` says which, a new ask (`ask`) or the list (`list`). `own`: this
 * server's store serves it (`led`: as a box that keeps led asks); `relay`: the leader hands the
 * call to the box that keeps the ask; else the refusal to answer with.
 *
 * The switch decides a new ask only: an ask that exists is served by its owner, and relayed to
 * it, until it ends (tests/core/approvals/led-asks-switch-ratchet.test.ts).
 */
export async function approvalOwnerRule(id: string | undefined, noId: 'ask' | 'list' = 'ask'): Promise<OwnerRule> {
  const owner = id === undefined ? undefined : ownerOfApprovalId(id)
  // The leader: with led asks off and no mirror of the id, no such ask exists for it, so the id is unknown to its store (404), as before led asks.
  if (!isFollower()) return owner === 'companion' && await leaderRelays(id!) ? { own: false, relay: true } : { own: true, led: false }
  // An ask this box made: its store serves it while it is held, the switch on or off.
  if (owner === 'companion') return await servesLedAsk(id) ? { own: true, led: true } : { own: false, refusal: LEADER_ONLY }
  if (owner === 'mac') return { own: false, refusal: await takesLedAsks() ? LEADER_OWNS : LEADER_ONLY }
  return await (noId === 'list' ? listsLedAsks() : takesLedAsks()) ? { own: true, led: true } : { own: false, refusal: LEADER_ONLY }
}

/** What the daemon's proof says of the asker (caller-proof-v1), written on the requester. */
export async function identityFromProof(out: ApprovalRequester, proof: CallerProof): Promise<void> {
  out.identity = proof.verified ? 'verified' : 'unverified'
  if (!proof.verified) out.check = proof.pid && !proof.unchecked ? 'outside' : 'unchecked'
  if (proof.process) out.process = proof.process
  if (proof.ranBy) {
    const { redactSensitiveText } = await import('../../logging/redact.js')
    out.ranBy = redactSensitiveText(proof.ranBy)
  }
}

/**
 * The asker of a led ask, or null when the request is not the backup gateway's own relay of a
 * host's call (then nobody asks here). The host is the link's alias and the epoch the gateway's;
 * the session and its task are this box's copy of the sessions (the same copy the gateway reads),
 * counted only when the copy places the session on that host; the task's title is this box's own
 * and stays here (led-asks.ts hostViewOf).
 *
 * A session the copy does not hold (its host started it while the Mac was away) is named by the
 * host's word: the task its Walnut server's frame gave, which the gateway kept in the hold
 * (`led.hostNames`, set only for such a session), and only when that host saw the asking process
 * inside the session (a verified proof), which stands in for the copy's "it runs". The requester is
 * marked `hostWord` (the web card says so: types.ts), and speaks for that one session only
 * (core/approvals/same-asker.ts). A session the copy holds on another host, or with no task, is
 * never named, whatever the hold says.
 */
export async function ledAsker(req: Request, body: Record<string, unknown>): Promise<{ requester: ApprovalRequester; led: { host: string; epoch: number } } | null> {
  const sid = header(req, 'x-walnut-caller-sid')
  const { relayProofOf, CALLER_PROOF_HEADER } = await import('../../core/approvals/relay-proof.js')
  const held = relayProofOf(header(req, CALLER_PROOF_HEADER))
  const origin = requestOrigin(req)
  // The hold names the link the gateway took the call from, which is its own call's origin by construction.
  if (!held?.led || !sid || held.sid !== sid || origin !== hostOrigin(held.host)) return null
  const requester: ApprovalRequester = { host: held.host }
  const [{ readSessionProjection }, { LIVE_STATUSES }, { fromHost }] = await Promise.all([
    import('../../core/session-projection.js'), import('../../core/leader/backup-gateway.js'), import('../../core/hosts/session-host-origin.js'),
  ])
  const session = (await readSessionProjection())?.sessions.find((s) => s.id === sid)
  let live = false
  // A session id is a name, not a proof: it counts only from the host this box's copy places the session on.
  if (session?.task_id && await fromHost(session.host, origin)) {
    requester.sessionId = sid
    requester.taskId = session.task_id
    live = LIVE_STATUSES.has(session.process_status)
  } else if (!session && held.led.hostNames && held.proof.verified) {
    requester.sessionId = sid
    requester.taskId = held.led.hostNames.taskId
    requester.hostWord = true
    live = true
  }
  if (requester.taskId) {
    try {
      const { getTask } = await import('../../core/task-manager.js')
      const task = await getTask(requester.taskId)
      // The whole id only: a prefix the host named is not this box's task.
      if (task.id === requester.taskId) requester.taskTitle = task.title
    } catch { /* a task this box's copy lacks: the id is enough */ }
  }
  const cwd = str(body.cwd, 400)
  const command = str(body.command, 200)
  if (cwd) requester.cwd = cwd
  if (command) requester.command = command
  if (!requester.sessionId) requester.identity = 'none'
  // A stopped session's process may be anything by now: its proof is not read.
  else if (live) await identityFromProof(requester, held.proof)
  else { requester.identity = 'unverified'; requester.check = 'unchecked' }
  return { requester, led: { host: held.host, epoch: held.led.epoch } }
}

/**
 * A led ask's context. This box has no model access of its own and does not read the session's
 * history, so the card's summary is the asker's own why, else its request line, written at once
 * (the app reads the summary again a few times after a new ask; it finds this one the first time).
 */
export function ledContext(body: Record<string, unknown>, what: string): AskerContext {
  const why = str(body.why, 400)
  return { ...(why ? { why, whyFrom: 'asker' as const } : {}), summary: why ?? what }
}

/** `macAway: true` on a led box's list while the Mac does not answer: its own asks are not in this list. */
export function macAwayField(): { macAway?: true } {
  return leaderAnswers() ? {} : { macAway: true }
}

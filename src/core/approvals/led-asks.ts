/**
 * Led asks: the approvals a box keeps for a host while it leads that host in the Mac's place.
 *
 * While the Mac is away and the cloud companion leads a host (core/leader/backup-leader.ts), a
 * session on that host that asks for an approval had nobody to ask: approvals live on the Mac.
 * A box with the `lead-approvals` capability and the `companion_owns_asks` experiment takes such
 * an ask into a store of its own (store.ts, the file below), under an id whose shape names it as
 * the owner (approval-owner.ts). The phone lists and answers it on this box, and the host's
 * waiting command reads and spends the answer here.
 *
 * The rules, each kept by tests/core/approvals/approval-owner-ratchet.test.ts:
 *   - one owner per ask, for its whole life: the Mac never answers a led ask, this box never
 *     serves or decides one of the Mac's;
 *   - no store on the asking host: it holds no record and decides nothing;
 *   - this box takes an ask only while it leads the asking host at the call's epoch, and only for
 *     a Mac that drains the journal kind the hand-back uses (LED_ASK_JOURNAL_KIND), so a Mac that
 *     comes back can always see and reach what was asked meanwhile. A Mac names that kind only
 *     with the experiment on in its own settings and a build that relays (led-relay.ts): for any
 *     other Mac this box takes nothing;
 *   - what goes back to the host is the host view (hostViewOf): what its CLI reads, never the
 *     task's title, the asker context or a summary.
 *
 * Nothing rings from this box (it holds no push key). The waiting command reads the answer; one
 * that nothing read is told to the asking session once: by this box through the host while it still
 * leads it, else by the Mac once it has the ask's state (led-state.ts, led-mirror-effects.ts).
 *
 * The hand-back: the ask never moves. Every change of it is written for the Mac
 * (LED_ASK_JOURNAL_KIND, led-state.ts), which keeps a read-only mirror (led-mirrors.ts) and relays
 * every call on the ask to this box's door (led-relay.ts, web/routes/bridge-approvals.ts).
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { hasCapability } from '../capabilities.js'
import { isFollower } from '../server-role.js'
import type { ApprovalView } from './types.js'
import type { UserActivity } from './single-use-fence.js'

/** The experiment that turns led asks on (core/experimental.ts), beside the capability. */
export const LED_ASKS_EXPERIMENT = 'companion_owns_asks'

/**
 * The companion journal kind that carries a led ask's state to the Mac (core/companion-journal.ts).
 * This box takes an ask only for a Mac that said it drains it.
 */
export const LED_ASK_JOURNAL_KIND = 'approval-state'

/** A server that does not keep the ask, in the words every approvals route of a follower answers. */
export const LEADER_ONLY_WORDS = 'Approvals are kept on the Mac, which does not answer right now.'

/**
 * The code of a led ask this box did not make for a reason that is only "not now" (another ask is
 * on the person's devices): the leader would hold such an ask, this box holds none, so the backup
 * gateway answers that it took nothing and the host keeps its own note of the step (store.ts,
 * core/leader/led-asks-gateway.ts ledAskNotTaken). Never sent to a host: the gateway turns it.
 */
export const LED_NOT_NOW = 'led_not_now'

/**
 * This server keeps led asks in a store of its own: a follower with the capability. The experiment
 * never decides the file: a switch flipped back must not point the store at another file with asks
 * open. A leader keeps the leader's store whatever capability it was given, so a box that leads
 * (a switch of the leader to it) asks, answers and reads approvals as every leader does
 * (tests/core/approvals/approval-owner-ratchet.test.ts).
 */
export function ledAsksBox(): boolean {
  return hasCapability('lead-approvals') && isFollower()
}

/**
 * The led asks' file: per-machine (`local/`), so no home copy, git sync or leader switch moves it
 * with the leader's `approvals/`. An ask's authority never leaves the box that made it.
 */
export function ledAsksFile(): string {
  return path.join(WALNUT_HOME, 'local', 'led-asks.json')
}

/** This server takes and serves led asks now: the capability, and the experiment in its copy of the settings. */
export async function takesLedAsks(): Promise<boolean> {
  return ledAsksBox() && await ledAsksSwitchOn()
}

/**
 * The experiment alone, in this server's settings. The leader reads it for an id of a led ask's
 * shape (web/routes/approvals-led.ts): off, no such ask exists for it and the id is unknown, as
 * every unknown id; on, the ask lives on the box that made it.
 */
export async function ledAsksSwitchOn(): Promise<boolean> {
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
    return experimentalEnabled((await getConfig()).experimental, LED_ASKS_EXPERIMENT)
  } catch {
    return false
  }
}

/** What a host's CLI reads of an approval (cli-core.ts ApprovalLite): the only fields that go back to a host. */
export interface HostApprovalView {
  id: string
  status: ApprovalView['status']
  what: string
  mode: ApprovalView['mode']
  detail?: string
  digest: string
  createdAt: string
  expiresAt: string
  singleUse?: boolean
  untilBack?: true
  requester: { host: string; taskId?: string; sessionId?: string }
  answer?: { decision: string; mode: string; at: string; device: { name: string; kind: string } }
}

/**
 * The host view of a led ask. A task kept local on the Mac is in this box's copy and not on its
 * host, so its title, the asker context and any summary stay here. None of them is in the digest
 * (digest.ts), so the CLI's own checks of the record hold on this view.
 */
export function hostViewOf(a: ApprovalView): HostApprovalView {
  return {
    id: a.id, status: a.status, what: a.what, mode: a.mode,
    ...(a.detail !== undefined ? { detail: a.detail } : {}),
    digest: a.digest, createdAt: a.createdAt, expiresAt: a.expiresAt,
    ...(a.singleUse ? { singleUse: true } : {}),
    ...(a.untilBack ? { untilBack: true as const } : {}),
    requester: {
      host: a.requester.host,
      ...(a.requester.taskId ? { taskId: a.requester.taskId } : {}),
      ...(a.requester.sessionId ? { sessionId: a.requester.sessionId } : {}),
    },
    ...(a.answer ? { answer: { decision: a.answer.decision, mode: a.answer.mode, at: a.answer.at, device: { name: a.answer.device.name, kind: a.answer.device.kind } } } : {}),
  }
}

/** A route's answer for a host: its `approval` as the host view, the rest (waitToken, used, stale) as it is. */
export function hostAnswer<T extends { approval: ApprovalView }>(body: T): Omit<T, 'approval'> & { approval: HostApprovalView } {
  return { ...body, approval: hostViewOf(body.approval) }
}

/**
 * "He did something since", on a box whose session store is not the Mac's: the last request a
 * paired device (never a machine's bridge credential) made on this box, as the device check keeps
 * it (device-auth.ts lastUsedAt, written at most once a minute). The fence's retry rule reads it
 * (single-use-fence.ts); presence is not asked of an ask that does not ring.
 */
export async function ledActivity(): Promise<UserActivity> {
  try {
    const { listDevices } = await import('../device-auth.js')
    const seen = (await listDevices()).filter((d) => d.kind !== 'machine').map((d) => Date.parse(d.lastUsedAt ?? '')).filter(Number.isFinite)
    return { lastSeenAt: seen.length ? Math.max(...seen) : null, streaming: false }
  } catch {
    return { lastSeenAt: null, streaming: false }
  }
}

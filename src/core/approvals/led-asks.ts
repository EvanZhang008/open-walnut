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
 * A new ask rings the phone from this box when it holds an APNs key of its own (notify.ts, boot
 * policy `led-ask-ring`), to its copy of the Mac's phone rows (replication/kinds/push-targets.ts);
 * the Mac's mirror of it never rings. Presence is not asked (single-use-fence.ts `ring: false`).
 * The waiting command reads the answer; one that nothing read is told to the asking session once:
 * by this box through the host while it still leads it, else by the Mac once it has the ask's state
 * (led-state.ts, led-mirror-effects.ts).
 *
 * The hand-back: the ask never moves. Every change of it is written for the Mac
 * (LED_ASK_JOURNAL_KIND, led-state.ts), which keeps a read-only mirror (led-mirrors.ts) and relays
 * every call on the ask to this box's door (led-relay.ts, web/routes/bridge-approvals.ts).
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { hasCapability } from '../capabilities.js'
import { isFollower } from '../server-role.js'
import type { ApprovalAnswer, ApprovalRequester, ApprovalView } from './types.js'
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
  /** Withdrawn because the other ask of the same step decides it (core/approvals/supersedes.ts): the command acts on these, never on the words. */
  deniedElsewhere?: true
  earlierStands?: true
}

/** `true`: the field goes back to the asking host (its CLI reads it). A string: why it stays on this box. */
export type ToHost = true | string

const SCREEN = 'only a screen that shows the ask reads it; the asking command does not'
const BOOKKEEPING = 'this store\'s own bookkeeping of the ask; the asking command reads its answer from the route (used, stale), never from here'

/**
 * Every field of an ask's view (types.ts ApprovalView) and whether it goes back to the asking
 * host. The host view is built from this table alone (hostViewOf), and a field with no row is
 * left out, so a field added to the record reaches no host until it is given a row here:
 * tests/core/approvals/host-view.test.ts walks the record's fields and fails on one without a row,
 * and holds the rows that say `true` to what the CLI reads (cli-core.ts ApprovalLite).
 */
export const HOST_VIEW_FIELDS: Readonly<Record<keyof ApprovalView, ToHost>> = {
  id: true, status: true, what: true, mode: true, detail: true, digest: true, createdAt: true, expiresAt: true,
  singleUse: true, untilBack: true,
  requester: true,
  answer: true,
  detailRole: SCREEN,
  context: 'the asker context holds the task\'s goal, its last steps and a summary: a task kept local on the Mac is not on its host, so its words stay here',
  consumedAt: BOOKKEEPING,
  consumedBy: BOOKKEEPING,
  readAt: BOOKKEEPING,
  askerToldAt: BOOKKEEPING,
  requestOnly: 'the asker said it itself; its command does not read it back',
  unasked: 'a led ask is always asked: the Approvals switch is the leader\'s',
  outsideSwitch: SCREEN,
  needsPasswords: SCREEN,
  supersededBy: 'names another ask of the same task, which its own command reads by its own id',
  taskEnded: 'says what became of the task, which this box knows and its host may not hold',
  enrollsKey: 'only in records an older Walnut wrote on the leader',
  canceledReason: 'words this box or the person\'s device wrote; the command reads the status',
  canceledAt: BOOKKEEPING,
  testRun: 'which test run asked: a label of this box\'s own',
  owner: 'which box keeps the ask is read from its id\'s shape (approval-owner.ts), never from a field',
  led: 'the lead this box asked it under: its own word, for the Mac',
  supersedes: 'the earlier ask its command asked again for: the command sent that id itself, and waits on this ask alone',
  askerWaitedAt: BOOKKEEPING,
  askedAgainAs: 'set only on an ask of the leader\'s own, which is never read as a host view',
  deniedElsewhere: true, earlierStands: true,
}

/** The same for the asker (types.ts ApprovalRequester): the host reads back only the three names it sent. */
export const HOST_VIEW_REQUESTER_FIELDS: Readonly<Record<keyof ApprovalRequester, ToHost>> = {
  host: true, taskId: true, sessionId: true,
  taskTitle: 'this box\'s own copy of the task: a task kept local on the Mac has no title on its host',
  cwd: SCREEN, command: SCREEN,
  identity: 'what this box made of the asker\'s proof: shown to the person, and judged here again at a consume',
  check: 'why this box could not verify the asker: shown to the person', via: SCREEN, relayClaimed: SCREEN, process: SCREEN, ranBy: SCREEN, user: SCREEN, local: SCREEN,
  hostWord: 'this box\'s mark that it took the session and the task on the host\'s word: for the person who answers',
}

/** The same for the answer (types.ts ApprovalAnswer) and its device. */
export const HOST_VIEW_ANSWER_FIELDS: Readonly<Record<keyof ApprovalAnswer, ToHost>> = {
  decision: true, mode: true, at: true, device: true,
  keyId: 'only in records an older Walnut wrote', signature: 'only in records an older Walnut wrote',
}
export const HOST_VIEW_DEVICE_FIELDS: Readonly<Record<keyof ApprovalAnswer['device'], ToHost>> = {
  name: true, kind: true,
  id: 'the answering device\'s id is the person\'s: the command prints its name',
}

/** `v`'s fields that `fields` sends to a host, in the table's order; a field with no row, an unset one and a flag that is off are left out. */
function toHost(v: object, fields: Readonly<Record<string, ToHost>>): Record<string, unknown> {
  const from = v as Record<string, unknown>
  return Object.fromEntries(Object.keys(fields).filter((k) => fields[k] === true && from[k] !== undefined && from[k] !== false).map((k) => [k, from[k]]))
}

/**
 * The host view of a led ask. A task kept local on the Mac is in this box's copy and not on its
 * host, so its title, the asker context and any summary stay here. None of them is in the digest
 * (digest.ts), so the CLI's own checks of the record hold on this view.
 */
export function hostViewOf(a: ApprovalView): HostApprovalView {
  return {
    ...toHost(a, HOST_VIEW_FIELDS),
    requester: toHost(a.requester, HOST_VIEW_REQUESTER_FIELDS),
    ...(a.answer ? { answer: { ...toHost(a.answer, HOST_VIEW_ANSWER_FIELDS), device: toHost(a.answer.device ?? {}, HOST_VIEW_DEVICE_FIELDS) } } : {}),
  } as unknown as HostApprovalView
}

/** A route's answer for a host: its `approval` as the host view, the rest (waitToken, used, stale) as it is. */
export function hostAnswer<T extends { approval: ApprovalView }>(body: T): Omit<T, 'approval'> & { approval: HostApprovalView } {
  return { ...body, approval: hostViewOf(body.approval) }
}

/**
 * A led ask as its reader gets it where one route answers the person and a host alike (a read of
 * one ask, the list). `forHost`: the caller is on a host, so it gets the host view; anyone else gets
 * the view as it is. An ask of the leader's own (no `owner`) is not a led ask: as before.
 */
export function ledAskFor(a: ApprovalView, forHost: boolean): ApprovalView {
  return forHost && a.owner ? hostViewOf(a) as unknown as ApprovalView : a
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

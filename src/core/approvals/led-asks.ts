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
 *
 * The switch decides new asks only. Turned off, this box takes no new ask (takesLedAsks), and an
 * ask it already holds is served as before until it ends: its command's wait, consume and cancel,
 * the phone's list, read and answer, and the Mac's relay (servesLedAsk, listsLedAsks; the Mac's
 * door is there on every box with the capability). The Mac does the same on its side (led-mirrors.ts keepsLedMirrors,
 * holdsLedMirror). Every reader of the switch is listed, with which of the two it decides, in
 * tests/core/approvals/led-asks-switch-ratchet.test.ts: one that would refuse an ask already
 * taken is red there.
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { readJsonFileKept } from '../../utils/json-kept.js'
import { hasCapability } from '../capabilities.js'
import { isFollower } from '../server-role.js'
import { ownerOfApprovalId } from './approval-owner.js'
import { ANSWER_TAKE_MS, type ApprovalAnswer, type ApprovalRequester, type ApprovalView, type ApprovalsFile } from './types.js'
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

/**
 * This server takes a NEW led ask now: the capability, and the experiment in its copy of the
 * settings. Never the test for an ask that exists: that one is servesLedAsk or listsLedAsks,
 * which hold with the switch off too.
 */
export async function takesLedAsks(): Promise<boolean> {
  return ledAsksBox() && await ledAsksSwitchOn()
}

/**
 * The drain name by which a Mac says it takes no new led ask while it still names
 * LED_ASK_JOURNAL_KIND: its switch is off, and it drains the kind only to hear how the asks still
 * open end (offline-merge/apply-v2.ts drainedV2Kinds). This box then writes their states as
 * before and takes nothing new (leader/backup-gateway.ts macTakesBack). Never a record's kind.
 */
export const LED_ASKS_CLOSING = 'approval-state.no-new'

/**
 * The asks this box's own file holds, read as they are (no sweep, no write): only to tell whether
 * one is there. The kept read, as the store's own (store.ts): the file is parsed once per version
 * of it, however often a call looks, and what it hands out is shared and never changed here.
 */
async function ledAsksHeld(): Promise<Readonly<ApprovalsFile>['approvals']> {
  if (!ledAsksBox()) return []
  try {
    const file = await readJsonFileKept<ApprovalsFile>(ledAsksFile(), { version: 1, approvals: [] })
    return Array.isArray(file?.approvals) ? file.approvals : []
  } catch {
    return []
  }
}

/**
 * This box serves the ask `id`: one of its own shape, while the switch is on or while its store
 * still holds that ask. An ask's owner never changes and nobody else can answer it, so the switch
 * turned off does not take an ask already made from its asker or from the person: it is waited
 * on, answered, spent and withdrawn here until it ends. With the switch off an id this store does
 * not hold is not served, so a box that never took an ask answers exactly as before.
 */
export async function servesLedAsk(id: unknown): Promise<boolean> {
  if (!ledAsksBox() || typeof id !== 'string' || ownerOfApprovalId(id) !== 'companion') return false
  return await ledAsksSwitchOn() || (await ledAsksHeld()).some((a) => a.id === id)
}

/**
 * This box answers the list of approvals: the switch is on, or an ask it holds still waits for
 * the person (so the phone finds it while the Mac is away). Off with nothing open: 503, as before.
 */
export async function listsLedAsks(now = Date.now()): Promise<boolean> {
  return ledAsksBox() && (await ledAsksSwitchOn() || (await ledAsksHeld()).some((a) => waitsForPerson(a, now)))
}

type HeldAsk = ApprovalsFile['approvals'][number]

/** How long past its own end an ask still open in the store counts as held: its "expired" is about to be written. */
const ENDED_UNWRITTEN_MS = 60 * 60_000

/** The ask still waits for the person: open, and not past its own end. */
function waitsForPerson(a: HeldAsk, now: number): boolean {
  return a.status === 'pending' && Date.parse(a.expiresAt) > now
}

/**
 * His yes is still there for the asking command to take. A single-use yes is taken when it is
 * spent; any other when its command read it. It counts for as long as the store would give it
 * (store.ts staleYes) and never for ever: within ANSWER_TAKE_MS of his tap, and on an ask with a
 * clock of its own until that ask's end too. Every ask this box takes today is open until he
 * answers, so the first half is the rule in use.
 */
function yesNotTaken(a: HeldAsk, now: number): boolean {
  if (a.status !== 'approved' || a.consumedAt || (!a.singleUse && a.readAt)) return false
  const tapped = Date.parse(a.answer?.at ?? '')
  const justTapped = Number.isFinite(tapped) && now - tapped <= ANSWER_TAKE_MS
  return justTapped || (!a.untilBack && Date.parse(a.expiresAt) > now)
}

/**
 * An ask this box holds is not over for its asker: it is still open, or his yes is still there to
 * be taken. What its journal says in every drain answer (led-state.ts, companion-journal.ts
 * `holds`), so a Mac whose switch is off hears of that ask and of its end, and relays its command
 * to it, even when it holds no copy of it yet. An open ask counts a while past its own end too
 * (ENDED_UNWRITTEN_MS): the store writes "expired" a moment after that end, and the Mac must still
 * name the kind when it does. Never for ever: an end the store writes later than that (its timer
 * runs at most about 24.8 days, an ask open until he answers lives 30, so that one is written at
 * the next read or start) is a state in the journal, which counts by itself (companion-journal.ts).
 */
export async function holdsUnfinishedLedAsk(now = Date.now()): Promise<boolean> {
  return (await ledAsksHeld()).some((a) => (a.status === 'pending' && Date.parse(a.expiresAt) + ENDED_UNWRITTEN_MS > now) || yesNotTaken(a, now))
}

/**
 * The experiment alone, in this server's settings. The leader reads it for an id of a led ask's
 * shape (web/routes/approvals-led.ts): off, no such ask exists for it and the id is unknown, as
 * every unknown id; on, the ask lives on the box that made it.
 */
export async function ledAsksSwitchOn(): Promise<boolean> {
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
    return experimentalEnabled((await getConfig({ view: true })).experimental, LED_ASKS_EXPERIMENT)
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
  waitsForMac: 'set only on an ask of the leader\'s own, shown to the person on the companion; it is never read as a host view',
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
  tappedAt: 'for the person\'s screens: the command goes by when the answer was recorded',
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

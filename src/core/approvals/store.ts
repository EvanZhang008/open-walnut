/**
 * The approvals store: WALNUT_HOME/approvals/approvals.json on the leader. A box that keeps led
 * asks (led-asks.ts: the asks of a host it leads while the Mac is away) runs this same store on a
 * file of its own, and only for those asks; each store answers only the ids it made (approval-owner.ts).
 *
 * Pending approvals live until they are answered, canceled by their asker or reach
 * expiresAt; decided ones are kept APPROVAL_KEEP_MS (at most APPROVAL_KEEP_MAX) as the
 * record of who answered what, when, on which device and how.
 *
 * Writes go through updateJsonFile (a cross-process file lock) behind an in-process FIFO,
 * the way the inbox store does. Waiters are in-process: wait() resolves on this module's
 * own change signal or its deadline, whichever is first, then re-reads the file.
 */

import { contextSummary, type AskerContext } from './asker-context.js'
import crypto from 'node:crypto'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { WALNUT_HOME } from '../../constants.js'
import { updateJsonFile } from '../../utils/fs.js'
import { readJsonFileKept } from '../../utils/json-kept.js'
import { clause } from '../../utils/format.js'
import { bus, EventNames, type BusEvent } from '../event-bus.js'
import { tellAskerLater } from './tell-asker.js'
import { FenceRefusal, fenceRefusal, fenceSkipped, fenced, notHeldNow, ownPending, readActivity, type FenceSubject, type UserActivity } from './single-use-fence.js'
import { sameAsker } from './same-asker.js'
import {
  HELD_MARK, heldWords, holdAgain, holdAsk, kick as kickHeld, markAsked, plainHeld, reservedHeld, startHeldSweep, stepKey, type HeldAsk, type HeldVerdict, type SweepDeps,
} from './held-asks.js'
import { log } from '../../logging/index.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { approvalDigest } from './digest.js'
import { notAskerWhy, type WithdrawCaller } from './withdraw.js'
import { MORE_WAIT_TOKENS_MAX, askKeyHashOf, askedBefore, takeWaitToken, waitTokenHashes } from './ask-again.js'
import { deviceLabel } from './device-name.js'
import { approvalIdBytes, approvalIdFor, type ApprovalOwner } from './approval-owner.js'
import { LEADER_ONLY_WORDS, LED_NOT_NOW, ledActivity, ledAsksBox, ledAsksFile } from './led-asks.js'
import { bindLedStore, ledAskChanged, stampLedRev } from './led-state.js'
import { askedHereToo, mirrorsOnHisDevices } from './led-mirror-effects.js'
import type { SupersedesClaim } from './supersedes.js'
import {
  ANSWER_TAKE_MS, APPROVAL_DEFAULT_TIMEOUT_MS, APPROVAL_DETAIL_MAX, APPROVAL_KEEP_MAX, APPROVAL_KEEP_MS, APPROVAL_MAX_TIMEOUT_MS,
  APPROVAL_MIN_TIMEOUT_MS, APPROVAL_WAIT_MAX_MS, APPROVAL_WHAT_MAX, GUARD_ASKS_WORDS, isGuardAsker, isTerminal,
  type ApprovalAnswer, type ApprovalDecision, type ApprovalDeviceKind, type ApprovalRecord,
  type ApprovalRequester, type ApprovalsFile, type ApprovalView,
} from './types.js'

export const APPROVAL_CHANGED = 'approval:changed'
/** How long the asker may read a used decision again (a response lost on the way). */
export const APPROVAL_REREAD_MS = 60_000

// led-state.ts writes the state of this store's led asks for the Mac and tells their sessions: the
// store is handed to it here, since this file imports it (no import the other way).
bindLedStore({ getApproval, markAskerTold, releaseAskerTold, viewOf })

function approvalsFile(): string {
  return ledAsksBox() ? ledAsksFile() : path.join(WALNUT_HOME, 'approvals', 'approvals.json')
}

const EMPTY: ApprovalsFile = { version: 1, approvals: [] }

/**
 * The asks as stored, for a reader that only looks: one parse per version of the file, shared and
 * deep-frozen (utils/json-kept.ts); a single record this module hands out is a copy of its own (ownCopy).
 * 2026-12-15, the Mac after a wake: this 0.8 MB file was parsed 64 times in ten minutes (50 MB of
 * text, all of it garbage a moment later) for 6 writes. Writers read it in updateJsonFile, under
 * its lock, as before.
 */
function readAsks(): Promise<Readonly<ApprovalsFile>> {
  return readJsonFileKept<ApprovalsFile>(approvalsFile(), EMPTY)
}
const ownCopy = <T>(v: T): T => structuredClone(v)

/** Every ask of this store as stored (shared and frozen: read, never changed), for the copy of the waiting ones (replication/kinds/open-asks.ts) and mac-asks-away.ts. */
export async function asksAsStored(): Promise<readonly ApprovalRecord[]> {
  return (await readAsks()).approvals
}
const signal = new EventEmitter()
signal.setMaxListeners(0)

let chain: Promise<unknown> = Promise.resolve()
function serial<R>(fn: () => Promise<R>): Promise<R> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => undefined)
  return run
}

export class ApprovalError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export function viewOf(rec: ApprovalRecord): ApprovalView {
  const { waitTokenHash: _hidden, askKeyHash: _key, hereKeyHashes: _here, moreWaitTokenHashes: _more, consumedBy: _reader, stateRev: _rev, supersedesProof: _proof, ...view } = rec
  // What an older Walnut wrote may name a device by a generated id (device-name.ts): the answer's
  // device, and the title of its "Let … sign your approvals" asks, still in the history (a decided
  // one only: the title is in the record's digest, and none of them stays pending past boot).
  const asked = view.enrollsKey && view.status !== 'pending' ? /^Let "(.+)" \((Mac app|iPhone)\) sign your approvals$/.exec(view.what) : null
  const what = asked ? `Let "${deviceLabel(asked[1], asked[2] === 'iPhone' ? 'iphone' : 'mac-app')}" (${asked[2]}) sign your approvals` : view.what
  const device = view.answer?.device
  const name = device && device.kind !== 'setting' ? deviceLabel(device.name, device.kind) : device?.name
  if (what === view.what && name === device?.name) return view
  return { ...view, what, ...(device ? { answer: { ...view.answer!, device: { ...device, name: name! } } } : {}) }
}

const sha = (s: string): string => crypto.createHash('sha256').update(s, 'utf8').digest('hex')

/** The hash is one of the ask's wait tokens: its first, or one a copy of its asking write got (ask-again.ts). */
function hashMatches(rec: ApprovalRecord, hash: string): boolean {
  const a = Buffer.from(hash, 'hex')
  if (a.length !== 32) return false
  // Each compared in full, whichever matches.
  return waitTokenHashes(rec).reduce((hit, h) => {
    const b = Buffer.from(h, 'hex')
    return (a.length === b.length && crypto.timingSafeEqual(a, b)) || hit
  }, false)
}

function tokenMatches(rec: ApprovalRecord, token: string | undefined): boolean {
  return !!token && hashMatches(rec, sha(token))
}

/** Pending ones past their deadline become expired; old decided ones age out. */
function settleClock(file: ApprovalsFile, now: number): ApprovalRecord[] {
  const changed: ApprovalRecord[] = []
  for (const a of file.approvals) {
    if (a.status === 'pending' && Date.parse(a.expiresAt) <= now) {
      a.status = 'expired'
      stampLedRev(a)
      changed.push(a)
    }
  }
  const keep = file.approvals.filter((a) => a.status === 'pending' || now - Date.parse(a.answer?.at ?? a.expiresAt) < APPROVAL_KEEP_MS)
  const pending = keep.filter((a) => a.status === 'pending')
  const decided = keep.filter((a) => a.status !== 'pending').slice(-APPROVAL_KEEP_MAX)
  file.approvals = [...decided, ...pending].sort((x, y) => x.createdAt.localeCompare(y.createdAt))
  return changed
}

function announce(recs: ApprovalRecord[]): void {
  for (const rec of recs) {
    signal.emit(rec.id)
    const view = viewOf(rec)
    bus.emit(APPROVAL_CHANGED, { id: rec.id, status: rec.status, approval: view }, ['web-ui', 'approvals'], { source: 'approvals' })
    armExpiry(rec)
    // A led ask (led-asks.ts): this box holds no asks; its state goes to the Mac, and its session is told through the host this box leads (led-state.ts).
    if (rec.owner) { ledAskChanged(rec, view); continue }
    // The asking session hears the decision when nothing of it is waiting to read it (tell-asker.ts).
    tellAskerLater(rec)
    // A single-use ask that ended frees the person's devices for the next held one (held-asks.ts).
    if (rec.singleUse && rec.status !== 'pending') kickHeld()
  }
}

/**
 * A led ask changed by a write that announces nothing (the asker read or spent the answer, the
 * session was told): the Mac's mirror of it follows these too (led-state.ts).
 *
 * Every locked write of this file that changes a record counts the change on it (stampLedRev, a
 * led ask only) before the write returns, so the count is on disk with the state it counts and
 * what is written for the Mac afterwards carries both (tests/core/approvals/approval-owner-ratchet.test.ts
 * pins the writes of this file; tests/core/approvals/led-handback-outage.test.ts proves the count).
 */
function ledChanged(rec: ApprovalRecord | undefined): void {
  if (rec?.owner) ledAskChanged(rec, viewOf(rec))
}

const expiryTimers = new Map<string, NodeJS.Timeout>()
function armExpiry(rec: ApprovalRecord): void {
  const old = expiryTimers.get(rec.id)
  if (old) clearTimeout(old)
  expiryTimers.delete(rec.id)
  if (rec.status !== 'pending') return
  const ms = Math.max(0, Date.parse(rec.expiresAt) - Date.now()) + 50
  const t = setTimeout(() => {
    expiryTimers.delete(rec.id)
    // Not once a leader switch's stop began (lib/leader-clocks.ts): the next leader's boot expires the overdue ones.
    if (homeWritesStopped()) return
    void sweepExpired().catch((err) => log.web.warn('approvals: expiry sweep failed', { error: String(err) }))
  }, Math.min(ms, 2_147_000_000))
  t.unref?.()
  expiryTimers.set(rec.id, t)
}

export async function sweepExpired(): Promise<number> {
  const changed = await serial(async () => {
    let out: ApprovalRecord[] = []
    await updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
      out = settleClock(file, Date.now())
      return file
    })
    return out
  })
  announce(changed)
  return changed.length
}

/** On boot: arm the clock of every pending approval and expire the overdue ones. */
export async function initApprovals(): Promise<void> {
  // An ask has no clock of its own: the one of a task that finished (or went) is taken back. First,
  // so a boot step below that fails never leaves it unheard.
  bus.subscribe('approvals-task-done', onTaskEvent, { global: true, interest: [EventNames.TASK_PHASE_CHANGED, EventNames.TASK_DELETED] })
  // The switch Walnut set last (ask-me.ts): an off written by any other path never reads as off.
  const { loadAskMeLatch } = await import('./ask-me.js')
  await loadAskMeLatch().catch((err) => log.web.warn('approvals: reading the switch failed', { error: String(err) }))
  await sweepExpired()
  await withdrawDeviceKeyAsks().catch((err) => log.web.warn('approvals: withdrawing the device-key asks failed', { error: String(err) }))
  const file = await readAsks()
  // A decision made just before a restart, inside the asker's grace, is still told.
  const { rearmAskerNotices } = await import('./tell-asker.js')
  rearmAskerNotices(file.approvals)
  // And a decided mirror of an ask the companion keeps, that nobody read and nobody was told (led-mirror-effects.ts).
  void import('./led-mirror-effects.js').then((m) => m.rearmMirrorNotices()).catch((err) => log.web.warn('approvals: re-arming the mirrors\' notices failed', { error: String(err) }))
  for (const a of file.approvals) armExpiry(a)
  // Held single-use asks: the minute clock and the person's attention release the next (held-asks.ts).
  startHeldSweep(heldSweepDeps())
}

/** The task whose asks a bus event ends (completed, deleted), else null. Pure. */
export function taskDoneOf(event: Pick<BusEvent, 'name' | 'data'>): string | null {
  const data = event.data as { task?: { id?: string }; newPhase?: string; oldPhase?: string } | undefined
  const id = data?.task?.id
  if (!id) return null
  if (event.name === EventNames.TASK_DELETED) return id
  return event.name === EventNames.TASK_PHASE_CHANGED && data.newPhase === 'COMPLETE' && data.oldPhase !== 'COMPLETE' ? id : null
}

function onTaskEvent(event: BusEvent): void {
  const taskId = taskDoneOf(event)
  if (!taskId) return
  void withdrawTaskAsks(taskId, event.name === EventNames.TASK_DELETED ? 'Its task was deleted' : 'Its task finished')
    .catch((err) => log.web.warn('approvals: withdrawing a finished task\'s asks failed', { taskId, error: String(err) }))
}

/**
 * A task that finished (or was deleted) takes back its asks still waiting: nothing would use the
 * answer, and with no clock to end them they would stay on the person's devices for weeks.
 */
export async function withdrawTaskAsks(taskId: string, reason: string): Promise<number> {
  const out: ApprovalRecord[] = []
  let settled: ApprovalRecord[] = []
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const now = Date.now()
    settled = settleClock(file, now)
    for (const a of file.approvals) {
      if (a.status !== 'pending' || a.requester.taskId !== taskId || a.unasked) continue
      a.status = 'canceled'
      a.canceledReason = reason.slice(0, 200)
      a.canceledAt = new Date(now).toISOString()
      a.taskEnded = true
      stampLedRev(a)
      out.push(a)
    }
    return file
  }))
  announce([...settled, ...out])
  if (out.length) log.web.info('approvals: withdrew the asks of a finished task', { taskId, asks: out.map((a) => a.id) })
  return out.length
}

/**
 * Held single-use asks (held-asks.ts): one goes when a fresh ask of it would be let through now, by
 * the same checks createApproval makes (the fence, then the pending cap); one that never may is dropped.
 */
export function heldSweepDeps(tell?: SweepDeps['tell']): SweepDeps {
  return {
    verdict: async () => {
      const activity = await readActivity()
      const read = await readAsks()
      const now = Date.now()
      // As createApproval sees it after settleClock: an ask past its time counts as expired (a view, never written).
      // With the companion's asks as this leader last heard of them, while it can still hear of them
      // (led-mirror-effects.ts mirrorsOnHisDevices): they are on his devices too.
      const file: ApprovalsFile = { ...read, approvals: [...read.approvals.map((a) => (a.status === 'pending' && Date.parse(a.expiresAt) <= now ? { ...a, status: 'expired' as const } : a)), ...await mirrorsOnHisDevices(now)] }
      return (h: HeldAsk): HeldVerdict => {
        // A plain step its host kept while this leader was away: no fence, so only the caps a fresh plain ask meets.
        if (plainHeld(h)) {
          const asker = { requester: { taskId: h.requester.taskId, sessionId: h.requester.sessionId }, testRun: h.testRun } as ApprovalRecord
          return pendingCapMessage(file, h.testRun, now) === null && taskCapMessage(file, asker, now) === null ? 'go' : 'wait'
        }
        const subject = { singleUse: true, requester: { taskId: h.requester.taskId }, testRun: h.testRun, what: h.what }
        const never = notHeldNow(file, subject, now)
        if (never === 'denied' || never === 'unanswered') return never
        // Its own task's single-use ask still waiting is replaced by this one when it goes (createApproval):
        // the fence reads the file without it, as createApproval does.
        const own = ownPending(file, { requester: h.requester, testRun: h.testRun })
        const view = own.length ? { ...file, approvals: file.approvals.filter((a) => !own.includes(a)) } : file
        return fenceRefusal(view, subject, now, activity) === null && pendingCapMessage(view, h.testRun, now) === null ? 'go' : 'wait'
      }
    },
    tell: tell ?? (async (t) => (await import('./tell-asker.js')).tellHeldAsker(t)),
  }
}

/**
 * On boot: an older Walnut's asks about device keys that are still open (to let a device sign, to
 * remove one, to turn approvals off with a signature) are withdrawn. No device key exists any more
 * (types.ts), so approving one would do nothing.
 */
export async function withdrawDeviceKeyAsks(): Promise<number> {
  const file = await readAsks()
  const legacy = file.approvals.filter((a) => {
    const old = a as ApprovalRecord & { removesKey?: string; turnsAskMeOff?: true }
    return a.status === 'pending' && (!!old.enrollsKey || !!old.removesKey || !!old.turnsAskMeOff)
  })
  for (const a of legacy) {
    await cancelInternal(a.id, 'Walnut no longer keeps device keys: any device you are signed in on approves').catch(() => undefined)
  }
  if (legacy.length) log.web.info('approvals: withdrew the asks about device keys', { asks: legacy.map((a) => a.id) })
  return legacy.length
}

export interface CreateInput {
  what: string
  detail?: string
  /** Whether `detail` is the request in words (shown whole) or technical (in Details): every creator says (approval-detail-role-ratchet). */
  detailRole?: 'summary' | 'technical'
  timeoutMs?: number
  requester: ApprovalRequester
  testRun?: string
  singleUse?: boolean
  /** Why it asks and where the task stands (asker-context.ts); kept in a single-use envelope. */
  context?: AskerContext
  requestOnly?: boolean
  /** Record it as done without asking (approvals off, ask-me.ts): the gate's name. */
  unasked?: string
  /** An ask the Approvals switch never answers (an explicit `walnut approve`, the person's site list). */
  outsideSwitch?: boolean
  /** Approving it needs Passwords unlocked in the answering window (an agent's ask for a locked note). */
  needsPasswords?: boolean
  /**
   * Whether the ask stays open until the person answers, rather than expiring on its own before
   * they do: every ask of a task's or a session's (they are told the
   * answer, and a rerun picks the same ask up) has no clock of its own, only OPEN_MS as a keep limit;
   * it ends when the person answers, or its asker withdraws it (its task finished, its script was
   * stopped). `timeoutMs` is then how long the asker itself waits. `false`: its own clock. Every
   * creator says which (the guard in tests/core/approvals/until-back.test.ts). An ask from no task
   * and no session (a bare script, a CI step) keeps `timeoutMs`: nothing could come back to it.
   */
  untilBack?: boolean
  /**
   * The op id of the write that asks (op-id.ts opIdOf): a copy of that write, its answer lost on
   * the way, is answered with the same ask (ask-again.ts). Every route an agent asks through says it
   * (tests/core/approvals/ask-again-guard.test.ts).
   */
  askKey?: string
  /**
   * A led ask (led-asks.ts): the host whose link carried it and the epoch this box led it at. Set
   * only by the approvals route of a box that keeps led asks, from the backup gateway's own hold
   * (web/routes/approvals-led.ts); the ask is then this box's own, under its id shape. On such a
   * box nothing else is asked, and on the leader nothing is asked with it.
   */
  led?: { host: string; epoch: number }
  /**
   * The earlier ask of this same asker and step that this one is asked again for, with the asker's
   * proof (supersedes.ts): kept on the record as its claim, for the leader that made the earlier
   * ask. Nothing is checked or withdrawn here: a box that keeps led asks does not hold that ask,
   * and a leader that does hold it makes no second ask of the step (approvals-v1.ts).
   */
  supersedes?: SupersedesClaim
  /**
   * The person's answer to that earlier ask, given on this box before the step was asked again on it
   * (mac-asks-away.ts askWithHisAnswer, which proved the claim): the ask is made with it, asks nobody
   * and rings nothing. Only for a led ask.
   */
  answered?: Pick<AnswerInput, 'decision' | 'device' | 'tappedAt'>
}

const fenceError = (r: FenceRefusal) => new ApprovalError(r.code === 'too_many_pending' ? 429 : 409, r.code, r.message)

/** Whether a viewer (its test-run label, or none for the person) sees this approval. */
export function visibleTo(rec: Pick<ApprovalRecord, 'testRun'>, viewer: string | undefined): boolean {
  return (rec.testRun ?? undefined) === (viewer ?? undefined)
}

/**
 * A lone UTF-16 surrogate would survive JSON here but fail every Swift decoder, so one crafted
 * ask could empty the phone's list: each text is made well formed before it is kept or hashed.
 */
export function wellFormed(s: string): string {
  const f = (s as unknown as { toWellFormed?: () => string }).toWellFormed
  return f ? f.call(s) : s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
}

/** Pending approvals one asker class (the person's, or one test run's) may hold at once. */
export const APPROVAL_PENDING_MAX = 20
/**
 * How long an ask open until the person answers is kept at most (a keep limit, as decided ones are
 * kept: APPROVAL_KEEP_MS), so a record always has an end an older app can read.
 */
export const OPEN_MS = APPROVAL_KEEP_MS
/**
 * One task's (else one session's) asks waiting at once: with no clock to end them, a task asking
 * in a loop is refused here, never left to fill the person's list (single-use asks have their own
 * fence: one at a time in all).
 */
export const TASK_PENDING_MAX = 5

/** The refusal past TASK_PENDING_MAX for this asker, in its test-run class, else null. */
function taskCapMessage(file: ApprovalsFile, rec: ApprovalRecord, now: number): string | null {
  const me = rec.requester
  if (!me.taskId && !me.sessionId) return null
  // The task's asks (same-asker.ts), else, for a session with no task, that session's.
  const mine = (a: ApprovalRecord) => me.taskId ? sameAsker(a.requester, me) : !a.requester.taskId && a.requester.sessionId === me.sessionId
  const open = file.approvals.filter((a) => a.status === 'pending' && Date.parse(a.expiresAt) > now
    && (a.testRun ?? null) === (rec.testRun ?? null) && mine(a)).length
  return open >= TASK_PENDING_MAX
    ? `This task already has ${open} approvals waiting for the person. Wait for those answers (Walnut tells this session each one) before asking more; do not ask them about it elsewhere.`
    : null
}

export function cleanWhat(raw: unknown): string {
  const what = typeof raw === 'string' ? wellFormed(raw).replace(/\s+/g, ' ').trim() : ''
  if (!what) throw new ApprovalError(400, 'bad_request', 'Say what is to be approved (what).')
  if (what.length > APPROVAL_WHAT_MAX) throw new ApprovalError(400, 'bad_request', `what is at most ${APPROVAL_WHAT_MAX} characters; put the rest in detail.`)
  return what
}

/** A single-use envelope (createApproval) for this asker: its session, task and host, a nonce, the context. */
/** A looping script must not flood the phone: the refusal past the cap of asks waiting, else null. */
function pendingCapMessage(file: ApprovalsFile, testRun: string | undefined, now: number): string | null {
  const open = file.approvals.filter((a) => a.status === 'pending' && Date.parse(a.expiresAt) > now && (a.testRun ?? null) === (testRun ?? null)).length
  return open >= APPROVAL_PENDING_MAX ? `${open} approvals are already waiting for an answer; answer or withdraw some first.` : null
}

function singleUseDetailMatches(detail: string | undefined, requester: ApprovalRequester): boolean {
  if (!detail || !requester.sessionId || !requester.taskId) return false
  try {
    const value = JSON.parse(detail)
    return value?.version === 'walnut-single-use-v1' && value.sessionId === requester.sessionId
      && value.taskId === requester.taskId && value.host === requester.host
      && typeof value.nonce === 'string' && /^[0-9a-f]{64}$/.test(value.nonce)
      && typeof value.context === 'string' && value.context.length > 0
  } catch { return false }
}

export async function createApproval(input: CreateInput): Promise<{ approval: ApprovalView; waitToken: string; again?: true }> {
  const what = cleanWhat(input.what)
  // An older CLI on the machine whose guard asks does not know the asker; nobody's device rings all the same.
  if (isGuardAsker(input.requester.sessionId)) throw new ApprovalError(403, 'guard_asks', GUARD_ASKS_WORDS)
  if (input.singleUse && typeof input.detail === 'string' && wellFormed(input.detail) !== input.detail) {
    throw new ApprovalError(400, 'bad_request', 'Single-use operation context must be well-formed Unicode; it is never normalized.')
  }
  let detail = typeof input.detail === 'string' && input.detail.trim() ? wellFormed(input.detail) : undefined
  // What a copy of the asking write must ask again to be this same ask (ask-again.ts).
  const givenDetail = detail
  if (input.unasked && input.singleUse) throw new ApprovalError(400, 'bad_request', 'A single-use approval is always asked.')
  // One owner per ask: a box that keeps led asks makes only those, and nothing else makes one.
  const owner: ApprovalOwner = input.led ? 'companion' : 'mac'
  if ((owner === 'companion') !== ledAsksBox()) throw new ApprovalError(503, 'leader_only', LEADER_ONLY_WORDS)
  const answered = input.answered
  if (answered && (!input.led || !input.supersedes)) throw new ApprovalError(400, 'bad_request', 'Only an ask asked again on the cloud companion carries the answer to the earlier one.')
  if (input.singleUse && detail) {
    detail = JSON.stringify({ version: 'walnut-single-use-v1', sessionId: input.requester.sessionId,
      taskId: input.requester.taskId, host: input.requester.host,
      nonce: crypto.randomBytes(32).toString('hex'), context: detail,
      // What the person read to decide rides in the envelope the digest covers, never only an unbound requester.
      ...(input.context?.why ? { why: input.context.why } : {}),
      ...(input.context && contextSummary(input.context) ? { context_summary: contextSummary(input.context) } : {}) })
  }
  if (detail && detail.length > APPROVAL_DETAIL_MAX) {
    throw new ApprovalError(400, 'bad_request', input.singleUse ? `The single-use context envelope exceeds ${APPROVAL_DETAIL_MAX} characters; shorten the operation context.` : `detail is at most ${APPROVAL_DETAIL_MAX} characters.`)
  }
  const timeout = Math.min(APPROVAL_MAX_TIMEOUT_MS, Math.max(APPROVAL_MIN_TIMEOUT_MS, input.timeoutMs ?? (input.singleUse ? 300_000 : APPROVAL_DEFAULT_TIMEOUT_MS)))
  if (input.singleUse && (!input.requester.sessionId
    || !singleUseDetailMatches(detail, input.requester) || !Number.isFinite(timeout) || timeout > 300_000)) {
    throw new ApprovalError(400, 'strict_approval_required', 'Single-use approvals need a task session and detail, with at most five minutes for each wait.')
  }
  // One single-use ask per account at a time, only to a person who is there (single-use-fence.ts).
  const subject: FenceSubject & { detail?: string } = { singleUse: input.singleUse, unasked: input.unasked, requester: input.requester, testRun: input.testRun, detail, what, ...(input.led ? { ring: false as const } : {}) }
  // One he answered already is put before nobody: it takes no place on his devices.
  const fence = !answered && fenced(subject) && !fenceSkipped()
  // A led ask's ring (notify.ts) does not ask presence, and "the person did something since" is a paired device's request on this box.
  const activity: UserActivity | null = !fence ? null : input.led ? await ledActivity() : await readActivity()
  const now = Date.now()
  // An ask of a task or a session stays open until the person answers, while they are away too, never
  // on a clock: it is on their devices when they come back, one tap, and the asking session is told
  // the answer. A short clock would let an ask expire unseen while the person is away or while
  // Walnut restarts, a single-use ask included.
  const long = input.untilBack !== false && !input.unasked && !!(input.requester.taskId || input.requester.sessionId) && !fenceSkipped()
  const id = approvalIdFor(owner, crypto.randomBytes(approvalIdBytes(owner)).toString('base64url'))
  const createdAt = new Date(now).toISOString()
  const waitToken = crypto.randomBytes(24).toString('base64url')
  const requester = Object.fromEntries(Object.entries({ ...input.requester, host: input.requester.host || 'unknown' })
    .map(([k, v]) => [k, typeof v === 'string' ? wellFormed(v) : v])) as unknown as ApprovalRequester
  const keyHash = input.askKey ? askKeyHashOf(input.askKey) : undefined
  // The digest covers expiresAt, so the record is built once its end is known (the brake is read in the locked write).
  const build = (untilBack: boolean): ApprovalRecord => {
    const expiresAt = new Date(now + (untilBack ? OPEN_MS : timeout)).toISOString()
    return {
      id, what, ...(detail ? { detail } : {}),
      // A single-use envelope's detail is the operation's context: technical, whatever the creator said.
      ...(detail && input.detailRole === 'summary' && !input.singleUse ? { detailRole: 'summary' as const } : {}),
      digest: approvalDigest({ id, mode: 'tap', createdAt, expiresAt, host: requester.host, taskId: requester.taskId, what, detail }),
      mode: 'tap',
      requester, createdAt, expiresAt, status: 'pending', waitTokenHash: sha(waitToken),
      ...(keyHash ? { askKeyHash: keyHash } : {}),
      ...(input.testRun ? { testRun: input.testRun } : {}),
      ...(input.singleUse ? { singleUse: true } : {}),
      ...(input.context && Object.keys(input.context).length ? { context: input.context } : {}),
      ...(input.requestOnly ? { requestOnly: true } : {}),
      ...(input.outsideSwitch ? { outsideSwitch: true } : {}),
      ...(input.needsPasswords ? { needsPasswords: true } : {}),
      ...(untilBack ? { untilBack: true as const } : {}),
      ...(input.led ? { owner: 'companion' as const, led: { host: input.led.host, epoch: input.led.epoch }, stateRev: now } : {}),
      ...(input.supersedes ? { supersedes: input.supersedes.id, supersedesProof: input.supersedes.proof } : {}),
      ...(answered ? {
        status: answered.decision === 'approve' ? 'approved' as const : 'denied' as const,
        answer: answerOn(answered, now, 0),
      } : {}),
      // Approvals off: nobody is asked; the record says the step went ahead and who took it.
      ...(input.unasked ? {
        unasked: input.unasked, status: 'approved' as const, readAt: createdAt,
        answer: { decision: 'approve' as const, at: createdAt, mode: 'tap' as const, device: { name: 'Approvals off', kind: 'setting' as const } },
      } : {}),
    }
  }
  const rec = build(long)
  // A held ask of another task released just now keeps the person's devices for its ask (held-asks.ts).
  const reserved = fence && !input.led ? await reservedHeld(input.testRun, now) : null
  // The companion's asks as this leader last heard of them (led-mirrors.ts): he has them on his
  // devices too, so the fence and the caps count them beside this store's own. None with the
  // experiment off, and none on a box that keeps led asks. One this leader can no longer hear of
  // (past its own end, or its companion does not answer now) holds nothing back here
  // (led-mirror-effects.ts mirrorsOnHisDevices). A mirror of the very write that asks
  // now (its answer from the companion was lost, and this copy reached the leader) is this same
  // step, withdrawn there right after (led-mirror-effects.ts askedHereToo): never in its own way.
  const mirrors = owner === 'mac' ? (await mirrorsOnHisDevices(now)).filter((m) => !keyHash || m.askKeyHash !== keyHash) : []
  const withMirrors = (f: ApprovalsFile): ApprovalsFile => (mirrors.length ? { ...f, approvals: [...f.approvals, ...mirrors] } : f)
  let settled: ApprovalRecord[] = []
  let replaced: ApprovalRecord[] = []
  let refused: FenceRefusal | null = null
  let again: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    settled = settleClock(file, now)
    // A copy of the write that already asked (its answer lost on the way): that ask, with this
    // copy's token, before any fence or cap, which counted it when it was made (ask-again.ts).
    again = keyHash ? askedBefore(file.approvals, { keyHash, what, detail: givenDetail, singleUse: input.singleUse === true, requester, testRun: input.testRun }) : undefined
    if (again) { takeWaitToken(again, sha(waitToken)); return file }
    // This task's own single-use ask still waiting is replaced by its newer one when that one may be
    // asked now: its step moved on (a rebased commit, a new session that cannot use the old one), and
    // with no clock to end the old one it would hold every later ask of the task behind it. When the
    // newer one may not be asked now (the person is away, another task's ask is on his devices), the
    // old one stays and the fence answers as before. A session known by its host's word alone
    // replaces only its own ask, and only it replaces that one (same-asker.ts).
    const own = fence ? ownPending(file, { requester, testRun: rec.testRun }) : []
    // What he has on his devices: this store's asks and the mirrors of the companion's (a mirror is never replaced here).
    const all = withMirrors(file)
    const counted = own.length ? { ...all, approvals: all.approvals.filter((a) => !own.includes(a)) } : all
    refused = fence ? fenceRefusal(counted, subject, now, activity, reserved) : null
    if (refused && own.length) refused = fenceRefusal(all, subject, now, activity, reserved)
    if (refused) throw fenceError(refused)
    // Past a cap a new ask is refused (the held sweep makes this same check before a release; a
    // fenced single-use ask is one at a time in all, so the task's own cap never applies to it).
    // Counted without the asks this one replaces below, as the held sweep counts them.
    const message = rec.unasked || answered ? null : pendingCapMessage(counted, rec.testRun, now) ?? (fence ? null : taskCapMessage(counted, rec, now))
    if (message) {
      // A single-use ask of a task is "not now" here too: held until the person is back.
      if (fence) { refused = new FenceRefusal('too_many_pending', message, undefined, notHeldNow(all, subject, now)); throw fenceError(refused) }
      throw new ApprovalError(429, 'too_many_pending', message)
    }
    for (const a of own) {
      a.status = 'canceled'
      a.canceledReason = `Replaced by a newer ask of its task (${id})`
      a.canceledAt = createdAt
      a.supersededBy = id
      stampLedRev(a, now)
    }
    replaced = own
    file.approvals.push(rec)
    return file
  })).catch(async (err) => {
    // A led ask is never held: no sweep on this box could release it. A refusal the leader would
    // hold ("not now") says so, and the backup gateway reads it as nothing taken, so the host keeps
    // its own note of the step. One the leader would not hold either (he denied this step, it went
    // unanswered, the same ask is pending) is final, as 409 whatever its own status (the full list's
    // refusal of a denied step is 429, which the gateway reads as nothing taken): no note, so he is
    // not asked again. A refusal that is not the fence's (a plain ask past a cap) goes back as it is.
    if (input.led) {
      const r = refused as FenceRefusal | null
      if (!r) throw err
      throw new ApprovalError(r.holdable ? 503 : 409, r.holdable ? LED_NOT_NOW : r.code, r.message)
    }
    const r = refused as FenceRefusal | null
    if (!r || !r.holdable) {
      // A plain step its host kept while this leader was away, told to ask again and refused by a cap
      // here: its held ask waits again and is told again when there is room (held-asks.ts holdAgain).
      const again = err instanceof ApprovalError && err.code === 'too_many_pending' && !input.singleUse
        ? await holdAgain({ testRun: input.testRun, taskId: requester.taskId, step: stepKey(what, requester) }).catch(() => null) : null
      // With the held mark, as every held answer: the CLI reads it as "not asked yet" (exit 4), a script greps it.
      if (again) throw new ApprovalError((err as ApprovalError).status, (err as ApprovalError).code, `${(err as ApprovalError).message} ${HELD_MARK} (${again.id}) again and tells the session that first asked when there is room: do not ask again by yourself, and keep this task open.`)
      throw err
    }
    // "Not now": kept until the person is back, and its task is told then (held-asks.ts). A hold
    // that cannot be kept (full, the disk refused it, void after its deadline) answers the fence's refusal.
    const status = err instanceof ApprovalError ? err.status : 409
    const held = await holdAsk({ ...subject, what, requester }, r.code, now).catch((e) => {
      log.web.warn('approvals: holding a refused single-use ask failed', { taskId: requester.taskId, error: String(e) })
      return { full: true } as const
    })
    if ('void' in held) {
      throw new ApprovalError(status, r.code, `${r.message} Walnut held this same step until ${held.void.until} and the user did not come back, so it is void and Walnut does not hold it again now: do not ask again by yourself; say in your report that the step waits for the user's approval.`)
    }
    if (!('id' in held)) throw new ApprovalError(status, r.code, `${r.message} Walnut could not hold it either: do not ask again by yourself; say in your report that the step waits for the user's approval.`)
    throw new ApprovalError(status, r.code, `${r.message} ${heldWords(held)}`)
  })
  const before = again as ApprovalRecord | undefined
  if (before) {
    log.web.info('approval asked again by a copy of the write that asked it: the same ask', { approvalId: before.id, status: before.status, host: requester.host, taskId: requester.taskId })
    if (settled.length) announce(settled)
    // The copy's token is a new proof of the ask: the companion's copy of the waiting asks follows (replication/kinds/open-asks.ts). Never a ring.
    if (owner === 'mac' && before.status === 'pending') bus.emit(APPROVAL_CHANGED, { id: before.id, status: before.status, approval: viewOf(before) }, ['web-ui'], { source: 'approvals' })
    return { approval: viewOf(before), waitToken, again: true }
  }
  // Every ask of a step that went through ends its held ask asked the same way: a fenced one, and one its host kept while this leader was away.
  // (One done without asking, approvals off, asked nobody: it ends none.)
  if (!rec.unasked && !input.led) await markAsked({ testRun: rec.testRun, taskId: requester.taskId, step: stepKey(what, requester), singleUse: input.singleUse === true }, id, now)
  log.web.info(rec.unasked ? 'approval not asked: approvals are off' : 'approval created', { approvalId: id, mode: rec.mode, host: requester.host, taskId: requester.taskId, ...(rec.unasked ? { gate: rec.unasked } : {}) })
  // One done without asking pops up nowhere and tells no one; the history lists it.
  const out = !rec.unasked
  if (replaced.length) log.web.info('approvals: a newer single-use ask of the task replaced its older one', { approvalId: id, replaced: replaced.map((a) => a.id), taskId: requester.taskId })
  announce(out ? [...settled, ...replaced, rec] : [...settled, ...replaced])
  // The companion took this same asking write and its answer was lost: its ask is withdrawn there (led-mirror-effects.ts).
  if (keyHash && owner === 'mac') void askedHereToo(rec).catch(() => undefined)
  return { approval: viewOf(rec), waitToken }
}

export async function getApproval(id: string): Promise<ApprovalRecord | undefined> {
  const file = await readAsks()
  const rec = file.approvals.find((a) => a.id === id)
  if (rec && rec.status === 'pending' && Date.parse(rec.expiresAt) <= Date.now()) {
    await sweepExpired()
    const swept = (await readAsks()).approvals.find((a) => a.id === id)
    return swept && ownCopy(swept)
  }
  return rec && ownCopy(rec)
}

export async function listApprovals(opts: { status?: 'pending' | 'all'; limit?: number; viewer?: string } = {}): Promise<ApprovalView[]> {
  const file = await readAsks()
  const now = Date.now()
  const rows = file.approvals
    .filter((a) => visibleTo(a, opts.viewer))
    .filter((a) => opts.status === 'all' || (a.status === 'pending' && Date.parse(a.expiresAt) > now))
  // viewOf makes each view a new object; its nested fields stay the shared, frozen ones (no caller changes them).
  return rows.reverse().slice(0, opts.limit ?? 200).map(viewOf)
}

export interface AnswerInput {
  decision: ApprovalDecision
  /** The digest of the request the answering device showed: another one is refused (it changed). */
  digest?: string
  device: { name: string; kind: ApprovalDeviceKind }
  /** When he gave it (epoch ms), for one recorded here later than that (types.ts ApprovalAnswer tappedAt). */
  tappedAt?: number
  /**
   * A no he gave on the companion after his own yes there, which this store recorded meanwhile
   * (mac-asks-away.ts): it takes that yes back while no command used it. Never a yes given after it.
   */
  changesYes?: true
}

/** The no `input` takes back the yes on `rec`: said so, given after it, and nothing went on by the yes. */
function takesBack(input: AnswerInput, rec: ApprovalRecord): boolean {
  return input.changesYes === true && input.decision === 'deny' && rec.status === 'approved' && !rec.consumedAt
    && input.tappedAt !== undefined && Date.parse(rec.answer?.tappedAt ?? rec.answer?.at ?? '') <= input.tappedAt
}

/** The person's answer as a record keeps it. A tap told by another box is never from before `from` nor from after now, whatever that box's clock said. */
function answerOn(input: Pick<AnswerInput, 'decision' | 'device' | 'tappedAt'>, now: number, from: number): ApprovalAnswer {
  return {
    decision: input.decision,
    at: new Date(now).toISOString(),
    ...(input.tappedAt === undefined ? {} : { tappedAt: new Date(Math.min(now, Math.max(from, input.tappedAt))).toISOString() }),
    mode: 'tap',
    device: { name: deviceLabel(input.device.name.slice(0, 80), input.device.kind), kind: input.device.kind },
  }
}

/**
 * Record a person's answer: the route let only a person through (routes/approvals-v1.ts), from any
 * device they are signed in on, and one tap is enough for every approval. The first answer wins.
 */
export async function answerApproval(id: string, input: AnswerInput): Promise<ApprovalView> {
  if (input.decision !== 'approve' && input.decision !== 'deny') throw new ApprovalError(400, 'bad_request', 'decision is approve or deny.')
  const current = await getApproval(id)
  if (!current) throw new ApprovalError(404, 'not_found', 'No such approval.')
  if (input.digest !== undefined && input.digest !== current.digest) {
    throw new ApprovalError(409, 'changed', 'This approval is not the one your device showed; reload it.')
  }
  let out: ApprovalRecord | undefined
  let conflict: ApprovalError | undefined
  let settled: ApprovalRecord[] = []
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    settled = settleClock(file, Date.now())
    const rec = file.approvals.find((a) => a.id === id)
    if (!rec) { conflict = new ApprovalError(404, 'not_found', 'No such approval.'); return file }
    if (rec.digest !== current.digest) { conflict = new ApprovalError(409, 'changed', 'The approval changed; reload it.'); return file }
    if (takesBack(input, rec)) {
      // Its session was told of the yes, or its command looked: they hear the no as a new answer.
      delete rec.readAt
      delete rec.askerToldAt
    } else if (isTerminal(rec.status)) {
      conflict = new ApprovalError(409, `already_${rec.status}`, `This approval is already ${rec.status}.`)
      return file
    }
    rec.status = input.decision === 'approve' ? 'approved' : 'denied'
    const now = Date.now()
    rec.answer = answerOn(input, now, Date.parse(rec.createdAt) || 0)
    stampLedRev(rec)
    out = rec
    return file
  }))
  // Approvals this write found past their deadline are as expired as the sweep would make them.
  announce(settled)
  if (conflict) throw conflict
  log.web.info('approval answered', { approvalId: id, decision: input.decision, mode: out!.answer!.mode, device: out!.answer!.device.name })
  announce([out!])
  return viewOf(out!)
}

export interface WaitResult {
  approval: ApprovalView
  /** True on the one read that used the decision; a later read is refused. */
  used: boolean
  /**
   * Approved more than ANSWER_TAKE_MS before this first read, on an ask open until he answered: not
   * used, and not to be taken now (a run of the same command long after asks him anew). Judged on
   * this server's clock, never the asker's.
   */
  stale?: true
}

/**
 * The asker's read: holds until the approval is decided or `waitMs` passes (at most
 * APPROVAL_WAIT_MAX_MS), then answers its state. The first read of a decision uses it
 * (consumedAt); a read more than APPROVAL_REREAD_MS later is 409 approval_used, so one
 * approval lets one run through, while a retry of a lost response still gets its answer.
 */
export async function waitApproval(id: string, token: string | undefined, waitMs: number, reader?: string): Promise<WaitResult> {
  return waitFor(id, (rec) => tokenMatches(rec, token), waitMs, reader)
}

/**
 * waitApproval for this server's own ask that a restart carried over (core/kept-asks.ts keeps only
 * the wait token's hash, never the token): the hash must be the one the approval holds. Server
 * code only; no route takes a hash.
 */
export async function waitApprovalByTokenHash(id: string, tokenHash: string, waitMs: number): Promise<WaitResult> {
  return waitFor(id, (rec) => hashMatches(rec, tokenHash), waitMs)
}

/** The sha256 a wait token is kept as. */
export const waitTokenHashOf = (token: string): string => sha(token)

/** A yes on an ask open until he answered, first read longer than ANSWER_TAKE_MS after he gave it. */
function staleYes(rec: ApprovalRecord, now: number): boolean {
  if (!rec.untilBack || rec.status !== 'approved' || rec.consumedAt) return false
  const tapped = Date.parse(rec.answer?.at ?? '')
  return !(Number.isFinite(tapped) && now - tapped <= ANSWER_TAKE_MS)
}

/**
 * `reader`: the reading run's own id (cli-core.ts). The first read that uses a decision keeps its
 * hash; a re-read within APPROVAL_REREAD_MS (its answer lost on the way) is told used again only
 * when it is that same run, so a second run on the same ask never also goes on.
 */
async function waitFor(id: string, matches: (rec: ApprovalRecord) => boolean, waitMs: number, reader?: string): Promise<WaitResult> {
  const first = await getApproval(id)
  if (!first) throw new ApprovalError(404, 'not_found', 'No such approval.')
  if (!matches(first)) throw new ApprovalError(403, 'bad_token', 'Only the process that asked reads this approval\'s answer.')
  // An ask asked again for an earlier one: its command waits on it from here on (supersedes.ts).
  if (first.owner && first.supersedes && !first.askerWaitedAt && first.status !== 'canceled') await noteAskerWaits(id)
  if (first.status === 'pending' && waitMs > 0) {
    await new Promise<void>((resolve) => {
      const ms = Math.min(APPROVAL_WAIT_MAX_MS, waitMs)
      const done = () => { clearTimeout(t); signal.off(id, done); resolve() }
      const t = setTimeout(done, ms)
      t.unref?.()
      signal.on(id, done)
    })
  }
  const rec = await getApproval(id)
  if (!rec) throw new ApprovalError(404, 'not_found', 'No such approval.')
  if (rec.status !== 'approved' && rec.status !== 'denied') {
    if (isTerminal(rec.status)) await noteAskerRead(id)
    return { approval: viewOf(rec), used: false }
  }
  if (staleYes(rec, Date.now())) {
    await noteAskerRead(id)
    return { approval: viewOf(rec), used: false, stale: true }
  }
  if (rec.singleUse) {
    await noteAskerRead(id)
    return { approval: viewOf(rec), used: false }
  }
  let used = false
  let refused = false
  let spent: ApprovalRecord | undefined
  let consumedAt = rec.consumedAt
  const by = reader ? sha(reader) : undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const r = file.approvals.find((a) => a.id === id)
    if (!r) return file
    if (r.consumedAt) {
      // The same asker reading again right away (its answer lost on the way, a relay retry)
      // gets the same decision, and is told it used it when it names the same run (however late: a
      // link back after a minute or more); any other later read is a second use.
      const mine = !!by && r.consumedBy === by
      refused = !mine && Date.now() - Date.parse(r.consumedAt) > APPROVAL_REREAD_MS
      used = mine
      consumedAt = r.consumedAt
      return file
    }
    r.consumedAt = consumedAt = new Date().toISOString()
    r.readAt ??= consumedAt
    if (by) r.consumedBy = by
    stampLedRev(r)
    used = true
    spent = r
    return file
  }))
  ledChanged(spent)
  if (refused) throw new ApprovalError(409, 'approval_used', 'This approval\'s answer was already used; ask again.')
  return { approval: viewOf({ ...rec, consumedAt }), used }
}

/**
 * A led ask asked again for an earlier one of the leader's (`supersedes`): its command holds its wait
 * token and waits on it, noted once (types.ts askerWaitedAt), so the leader knows which of the two
 * asks its command took (supersedes.ts). Never on one already withdrawn: an ask withdrawn because
 * its command kept to the earlier one stays "not taken", in the same locked write that decides
 * between the two (withdrawAskedAgain).
 */
async function noteAskerWaits(id: string): Promise<void> {
  let taken: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const r = file.approvals.find((a) => a.id === id)
    if (!r?.owner || !r.supersedes || r.askerWaitedAt || r.status === 'canceled') return file
    r.askerWaitedAt = new Date().toISOString()
    stampLedRev(r)
    taken = r
    return file
  }))
  ledChanged(taken)
}

export interface ConsumeInput {
  token: string
  digest: string
  detail: string
  requester: ApprovalRequester
}

/**
 * The asker spends a single-use approval, once: the same session's own process (the route checked
 * it), with the context it rebuilt from what it is about to run, inside its life (five minutes, or
 * open until the person answers for a task session's ask: untilBack; its end is in the digest).
 */
export async function consumeApproval(id: string, input: ConsumeInput): Promise<WaitResult> {
  let out: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, async (file) => {
    const rec = file.approvals.find((a) => a.id === id)
    if (!rec) throw new ApprovalError(404, 'not_found', 'No such approval.')
    if (!tokenMatches(rec, input.token)) throw new ApprovalError(403, 'bad_token', 'Only the asker can consume this approval.')
    const owner = rec.requester
    if (!sameAsker(owner, input.requester, 'session')) {
      throw new ApprovalError(403, 'wrong_asker', 'This approval belongs to another task session or host.')
    }
    const digest = approvalDigest({ ...rec, host: owner.host, taskId: owner.taskId })
    if (!rec.singleUse || rec.digest !== digest
      || input.digest !== digest || !singleUseDetailMatches(rec.detail, owner)
      || JSON.parse(rec.detail!).context !== input.detail) {
      throw new ApprovalError(409, 'changed', 'The approval does not match this operation.')
    }
    // Its life (its end is in the digest): five minutes, or OPEN_MS for one open until the person answers.
    const created = Date.parse(rec.createdAt), expires = Date.parse(rec.expiresAt), now = Date.now()
    if (!Number.isFinite(created) || !Number.isFinite(expires) || created > now || expires <= now
      || expires <= created || expires - created > (rec.untilBack ? OPEN_MS : 300_000)) {
      throw new ApprovalError(409, 'approval_expired', 'The approval expired; ask again.')
    }
    if (rec.consumedAt) throw new ApprovalError(409, 'approval_used', 'This approval was already used; ask again.')
    if (rec.status !== 'approved' || rec.answer?.decision !== 'approve' || rec.answer.device.kind === 'setting') {
      throw new ApprovalError(403, 'not_approved', 'Nobody approved this operation.')
    }
    // Open until he answered: his yes is taken within ANSWER_TAKE_MS of it, never weeks after.
    const tapped = Date.parse(rec.answer.at)
    if (rec.untilBack && !(Number.isFinite(tapped) && now - tapped <= ANSWER_TAKE_MS)) {
      throw new ApprovalError(409, 'approval_expired', `The person approved this more than ${Math.round(ANSWER_TAKE_MS / 60_000)} minutes ago and it was not used then; ask again.`)
    }
    const spentAt = Date.now()
    if (expires <= spentAt) throw new ApprovalError(409, 'approval_expired', 'The approval expired; ask again.')
    rec.consumedAt = new Date(spentAt).toISOString()
    rec.readAt ??= rec.consumedAt
    stampLedRev(rec, spentAt)
    out = rec
    return file
  }, { durable: true }))
  ledChanged(out)
  return { approval: viewOf(out!), used: true }
}

/**
 * The asker read how its approval ended, by a way of its own (a browser step holding for the
 * answer, an expiry read in a wait): Walnut need not tell its session (tell-asker.ts).
 */
export async function noteAskerRead(id: string): Promise<void> {
  let read: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const r = file.approvals.find((a) => a.id === id)
    if (r && isTerminal(r.status) && !r.readAt) { r.readAt = new Date().toISOString(); stampLedRev(r); read = r }
    return file
  }))
  ledChanged(read)
}

/**
 * The summary Walnut wrote for a request still waiting (summary.ts): kept on its context, and every
 * screen showing it hears the change. Never a decided one, never over the asker's own words. True when kept.
 */
export async function setApprovalSummary(id: string, summary: string): Promise<boolean> {
  let kept: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const r = file.approvals.find((a) => a.id === id)
    // Past its deadline it is expired, even before the sweep says so: no screen shows it again.
    if (!r || r.status !== 'pending' || Date.parse(r.expiresAt) <= Date.now() || r.context?.whyFrom === 'asker') return file
    r.context = { ...(r.context ?? {}), summary: wellFormed(summary) }
    stampLedRev(r)
    kept = r
    return file
  }))
  ledChanged(kept)
  // Only the screens: not the 'approvals' channel, whose push sender (notify.ts) reads a pending one
  // as new and would ring the phone again, and not the signal, so nobody waiting on it wakes.
  if (kept) bus.emit(APPROVAL_CHANGED, { id, status: kept.status, approval: viewOf(kept) }, ['web-ui'], { source: 'approvals' })
  return !!kept
}

/** Walnut told the asking session; true only for the one write that marked it (never twice). */
export async function markAskerTold(id: string): Promise<boolean> {
  let told: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const r = file.approvals.find((a) => a.id === id)
    if (r && !r.askerToldAt && !r.readAt && !r.consumedAt) { r.askerToldAt = new Date().toISOString(); stampLedRev(r); told = r }
    return file
  }))
  ledChanged(told)
  return !!told
}

/**
 * A led ask's telling given back (led-state.ts): this box marked it and its send did not reach the
 * session (the Mac took the host back meanwhile), so the Mac may tell it. Only for a led ask.
 */
export async function releaseAskerTold(id: string): Promise<void> {
  let freed: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const r = file.approvals.find((a) => a.id === id)
    if (r?.owner && r.askerToldAt) { delete r.askerToldAt; stampLedRev(r); freed = r }
    return file
  }))
  ledChanged(freed)
}

/** The ask, when `token` is one of its wait tokens: its asker's own call (supersedes.ts reads it for a wait that reached the leader). */
export async function askOfWaitToken(id: string, token: string | undefined): Promise<ApprovalRecord | undefined> {
  const rec = await getApproval(id)
  return rec && tokenMatches(rec, token) ? rec : undefined
}

/**
 * What the leader notes on an ask of its own that was asked again on the cloud companion
 * (supersedes.ts): the asking write it answered "this ask is kept here" (types.ts hereKeyHashes),
 * or, once he approved it, the companion's ask that is the one to answer (askedAgainAs).
 */
export async function noteAskedAgain(id: string, note: { hereKeyHash: string } | { askedAgainAs: string }): Promise<void> {
  let changed: ApprovalRecord | undefined
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    const r = file.approvals.find((a) => a.id === id)
    if (!r) return file
    if ('hereKeyHash' in note) {
      if (r.hereKeyHashes?.includes(note.hereKeyHash)) return file
      r.hereKeyHashes = [...(r.hereKeyHashes ?? []), note.hereKeyHash].slice(-MORE_WAIT_TOKENS_MAX)
    } else {
      if (r.askedAgainAs) return file
      r.askedAgainAs = note.askedAgainAs
    }
    stampLedRev(r)
    changed = r
    return file
  }))
  ledChanged(changed)
}

/** The ask a write with this hash made here, if any (ask-again.ts askKeyHashOf): led-mirror-effects.ts reads it for a copy the companion also took. */
export async function askOfKeyHash(keyHash: string): Promise<ApprovalRecord | undefined> {
  const rec = (await readAsks()).approvals.find((a) => a.askKeyHash === keyHash)
  return rec && ownCopy(rec)
}

/**
 * The asker gave up (Ctrl-C, its own deadline, it went another way): the card goes away on every
 * device. The asker is the process holding the wait token, or, with no token, the asking task's
 * own session (withdraw.ts: a step Walnut asked about for it hands the agent no token).
 */
export async function cancelApproval(id: string, token: string | undefined, reason: string, caller?: WithdrawCaller): Promise<ApprovalView> {
  const first = await getApproval(id)
  if (!first) throw new ApprovalError(404, 'not_found', 'No such approval.')
  if (token) {
    if (!tokenMatches(first, token)) throw new ApprovalError(403, 'bad_token', 'Only the process that asked cancels this approval.')
  } else {
    const why = notAskerWhy(first, caller)
    if (why) throw new ApprovalError(403, 'not_asker', `Only the asker withdraws this approval: the process holding its token, or its task's own session. Here ${clause(why)}.`)
    // The person already answered: a withdrawal never undoes an answer, and the agent must not read this as taken back.
    const out = await cancelInternal(id, reason)
    if (out.status === 'approved' || out.status === 'denied') {
      throw new ApprovalError(409, 'already_answered', `Not withdrawn: the person already ${out.status} it. ${out.status === 'approved' ? 'If you no longer need the step, do not take it.' : 'Nothing was done.'}`)
    }
    return out
  }
  return cancelInternal(id, reason)
}

/**
 * A led ask asked again for an ask of the leader's is withdrawn on the leader's word (the door,
 * web/routes/bridge-approvals.ts): the leader holds the earlier ask and checked the claim
 * (supersedes.ts). Only an ask that names that very ask. `kept`: its command kept to the earlier
 * ask, so only while no wait with this ask's token was seen (asker_waits otherwise: the command
 * took this one, and the leader withdraws its own instead); the same locked write as that mark, so
 * exactly one of the two holds. `denied`: he denied the step on the leader, whoever waits. Either
 * way the record says the earlier ask stands (types.ts earlierStands), which its command reads.
 * Denied, it also says his no itself (deniedElsewhere): a run that holds only this ask (the same
 * command run again) has no earlier ask to go back to, and must never read it as ended and ask anew.
 */
export async function withdrawAskedAgain(id: string, earlier: { id: string; how: 'kept' | 'denied' }, reason: string): Promise<ApprovalView> {
  return cancelInternal(id, reason, earlier.id, {
    marks: earlier.how === 'denied' ? ['earlierStands', 'deniedElsewhere'] : ['earlierStands'],
    // The leader's ask got the same yes and its command uses that one: a yes here nobody used goes too.
    ...(earlier.how === 'kept' ? { unspentYes: true as const } : {}),
    refuse: (rec) => (rec.supersedes !== earlier.id ? new ApprovalError(409, 'not_asked_again', 'This approval was not asked again for that one; it is not withdrawn.')
      : earlier.how === 'kept' && rec.askerWaitedAt ? new ApprovalError(409, 'asker_waits', 'The asking command waits on this approval; it is not withdrawn.')
        : null),
  })
}

/**
 * Cancel without the asker's token: for Walnut's own approvals (one whose step ended, an old
 * device-key ask). `supersededBy`: the ask its own asker made in its place (supersedes.ts), so it
 * is not one he left unanswered. `how.refuse`: judged on the record inside the locked write; what
 * it returns is thrown and nothing is withdrawn. `how.marks`: what the withdrawn record says of the
 * other ask of the same step (types.ts).
 */
export async function cancelInternal(
  id: string, reason: string, supersededBy?: string,
  how: { marks?: Array<'deniedElsewhere' | 'earlierStands'>; unspentYes?: true; refuse?: (rec: ApprovalRecord) => ApprovalError | null } = {},
): Promise<ApprovalView> {
  let out: ApprovalRecord | undefined
  let refused: ApprovalError | null = null
  let settled: ApprovalRecord[] = []
  await serial(() => updateJsonFile<ApprovalsFile>(approvalsFile(), EMPTY, (file) => {
    settled = settleClock(file, Date.now())
    const rec = file.approvals.find((a) => a.id === id)
    if (!rec) return file
    refused = how.refuse?.(rec) ?? null
    // `unspentYes`: a yes no command used is withdrawn too, for one that was carried to another ask of the step (supersedes.ts).
    if (!refused && (rec.status === 'pending' || (how.unspentYes && rec.status === 'approved' && !rec.consumedAt))) {
      rec.status = 'canceled'
      rec.canceledReason = reason.slice(0, 200)
      rec.canceledAt = new Date().toISOString()
      if (supersededBy) rec.supersededBy = supersededBy
      for (const mark of how.marks ?? []) rec[mark] = true
      stampLedRev(rec)
      out = rec
    }
    return file
  }))
  announce(out ? [...settled, out] : settled)
  if (refused) throw refused
  const now = await getApproval(id)
  if (!now) throw new ApprovalError(404, 'not_found', 'No such approval.')
  return viewOf(now)
}

/** For tests: forget timers. */
export function _resetApprovalTimersForTesting(): void {
  for (const t of expiryTimers.values()) clearTimeout(t)
  expiryTimers.clear()
}

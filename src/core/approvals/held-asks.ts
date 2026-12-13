/**
 * A single-use ask the fence holds back (single-use-fence.ts) waits here until the person is back,
 * and the task that asked is told then to ask again, once (2026-11-25, Walnut VP: a Git push and a
 * leak-gate approval were refused as "user_away", told "do not ask again", and nobody ever asked
 * again: a Slack fix waited five days).
 *
 * The fence still decides when an ask may ring the person's devices; what changed is what a refusal
 * leaves behind. A refusal that only means "not now" (he is away, Walnut cannot tell, another
 * single-use ask is on his devices or is about to be, his last one ended unanswered and he has done
 * nothing since, too many asks wait) keeps a held ask, in a file beside the approvals (held.json; an
 * older Walnut never reads it). Nothing is sent to his devices while it is held.
 *
 *  - Release: once a fresh ask of it would be let through (store.ts heldSweepDeps makes the same
 *    checks createApproval makes: he is back, typed in a chat or a window or the phone app reported
 *    attention on any screen, or a phone streams a session; no other single-use ask is on his
 *    devices; the pending cap has room), the oldest held ask of its class is released: its task's
 *    session is told to take the step again now, and his devices are kept for that ask (the fence
 *    refuses another task's for RELEASE_GRACE_MS), so it goes to his devices, one tap.
 *  - Once: one held ask per step of a task (the command and folder it runs, else its line); asking
 *    again while it is held finds it (a new commit's line takes its place), and an ask of that step
 *    that goes through marks it asked. A release whose ask is refused again waits again; past
 *    MAX_RELEASES releases it ends.
 *  - Deadline: a held ask lapses HOLD_MS after it was first held, and its task is told it is void:
 *    the same step is not held again for another HOLD_MS (its task reports that it waits for him).
 *  - Never held: a step the person denied, one that reached him MAX_UNANSWERED times unanswered, a
 *    second ask of the step already on his devices; a held one that becomes such is dropped, told.
 *  - Bounded: MAX_HELD_PER_TASK open held asks per task and MAX_HELD per class; past that, not held.
 *  - The leader away (`leader_away`): an ask a session on a host made while this leader was away,
 *    which its host kept as a note of the step (offline-host-core.ts holdWrite) and the handover
 *    held here (away-asks.ts). A single-use one waits for the fence as above; a plain one
 *    (`singleUse: false`) goes as soon as a fresh plain ask would, on its own: it keeps no devices
 *    for itself and waits behind no other. One whose note names its asking call (`askKeyHash`)
 *    first waits for the cloud companion's asks to be read, and is ended when the companion asked
 *    that very call (away-asks.ts); ended so, it is open again when the companion loses that ask
 *    with its data (reopenTakenElsewhere), so the step is asked after all.
 *
 * Asked and decided only on the leader (store.ts); the sweep runs there (initApprovals).
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { log } from '../../logging/index.js'
import { readJsonFile, updateJsonFile } from '../../utils/fs.js'
import { bus, EventNames } from '../event-bus.js'
import { ownerOfApprovalId } from './approval-owner.js'
import { HELD_MARK } from './cli-core.js'
import type { FenceRefusal, FenceSubject, NotHeld } from './single-use-fence.js'
import { APPROVAL_KEEP_MS, type ApprovalRequester } from './types.js'

/** How long a held ask waits for the person before it lapses (a weekend away). `WALNUT_APPROVAL_HOLD_HOURS` overrides. */
export const HOLD_MS = 72 * 60 * 60_000
/** After a release, how long its task has to ask again; the person's devices are kept for it meanwhile. */
export const RELEASE_GRACE_MS = 10 * 60_000
/** Open held asks one class (the person's, or one test run's) may keep, and one task. */
export const MAX_HELD = 20
export const MAX_HELD_PER_TASK = 3
/** Times a held ask is released (its task told to ask again) before it ends unreached. */
export const MAX_RELEASES = 3
/** Held asks that ended stay this long as the record of what waited and what came of it. */
const KEEP_ENDED_MS = 7 * 24 * 60 * 60_000
/** A note ended for an ask the cloud companion keeps is open again when that ask is lost (reopenTakenElsewhere): kept as long as an ask can stay open. */
const keepEndedMs = (h: HeldAsk): number => (h.state === 'asked' && ownerOfApprovalId(h.askedAs) === 'companion' ? APPROVAL_KEEP_MS : KEEP_ENDED_MS)

export function holdMs(env: NodeJS.ProcessEnv = process.env): number {
  const h = Number(env.WALNUT_APPROVAL_HOLD_HOURS)
  return Number.isFinite(h) && h > 0 ? h * 60 * 60_000 : HOLD_MS
}

/** The words every held refusal carries: a newer `walnut approve` reads them as "asked, answer later" (exit 4). */
export { HELD_MARK }

/** What a held refusal tells the asker (a script prints it; an agent reads it). */
export function heldWords(h: Pick<HeldAsk, 'id' | 'until'>): string {
  return `${HELD_MARK} (${h.id}) until the user is back in Walnut, at most until ${h.until}, and then tells this session `
    + 'to take the step again: its approval goes to his devices then, one tap. Until then do not ask again and do not ask '
    + 'the user about it; asking again finds this same held ask. Keep this task open (not complete): the notice comes '
    + 'to this session, and a closed task is never told.'
}

/** Why it waits: the fence's code, or `leader_away` (its host kept it while this leader was away). */
export type HeldReason = FenceRefusal['code'] | 'leader_away'
export type HeldState = 'held' | 'released' | 'asked' | 'lapsed'
export type LapsedWhy = 'deadline' | 'no_session' | 'not_reached' | Exclude<NotHeld, 'same_pending'>

export interface HeldAsk {
  id: string
  what: string
  requester: Pick<ApprovalRequester, 'host' | 'taskId' | 'taskTitle' | 'sessionId' | 'command' | 'cwd'>
  testRun?: string
  /** Why it waits (the fence's code at the last refusal). */
  reason: HeldReason
  state: HeldState
  heldAt: string
  /** It lapses at this time when not asked by then. */
  until: string
  /** Which step of its task it is (stepKey): one held ask per step. */
  step?: string
  /** Lines of this step held before and replaced by a newer one (the release names them too). */
  earlier?: string[]
  /** How often its task was told to ask again (a release whose ask was refused again waits again). */
  releases: number
  releasedAt?: string
  /** When the release's note reached its task (a release marked but never told is released again). */
  toldAt?: string
  /**
   * `leader_away` only: whether the step asked single-use (a plain one goes without the fence), and
   * when it was asked on its host (heldAt is when this leader took it back).
   */
  singleUse?: boolean
  madeAt?: string
  /** `leader_away` only: the id of the note its host kept (`held-ask-...`), as the CLI printed it there. */
  note?: string
  /**
   * `leader_away` only: the hash of the write the noted call asks with (ask-again.ts askKeyHashOf),
   * as its host wrote it on the note, and when this leader took it. An ask the cloud companion made
   * from that same call carries the same hash on its mirror: the note is then dropped in that
   * ask's favour, and until the companion's asks were read once since `askKeyAt` the note is not
   * released (away-asks.ts). Absent on a note of an older host: released as before.
   */
  askKeyHash?: string
  askKeyAt?: string
  /** The approval its task asked when it went through. */
  askedAs?: string
  askedAt?: string
  lapsedAt?: string
  lapsedWhy?: LapsedWhy
}

interface HeldFile { version: 1; held: HeldAsk[] }
const EMPTY: HeldFile = { version: 1, held: [] }

function heldFile(): string {
  return path.join(WALNUT_HOME, 'approvals', 'held.json')
}

let chain: Promise<unknown> = Promise.resolve()
function serial<R>(fn: () => Promise<R>): Promise<R> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => undefined)
  return run
}

const classKey = (testRun: string | undefined) => testRun ?? ''
/** Held or released, not yet asked or ended. */
const live = (h: HeldAsk): boolean => h.state === 'held' || h.state === 'released'
/** Released, and the note that says "take the step again" reached its session: that cannot be taken back. */
export const toldToAskAgain = (h: Pick<HeldAsk, 'state' | 'toldAt'>): boolean => h.state === 'released' && !!h.toldAt
const ofTask = (h: HeldAsk, s: { testRun?: string; taskId?: string }): boolean =>
  classKey(h.testRun) === classKey(s.testRun) && !!s.taskId && h.requester.taskId === s.taskId

/**
 * Which step of its task an ask is: the command and the folder it runs in (a push of a new commit is
 * the same step, its line changed), else its line. Pure.
 */
export function stepKey(what: string, r: Pick<ApprovalRequester, 'command' | 'cwd'>): string {
  return r.command ? `cmd:${r.command}\u0000${r.cwd ?? ''}` : `what:${what}`
}
const stepOf = (h: HeldAsk): string => h.step ?? stepKey(h.what, h.requester)

function prune(file: HeldFile, now: number): void {
  file.held = file.held.filter((h) => live(h) || now - Date.parse(h.lapsedAt ?? h.askedAt ?? h.heldAt) < keepEndedMs(h))
}

export interface HoldInput extends FenceSubject {
  what: string
  requester: HeldAsk['requester']
  /** `leader_away`: when its host was asked (ISO), and the id of the host's note of it (what the CLI printed there). */
  madeAt?: string
  note?: string
  /** `leader_away`: the hash its host's note names the asking call by (HeldAsk.askKeyHash). */
  askKeyHash?: string
}

/** A held ask of a plain step (no fence): it goes when a fresh plain ask would. */
export const plainHeld = (h: Pick<HeldAsk, 'singleUse'>): boolean => h.singleUse === false

/** Why a refused ask was not held: the class or the task keeps the most, or its step was held to its deadline lately. */
export type NotKept = { full: true } | { void: HeldAsk }

/** A new held ask of `input` as first held, with what places it: its cleaned asker, its step, how it is asked. */
function draft(input: HoldInput, reason: HeldReason, now: number) {
  const r = input.requester
  const requester = Object.fromEntries(Object.entries({ host: r.host, taskId: r.taskId, taskTitle: r.taskTitle, sessionId: r.sessionId, command: r.command, cwd: r.cwd })
    .filter(([, v]) => typeof v === 'string' && v)) as HeldAsk['requester']
  const step = stepKey(input.what, requester)
  // Kept by its host while this leader was away: how it is asked, when, and the host's own note of it.
  const away = reason === 'leader_away' ? {
    singleUse: input.singleUse === true, ...(input.madeAt ? { madeAt: input.madeAt } : {}), ...(input.note ? { note: input.note } : {}),
    // The newest note's call, from now: a later note of the step joins this held ask and waits for the companion's asks anew.
    ...(input.askKeyHash ? { askKeyHash: input.askKeyHash, askKeyAt: new Date(now).toISOString() } : {}),
  } : {}
  // A plain step and a single-use ask of the same command are two held asks: each goes by its own
  // rule (plainHeld), so neither takes the other's place or its way of being asked.
  const plain = reason === 'leader_away' && input.singleUse !== true
  const rec: HeldAsk = {
    id: 'held-' + crypto.randomBytes(9).toString('base64url'),
    what: input.what, requester, step, ...(input.testRun ? { testRun: input.testRun } : {}),
    reason, ...away, state: 'held', heldAt: new Date(now).toISOString(), until: new Date(now + holdMs()).toISOString(), releases: 0,
  }
  return { requester, step, away, plain, rec, task: { testRun: input.testRun, taskId: r.taskId } }
}

/**
 * Keep this refused ask until the person is back: its step's live held ask (it keeps its deadline
 * and takes this newer line), else a new one. Not kept when the class or the task keeps the most,
 * or the same step lapsed at its deadline within HOLD_MS (void: its task reports that it waits).
 * Holding kicks no sweep: the checks that just refused it would refuse it again.
 */
export async function holdAsk(input: HoldInput, reason: HeldReason, now = Date.now()): Promise<HeldAsk | NotKept> {
  let out: HeldAsk | NotKept = { full: true }
  const { requester, step, away, plain, rec, task } = draft(input, reason, now)
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (file) => {
    prune(file, now)
    const mine = file.held.filter((h) => ofTask(h, task) && stepOf(h) === step && plainHeld(h) === plain)
    const found = mine.find((h) => live(h) && Date.parse(h.until) > now)
    if (found) {
      // A release whose ask was refused again (he left again) waits again, told again when it goes.
      // A different line of the same step is kept by name: the release tells the task of both.
      const earlier = found.what !== input.what ? [...(found.earlier ?? []).filter((w) => w !== input.what), found.what].slice(-3) : found.earlier
      Object.assign(found, { what: input.what, requester, step, reason, ...away, state: 'held' as const, ...(earlier?.length ? { earlier } : {}) })
      delete found.releasedAt
      delete found.toldAt
      out = { ...found }
      return file
    }
    // Void: held to its deadline and he never came back (a release its task let go is no such end).
    const ended = mine.filter((h) => h.state === 'lapsed' && h.lapsedWhy === 'deadline' && h.releases === 0 && now - Date.parse(h.lapsedAt ?? h.until) < holdMs())
      .sort((a, b) => (b.lapsedAt ?? '').localeCompare(a.lapsedAt ?? ''))[0]
    if (ended) { out = { void: { ...ended } }; return undefined }
    const open = file.held.filter((h) => live(h) && classKey(h.testRun) === classKey(input.testRun))
    if (open.length >= MAX_HELD || open.filter((h) => ofTask(h, task)).length >= MAX_HELD_PER_TASK) return undefined
    file.held.push(rec)
    out = { ...rec }
    return file
  }))
  const kept = out as HeldAsk | NotKept
  if ('id' in kept) log.web.info(reason === 'leader_away' ? 'approvals: an ask its host kept while the leader was away is held' : 'approvals: single-use ask held until the person is back', { heldId: kept.id, reason, taskId: task.taskId })
  return kept
}

/** An ask of this step went through (it is on the person's devices): its held ask is done. */
export async function markAsked(ask: { testRun?: string; taskId?: string; step: string; singleUse: boolean }, approvalId: string, now = Date.now()): Promise<void> {
  if (!ask.taskId) return
  const at = new Date(now).toISOString()
  // The held ask asked the same way: a plain ask of a command ends no held single-use ask of it, nor the reverse.
  const same = (h: HeldAsk) => live(h) && ofTask(h, ask) && stepOf(h) === ask.step && plainHeld(h) === !ask.singleUse
  // Called for every ask that goes through: the locked write only when such a held ask is there.
  const onDisk = await readJsonFile<HeldFile>(heldFile(), EMPTY).catch(() => EMPTY)
  if (!onDisk.held.some(same)) return
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (file) => {
    const found = file.held.filter(same)
    for (const h of found) Object.assign(h, { state: 'asked' as const, askedAs: approvalId, askedAt: at })
    return found.length ? file : undefined
  })).catch((err) => log.web.warn('approvals: marking a held ask asked failed', { error: String(err) }))
}

/**
 * The cloud companion made the ask of this held note's own call while it led the host (away-asks.ts:
 * the mirror carries the note's `askKeyHash`). `ended`: its session was not told yet, and it is
 * done, asked as that ask. `told`: its session was already told to take the step again (released,
 * and the note reached it): left as it is, so it is told once and ends at its rerun or quietly at
 * its deadline. `gone`: no such live held ask.
 */
export async function endTakenElsewhere(heldId: string, approvalId: string, now = Date.now()): Promise<'ended' | 'told' | 'gone'> {
  let out: 'ended' | 'told' | 'gone' = 'gone'
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (file) => {
    const h = file.held.find((x) => x.id === heldId)
    if (!h || !live(h)) return undefined
    if (toldToAskAgain(h)) { out = 'told'; return undefined }
    Object.assign(h, { state: 'asked' as const, askedAs: approvalId, askedAt: new Date(now).toISOString() })
    out = 'ended'
    return file
  }))
  return out
}

/**
 * A note whose own call the cloud companion asked before the note came (away-asks.ts keepAwayAsk):
 * never held, and recorded ended, asked as that ask, so that it can be open again when that ask is
 * lost (reopenTakenElsewhere). Ended, it takes no held ask's room. One record per ask and step.
 */
export async function recordTakenElsewhere(input: HoldInput, approvalId: string, now = Date.now()): Promise<void> {
  const { step, plain, rec, task } = draft(input, 'leader_away', now)
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (file) => {
    prune(file, now)
    if (file.held.some((h) => h.askedAs === approvalId && ofTask(h, task) && stepOf(h) === step && plainHeld(h) === plain)) return undefined
    file.held.push({ ...rec, state: 'asked', askedAs: approvalId, askedAt: new Date(now).toISOString() })
    return file
  }))
}

/**
 * The cloud companion lost the ask `approvalId` with its data: nobody will answer it, so every note
 * ended for it (endTakenElsewhere, recordTakenElsewhere) is open again, with a whole wait ahead. One
 * locked write that leaves none ended for that ask: a second call finds nothing, so each is open
 * again once. `held`: it waits as any held note, and the sweep tells its session. `tell`: its task
 * or its class keeps the most held asks already, so it is marked released for its caller to tell
 * now (releaseTold; a telling that never went out is made again by the sweep). A step that a live
 * held ask of its task already stands for joins that one: one held ask per step.
 */
export async function reopenTakenElsewhere(approvalId: string, now = Date.now()): Promise<{ held: HeldAsk[]; tell: HeldAsk[] }> {
  const out = { held: [] as HeldAsk[], tell: [] as HeldAsk[] }
  const ended = (h: HeldAsk) => h.reason === 'leader_away' && h.state === 'asked' && h.askedAs === approvalId
  const onDisk = await readJsonFile<HeldFile>(heldFile(), EMPTY).catch(() => EMPTY)
  if (!onDisk.held.some(ended)) return out
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (file) => {
    const found = file.held.filter(ended)
    for (const h of found) {
      const open = file.held.filter((x) => live(x) && classKey(x.testRun) === classKey(h.testRun))
      const mine = open.filter((x) => ofTask(x, { testRun: h.testRun, taskId: h.requester.taskId }))
      delete h.askedAs
      delete h.askedAt
      delete h.toldAt
      if (mine.some((x) => stepOf(x) === stepOf(h) && plainHeld(x) === plainHeld(h))) { file.held.splice(file.held.indexOf(h), 1); continue }
      const room = open.length < MAX_HELD && mine.length < MAX_HELD_PER_TASK
      Object.assign(h, { until: new Date(now + holdMs()).toISOString() }, room ? { state: 'held' as const } : { state: 'released' as const, releasedAt: new Date(now).toISOString(), releases: h.releases + 1 })
      ;(room ? out.held : out.tell).push({ ...h })
    }
    return found.length ? file : undefined
  }))
  return out
}

/**
 * What became of a release's note. Told: its grace runs, then it ends at its deadline unless asked.
 * Nobody to take the step again (the task closed, its sessions ended): it lapses, and the next may
 * go. A note that did not go out (the send failed) waits again, released again next pass.
 */
export async function releaseTold(heldId: string, reached: boolean | 'failed', at = new Date().toISOString()): Promise<void> {
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (f) => {
    const h = f.held.find((x) => x.id === heldId)
    if (!h || h.state !== 'released') return undefined
    if (reached === true) h.toldAt = new Date().toISOString()
    else if (reached === 'failed') { h.state = 'held'; delete h.releasedAt }
    else Object.assign(h, { state: 'lapsed' as const, lapsedAt: at, lapsedWhy: 'no_session' as const })
    return f
  }))
}

/**
 * A plain held ask (plainHeld) that was released and whose rerun a cap refused (too many asks
 * pending): it waits again and is told again when there is room, up to MAX_RELEASES. The held ask
 * that waits again, or null. (A single-use one is held again by the fence's own refusal, holdAsk.)
 */
export async function holdAgain(ask: { testRun?: string; taskId?: string; step: string }): Promise<HeldAsk | null> {
  if (!ask.taskId) return null
  const same = (h: HeldAsk) => h.state === 'released' && plainHeld(h) && ofTask(h, ask) && stepOf(h) === ask.step
  const onDisk = await readJsonFile<HeldFile>(heldFile(), EMPTY).catch(() => EMPTY)
  if (!onDisk.held.some(same)) return null
  let again: HeldAsk | null = null
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (file) => {
    const found = file.held.filter(same)
    for (const h of found) { h.state = 'held'; delete h.releasedAt; delete h.toldAt }
    again = found[0] ? { ...found[0] } : null
    return again ? file : undefined
  }))
  return again
}

/** A held ask released in its grace (its task is asking again now), for the fence to keep the devices for it. */
export async function reservedHeld(testRun: string | undefined, now = Date.now()): Promise<{ heldId: string; taskId?: string } | null> {
  const file = await readJsonFile<HeldFile>(heldFile(), EMPTY).catch(() => EMPTY)
  // A plain step keeps no devices: it is not one at a time (plainHeld).
  const h = file.held.find((x) => x.state === 'released' && !plainHeld(x) && classKey(x.testRun) === classKey(testRun) && now - Date.parse(x.releasedAt ?? x.heldAt) < RELEASE_GRACE_MS)
  return h ? { heldId: h.id, ...(h.requester.taskId ? { taskId: h.requester.taskId } : {}) } : null
}

/** A fixture server's spec starts with nothing held (routes/test-host-fixture.ts only). */
export async function _clearHeldForFixture(): Promise<void> {
  await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, () => ({ version: 1, held: [] })))
}

export async function listHeld(opts: { viewer?: string; all?: boolean } = {}): Promise<HeldAsk[]> {
  const file = await readJsonFile<HeldFile>(heldFile(), EMPTY)
  return file.held.filter((h) => classKey(h.testRun) === classKey(opts.viewer) && (opts.all || live(h)))
}

/** What the sweep decided for one held ask: tell its task to ask again, or that it lapsed. */
export interface HeldTell { held: HeldAsk; kind: 'release' | 'lapse' }

/** For one held ask now: a fresh ask of it would pass the fence (go), not yet (wait), or never (drop, why). */
export type HeldVerdict = 'go' | 'wait' | Exclude<LapsedWhy, 'deadline' | 'no_session'>

/**
 * Pure: on one snapshot, the held asks that lapse now (deadline, released MAX_RELEASES times, or
 * dropped) and the ones released now: the oldest held single-use ask of each class that may go,
 * unless one released in its grace waits, and every plain one (plainHeld) that may go.
 */
export function decideHeld(held: HeldAsk[], now: number, verdict: (h: HeldAsk) => HeldVerdict): HeldTell[] {
  const out: HeldTell[] = []
  const lapse = (h: HeldAsk, why: LapsedWhy) => out.push({ held: { ...h, lapsedWhy: why }, kind: 'lapse' })
  const inGrace = (h: HeldAsk) => h.state === 'released' && now - Date.parse(h.releasedAt ?? h.heldAt) < RELEASE_GRACE_MS
  // Held, or released and never told past its grace (Walnut stopped between marking and telling).
  const waiting = (h: HeldAsk) => h.state === 'held' || (h.state === 'released' && !h.toldAt && !inGrace(h))
  const open: HeldAsk[] = []
  for (const h of held.filter(live)) {
    if (Date.parse(h.until) <= now) { lapse(h, 'deadline'); continue }
    // Released this often and its ask never went through: something keeps refusing it; ring no more.
    if (waiting(h) && h.releases >= MAX_RELEASES) { lapse(h, 'not_reached'); continue }
    const v = waiting(h) ? verdict(h) : 'wait'
    if (v === 'denied' || v === 'unanswered') { lapse(h, v); continue }
    open.push(h)
  }
  // A plain step is no single-use ask: it waits behind no other task's and keeps no devices for
  // itself. One of a task at a time, the oldest first, and none while one of that task was told
  // and is in its grace: every release is judged on this one snapshot, so several at once would
  // all see the same room under the caps and the later reruns would be refused.
  const plainOpen = open.filter(plainHeld)
  const taskOf = (h: HeldAsk) => `${classKey(h.testRun)}\u0000${h.requester.taskId ?? ''}`
  for (const k of new Set(plainOpen.map(taskOf))) {
    const mine = plainOpen.filter((h) => taskOf(h) === k)
    if (mine.some(inGrace)) continue
    const next = mine.filter(waiting).sort((a, b) => a.heldAt.localeCompare(b.heldAt)).find((h) => verdict(h) === 'go')
    if (next) out.push({ held: next, kind: 'release' })
  }
  const fencedOpen = open.filter((h) => !plainHeld(h))
  for (const c of new Set(fencedOpen.map((h) => classKey(h.testRun)))) {
    const mine = fencedOpen.filter((h) => classKey(h.testRun) === c)
    if (mine.some(inGrace)) continue
    const next = mine.filter(waiting).sort((a, b) => a.heldAt.localeCompare(b.heldAt)).find((h) => verdict(h) === 'go')
    if (next) out.push({ held: next, kind: 'release' })
  }
  return out
}

export interface SweepDeps {
  /** For each held ask at `now` (the sweep's own time), what a fresh ask of it would meet (store.ts reads the approvals and the person once). */
  verdict(now?: number): Promise<(h: HeldAsk) => HeldVerdict>
  /** Tell the asking task; false when it has no session to tell. */
  tell(t: HeldTell): Promise<boolean>
}

let deps: SweepDeps | null = null
export function setHeldSweepDeps(d: SweepDeps | null): void { deps = d }

/** One pass: lapse what is past its deadline or may never be asked, release the next one when the person is back. */
export async function sweepHeld(now = Date.now()): Promise<HeldTell[]> {
  if (!deps) return []
  const file = await readJsonFile<HeldFile>(heldFile(), EMPTY)
  if (!file.held.some(live)) return []
  const decided = decideHeld(file.held, now, await deps.verdict(now))
  const at = new Date(now).toISOString()
  const told: HeldTell[] = []
  for (const t of decided) {
    // Mark first (once, under the lock), tell after: a crash between them loses a note, never sends two.
    let won = false
    await serial(() => updateJsonFile<HeldFile>(heldFile(), EMPTY, (f) => {
      const h = f.held.find((x) => x.id === t.held.id)
      // Decided on what it was: a newer line held in between is decided on the next pass.
      if (!h || h.state !== t.held.state || h.what !== t.held.what) return undefined
      if (t.kind === 'release') { Object.assign(h, { state: 'released' as const, releasedAt: at, releases: h.releases + 1 }); delete h.toldAt }
      else Object.assign(h, { state: 'lapsed' as const, lapsedAt: at, lapsedWhy: t.held.lapsedWhy })
      t.held = { ...h }
      won = true
      return f
    }))
    if (!won) continue
    // A released ask its task chose not to take again ends quietly: it was told, and "do nothing" was an answer.
    const quiet = t.kind === 'lapse' && t.held.lapsedWhy === 'deadline' && !!t.held.toldAt
    let reached: boolean | 'failed'
    try { reached = quiet ? true : await deps.tell(t) } catch (err) {
      reached = 'failed'
      log.web.warn('approvals: telling a held ask\'s task failed', { heldId: t.held.id, error: String(err) })
    }
    if (t.kind === 'release') await releaseTold(t.held.id, reached, at)
    log.web.info(`approvals: held ask ${t.kind === 'release' ? 'released' : 'lapsed'}`, { heldId: t.held.id, taskId: t.held.requester.taskId, why: t.held.lapsedWhy, told: reached })
    told.push(t)
  }
  return told
}

// The sweep: on a clock while anything is held, and soon after a sign of the person or an ask ending.
const TICK_MS = 60_000
export const KICK_MS = 2_000
const SUBSCRIBER = 'approvals-held'
let timer: NodeJS.Timeout | null = null
let kickTimer: NodeJS.Timeout | null = null
let running: Promise<unknown> | null = null
let again = false

function run(): void {
  // A leader switch's stop began (src/lib/leader-clocks.ts): the held file is leader data, written no more.
  if (homeWritesStopped()) return
  // A kick during a pass runs one more pass after it, never a second at once.
  if (running) { again = true; return }
  running = sweepHeld().catch((err) => log.web.warn('approvals: held sweep failed', { error: String(err) })).finally(() => {
    running = null
    if (again && deps) { again = false; run() }
  })
}

/** Sweep soon (debounced): the person showed up, or a single-use ask ended. Only once the sweep runs (startHeldSweep). */
export function kick(): void {
  if (!deps || !timer || kickTimer) return
  kickTimer = setTimeout(() => { kickTimer = null; run() }, KICK_MS)
  kickTimer.unref?.()
}

/** On the leader (initApprovals): the minute clock, and a kick whenever a window or the phone app reports the person's attention. */
export function startHeldSweep(d: SweepDeps): void {
  deps = d
  if (timer) clearInterval(timer)
  timer = setInterval(run, TICK_MS)
  timer.unref?.()
  bus.subscribe(SUBSCRIBER, () => kick(), { global: true, interest: [EventNames.TIME_BANKED] })
  run()
}

export function stopHeldSweep(): void {
  if (timer) clearInterval(timer)
  if (kickTimer) clearTimeout(kickTimer)
  timer = kickTimer = null
  again = false
  deps = null
  bus.unsubscribe(SUBSCRIBER)
}

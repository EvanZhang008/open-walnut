/**
 * Mirrors: the leader's read-only copy of the asks the cloud companion keeps (led-asks.ts).
 *
 * An ask the companion made while it led a host stays the companion's for its whole life: only its
 * store answers, waits on, spends or withdraws it. What crosses to the leader is the ask's state,
 * one `approval-state` record of the companion's journal per change (led-state.ts), which the
 * leader's drain applies here (offline-merge/apply-approval-state.ts). So the leader's console, its
 * Needs you line and its `GET /api/v1/approvals` hold both boxes' asks, the fence and the caps
 * count them (one single-use ask on the person's devices at a time, across both boxes, from the
 * next drain on) while this leader can still hear of them (led-mirror-effects.ts
 * mirrorsOnHisDevices), and an answer nothing read is told to the asking session
 * (led-mirror-effects.ts).
 *
 * The rule this file keeps (tests/core/approvals/approval-owner-ratchet.test.ts):
 *   - a mirror's `view` is written only by importLedAskState, from a record whose count of the
 *     ask's changes (`rev`) is newer than the mirror's. Nothing here, and nothing else on the
 *     leader, answers, expires, spends or withdraws a mirror: a click in the console is relayed
 *     to the companion (web/routes/approvals-relay.ts), and the leader's clock ends none;
 *   - `lost` is the one other mark: the companion's own store answered that it has no such ask
 *     (led-relay.ts `ask_lost`). The view stays as the companion last said it; the mirror is shown
 *     as withdrawn, "lost with the cloud companion's data". A later record of the ask clears it.
 *
 * A file of its own (`approvals/led-mirrors.json`), never rows of `approvals.json`: a release older
 * than this file never reads it, so it lists no mirror as an ask of its own, lets nobody answer one
 * in its store, expires none on its clock and tells no session an answer the companion never got.
 * It moves with the leader's data like the rest of `approvals/`.
 *
 * Listed and counted only while this server is the leader and keeps mirrors (keepsLedMirrors):
 * the experiment on in its settings, or, with it off, while a mirror is still open. The switch
 * stops new asks only: an ask the companion took while it was on stays in the person's lists, in
 * the fence and the caps, and its states are still drained (offline-merge/apply-v2.ts), until it
 * ends. Off with none open, every list, the fence and the caps are as before, and the file is left
 * as it is for the day the switch is turned on again. One mirror read by its id (ledMirror,
 * holdsLedMirror) is read whatever the switch says: only a call on that very ask reads it.
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { readJsonFile, updateJsonFile } from '../../utils/fs.js'
import { bus } from '../event-bus.js'
import { isFollower } from '../server-role.js'
import { ownerOfApprovalId } from './approval-owner.js'
import { ledAsksSwitchOn } from './led-asks.js'
import { supersedesOf, type SupersedesClaim } from './supersedes.js'
import { APPROVAL_KEEP_MAX, APPROVAL_KEEP_MS, type ApprovalRecord, type ApprovalView } from './types.js'

/** One state of a led ask, as the companion's journal carries it (led-state.ts). */
export interface LedAskState {
  id: string
  /**
   * The companion's count of this ask's changes, kept with the ask in its store (types.ts
   * `stateRev`): the highest wins, a lower or equal one changes nothing.
   */
  rev: number
  view: ApprovalView
  /** The ask reached its end (answered, expired or withdrawn). */
  ended: boolean
  led: { host: string; epoch: number }
  /** The hash of the op id of the write that asked (ask-again.ts), for a copy of it that reached the leader. */
  askKeyHash?: string
  /** The ask of this leader's own that it says it was asked again for, with the asker's proof: a claim, checked in supersedes.ts. */
  supersedes?: SupersedesClaim
}

export interface LedMirror extends LedAskState {
  importedAt: string
  /** The companion's store answered that it has no such ask (see the header). */
  lost?: { at: string }
}

interface LedMirrorsFile { version: 1; mirrors: LedMirror[] }

const EMPTY: LedMirrorsFile = { version: 1, mirrors: [] }
/** The store's event, under its own name here (store.ts APPROVAL_CHANGED; this file imports nothing of the store). */
const APPROVAL_CHANGED = 'approval:changed'
export const LOST_REASON = 'Lost with the cloud companion\'s data'

export function ledMirrorsFile(): string {
  return path.join(WALNUT_HOME, 'approvals', 'led-mirrors.json')
}

let chain: Promise<unknown> = Promise.resolve()
function serial<R>(fn: () => Promise<R>): Promise<R> {
  const run = chain.then(fn, fn)
  chain = run.catch(() => undefined)
  return run
}

/** A mirror the person can still answer and its command still waits on: open as its owner last said, not lost, not past its own end. */
function stillOpen(m: LedMirror, now: number): boolean {
  return !m.lost && m.view.status === 'pending' && Date.parse(m.view.expiresAt) > now
}

/** Every mirror in the file, whatever the switch says. */
async function held(): Promise<LedMirror[]> {
  const file = await readJsonFile<LedMirrorsFile>(ledMirrorsFile(), EMPTY)
  return Array.isArray(file?.mirrors) ? file.mirrors : []
}

/**
 * This server keeps mirrors: the leader, with the experiment on in its settings, or with it off
 * while a mirror is still open (see the header: the switch turned off never strands an ask the
 * companion already took).
 */
export async function keepsLedMirrors(now = Date.now()): Promise<boolean> {
  if (isFollower()) return false
  return await ledAsksSwitchOn() || (await held().catch(() => [])).some((m) => stillOpen(m, now))
}

/**
 * Every mirror this leader holds, the switch on or off: for the start's sweep of answers nobody
 * was told (led-mirror-effects.ts rearmMirrorNotices), which must not skip an ask that ended
 * after the switch was turned off. None on a follower.
 */
export async function heldLedMirrors(): Promise<LedMirror[]> {
  return isFollower() ? [] : held()
}

/**
 * This leader holds a mirror of the ask `id`, the switch on or off: the companion took that ask
 * and keeps it, so a call on it is relayed there (web/routes/approvals-led.ts) for as long as the
 * mirror is kept. Never true on a follower.
 */
export async function holdsLedMirror(id: string): Promise<boolean> {
  return !isFollower() && (await held().catch(() => [])).some((m) => m.id === id)
}

const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** A journal record's state, or null when it is not one (a shape this leader does not take). */
export function readLedAskState(raw: Record<string, unknown>): LedAskState | null {
  const view = raw.view as ApprovalView | undefined
  const led = raw.led as { host?: unknown; epoch?: unknown } | undefined
  const rev = raw.stateRev
  if (!text(raw.askId) || ownerOfApprovalId(raw.askId) !== 'companion') return null
  if (typeof rev !== 'number' || !Number.isFinite(rev) || rev <= 0) return null
  if (!view || typeof view !== 'object' || view.id !== raw.askId || view.owner !== 'companion') return null
  if (!text(view.what) || !text(view.status) || !text(view.digest) || !text(view.createdAt) || !text(view.expiresAt)) return null
  if (!view.requester || typeof view.requester !== 'object' || !text(view.requester.host)) return null
  if (!led || !text(led.host) || typeof led.epoch !== 'number') return null
  // Never a wait token's hash, the asking write's, or the run that used it: a view only (store.ts viewOf).
  const { waitTokenHash: _t, askKeyHash: _k, moreWaitTokenHashes: _m, consumedBy: _c, stateRev: _r, supersedesProof: _p, ...clean } = view as ApprovalView & Partial<ApprovalRecord>
  // A claim that is not whole (no proof, an id that is not the leader's shape) is no claim: the mirror is kept without it.
  const claim = supersedesOf(view.supersedes, raw.supersedesProof)
  return {
    id: raw.askId, rev, view: clean as ApprovalView, ended: raw.ended === true || view.status !== 'pending',
    led: { host: led.host, epoch: led.epoch },
    ...(text(raw.askKeyHash) ? { askKeyHash: raw.askKeyHash } : {}),
    ...(claim && claim !== 'bad' ? { supersedes: claim } : {}),
  }
}

/** What every screen and the fence read of a mirror: its view, or, lost, the view as withdrawn. */
export function mirrorView(m: LedMirror): ApprovalView {
  if (!m.lost || m.view.status !== 'pending') return m.view
  return { ...m.view, status: 'canceled', canceledReason: LOST_REASON, canceledAt: m.lost.at }
}

/** Old ended mirrors age out as the store's history does; a pending one stays until its owner ends it or loses it. */
function prune(file: LedMirrorsFile, now: number): void {
  const open = file.mirrors.filter((m) => mirrorView(m).status === 'pending')
  const ended = file.mirrors
    .filter((m) => mirrorView(m).status !== 'pending' && now - Date.parse(m.lost?.at ?? m.view.answer?.at ?? m.view.canceledAt ?? m.importedAt) < APPROVAL_KEEP_MS)
    .slice(-APPROVAL_KEEP_MAX)
  file.mirrors = [...ended, ...open].sort((x, y) => x.view.createdAt.localeCompare(y.view.createdAt))
}

/** Every screen showing it hears the change. Only the screens: a mirror never rings a phone (notify.ts listens on 'approvals'). */
function announce(m: LedMirror): void {
  const view = mirrorView(m)
  bus.emit(APPROVAL_CHANGED, { id: m.id, status: view.status, approval: view }, ['web-ui'], { source: 'approvals' })
}

/**
 * Take one state of a led ask. Idempotent by id and rev: a record met again (a drain that stopped
 * halfway and repeats), or one older than what the mirror holds, changes nothing.
 * `before`: the mirror as it was, when this state replaced one.
 */
export async function importLedAskState(state: LedAskState): Promise<{ applied: boolean; mirror: LedMirror; before?: LedMirror }> {
  let mirror!: LedMirror
  let before: LedMirror | undefined
  let applied = false
  await serial(() => updateJsonFile<LedMirrorsFile>(ledMirrorsFile(), EMPTY, (file) => {
    const at = file.mirrors.findIndex((m) => m.id === state.id)
    const cur = at >= 0 ? file.mirrors[at] : undefined
    // Nothing changes, so nothing is written (a companion that starts writes every ask again).
    if (cur && cur.rev >= state.rev) { mirror = cur; return file }
    before = cur
    // The owner said it again: it has the ask, so a `lost` mark goes.
    mirror = {
      id: state.id, rev: state.rev, view: state.view, ended: state.ended, led: state.led,
      ...(state.askKeyHash ? { askKeyHash: state.askKeyHash } : {}),
      ...(state.supersedes ? { supersedes: state.supersedes } : {}),
      importedAt: new Date().toISOString(),
    }
    if (at >= 0) file.mirrors[at] = mirror
    else file.mirrors.push(mirror)
    applied = true
    prune(file, Date.now())
    return file
  }))
  if (applied) announce(mirror)
  return { applied, mirror, ...(before ? { before } : {}) }
}

/**
 * The companion's store answered that it has no such ask: the mirror is shown as withdrawn, lost
 * with the companion's data. True when this call marked it (a mirror still open, not marked yet).
 */
export async function noteLedAskLost(id: string): Promise<boolean> {
  let marked: LedMirror | undefined
  await serial(() => updateJsonFile<LedMirrorsFile>(ledMirrorsFile(), EMPTY, (file) => {
    const m = file.mirrors.find((x) => x.id === id)
    if (!m || m.lost || m.view.status !== 'pending') return file
    m.lost = { at: new Date().toISOString() }
    marked = m
    return file
  }))
  if (marked) announce(marked)
  return !!marked
}

/** The mirrors while this server keeps them (keepsLedMirrors), from one read of the file. */
async function mirrors(now = Date.now()): Promise<LedMirror[]> {
  if (isFollower()) return []
  const all = await held()
  return await ledAsksSwitchOn() || all.some((m) => stillOpen(m, now)) ? all : []
}

/**
 * One mirror by its id, the switch on or off (see the header): what the relay of that ask reads
 * (its asking host), and what the telling of its answer reads, also after the last open mirror
 * ended and this leader stopped keeping them.
 */
export async function ledMirror(id: string): Promise<LedMirror | undefined> {
  if (isFollower()) return undefined
  return (await held()).find((m) => m.id === id)
}

/** The mirrors of the asks that say they were asked again for this ask of the leader's own (supersedes.ts): a claim each, not yet checked. */
export async function ledMirrorsClaiming(earlierId: string): Promise<LedMirror[]> {
  return (await mirrors()).filter((m) => m.supersedes?.id === earlierId)
}

/** The mirrors a viewer sees (its test-run label, or none for the person), newest first; pending only by default. */
export async function listLedMirrors(opts: { status?: 'pending' | 'all'; viewer?: string } = {}): Promise<ApprovalView[]> {
  return (await mirrors())
    .map(mirrorView)
    .filter((v) => (v.testRun ?? undefined) === (opts.viewer ?? undefined))
    .filter((v) => opts.status === 'all' || v.status === 'pending')
    .reverse()
}

/**
 * The companion's asks as rows of the store's own shape: every mirror but a lost one (nobody
 * decided it), each with the asking write's hash, so a copy of that write that reached the leader
 * is told apart (led-mirror-effects.ts askedHereToo). What the fence and the caps count of them is
 * led-mirror-effects.ts mirrorsOnHisDevices. None unless this server keeps mirrors.
 */
export async function ledMirrorRows(): Promise<ApprovalRecord[]> {
  return (await mirrors()).filter((m) => !m.lost)
    .map((m) => ({ ...m.view, waitTokenHash: '', ...(m.askKeyHash ? { askKeyHash: m.askKeyHash } : {}) }))
}

/**
 * The ONE quiet gate for a push to the person's phone. Every sender (a letter, a thread, an
 * approval, the general notifications) asks `holdPushForQuiet` once it would deliver (after its
 * own device choice), and tests/core/notifications/notice-audience.test.ts fails on a sender
 * that skips it or reads quiet itself.
 *
 * While quiet holds (a focus block, macOS Focus mirrored by Rhythm, the person's own toggle)
 * NO push goes out, asks included, except the few THROUGH_QUIET names (a push worth nothing once
 * quiet ends: the Mac about to stop on a flat battery): what needs the person waits in the inbox, the bell and its
 * thread. A hold that follows a state outside Walnut (the mirrored macOS Focus) holds pushes for at
 * most 12 hours from when that state began (open-hold.ts). When quiet ends, ONE push says what still waits (the item itself when it is one),
 * never one per item, and never for what was answered meanwhile (2026-11-17, the user: "why it
 * even send me notification even I am in focus mode"). What is held is kept on disk
 * (machine-local), so a restart in the middle of a focus block, a deploy, loses none of it.
 * The web app's notices outside the window follow the same rule
 * (web/src/contexts/notifications/system-notice.ts).
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { getConfig } from '../config-manager.js'
import { log } from '../../logging/index.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { getQuiet, logQuietSkipOnce, onQuietChanged, quietStateOf, quietSuppresses, type QuietHold, type QuietState } from '../quiet/quiet-state.js'
import { isFollower } from '../server-role.js'
import { deliverPush } from './deliver.js'
import { accountDoorsGuarded, doorsClosed, holdUntilDoorsOpen, outwardDoorRefusal } from '../leader/switch/doors.js'
import { ACTIVE_LEASE_MS, parseMode, selectDevices } from './letter-push-policy.js'
import { lapsedHolds, lapseLine, nextLapseAt, pushQuietOf } from './open-hold.js'

export interface HeldPush {
  /** `approval:<id>`, `letter:<id>`, `thread:<id>`, `push:<title>`. One per key. */
  key: string
  title: string
  /** Held because this server could not send (no write permission), not for quiet. */
  doors?: true
}

/**
 * The pushes quiet does not hold, each with why: a closed list, every entry a decision
 * (tests/core/notifications/notice-audience.test.ts holds every `through:` to it). Only a push that
 * is worth nothing once quiet ends belongs here. The doors still hold it, and the phone's own Focus
 * still decides whether it rings (it goes out time-sensitive).
 */
export const THROUGH_QUIET = {
  'mac-battery': 'the Mac is about to stop on a flat battery: held for after quiet, it would come once the Mac had stopped, and a stopped Mac sends nothing (2026-12-17: 3.5 hours on battery to a 75 minute stop, under a Do Not Disturb that had held every push for 5 days)',
} as const

export type ThroughQuiet = keyof typeof THROUGH_QUIET

/** The reasons a sender reports for a held push. */
export const QUIET_HELD = 'quiet mode is on'
export const DOORS_HELD = 'held: this server is not the leader now, it goes out once it may send'
const DOORS_RELEASE_KEY = 'push-quiet-hold'

/** At most this many items are remembered; the count still says how many waited. */
const MAX_HELD = 50

const held = new Map<string, HeldPush>()
let heldCount = 0
/**
 * The outside holds (holdKey) that held something kept here: the push after one lapses says why
 * only when it held what goes out, not for what the person's own toggle held after it lapsed.
 */
const heldBy = new Set<string>()
/** False when what is held was kept by an older Walnut, which did not record heldBy: any lapse may have held it. */
let heldByKnown = true
const holdKey = (h: QuietHold): string => `${h.source}@${h.outsideSince}`
let listening = false
let loaded: Promise<void> | null = null
let writeChain: Promise<void> = Promise.resolve()

function heldFile(): string {
  // `local/` is this machine's own (git-sync never carries it): a held push is this box's to send.
  return path.join(WALNUT_HOME, 'local', 'quiet-held-push.json')
}

function persist(): Promise<void> {
  // heldBy is left out while what is held came from an older Walnut, so a restart still knows that.
  const body = { version: 1, count: heldCount, items: [...held.values()], ...(heldByKnown ? { heldBy: [...heldBy] } : {}) }
  writeChain = writeChain.then(() => writeJsonFile(heldFile(), body)).catch((err) => {
    log.notif.warn('push: could not keep what quiet holds', { error: err instanceof Error ? err.message : String(err) })
  })
  return writeChain
}

function ensureLoaded(): Promise<void> {
  loaded ??= (async () => {
    const raw = await readJsonFile<{ count?: unknown; items?: unknown } | null>(heldFile(), null).catch(() => null)
    for (const one of Array.isArray(raw?.items) ? raw.items : []) {
      const o = one as Record<string, unknown>
      if (typeof o?.key === 'string' && typeof o.title === 'string' && !held.has(o.key)) {
        held.set(o.key, { key: o.key, title: o.title, ...(o.doors === true ? { doors: true as const } : {}) })
      }
    }
    heldCount = Math.max(held.size, typeof raw?.count === 'number' ? raw.count : 0)
    const by = (raw as { heldBy?: unknown } | null)?.heldBy
    for (const one of Array.isArray(by) ? by : []) if (typeof one === 'string') heldBy.add(one)
    if (!Array.isArray(by) && heldCount > 0) heldByKnown = false
  })()
  return loaded
}

/**
 * The words of the one push after quiet. `lapse` (open-hold.ts lapseLine) says why it comes while
 * a hold with no end is still on.
 */
export function catchUpPush(items: readonly HeldPush[], count = items.length, lapse?: string | null): { title: string; body: string } | null {
  if (count === 0 || items.length === 0) return null
  if (count === 1) {
    if (lapse && !items[0]!.doors) return { title: items[0]!.title, body: `${lapse} This waited.` }
    return { title: items[0]!.title, body: items[0]!.doors ? 'It waited while Walnut could not notify you.' : 'It waited while you were focusing.' }
  }
  const titles = items.slice(0, 2).map((i) => i.title)
  const more = count > 2 ? `, and ${count - 2} more` : ''
  return { title: `${count} things waited for you`, body: `${lapse ? `${lapse} ` : ''}${titles.join('; ')}${more}.` }
}

/** Does this still wait on the person? An approval answered or a letter read meanwhile does not. */
async function stillWaiting(key: string): Promise<boolean> {
  try {
    if (key.startsWith('approval:')) {
      const { getApproval } = await import('../approvals/store.js')
      return (await getApproval(key.slice('approval:'.length)))?.status === 'pending'
    }
    if (key.startsWith('letter:')) {
      const { getLetter } = await import('../human-inbox/store.js')
      const letter = await getLetter(key.slice('letter:'.length), { deferBodies: true })
      return !!letter && !letter.read
    }
  } catch { /* unreadable: say it, rather than lose it */ }
  return true
}

async function releaseHeld(): Promise<void> {
  await ensureLoaded()
  const raw = await rawPushQuiet()
  // Quiet came back before this ran (a focus block right after another): keep holding.
  if (pushQuietOf(raw).active) return
  const lapse = lapseLine(lapsedHolds(raw).filter((h) => !heldByKnown || heldBy.has(holdKey(h))))
  // The outward door BEFORE the held items are cleared: a machine without the write permission
  // keeps them, and the release runs again when the permission arrives.
  if (accountDoorsGuarded() && outwardDoorRefusal('push', 'walnut-quiet-catchup')) {
    releaseWhenDoorsOpen()
    return
  }
  const items = [...held.values()]
  const lost = Math.max(0, heldCount - items.length)
  held.clear()
  heldCount = 0
  heldBy.clear()
  heldByKnown = true
  await persist()
  if (isFollower()) return
  const waiting: HeldPush[] = []
  for (const item of items) if (await stillWaiting(item.key)) waiting.push(item)
  const words = catchUpPush(waiting, waiting.length + lost, lapse)
  if (!words) return
  const tokens = (await getConfig()).push_tokens ?? []
  // The person's own device settings decide, as for a decision letter; a phone in front gets none.
  const chosen = selectDevices(tokens.map((t) => ({
    entry: t, mode: parseMode(t.mode),
    ...(t.key_name ? { name: t.key_name } : {}),
    ...(typeof t.active_at === 'number' ? { activeAt: t.active_at } : {}),
    ...(t.letter_types ? { types: t.letter_types } : {}),
  })), 'action_required', Date.now(), ACTIVE_LEASE_MS)
  if (chosen.length === 0) return
  const out = await deliverPush(chosen.map(({ device }) => device.entry), { ...words, priority: 10, collapseId: 'walnut-quiet-catchup' })
  log.notif.info('push: the one reminder after quiet', { items: waiting.length, sent: out.sent, failed: out.failed, reason: out.reason, ...(lapse ? { lapse } : {}) })
}

/** The held items go out (one push) the moment this machine gets the write permission. */
function releaseWhenDoorsOpen(say?: () => void): void {
  holdUntilDoorsOpen(DOORS_RELEASE_KEY, () => {
    if (held.size > 0 || heldCount > 0) release()
  }, say)
}

function release(): void {
  void releaseHeld().catch((err) => {
    log.notif.warn('push: the reminder after quiet failed', { error: err instanceof Error ? err.message : String(err) })
  })
}

/** Server boot: follow quiet from the start, and send what a restart left held once it is off. */
export function initQuietHold(): void {
  if (listening) return
  listening = true
  onQuietChanged('push-quiet-hold', (state: QuietState) => {
    if (!pushQuietOf(state).active && (held.size > 0 || heldCount > 0)) release()
    armLapse(state)
  })
  void ensureLoaded().then(async () => {
    const raw = await rawPushQuiet()
    if ((held.size > 0 || heldCount > 0) && !pushQuietOf(raw).active) release()
    armLapse(raw)
  }).catch(() => { /* nothing kept */ })
}

let lapseTimer: ReturnType<typeof setTimeout> | null = null

/** One timer for the moment the next hold with no end stops holding pushes: what waited goes out then. */
function armLapse(state: QuietState): void {
  if (lapseTimer) clearTimeout(lapseTimer)
  lapseTimer = null
  const at = nextLapseAt(state)
  if (at === null) return
  // setTimeout's ceiling is about 24.8 days; a hold this young lapses well within it.
  lapseTimer = setTimeout(() => {
    lapseTimer = null
    void rawPushQuiet().then((raw) => {
      if ((held.size > 0 || heldCount > 0) && !pushQuietOf(raw).active) release()
      armLapse(raw)
    }).catch(() => { /* the next quiet change arms it again */ })
  }, Math.max(0, at - Date.now()) + 1_000)
  lapseTimer.unref?.()
}

/**
 * Whether quiet holds a push about this task. A hold that names tasks (a focus block on one task,
 * a focus space) lets a push about one of them through; every other hold still holds it.
 */
async function quietHolds(quiet: QuietState, about: { taskId?: string | null }): Promise<boolean> {
  if (!quiet.active) return false
  if (about.taskId && quiet.holds.some((h) => h.scope)) {
    const { scopeTaskLookup } = await import('../task-manager.js')
    if (!quietSuppresses(quiet, { taskId: about.taskId, lookup: await scopeTaskLookup() })) return false
  }
  return true
}

/**
 * The quiet a push from this box obeys: its own holds, and on the cloud companion the Mac's too.
 * The person sets quiet on the Mac, and the companion keeps a copy of its holds
 * (replication/kinds/push-targets.ts macQuietHere), each ending by its `until` on the companion's
 * clock; a hold the companion keeps itself (its quiet.json) holds a push there as well. Either one
 * holds it.
 */
async function pushQuiet(): Promise<QuietState> {
  return pushQuietOf(await rawPushQuiet())
}

/** pushQuiet with every hold, the ones that lapsed for push too. */
async function rawPushQuiet(): Promise<QuietState> {
  const own = await getQuiet()
  if (!isFollower()) return own
  const { macQuietHere } = await import('../replication/kinds/push-targets.js')
  const mac = await macQuietHere()
  if (!mac || !mac.active) return own
  if (!own.active) return mac
  return quietStateOf([...mac.holds, ...own.holds])
}

/** Whether a push about this task would be held by quiet right now (nothing is kept): what a sender tells an agent about where the person was asked. */
export async function quietHoldsPushNow(about: { taskId?: string | null } = {}): Promise<boolean> {
  return quietHolds(await pushQuiet(), about)
}

/**
 * Why a push would be held right now, in holdPushForQuiet's words, or null; nothing is kept and
 * nothing logged. For a sender that waits for the hold to end instead of sending into it (the test
 * push asked for when the Mac is away, push-test.ts).
 */
export async function pushHeldNow(about: { taskId?: string | null } = {}): Promise<string | null> {
  const quiet = await pushQuiet()
  if (!quiet.active) return doorsClosed() ? DOORS_HELD : null
  return (await quietHolds(quiet, about)) ? QUIET_HELD : null
}

/**
 * The reason this push is held (the sender sends nothing now; the one reminder after the hold
 * covers it), or null when it may go. Quiet holds it; so does a server that may not send now
 * (no write permission: a restart waiting for its earlier permission to run out), whose held
 * items go out once it may. `channel` names the sender in the one log line per set of holds.
 *
 * What is held is kept for that one reminder only where a reminder can follow: never on a follower
 * (the cloud companion ringing for the asks it keeps), whose release sends nothing, and never for
 * a sender that says `remember: false` (a test push). There the push is simply not sent. On the
 * companion the quiet it judges by is the Mac's as well as its own (pushQuiet).
 */
export async function holdPushForQuiet(
  channel: string, item: HeldPush, about: { taskId?: string | null } = {}, opts: { remember?: false; through?: ThroughQuiet } = {},
): Promise<string | null> {
  const remember = opts.remember !== false && !isFollower()
  if (remember) await ensureLoaded()
  const raw = await rawPushQuiet()
  const quiet = pushQuietOf(raw)
  // An outside hold lapsed while its timer could not run (the Mac asleep): what it held goes out
  // now, before this push, not hours later.
  if (!quiet.active && raw.active && remember && (held.size > 0 || heldCount > 0)) {
    await releaseHeld().catch((err) => log.notif.warn('push: the reminder after quiet failed', { error: err instanceof Error ? err.message : String(err) }))
  }
  const through = !!opts.through && Object.hasOwn(THROUGH_QUIET, opts.through)
  if (quiet.active && through) log.notif.info('push: goes through quiet', { channel, through: opts.through, holds: quiet.holds.map((h) => h.source) })
  if (!quiet.active || through) {
    if (!doorsClosed()) return null
    if (!remember) return DOORS_HELD
    await keep({ ...item, doors: true })
    // One log line per period of closed doors.
    releaseWhenDoorsOpen(() => log.notif.info('push: held while this server is not the leader', { channel }))
    return DOORS_HELD
  }
  if (!(await quietHolds(quiet, about))) return null
  logQuietSkipOnce(channel, quiet)
  if (!remember) return QUIET_HELD
  for (const h of quiet.holds) if (h.outsideSince !== undefined && h.until === undefined) heldBy.add(holdKey(h))
  await keep(item)
  initQuietHold()
  armLapse(quiet)
  return QUIET_HELD
}

async function keep(item: HeldPush): Promise<void> {
  await ensureLoaded()
  if (!held.has(item.key)) heldCount++
  if (held.size < MAX_HELD || held.has(item.key)) held.set(item.key, item)
  await persist()
}

/** Tests: what quiet holds now. */
export function heldPushes(): { items: HeldPush[]; count: number } {
  return { items: [...held.values()], count: heldCount }
}

/** Tests and server teardown: forget the in-memory state (the file stays for the next start). */
export function resetQuietHold(): void {
  held.clear()
  heldCount = 0
  heldBy.clear()
  heldByKnown = true
  loaded = null
  // A test's bus.clear() drops the subscription: the next init subscribes again.
  listening = false
  if (lapseTimer) clearTimeout(lapseTimer)
  lapseTimer = null
}

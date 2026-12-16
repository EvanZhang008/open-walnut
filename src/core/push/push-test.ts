/**
 * The test push (web/routes/push-test.ts, POST and GET /api/push/test): one notification from the
 * box it runs on, never relayed, so the person sees that THIS box can ring the phone. On the Mac it
 * goes from the Mac; on the cloud companion from the companion, with its own APNs key and its copy
 * of the Mac's phone rows (send-rows.ts). docs/reference/ios-push-notifications.md, "The test push".
 *
 *   now            one push at once, at most one per PUSH_TEST_EVERY_MS on this box;
 *   when Mac away  on a box with a backup leader (the companion) that has heard the Mac since it
 *                  started: ONE pending request, kept in `local/push-test.json` (this machine's
 *                  own: git sync never carries `local/`) for PENDING_TEST_MS, a new one replacing
 *                  it. Every MAC_AWAY_CHECK_MS the box asks its backup leader; once it says the Mac
 *                  is away and nothing would hold a push now (quiet, the Mac's or its own, or
 *                  a server that may not send), the request is taken (written off before the
 *                  send, so a crash never sends it twice) and sent, and the result is kept with
 *                  it and logged as one line.
 *                  While a push would be held it keeps waiting, within its 24 h, and says
 *                  what holds it (`pending.heldBy`); a request that runs out unsent leaves a
 *                  result that says why it waited (the hold, or a Mac never seen away).
 *
 * What it looks like: "Walnut test notification", the sender and the time in UTC, data
 * `{ type: 'push_test' }`, never a sound, `active` now and `passive` when the Mac is away (it may
 * arrive at night), and a collapse id of its own. Only APNs rows (the native app's) get it, and only
 * rows of a device still paired count. A test sent now under quiet is not sent (quiet-hold.ts),
 * and nothing is kept for after quiet. No answer ever carries a token: rows are counted, never listed.
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { writeJsonFile } from '../../utils/fs.js'
import { readJsonFileKept } from '../../utils/json-kept.js'
import { followerName, isFollower } from '../server-role.js'
import { thisMachine } from '../own-machine.js'
import { serialChain } from '../replication/kind-follower.js'
import type { BackupLeaderStatus } from '../leader/backup-leader.js'
import type { PushTargetsUse } from '../replication/kinds/push-targets.js'
import { apnsStatus } from './apns.js'
import { deliverPush } from './deliver.js'
import { partitionByPairing } from './paired-rows.js'
import { holdPushForQuiet, pushHeldNow } from './quiet-hold.js'
import { sendableRows } from './send-rows.js'
import { tokenKind, type PushContent } from './send.js'
import { EXPERIMENTAL_FEATURES } from '../experimental.js'
import { LED_ASKS_EXPERIMENT } from '../approvals/led-asks.js'

export const PUSH_TEST_TYPE = 'push_test'
export const PUSH_TEST_TITLE = 'Walnut test notification'
export const PUSH_TEST_COLLAPSE_ID = 'walnut-push-test'
export const PUSH_TEST_EVERY_MS = 30_000
export const PENDING_TEST_MS = 24 * 60 * 60_000
export const MAC_AWAY_CHECK_MS = 30_000

/** What one test push did. */
export interface PushTestResult {
  at: string
  whenMacAway: boolean
  /** Distinct APNs device tokens of devices still paired that this box would send to. */
  devices: number
  sent: number
  failed: number
  /** Why nothing (or not everything) went out: no rows, quiet, no APNs key, Apple's answer, a failure. */
  reason?: string
  /** When-Mac-away only: when this box last heard the Mac. */
  primaryLastSeenAt?: string
  /** When-Mac-away only: what the Mac's last heartbeat said of `cloud_bridge.backup_leader` (null: none yet). */
  backupAllowed?: boolean | null
}

export interface PendingPushTest {
  requestedAt: string
  expiresAt: string
  /** The Mac was away but a push would have been held, by this (quiet-hold.ts words): it waits for the hold to end. */
  heldBy?: string
}

interface StateFile { v: 1; pending: PendingPushTest | null; last: PushTestResult | null }

function stateFile(): string {
  return path.join(WALNUT_HOME, 'local', 'push-test.json')
}

const iso = (ms: number): string => new Date(ms).toISOString()
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** The kept read (utils/json-kept.ts): the 30 s check and every GET look; nothing here changes what it gets. */
async function readState(): Promise<StateFile> {
  const raw = await readJsonFileKept<Partial<StateFile> | null>(stateFile(), null).catch(() => null)
  const p = raw?.pending
  const pending = p && typeof p.requestedAt === 'string' && typeof p.expiresAt === 'string'
    ? { requestedAt: p.requestedAt, expiresAt: p.expiresAt, ...(typeof p.heldBy === 'string' && p.heldBy ? { heldBy: p.heldBy } : {}) }
    : null
  const last = raw?.last && typeof raw.last.at === 'string' ? raw.last : null
  return { v: 1, pending, last }
}

/** Every read-change-write of the file, one after another: a check and a new request never cross. */
let serial = serialChain()

async function writeState(s: StateFile): Promise<void> {
  await writeJsonFile(stateFile(), s, { mode: 0o600 })
}

/** Who sent it, in the middle of a sentence. */
function senderWords(): string {
  if (!isFollower()) return thisMachine()
  const name = followerName()
  return name.charAt(0).toLowerCase() + name.slice(1)
}

export function pushTestContent(o: { at: number; macAway: boolean }): PushContent {
  const when = `${iso(o.at).slice(11, 16)} UTC`
  return {
    title: PUSH_TEST_TITLE,
    body: `Sent by ${senderWords()} at ${when}${o.macAway ? ' while the Mac was away' : ''}`,
    data: { type: PUSH_TEST_TYPE },
    priority: 10,
    collapseId: PUSH_TEST_COLLAPSE_ID,
    silent: true,
    interruptionLevel: o.macAway ? 'passive' : 'active',
  }
}

const SWITCH_NAME = EXPERIMENTAL_FEATURES.find((f) => f.id === LED_ASKS_EXPERIMENT)?.name ?? LED_ASKS_EXPERIMENT

/** On a box that rings from its copy of the Mac's rows (push-targets.ts pushTargetsUse), why it has none to ring. */
export const NO_ROWS_WORDS: Record<PushTargetsUse, string> = {
  in_use: 'The Mac\'s phone rows here list no iPhone with the Walnut app: open the Walnut iPhone app once so it registers for notifications, and the Mac sends its row here with its next round of copies.',
  none: `This server has no copy of the Mac's phone rows yet. The Mac sends it only while its experiment "${SWITCH_NAME}" is on, with its next round of copies, and only a Mac on a Walnut that has this copy (update the Mac if it is older).`,
  no_settings: 'This server keeps no copy of the Mac\'s settings, so it cannot tell that the Mac still lets it ring the phone, and it rings none. On the Mac, turn on "Settings and speech vocabulary" under "What the cloud companion keeps" in Settings.',
  switch_off: `The Mac's experiment "${SWITCH_NAME}" reads off in this server's copy of its settings, so it rings no phone.`,
  stale: 'The Mac still sends its settings here but no longer its phone rows (a Mac on an older Walnut, or a copy this server refuses), so the copy here is out of date and not used.',
  not_kept: 'This server keeps no copy of the Mac\'s phone rows: only the Mac and the cloud companion ring the phone.',
}

/** Why this box holds no row to send to, in words the person can act on. */
async function noRowsWords(): Promise<string> {
  if (!isFollower()) return `No iPhone is registered for notifications on ${thisMachine()}.`
  const { pushTargetsUse } = await import('../replication/kinds/push-targets.js')
  return NO_ROWS_WORDS[await pushTargetsUse()]
}

export const ALL_UNPAIRED_WORDS = 'every row belongs to a device that is no longer paired here'

/**
 * The APNs rows this box sends a test to (the native app's; Expo rows belong to the retired app),
 * and those of a device still paired, which are what it counts. deliverPush gets all of them, so
 * the Mac still writes off its unpaired rows as every push does.
 */
async function testRows() {
  const rows = (await sendableRows()).filter((r) => tokenKind(r) === 'apns')
  const { live } = await partitionByPairing(rows)
  return { rows, devices: new Set(live.map((r) => r.token)).size }
}

async function send(macAway: boolean, now: number): Promise<PushTestResult> {
  const { rows, devices } = await testRows()
  const base = { at: iso(now), whenMacAway: macAway, devices }
  if (rows.length === 0) return { ...base, sent: 0, failed: 0, reason: await noRowsWords() }
  const held = await holdPushForQuiet('push-test', { key: 'push-test', title: PUSH_TEST_TITLE }, {}, { remember: false })
  if (held) return { ...base, sent: 0, failed: 0, reason: held }
  const out = await deliverPush(rows, pushTestContent({ at: now, macAway }))
  const reason = out.reason ?? (out.unpaired > 0 && out.sent === 0 ? ALL_UNPAIRED_WORDS : undefined)
  return { ...base, sent: out.sent, failed: out.failed, ...(reason ? { reason } : {}) }
}

let lastNowAt = 0

/** A test push now, or how long until the next one may go (429). */
export async function pushTestNow(now = Date.now()): Promise<{ ok: true; result: PushTestResult } | { ok: false; retryAfterMs: number }> {
  if (now - lastNowAt < PUSH_TEST_EVERY_MS) return { ok: false, retryAfterMs: PUSH_TEST_EVERY_MS - (now - lastNowAt) }
  lastNowAt = now
  const result = await send(false, now)
  await serial(async () => writeState({ ...(await readState()), last: result }))
  log.notif.info('push test: sent now', { ...result })
  return { ok: true, result }
}

/**
 * The Mac is away by the backup leader's own rule (backup-leader.ts tickOnce): no heartbeat for
 * its takeover window, stretched by a restart notice. `primaryHeard` alone cannot say it: it turns
 * true at the first heartbeat after this box started and stays true for the life of the process.
 * Never heard since this box started counts from its start (`primaryLastSeenAt` is then the boot).
 */
export function macAwayNow(s: Pick<BackupLeaderStatus, 'primaryLastSeenAt' | 'takeoverMs' | 'restartingUntil'>, now: number): boolean {
  const restart = s.restartingUntil !== null && s.restartingUntil > now ? s.restartingUntil - s.primaryLastSeenAt : 0
  return now - s.primaryLastSeenAt >= Math.max(s.takeoverMs, restart)
}

/** This box's backup leader's status, or null where there is none (anything but the companion). */
async function leaderStatus(): Promise<BackupLeaderStatus | null> {
  const leader = await (await import('../leader/backup-leader.js')).getBackupLeader()
  return leader ? leader.status() : null
}

export const NO_BACKUP_LEADER_WORDS = 'This server does not stand in for the Mac, so it cannot tell when the Mac is away. Ask the cloud companion: from the Mac, POST /api/push/test with box "companion" and whenMacAway true.'
export const MAC_NEVER_HEARD_WORDS = 'The cloud companion has not heard from the Mac since it started, so it cannot tell when the Mac goes away. Ask again once the Mac runs and is connected to it.'

type RequestRefusal = { ok: false; code: 'no_backup_leader' | 'mac_never_heard'; message: string }

/** Keep ONE request to send a test once the Mac is away (a new one replaces the old). */
export async function requestPushTestWhenMacAway(now = Date.now()): Promise<{ ok: true; pending: PendingPushTest } | RequestRefusal> {
  const status = await leaderStatus()
  if (!status) return { ok: false, code: 'no_backup_leader', message: NO_BACKUP_LEADER_WORDS }
  // A box that never heard the Mac counts from its own start: "away" would only mean "never seen".
  if (!status.primaryHeard) return { ok: false, code: 'mac_never_heard', message: MAC_NEVER_HEARD_WORDS }
  const pending = { requestedAt: iso(now), expiresAt: iso(now + PENDING_TEST_MS) }
  await serial(async () => writeState({ ...(await readState()), pending }))
  log.notif.info('push test: waiting for the Mac to be away', { ...pending })
  armCheck()
  return { ok: true, pending }
}

export type PendingCheck = 'none' | 'expired' | 'waiting' | 'sent' | 'no_backup_leader'

/** Why a request ran out unsent: what last held it while the Mac was away, else that the Mac was never seen away. */
function expiredWords(p: PendingPushTest): string {
  const window = `between ${p.requestedAt} and ${p.expiresAt}`
  return p.heldBy
    ? `Not sent: the Mac was away ${window}, but a push would have been held then (${p.heldBy}), and the request ran out.`
    : `Not sent: this server did not see the Mac away ${window}, and the request ran out.`
}

/** The request and the hold already said in the log: one line per hold of one request. */
let heldSaid = ''

/**
 * One look at the pending request: expired, still waiting, or sent now. `status` stands in for the
 * backup leader's (tests). At most one send per request: it is written off before it is sent.
 */
export function checkPendingPushTest(now = Date.now(), status?: BackupLeaderStatus | null): Promise<PendingCheck> {
  return serial(async () => {
    const state = await readState()
    if (!state.pending) { disarm(); return 'none' }
    if (Date.parse(state.pending.expiresAt) <= now) {
      // Its result says why it never went, so GET shows it in place of an earlier one.
      const { devices } = await testRows().catch(() => ({ devices: 0 }))
      const last: PushTestResult = { at: iso(now), whenMacAway: true, devices, sent: 0, failed: 0, reason: expiredWords(state.pending) }
      await writeState({ v: 1, pending: null, last })
      log.notif.info('push test: the request to send it while the Mac is away expired', { ...state.pending })
      disarm()
      return 'expired'
    }
    const s = status === undefined ? await leaderStatus() : status
    if (!s) return 'no_backup_leader'
    if (!macAwayNow(s, now)) {
      // The Mac is back: a hold seen while it was away is no longer what the request waits for.
      if (state.pending.heldBy) await writeState({ ...state, pending: { requestedAt: state.pending.requestedAt, expiresAt: state.pending.expiresAt } })
      return 'waiting'
    }
    // A push now would be held and lost (nothing is kept on this box for after quiet): wait it out.
    const held = await pushHeldNow()
    if (held) {
      // Kept with the request (GET shows it, and a request that runs out says it), written when it changes.
      if (state.pending.heldBy !== held) await writeState({ ...state, pending: { ...state.pending, heldBy: held } })
      const said = `${state.pending.requestedAt}|${held}`
      if (heldSaid !== said) { heldSaid = said; log.notif.info('push test: the Mac is away, waiting while a push would be held', { reason: held, ...state.pending }) }
      return 'waiting'
    }
    await writeState({ ...state, pending: null })
    const away = { primaryLastSeenAt: iso(s.primaryLastSeenAt), backupAllowed: s.backupAllowed }
    let result: PushTestResult
    try {
      result = { ...await send(true, now), ...away }
    } catch (err) {
      result = { at: iso(now), whenMacAway: true, devices: 0, sent: 0, failed: 0, reason: `The send failed: ${errorText(err)}`, ...away }
    }
    await writeState({ v: 1, pending: null, last: result })
    log.notif.info('push test: sent while the Mac was away', { ...result })
    disarm()
    return 'sent'
  })
}

let timer: ReturnType<typeof setInterval> | null = null

function armCheck(): void {
  if (timer) return
  timer = setInterval(() => {
    void checkPendingPushTest().catch((err) => log.notif.warn('push test: the check failed', { error: errorText(err) }))
  }, MAC_AWAY_CHECK_MS)
  timer.unref?.()
}

function disarm(): void {
  if (timer) clearInterval(timer)
  timer = null
}

/** Boot, on a box with a backup leader: a request a restart left pending is checked again. */
export async function resumePendingPushTest(): Promise<{ stop: () => void }> {
  if ((await readState()).pending) armCheck()
  return { stop: disarm }
}

/** What GET /api/push/test answers about this box: whether it can send now, its last result, its pending request. */
export async function pushTestReport(): Promise<Record<string, unknown>> {
  const [apns, { rows, devices }, state, status] = await Promise.all([apnsStatus(), testRows(), readState(), leaderStatus()])
  const reason = !apns.configured ? apns.reason
    : devices > 0 ? undefined
      : rows.length > 0 ? `No phone to ring: ${ALL_UNPAIRED_WORDS}.` : await noRowsWords()
  return {
    from: senderWords(),
    configured: apns.configured,
    environment: apns.environment,
    devices,
    canSendNow: apns.configured && devices > 0,
    ...(reason ? { reason } : {}),
    // Apple's last refusal or a connection error here (as GET /api/push/status says it): never a token.
    ...(apns.lastError ? { lastError: apns.lastError } : {}),
    last: state.last,
    pending: state.pending,
    ...(status ? {
      macAway: macAwayNow(status, Date.now()),
      primaryHeard: status.primaryHeard,
      primaryLastSeenAt: iso(status.primaryLastSeenAt),
      backupAllowed: status.backupAllowed,
    } : {}),
  }
}

/** Tests only. */
export function _resetPushTestForTesting(): void {
  lastNowAt = 0
  heldSaid = ''
  disarm()
  serial = serialChain()
}

/**
 * The test push (web/routes/push-test.ts, POST and GET /api/push/test): one notification from the
 * box it runs on, never relayed, so the person sees that THIS box can ring the phone. On the Mac it
 * goes from the Mac; on the cloud companion from the companion, with its own APNs key and its copy
 * of the Mac's phone rows (send-rows.ts). docs/reference/ios-push-notifications.md, "The test push".
 *
 *   now            one push at once, at most one per PUSH_TEST_EVERY_MS on this box;
 *   when Mac away  on a box with a backup leader (the companion): ONE pending request, kept in
 *                  `local/push-test.json` (this machine's own: git sync never carries `local/`)
 *                  for PENDING_TEST_MS, a new one replacing it. Every MAC_AWAY_CHECK_MS the box
 *                  asks its backup leader; the first time it says the Mac is away, the request is
 *                  taken (written off before the send, so a crash never sends it twice) and sent,
 *                  and the result is kept with it and logged as one line.
 *
 * What it looks like: "Walnut test notification", the sender and the time in UTC, data
 * `{ type: 'push_test' }`, never a sound, `active` now and `passive` when the Mac is away (it may
 * arrive at night), and a collapse id of its own. Only APNs rows (the native app's) get it. Quiet
 * holds it like every push (quiet-hold.ts), and nothing is kept for the reminder after quiet. No
 * answer ever carries a token: rows are counted, never listed.
 */
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { followerName, isFollower } from '../server-role.js'
import { thisMachine } from '../own-machine.js'
import type { BackupLeaderStatus } from '../leader/backup-leader.js'
import { apnsStatus } from './apns.js'
import { deliverPush } from './deliver.js'
import { holdPushForQuiet } from './quiet-hold.js'
import { sendableRows } from './send-rows.js'
import { tokenKind, type PushContent } from './send.js'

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
  /** Distinct APNs device tokens this box would send to. */
  devices: number
  sent: number
  failed: number
  /** Why nothing (or not everything) went out: no rows, quiet, no APNs key, Apple's answer. */
  reason?: string
  /** When-Mac-away only: when this box last heard the Mac. */
  primaryLastSeenAt?: string
}

export interface PendingPushTest { requestedAt: string; expiresAt: string }

interface StateFile { v: 1; pending: PendingPushTest | null; last: PushTestResult | null }

function stateFile(): string {
  return path.join(WALNUT_HOME, 'local', 'push-test.json')
}

const iso = (ms: number): string => new Date(ms).toISOString()

async function readState(): Promise<StateFile> {
  const raw = await readJsonFile<Partial<StateFile> | null>(stateFile(), null).catch(() => null)
  const pending = raw?.pending && typeof raw.pending.requestedAt === 'string' && typeof raw.pending.expiresAt === 'string' ? raw.pending : null
  const last = raw?.last && typeof raw.last.at === 'string' ? raw.last : null
  return { v: 1, pending, last }
}

/** Every read-change-write of the file, one after another: a check and a new request never cross. */
let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn)
  chain = next.catch(() => {})
  return next
}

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

/** Why this box holds no row to send to, in words the person can act on. */
function noRowsWords(): string {
  return isFollower()
    ? 'This server holds no phone rows. The Mac sends them to the cloud companion only while its experiment "The cloud companion asks you while your Mac is away" is on, and only phones with the iPhone app.'
    : `No iPhone is registered for notifications on ${thisMachine()}.`
}

/** The APNs rows this box sends a test to (the native app's; Expo rows belong to the retired app). */
async function testRows() {
  return (await sendableRows()).filter((r) => tokenKind(r) === 'apns')
}

async function send(macAway: boolean, now: number): Promise<PushTestResult> {
  const rows = await testRows()
  const base = { at: iso(now), whenMacAway: macAway, devices: new Set(rows.map((r) => r.token)).size }
  if (rows.length === 0) return { ...base, sent: 0, failed: 0, reason: noRowsWords() }
  const held = await holdPushForQuiet('push-test', { key: 'push-test', title: PUSH_TEST_TITLE }, {}, { remember: false })
  if (held) return { ...base, sent: 0, failed: 0, reason: held }
  const out = await deliverPush(rows, pushTestContent({ at: now, macAway }))
  const reason = out.reason ?? (out.unpaired > 0 && out.sent === 0 ? 'every row belongs to a device that is no longer paired here' : undefined)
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

/** Keep ONE request to send a test once the Mac is away (a new one replaces the old). */
export async function requestPushTestWhenMacAway(now = Date.now()): Promise<{ ok: true; pending: PendingPushTest } | { ok: false; code: 'no_backup_leader'; message: string }> {
  if (!(await leaderStatus())) return { ok: false, code: 'no_backup_leader', message: NO_BACKUP_LEADER_WORDS }
  const pending = { requestedAt: iso(now), expiresAt: iso(now + PENDING_TEST_MS) }
  await serial(async () => writeState({ ...(await readState()), pending }))
  log.notif.info('push test: waiting for the Mac to be away', { ...pending })
  armCheck()
  return { ok: true, pending }
}

export type PendingCheck = 'none' | 'expired' | 'waiting' | 'sent' | 'no_backup_leader'

/**
 * One look at the pending request: expired, still waiting, or sent now. `status` stands in for the
 * backup leader's (tests). At most one send per request: it is written off before it is sent.
 */
export function checkPendingPushTest(now = Date.now(), status?: BackupLeaderStatus | null): Promise<PendingCheck> {
  return serial(async () => {
    const state = await readState()
    if (!state.pending) { disarm(); return 'none' }
    if (Date.parse(state.pending.expiresAt) <= now) {
      await writeState({ ...state, pending: null })
      log.notif.info('push test: the request to send it while the Mac is away expired', { ...state.pending })
      disarm()
      return 'expired'
    }
    const s = status === undefined ? await leaderStatus() : status
    if (!s) return 'no_backup_leader'
    if (!macAwayNow(s, now)) return 'waiting'
    await writeState({ ...state, pending: null })
    const result = { ...await send(true, now), primaryLastSeenAt: iso(s.primaryLastSeenAt) }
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
    void checkPendingPushTest().catch((err) => log.notif.warn('push test: the check failed', { error: err instanceof Error ? err.message : String(err) }))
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
  const [apns, rows, state, status] = await Promise.all([apnsStatus(), testRows(), readState(), leaderStatus()])
  const devices = new Set(rows.map((r) => r.token)).size
  const reason = !apns.configured ? apns.reason : devices === 0 ? noRowsWords() : undefined
  return {
    from: senderWords(),
    configured: apns.configured,
    environment: apns.environment,
    devices,
    canSendNow: apns.configured && devices > 0,
    ...(reason ? { reason } : {}),
    last: state.last,
    pending: state.pending,
    ...(status ? { macAway: macAwayNow(status, Date.now()), primaryLastSeenAt: iso(status.primaryLastSeenAt) } : {}),
  }
}

/** Tests only. */
export function _resetPushTestForTesting(): void {
  lastNowAt = 0
  disarm()
  chain = Promise.resolve()
}

/**
 * The `push-targets` copy kind: what the cloud companion needs to ring the person's phones the way
 * the Mac would, for the asks it keeps while the Mac is away (core/approvals/led-asks.ts, notify.ts)
 * and for a test push (core/push/push-test.ts). docs/reference/ios-push-notifications.md, "Which
 * box owns tokens, and which box sends". Two sorts of row, both the Mac's:
 *   - a phone row: one of its APNs push rows (config.yaml `push_tokens`, core/push/registry.ts);
 *   - a quiet row: one of its live quiet holds (core/quiet/quiet-state.ts), so the companion holds
 *     a push whenever the Mac would (quiet-hold.ts asks macQuietHere there). The person sets quiet
 *     on the Mac; a hold the companion keeps itself (its own quiet.json) holds a push there too.
 * One kind, not two: phone rows never arrive without the quiet that governs them, and one switch,
 * one copy choice and one freshness rule cover both.
 *
 * A device token is a send capability for that phone, so the copy is as small as a sender needs:
 *   - only while the Mac's own experiment `companion_owns_asks` is on. Off: no rows, and the next
 *     round empties the companion's copy;
 *   - only the companion (gate.ts COMPANION_ONLY_KINDS): a host replica, which keeps every other
 *     kind, never takes it, and the Mac never sends it to a host target;
 *   - only APNs rows (send.ts tokenKind): an Expo row would hand the notification's text to a third
 *     party with no key needed, and the native app registers APNs tokens only;
 *   - a phone row holds only PHONE_FIELDS. A sender here reads `token` and `environment` (deliver.ts,
 *     the APNs gateway) and `key_name` and `origin` (the send-time pairing check, paired-rows.ts);
 *     `platform` and `registered_at` ride only because the row type every sender takes
 *     (PushTokenEntry) requires them. Never `claims`, `work_card`, `active_at`, the device's mode or
 *     letter types (nothing here chooses devices: an ask rings every phone, as on the Mac) or a
 *     field added to a row later. The follower refuses a row with any other field;
 *   - a quiet row holds only QUIET_FIELDS (who holds it, since, until, whether permission asks pass,
 *     which tasks it lets through, QUIET_SCOPE_FIELDS), never its reason;
 *   - a field added to or dropped from either row moves PUSH_TARGETS_SCHEMA_VERSION
 *     (tests/core/push-targets-kind.test.ts pins the fields of each version): an older follower then
 *     answers `schema_newer`, stops hearing the kind and soon reads its copy as stale, where with
 *     the same version it would refuse the rows and still read its old copy as in use;
 *   - no half rule (PUSH_TARGETS_REMOVAL_FLOOR): a revoked phone's row or an ended hold leaves the
 *     copy on the next round even when it empties it, never held for a confirm;
 *   - a phone row's key names the origin, the device name and a hash of the token, never the
 *     token; a quiet row's is `quiet:<source>`. No log line here or in the round prints a row.
 *
 * The companion uses the copy only while it is the Mac's word now (copyInUse):
 *   - the companion keeps the Mac's settings (the `config` kind; the person may turn that copy off
 *     in the Mac's Settings, "Settings and speech vocabulary"): without them it cannot tell the
 *     switch below, so it rings nobody;
 *   - the Mac's switch reads on in that settings copy: a Mac whose switch went off without a round
 *     of this kind (a build that never sends it) leaves rows nobody may ring;
 *   - the copy is fresh: the config copy was heard at most PUSH_TARGETS_STALE_MS after this one. A
 *     Mac that still sends its settings but no longer this kind (rolled back, or a schema this box
 *     refuses) leaves a frozen copy, which then reads as none. While the Mac is away neither copy
 *     moves, so the rows stay usable then, which is when they are needed.
 * A Mac that unpaired the companion sends neither; that is not told apart from a Mac away (its
 * machine credentials go with its pairing, so no host reaches the companion to ask anything).
 *
 * The follower keeps it in `cache/replica/push-targets.json` (file-copy.ts: 0600 in a 0700 dir),
 * which git sync never carries (`/cache/` is in the data repo's ignore list). The reader turns
 * each phone row's origin to this box's point of view (pushTargetsHere), so the send-time pairing
 * check judges the companion's own pairings and leaves the Mac's unjudged.
 */

import { log } from '../../../logging/index.js'
import { OPEN_HOLD_PUSH_MS } from '../../push/open-hold.js'
import type { PushTokenEntry } from '../../types.js'
import type { QuietHold, QuietState } from '../../event-types.js'
import { experimentalEnabled, type ExperimentalFlags } from '../../experimental.js'
import { LED_ASKS_EXPERIMENT } from '../../approvals/led-asks.js'
import { parsePushOrigin } from '../../push/registry.js'
import { tokenKind } from '../../push/send.js'
import { sha12 } from '../kind.js'
import { taskFree } from '../host-private.js'
import type { CopyKind } from './copy-kind.js'
import { createFileCopy } from './file-copy.js'
import { keepsCopies } from './gate.js'

export const PUSH_TARGETS = 'push-targets'
export const PUSH_TARGETS_SCHEMA_VERSION = 1
/** No half rule: a row that leaves is a phone that may no longer be rung, never a loss to hold back. */
export const PUSH_TARGETS_REMOVAL_FLOOR = Number.MAX_SAFE_INTEGER
/** Three of copy-kind.ts COPY_SWEEP_MS (the Mac sends every kind at least that often while it runs). */
export const PUSH_TARGETS_STALE_MS = 15 * 60_000

/** One phone row as the companion keeps it: what a sender reads, nothing else. */
export interface PushTargetRow {
  token: string
  platform: 'ios' | 'android'
  key_name: string
  /** As the Mac wrote it: `relay` = paired with the companion, `local` = paired with the Mac. */
  origin: 'local' | 'relay'
  registered_at: string
  environment?: 'production' | 'sandbox'
}

/** One of the Mac's quiet holds as the companion keeps it. */
export interface QuietHoldCopy {
  source: string
  since: number
  until?: number
  allowPermissions: boolean
  scope?: { projects?: string[]; tasks?: string[] }
}

export interface QuietRow { quiet: QuietHoldCopy }

export type PushCopyRow = PushTargetRow | QuietRow

/** Every field a phone row may carry, in the order a row is built (its hash depends on it). */
export const PHONE_FIELDS: readonly (keyof PushTargetRow)[] = ['token', 'platform', 'key_name', 'origin', 'registered_at', 'environment']
/** Every field a quiet row's hold may carry. */
export const QUIET_FIELDS: readonly (keyof QuietHoldCopy)[] = ['source', 'since', 'until', 'allowPermissions', 'scope']
/** Every field of a hold's scope. */
export const QUIET_SCOPE_FIELDS: readonly (keyof NonNullable<QuietHoldCopy['scope']>)[] = ['projects', 'tasks']

const isQuiet = (r: PushCopyRow): r is QuietRow => 'quiet' in r

/** A phone row's key: origin, device name and a hash of the token. The token itself is never a key. */
export function pushTargetKey(r: Pick<PushTargetRow, 'origin' | 'key_name' | 'token'>): string {
  return `${r.origin}:${r.key_name}:${sha12(r.token)}`
}

/** Any row's key. */
export function pushCopyKey(r: PushCopyRow): string {
  return isQuiet(r) ? `quiet:${r.quiet.source}` : pushTargetKey(r)
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const onlyKeys = (o: object, allowed: readonly string[]): boolean => Object.keys(o).every((k) => allowed.includes(k))

/** One config row as the copy keeps it, or null when it is not a usable APNs phone row. */
function targetRowOf(raw: unknown): PushTargetRow | null {
  const t = raw as Partial<PushTokenEntry> | null
  if (!t || typeof t !== 'object' || !str(t.token) || typeof t.key_name !== 'string') return null
  if (tokenKind({ token: t.token }) !== 'apns') return null
  return {
    token: t.token,
    platform: t.platform === 'android' ? 'android' : 'ios',
    key_name: t.key_name,
    origin: parsePushOrigin(t.origin),
    registered_at: typeof t.registered_at === 'string' ? t.registered_at : '',
    ...(t.environment === 'production' || t.environment === 'sandbox' ? { environment: t.environment } : {}),
  }
}

/**
 * One live hold as the copy keeps it: never its reason. A hold that follows a state outside Walnut
 * (no `until`, an `outsideSince`) is copied with the end the push gate gives it here, 12 hours from
 * when that state began (push/open-hold.ts), so the companion, with no field of its own for it, stops
 * holding pushes for it at the same moment.
 */
function quietRowOf(h: QuietHold): QuietRow | null {
  if (!str(h?.source) || !num(h.since)) return null
  const until = num(h.until) ? h.until : num(h.outsideSince) ? h.outsideSince + OPEN_HOLD_PUSH_MS : undefined
  const projects = strings(h.scope?.projects) && h.scope.projects.length > 0 ? [...h.scope.projects] : undefined
  const tasks = strings(h.scope?.tasks) && h.scope.tasks.length > 0 ? [...h.scope.tasks] : undefined
  return {
    quiet: {
      source: h.source,
      since: h.since,
      ...(until !== undefined ? { until } : {}),
      allowPermissions: h.allowPermissions !== false,
      ...(projects || tasks ? { scope: { ...(projects ? { projects } : {}), ...(tasks ? { tasks } : {}) } } : {}),
    },
  }
}

/** The leader's rows from its config mapping and its live quiet holds: none while the experiment is off there. One row per key. */
export function pushTargetRowsOf(config: Record<string, unknown>, holds: readonly QuietHold[] = []): PushCopyRow[] {
  if (!experimentalEnabled(config.experimental as ExperimentalFlags | undefined, LED_ASKS_EXPERIMENT)) return []
  const byKey = new Map<string, PushCopyRow>()
  const add = (row: PushCopyRow | null) => { if (row && !byKey.has(pushCopyKey(row))) byKey.set(pushCopyKey(row), row) }
  for (const raw of Array.isArray(config.push_tokens) ? config.push_tokens : []) add(targetRowOf(raw))
  for (const h of holds) add(quietRowOf(h))
  return [...byKey.values()]
}

async function leaderRows(): Promise<PushCopyRow[]> {
  // A config.yaml the Mac cannot read throws, so the round skips the kind (config.ts readLeaderConfig).
  const [{ readLeaderConfig }, { getQuiet }] = await Promise.all([import('./config.js'), import('../../quiet/quiet-state.js')])
  return pushTargetRowsOf(await readLeaderConfig(), (await getQuiet()).holds)
}

const hashOf = (r: PushCopyRow): string => sha12(JSON.stringify(r))
let watchers = 0

export const PUSH_TARGETS_KIND: CopyKind<PushCopyRow> = {
  kind: PUSH_TARGETS,
  schemaVersion: PUSH_TARGETS_SCHEMA_VERSION,
  key: pushCopyKey,
  // The follower's own hash of a put row (kind-follower.ts) is the same, so a held row is never sent again.
  hash: hashOf,
  ordered: false,
  digest: false,
  owners: taskFree('the phones\' push rows and the quiet holds: no task\'s own rows'),
  rows: leaderRows,
  // A registration, a revoke, a preference or the experiment flipped is a config write; a hold set,
  // cleared or ended is a quiet change.
  watch: (soon) => {
    const stops: Array<() => void> = []
    let stopped = false
    const name = `copy-kind-push-targets-quiet-${++watchers}`
    void import('../../config-manager.js').then(({ onConfigWritten }) => { if (!stopped) stops.push(onConfigWritten(soon)) })
    void import('../../quiet/quiet-state.js').then(({ onQuietChanged }) => { if (!stopped) stops.push(onQuietChanged(name, () => soon())) })
    return () => { stopped = true; for (const stop of stops.splice(0)) stop() }
  },
}

// --- Follower ---

function isPhoneRow(r: Record<string, unknown>): boolean {
  return onlyKeys(r, PHONE_FIELDS) && str(r.token) && tokenKind({ token: r.token }) === 'apns'
    && (r.platform === 'ios' || r.platform === 'android') && typeof r.key_name === 'string'
    && (r.origin === 'local' || r.origin === 'relay') && typeof r.registered_at === 'string'
    && (r.environment === undefined || r.environment === 'production' || r.environment === 'sandbox')
}

function isQuietRow(r: Record<string, unknown>): boolean {
  const q = r.quiet as Record<string, unknown> | null
  if (!onlyKeys(r, ['quiet']) || !q || typeof q !== 'object' || Array.isArray(q) || !onlyKeys(q, QUIET_FIELDS)) return false
  const scope = q.scope as Record<string, unknown> | undefined
  return str(q.source) && num(q.since) && (q.until === undefined || num(q.until)) && typeof q.allowPermissions === 'boolean'
    && (scope === undefined || (typeof scope === 'object' && scope !== null && onlyKeys(scope, QUIET_SCOPE_FIELDS)
      && (scope.projects === undefined || strings(scope.projects)) && (scope.tasks === undefined || strings(scope.tasks))))
}

/** The follower's check of a row it is sent: one of the two shapes, with no other field. */
export function isPushCopyRow(v: unknown): v is PushCopyRow {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false
  return 'quiet' in r ? isQuietRow(r) : isPhoneRow(r)
}

const copy = createFileCopy<PushCopyRow>({
  kind: PUSH_TARGETS,
  schemaVersion: PUSH_TARGETS_SCHEMA_VERSION,
  label: 'push targets copy',
  removalFloor: PUSH_TARGETS_REMOVAL_FLOOR,
  isRow: isPushCopyRow,
  key: pushCopyKey,
})

export const pushTargetsFollower = copy.follower

/**
 * Whether this box may use its copy, or why not: `none` no copy yet (never sent here), `no_settings`
 * no copy of the Mac's settings (that copy turned off for the companion, or not here yet),
 * `switch_off` the Mac's experiment reads off there, `stale` the Mac sends its settings but no
 * longer this kind.
 */
export type CopyUse = 'in_use' | 'none' | 'no_settings' | 'switch_off' | 'stale'
/** As CopyUse, and `not_kept` where the kind is not kept at all (the Mac, a host replica). */
export type PushTargetsUse = CopyUse | 'not_kept'

/**
 * Whether this box may use its copy now (see the header): there is one, this box keeps a copy of
 * the Mac's settings, the Mac's switch reads on in it, and the copy was heard at most
 * PUSH_TARGETS_STALE_MS before that settings copy. Both times are this box's clock.
 */
export function copyInUse(o: { hasCopy: boolean; hasSettings: boolean; macExperimental: unknown; copyAt: number; configAt: number }): CopyUse {
  if (!o.hasCopy || !o.copyAt) return 'none'
  if (!o.hasSettings) return 'no_settings'
  if (!experimentalEnabled(o.macExperimental as ExperimentalFlags | undefined, LED_ASKS_EXPERIMENT)) return 'switch_off'
  if (o.configAt - o.copyAt > PUSH_TARGETS_STALE_MS) return 'stale'
  return 'in_use'
}

/** copyInUse for a copy this box read just now, against its copy of the Mac's settings (also kinds/open-asks.ts, under the same switch). */
export async function macCopyUse(hasCopy: boolean, copyAt: number): Promise<CopyUse> {
  const { readConfigCopy, configCopyHeardAt } = await import('./config.js')
  const [mac, configAt] = await Promise.all([readConfigCopy().catch(() => null), configCopyHeardAt().catch(() => 0)])
  return copyInUse({ hasCopy, hasSettings: !!mac, macExperimental: mac?.experimental, copyAt, configAt })
}

let lastUse: CopyUse | null = null

const NOT_USED_WHY: Partial<Record<CopyUse, string>> = {
  no_settings: 'this box keeps no copy of the Mac\'s settings',
  switch_off: 'the Mac\'s experiment is off in its settings copy',
  stale: 'the Mac no longer sends it',
}

/** The copy's rows while it may be used here (none otherwise), and why. One log line each time that changes to a refusal. */
async function rowsInUse(): Promise<{ use: PushTargetsUse; rows: PushCopyRow[] }> {
  if (!keepsCopies(PUSH_TARGETS)) return { use: 'not_kept', rows: [] }
  const [rows, copyAt] = await Promise.all([copy.read().catch(() => null), copy.heardAt().catch(() => 0)])
  const use = await macCopyUse(!!rows, copyAt)
  if (use !== lastUse) {
    lastUse = use
    const why = NOT_USED_WHY[use]
    if (why) log.notif.info('push targets copy: not used', { why, copyAt })
  }
  return { use, rows: use === 'in_use' && rows ? Object.values(rows) : [] }
}

/** Why this box sends to the rows it does (pushTargetsHere): `in_use`, or the reason it sends to none. */
export async function pushTargetsUse(): Promise<PushTargetsUse> {
  return (await rowsInUse()).use
}

/**
 * The phone rows this box may send to, from its copy, with each origin seen from here: the Mac's
 * `relay` rows are this box's own pairings (`local` here, judged against this box's auth.json at
 * send time) and the Mac's `local` rows are another box's (`relay` here, left unjudged: the Mac
 * prunes its own). APNs rows only. Empty where the kind is not kept (the Mac, a host replica), not
 * copied yet, or not in use (copyInUse).
 */
export async function pushTargetsHere(): Promise<PushTokenEntry[]> {
  return (await rowsInUse()).rows
    .filter((r): r is PushTargetRow => !isQuiet(r) && tokenKind(r) === 'apns')
    .map((r) => ({ ...r, origin: r.origin === 'relay' ? 'local' as const : 'relay' as const }))
}

/**
 * The Mac's quiet as this box's copy holds it, each hold's `until` read on this box's clock; not
 * quiet while the copy is not in use (its phone rows are then none too). Null where the kind is not
 * kept: the box judges by its own quiet.
 */
export async function macQuietHere(now = Date.now()): Promise<QuietState | null> {
  if (!keepsCopies(PUSH_TARGETS)) return null
  const holds = (await rowsInUse()).rows.filter(isQuiet).map((r) => r.quiet)
  const { quietStateOf } = await import('../../quiet/quiet-state.js')
  return quietStateOf(holds, now)
}

/** Tests only. */
export function _resetPushTargetsCopyForTesting(): void {
  copy.reset()
  lastUse = null
}

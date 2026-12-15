/**
 * The `push-targets` copy kind: the Mac's phone push rows (config.yaml `push_tokens`, core/push/
 * registry.ts) on the cloud companion, so the companion can ring the phones itself for the asks
 * it keeps while the Mac is away (core/approvals/led-asks.ts, notify.ts) and for a test push
 * (core/push/push-test.ts). docs/reference/ios-push-notifications.md, "Which box owns tokens, and
 * which box sends".
 *
 * A device token is a send capability for that phone, so the copy is as small as a sender needs:
 *   - only while the Mac's own experiment `companion_owns_asks` is on. Off: no rows, and the next
 *     round empties the companion's copy;
 *   - only the companion (gate.ts COMPANION_ONLY_KINDS): a host replica, which keeps every other
 *     kind, never takes it, and the Mac never sends it to a host target;
 *   - only the fields a sender reads (ROW_FIELDS): never `claims`, `work_card`, `active_at` or any
 *     field added to a row later. The follower refuses a row with any other field;
 *   - no half rule (PUSH_TARGETS_REMOVAL_FLOOR): a revoked phone's row leaves the copy on the next
 *     round even when it empties it, never held for a confirm, so a revoked phone stops getting
 *     lock-screen pushes from the companion too;
 *   - its key names the origin, the device name and a hash of the token, never the token. No log
 *     line here or in the round prints a row.
 *
 * The follower keeps it in `cache/replica/push-targets.json` (file-copy.ts: 0600 in a 0700 dir),
 * which git sync never carries (`/cache/` is in the data repo's ignore list). The reader turns
 * each row's origin to this box's point of view (pushTargetsHere), so the send-time pairing check
 * (core/push/paired-rows.ts) judges the companion's own pairings and leaves the Mac's unjudged.
 */

import type { PushTokenEntry } from '../../types.js'
import { experimentalEnabled, type ExperimentalFlags } from '../../experimental.js'
import { LED_ASKS_EXPERIMENT } from '../../approvals/led-asks.js'
import { parsePushOrigin } from '../../push/registry.js'
import { sha12 } from '../kind.js'
import { taskFree } from '../host-private.js'
import type { CopyKind } from './copy-kind.js'
import { createFileCopy } from './file-copy.js'
import { keepsCopies } from './gate.js'

export const PUSH_TARGETS = 'push-targets'
export const PUSH_TARGETS_SCHEMA_VERSION = 1
/** No half rule: a row that leaves is a phone that may no longer be rung, never a loss to hold back. */
export const PUSH_TARGETS_REMOVAL_FLOOR = Number.MAX_SAFE_INTEGER

/** One phone row as the companion keeps it: what a sender reads, nothing else. */
export interface PushTargetRow {
  token: string
  platform: 'ios' | 'android'
  key_name: string
  /** As the Mac wrote it: `relay` = paired with the companion, `local` = paired with the Mac. */
  origin: 'local' | 'relay'
  registered_at: string
  kind?: 'apns' | 'expo'
  environment?: 'production' | 'sandbox'
  mode?: 'always' | 'when-inactive'
  letter_types?: string[]
}

/** Every field a row may carry, in the order a row is built (its hash depends on it). */
export const ROW_FIELDS: readonly (keyof PushTargetRow)[] = ['token', 'platform', 'key_name', 'origin', 'registered_at', 'kind', 'environment', 'mode', 'letter_types']

/** The row's key: origin, device name and a hash of the token. The token itself is never a key. */
export function pushTargetKey(r: Pick<PushTargetRow, 'origin' | 'key_name' | 'token'>): string {
  return `${r.origin}:${r.key_name}:${sha12(r.token)}`
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** One config row as the copy keeps it, or null when it is not a usable phone row. */
function targetRowOf(raw: unknown): PushTargetRow | null {
  const t = raw as Partial<PushTokenEntry> | null
  if (!t || typeof t !== 'object' || !str(t.token) || typeof t.key_name !== 'string') return null
  const types = Array.isArray(t.letter_types) && t.letter_types.every((x) => typeof x === 'string') ? [...t.letter_types] : undefined
  return {
    token: t.token,
    platform: t.platform === 'android' ? 'android' : 'ios',
    key_name: t.key_name,
    origin: parsePushOrigin(t.origin),
    registered_at: typeof t.registered_at === 'string' ? t.registered_at : '',
    ...(t.kind === 'apns' || t.kind === 'expo' ? { kind: t.kind } : {}),
    ...(t.environment === 'production' || t.environment === 'sandbox' ? { environment: t.environment } : {}),
    ...(t.mode === 'always' || t.mode === 'when-inactive' ? { mode: t.mode } : {}),
    ...(types ? { letter_types: types } : {}),
  }
}

/** The leader's rows from its config mapping: none while the experiment is off there. One row per key. */
export function pushTargetRowsOf(config: Record<string, unknown>): PushTargetRow[] {
  if (!experimentalEnabled(config.experimental as ExperimentalFlags | undefined, LED_ASKS_EXPERIMENT)) return []
  const byKey = new Map<string, PushTargetRow>()
  for (const raw of Array.isArray(config.push_tokens) ? config.push_tokens : []) {
    const row = targetRowOf(raw)
    if (row && !byKey.has(pushTargetKey(row))) byKey.set(pushTargetKey(row), row)
  }
  return [...byKey.values()]
}

async function leaderRows(): Promise<PushTargetRow[]> {
  // A config.yaml the Mac cannot read throws, so the round skips the kind (config.ts readLeaderConfig).
  const { readLeaderConfig } = await import('./config.js')
  return pushTargetRowsOf(await readLeaderConfig())
}

const hashOf = (r: PushTargetRow): string => sha12(JSON.stringify(r))

export const PUSH_TARGETS_KIND: CopyKind<PushTargetRow> = {
  kind: PUSH_TARGETS,
  schemaVersion: PUSH_TARGETS_SCHEMA_VERSION,
  key: pushTargetKey,
  // The follower's own hash of a put row (kind-follower.ts) is the same, so a held row is never sent again.
  hash: hashOf,
  ordered: false,
  digest: false,
  owners: taskFree('the phones\' push rows: no task\'s own rows'),
  rows: leaderRows,
  // A registration, a revoke, a preference or the experiment flipped is a config write.
  watch: (soon) => {
    let stop: (() => void) | null = null
    let stopped = false
    void import('../../config-manager.js').then(({ onConfigWritten }) => {
      if (!stopped) stop = onConfigWritten(soon)
    })
    return () => { stopped = true; stop?.() }
  },
}

// --- Follower ---

function isRow(v: unknown): v is PushTargetRow {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false
  if (!Object.keys(r).every((k) => (ROW_FIELDS as readonly string[]).includes(k))) return false
  return str(r.token) && (r.platform === 'ios' || r.platform === 'android') && typeof r.key_name === 'string'
    && (r.origin === 'local' || r.origin === 'relay') && typeof r.registered_at === 'string'
    && (r.kind === undefined || r.kind === 'apns' || r.kind === 'expo')
    && (r.environment === undefined || r.environment === 'production' || r.environment === 'sandbox')
    && (r.mode === undefined || r.mode === 'always' || r.mode === 'when-inactive')
    && (r.letter_types === undefined || (Array.isArray(r.letter_types) && r.letter_types.every((x) => typeof x === 'string')))
}

const copy = createFileCopy<PushTargetRow>({
  kind: PUSH_TARGETS,
  schemaVersion: PUSH_TARGETS_SCHEMA_VERSION,
  label: 'push targets copy',
  removalFloor: PUSH_TARGETS_REMOVAL_FLOOR,
  isRow,
  key: pushTargetKey,
})

export const pushTargetsFollower = copy.follower

/**
 * The phone rows this box may send to, from its copy, with each origin seen from here: the Mac's
 * `relay` rows are this box's own pairings (`local` here, judged against this box's auth.json at
 * send time) and the Mac's `local` rows are another box's (`relay` here, left unjudged: the Mac
 * prunes its own). Empty where the kind is not kept (the Mac, a host replica) or not copied yet.
 */
export async function pushTargetsHere(): Promise<PushTokenEntry[]> {
  if (!keepsCopies(PUSH_TARGETS)) return []
  const rows = await copy.read().catch(() => null)
  return Object.values(rows ?? {}).map((r) => ({ ...r, origin: r.origin === 'relay' ? 'local' as const : 'relay' as const }))
}

/** Tests only. */
export function _resetPushTargetsCopyForTesting(): void {
  copy.reset()
}

/**
 * The `open-asks` copy kind: the leader's own approvals that still wait for the person, kept by the
 * cloud companion so the person can read and answer one while the leader is away
 * (core/approvals/mac-asks-away.ts; docs/reference/approvals.md, "An ask of the Mac's, answered while
 * the Mac is away"). Without it a push for an ask made just before the Mac went to sleep opened
 * nothing, and Approve was refused until the Mac was back.
 *
 *   - a row is the ask as every screen of the person reads it (types.ts ApprovalView: no wait token's
 *     hash), and the proofs an asker of that ask can give (supersedes.ts proofsOf), by which this
 *     box tells the same step asked again on it from a mere claim. A proof waits on nothing and
 *     spends nothing: only the leader's store takes the ask's tokens;
 *   - only asks that wait now: an answered, withdrawn or expired one leaves on the next round, even
 *     when that empties the copy (OPEN_ASKS_REMOVAL_FLOOR). Never a test run's ask;
 *   - companion only (gate.ts COMPANION_ONLY_KINDS): a host never holds another host's asks;
 *   - sent only while the leader's switch is on (LED_ASKS_EXPERIMENT), and read here only while the
 *     copy is the leader's word now (push-targets.ts macCopyUse: the same rule as the phones' rows).
 *
 * The follower keeps it in `cache/replica/open-asks.json` (file-copy.ts: 0600 in a 0700 dir).
 */
import { log } from '../../../logging/index.js'
import { bus } from '../../event-bus.js'
import { experimentalEnabled, type ExperimentalFlags } from '../../experimental.js'
import { ownerOfApprovalId } from '../../approvals/approval-owner.js'
import { LED_ASKS_EXPERIMENT } from '../../approvals/led-asks.js'
import type { ApprovalRecord, ApprovalView } from '../../approvals/types.js'
import { sha12 } from '../kind.js'
import { taskFree } from '../host-private.js'
import type { CopyKind } from './copy-kind.js'
import { createFileCopy } from './file-copy.js'
import { keepsCopies } from './gate.js'
import { macCopyUse, type CopyUse } from './push-targets.js'

export const OPEN_ASKS = 'open-asks'
export const OPEN_ASKS_SCHEMA_VERSION = 1
/** No half rule: an ask that leaves was answered or withdrawn, never a loss to hold back. */
const OPEN_ASKS_REMOVAL_FLOOR = Number.MAX_SAFE_INTEGER

export interface OpenAskRow { ask: ApprovalView; proofs: string[] }

/** The leader's rows of its own store's asks. Pure. */
export function openAskRowsOf(
  approvals: readonly ApprovalRecord[], how: { view: (a: ApprovalRecord) => ApprovalView; proofs: (a: ApprovalRecord) => string[] }, now: number,
): OpenAskRow[] {
  return approvals
    .filter((a) => a.status === 'pending' && !a.testRun && !a.owner && ownerOfApprovalId(a.id) === 'mac' && Date.parse(a.expiresAt) > now)
    .map((a) => ({ ask: how.view(a), proofs: how.proofs(a) }))
}

async function leaderRows(): Promise<OpenAskRow[]> {
  // A config.yaml the leader cannot read throws, so the round skips the kind (config.ts readLeaderConfig).
  const { readLeaderConfig } = await import('./config.js')
  if (!experimentalEnabled((await readLeaderConfig()).experimental as ExperimentalFlags | undefined, LED_ASKS_EXPERIMENT)) return []
  const [{ asksAsStored, viewOf }, { proofsOf }] = await Promise.all([import('../../approvals/store.js'), import('../../approvals/supersedes.js')])
  return openAskRowsOf(await asksAsStored(), { view: viewOf, proofs: proofsOf }, Date.now())
}

let watchers = 0

export const OPEN_ASKS_KIND: CopyKind<OpenAskRow> = {
  kind: OPEN_ASKS,
  schemaVersion: OPEN_ASKS_SCHEMA_VERSION,
  key: (r) => r.ask.id,
  hash: (r) => sha12(JSON.stringify(r)),
  ordered: false,
  digest: false,
  owners: taskFree('the asks that wait for the person go to the cloud companion alone, which holds every task\'s copy; no host is ever sent one'),
  rows: leaderRows,
  watch: (soon) => {
    const name = `copy-kind-open-asks-${++watchers}`
    let stopped = false
    let unConfig: (() => void) | null = null
    void import('../../approvals/store.js').then(({ APPROVAL_CHANGED }) => {
      if (!stopped) bus.subscribe(name, (e) => { if (e.name === APPROVAL_CHANGED) soon() }, { global: true, interest: [APPROVAL_CHANGED] })
    })
    // The switch is a config write.
    void import('../../config-manager.js').then(({ onConfigWritten }) => { if (!stopped) unConfig = onConfigWritten(soon) })
    return () => { stopped = true; bus.unsubscribe(name); unConfig?.() }
  },
}

// --- Follower ---

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/** The follower's check of a row it is sent: a waiting ask of the leader's, with what a screen and an answer need. */
export function isOpenAskRow(v: unknown): v is OpenAskRow {
  const r = v as { ask?: Partial<ApprovalView>; proofs?: unknown } | null
  const a = r?.ask
  return !!a && typeof a === 'object' && ownerOfApprovalId(a.id) === 'mac' && a.status === 'pending' && !a.owner
    && isText(a.what) && isText(a.digest) && isText(a.createdAt) && isText(a.expiresAt) && !!a.requester && typeof a.requester === 'object'
    && Array.isArray(r!.proofs) && r!.proofs.every((p) => typeof p === 'string' && /^[0-9a-f]{64}$/.test(p))
}

const copy = createFileCopy<OpenAskRow>({
  kind: OPEN_ASKS,
  schemaVersion: OPEN_ASKS_SCHEMA_VERSION,
  label: 'open asks copy',
  removalFloor: OPEN_ASKS_REMOVAL_FLOOR,
  isRow: isOpenAskRow,
  key: (r) => r.ask.id,
})

export const openAsksFollower = copy.follower

let lastUse: CopyUse | null = null

/** The leader's waiting asks as this box's copy holds them, and when it last heard of them; none while the copy may not be used. */
export async function openAsksHere(): Promise<{ rows: OpenAskRow[]; heardAt: number }> {
  if (!keepsCopies(OPEN_ASKS)) return { rows: [], heardAt: 0 }
  const [rows, heardAt] = await Promise.all([copy.read().catch(() => null), copy.heardAt().catch(() => 0)])
  const use = await macCopyUse(!!rows, heardAt)
  if (use !== lastUse) {
    lastUse = use
    if (use !== 'in_use' && use !== 'none') log.web.info('open asks copy: not used', { why: use })
  }
  return { rows: use === 'in_use' && rows ? Object.values(rows) : [], heardAt }
}

/** Tests only. */
export function _resetOpenAsksCopyForTesting(): void {
  copy.reset()
  lastUse = null
}

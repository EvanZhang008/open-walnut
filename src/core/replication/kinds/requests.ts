/**
 * The `requests` copy kind (docs/plan/walnut-replica-servers-impl.md, section 4
 * and WP4): the Mac's session-requests.json (pending and recently settled reply
 * requests between sessions) on each host replica, in the same files there, and
 * on the companion in its copy store (readRequestCopy).
 *
 * A request's status only moves forward on apply (section 7): once the copy
 * holds a final status (replied, notified, expired), a leader row that says
 * otherwise does not take it back (nor does a leader's notified or expired
 * take back a reply the copy holds: a late answer turns those replied on the
 * Mac too), and the leader's hash is still recorded so
 * the round ends (a settle the copy made itself reaches the Mac through the
 * journal, WP10). `withdrawn` is not final: the Mac restores a withdrawn ask
 * to pending when its task reopens (session-requests.ts restoreRequest).
 *
 * Unordered, half rule from 50 rows, no digest (at most 500 rows). The Mac
 * prunes settled rows by age and by that cap; the manifest carries its
 * window and the copy removes what that retention explains without counting
 * it toward the half rule (session-request-retention.ts), so a copy that
 * missed rounds while the Mac pruned past it catches up instead of refusing
 * every round.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../../constants.js'
import { log } from '../../../logging/index.js'
import type { SessionRequest, SessionRequestStatus } from '../../session-requests.js'
import { requestRowsFile } from '../../session-request-files.js'
import { prunedByLeader, requestsWindowOf, windowOf } from '../../session-request-retention.js'
import { answersLate } from '../../session-request-status.js'
import { sha12 } from '../kind.js'
import { createRowSetFollower, serialChain, writeCopyFile, type RowSetFollower, type RowSetState } from '../kind-follower.js'
import type { CopyKind } from './copy-kind.js'
import { copyKindHeld, copyPath, copyRefusal, markCopyOff } from './gate.js'

export const REQUESTS_SCHEMA_VERSION = 1
export const REQUESTS_REMOVAL_FLOOR = 50

const FINAL: ReadonlySet<SessionRequestStatus> = new Set(['replied', 'notified', 'expired'])

/**
 * The row the copy keeps when the leader sends `incoming` for a row it holds
 * as `local`: the leader's, unless the copy settled it here (a final status)
 * and the leader has not yet (pending or withdrawn), or the copy holds the
 * answer to a row the leader settled without one (answersLate: the Mac turns
 * it replied when the journal reaches it). Otherwise two final statuses: the
 * leader's, and its hash is the one this side records.
 */
export function forwardRequest(local: SessionRequest | undefined, incoming: SessionRequest): SessionRequest {
  if (local && FINAL.has(local.status) && !FINAL.has(incoming.status)) return local
  if (local?.status === 'replied' && answersLate(incoming.status)) return local
  return incoming
}

const hashes = new WeakMap<object, string>()
function hashOf(row: SessionRequest): string {
  let h = hashes.get(row)
  if (h === undefined) {
    h = sha12(JSON.stringify(row))
    hashes.set(row, h)
  }
  return h
}

export const REQUESTS_KIND: CopyKind<SessionRequest> = {
  kind: 'requests',
  schemaVersion: REQUESTS_SCHEMA_VERSION,
  key: (r) => r.id,
  hash: hashOf,
  ordered: false,
  digest: false,
  choice: 'requests',
  // The asker's and the target's: a request of a kept task, either end, stays on the Mac.
  owners: (r) => [r.toTaskId && `task:${r.toTaskId}`, `session:${r.fromSessionId}`, r.toSessionId && `session:${r.toSessionId}`,
    ...(r.carriedBy ?? []).map((c) => c.taskId && `task:${c.taskId}`)],
  rows: async () => (await import('../../session-requests.js')).listAllSessionRequests(),
  window: requestsWindowOf,
  watch: (soon) => {
    let stop: (() => void) | null = null
    let stopped = false
    void import('../../session-requests.js').then(({ onSessionRequestsWritten }) => {
      if (!stopped) stop = onSessionRequestsWritten(soon)
    })
    return () => { stopped = true; stop?.() }
  },
}

// --- Follower ---

const STATE_FILE = () => path.join(WALNUT_HOME, 'cache', 'replica', 'requests.json')
/**
 * The same files the Mac keeps (session-request-files.ts) on a host replica;
 * on the companion its own copy store (gate.ts copyPath), never the box's own
 * requests.
 */
const store = requestRowsFile(copyPath, 0o600)
let state: RowSetState | null = null
let serial = serialChain()

async function load(): Promise<RowSetState> {
  if (state) return state
  let s: RowSetState = { asOf: 0, at: 0, order: [], hashes: {} }
  try {
    const raw = JSON.parse(await fsp.readFile(STATE_FILE(), 'utf8')) as Partial<RowSetState> & { v?: number }
    if (raw?.v === 1 && raw.hashes && typeof raw.hashes === 'object') s = { asOf: Number(raw.asOf) || 0, at: Number(raw.at) || 0, order: [], hashes: raw.hashes }
  } catch { /* none yet */ }
  state = s
  return s
}

async function save(): Promise<void> {
  if (state) await writeCopyFile(STATE_FILE(), { v: 1, asOf: state.asOf, at: state.at, hashes: state.hashes })
}

async function readStore(): Promise<SessionRequest[]> {
  try {
    return (await store.read({ readErrors: 'throw' })).filter(isRow)
  } catch { return [] }
}

/** The copy's rows through `fn`. A copy that no longer parses starts over, as it always did: the leader sends it again. */
async function updateStore(fn: (rows: SessionRequest[]) => SessionRequest[]): Promise<void> {
  await fsp.mkdir(copyPath(path.join(WALNUT_HOME, 'local')), { recursive: true, mode: 0o700 })
  const write = () => store.update((rows) => fn(rows.filter(isRow)))
  try { await write() } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith('Failed to parse')) throw err
    await store.remove()
    await write()
  }
}

function isRow(v: unknown): v is SessionRequest {
  const r = v as Partial<SessionRequest> | null
  return !!r && typeof r === 'object' && typeof r.id === 'string' && !!r.id && typeof r.fromSessionId === 'string'
    && typeof r.status === 'string' && typeof r.createdAt === 'string'
}

let follower: RowSetFollower | null = null

export function requestsFollower(): RowSetFollower {
  follower ??= createRowSetFollower<SessionRequest>({
    kind: 'requests',
    schemaVersion: REQUESTS_SCHEMA_VERSION,
    label: 'requests copy',
    log: log.session,
    removalFloor: REQUESTS_REMOVAL_FLOOR,
    ordered: false,
    serial: (fn) => serial(fn),
    refuse: copyRefusal,
    load,
    save,
    isRow,
    key: (r) => r.id,
    localKeys: async () => (await readStore()).map((r) => r.id),
    apply: async ({ rows, removeIds }) => {
      await updateStore((held) => {
        const byId = new Map(held.map((r) => [r.id, r]))
        for (const id of removeIds ?? []) byId.delete(id)
        for (const r of rows ?? []) {
          const kept = forwardRequest(byId.get(r.id), r)
          if (kept !== r) log.session.info('requests copy: kept a settled request the leader has not settled yet', { requestId: r.id, local: kept.status, leader: r.status })
          byId.set(r.id, kept)
        }
        return [...byId.values()]
      })
      return { skipped: [] }
    },
    held: async () => (await import('../../../replica/journal-overlay.js')).journalHeld('requests'),
    pruned: async (removeIds, at) => {
      const ids = new Set(removeIds)
      const window = windowOf(at.window)
      const now = Date.now()
      const out = new Set<string>()
      for (const r of await readStore()) {
        if (ids.has(r.id) && prunedByLeader(r, { now, asOf: at.asOf, window, leaderRows: at.leaderRows })) out.add(r.id)
      }
      return out
    },
    changed: () => {},
    purge: async () => {
      const removed = (await readStore()).length
      await store.remove()
      await markCopyOff('requests')
      state = null
      return { removed }
    },
  })
  return follower
}

/**
 * A request from the copy (the companion's read of one the box does not hold,
 * while the Mac is away), or null: no such row, or no copy held.
 */
export async function readRequestCopy(id: string): Promise<SessionRequest | null> {
  if (!(await copyKindHeld('requests'))) return null
  return (await readStore()).find((r) => r.id === id) ?? null
}

/** Tests only. */
export function _resetRequestsCopyForTesting(): void {
  state = null
  follower = null
  serial = serialChain()
}

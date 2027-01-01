/**
 * Session projection — a slim JSON snapshot of the session list, kept in the
 * NON-git projection cache (`cache/projections/sessions.json`) and PUSHED to
 * the cloud companion over the daemon bridge (see core/projection-cache.ts).
 * The session registry itself is machine-local and never leaves the box;
 * stream files are gitignored.
 *
 * Mirror of task-projection.ts:
 * Primary box: exportSessionProjection() rewrites the cache + pushes a
 * `projection-upsert` bridge frame when sessions change (debounced off
 * session:* bus events) and once at startup. While the config knob
 * `sync.legacy_projection_files` is true (off by default), it ALSO writes the
 * legacy git-tracked `sessions/projection.json` so a cloud box running
 * pre-cache code keeps working off git-sync.
 * Cloud box: the pushed frames land in the same cache paths (events-v1 →
 * projection-cache); readSessionProjection() serves GET /api/v1/sessions
 * from the cache (legacy git file as transition fallback) until the box holds
 * its copy of the Mac's sessions (stage 2c of
 * docs/plan/walnut-companion-unified-replica.md): from then on every reader gets
 * this same projection built from that copy (core/companion-sessions.ts), the box
 * answers the push `unread`, and the Mac stops sending it to that box
 * (projection-push-state.ts).
 *
 * "Open a session" from the companion: alongside the list, the primary
 * exports a TRANSCRIPT TAIL per alive session to `cache/transcripts/<sid>.json`
 * (+ a `transcript-upsert` push; legacy `sessions/transcripts/` behind the
 * same knob). The primary is the machine that can reach every session's
 * JSONL — local ones on disk, remote ones over its SSH channel — so the
 * export IS the "proxy through the primary", materialized as cache files
 * instead of a live connection.
 *
 * STEERING a session (live): each host's daemon dials OUT to the cloud
 * companion (`/bridge`, see src/web/ws/bridge-registry.ts), so sends/streams
 * flow phone → cloud → daemon directly and keep working while the primary
 * sleeps. The primary remains the sole owner of session LIFECYCLE (spawn /
 * resume / reap / daemon deploys, and it pushes the bridge config) — the
 * bridge is a data plane, not a second controller. These cache exports stay
 * the fallback for hosts without a live bridge.
 *
 * Scope: all live sessions (running/idle/error) + sessions stopped within
 * STOPPED_RETENTION_DAYS. Environment sessions (triage/cron/hook/embedded
 * subagents), lane-bound sessions (records with `lane` set — they back a UI
 * conversation surface, not a listed session), and archived sessions are
 * excluded — same visibility rule as the web session tree.
 *
 * ⚠️ LATENCY CONTRACT — this projection is EVENTUALLY consistent, and every
 * consumer must design for the gap. With the bridge up, cloud freshness is
 * the export debounce/throttle (3s list / up to 60s transcripts) + one WS
 * frame — seconds, not minutes. With the bridge DOWN, the cloud keeps
 * serving its last-pushed cache (stale-but-usable, survives restarts) until
 * the link returns; the primary's 5-minute self-heal sweep re-pushes both
 * projections + alive-session transcripts after any outage, and while
 * `sync.legacy_projection_files` is on the git-synced copy (1–3 min) is the
 * fallback of last resort. 2026-08-07 incident (predates the push lane): the
 * cloud replica resolved JUST-LAUNCHED sessions exclusively from this
 * projection — the phone got 201 then a 404 storm on stream/transcript/send
 * for the whole gap. Rule of thumb still stands: if the replica ITSELF
 * performed the action, it must not wait for this projection to learn the
 * result — that's what src/core/sessions/launch-seed.ts is for (TTL'd
 * write-through cache of the replica's own launches; projection wins the
 * moment it lands). Do NOT "fix" staleness by cranking any sync/poll
 * frequency: the 2026-08-06 CPU storm on the 2-vCPU hub box came from
 * exactly that pressure — push, don't poll.
 */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { writeJsonFile } from '../utils/fs.js'
import { rowPlace } from './transcript-row-place.js'
import { sentFromOfHints, type SentFrom } from './sessions/sent-from.js'
import { isTaskReport } from './sessions/line-taken.js'
import { bus } from './event-bus.js'
import { log } from '../logging/index.js'
import { copyCallerCounter } from './observability/memory-ledger.js'
import {
  landTranscriptTail,
  legacyProjectionFilesEnabled,
  pickFresherEnvelope,
  PROJECTION_PUSH_MAX_BYTES,
  pushProjectionToCloud,
  readProjectionCache,
  readTranscriptCache,
  writeProjectionCache,
  writeTranscriptCache,
} from './projection-cache.js'
import type { SessionModelCatalogEntry, SessionRecord, Task } from './types.js'
import { engineCaps, normalizeEngine } from './agents/engine-registry.js'
// Per-message text clipping, shared with the cloud twin in
// web/routes/session-stream-v1.ts: an HTML-bearing reply gets a larger budget and
// the cut is made where it cannot leave half a tag behind.
import { clipTranscriptText } from './sessions/transcript-clip.js'
import { transcriptSentBy, personTextOf, type TranscriptSentBy } from './sessions/transcript-sent-by.js'
import { saidAloudRow, type SaidPart } from './sessions/said-aloud-row.js'
import { cliAddedOf, walnutAddedOf, type CliAddedItem, type WalnutAddedItem } from '../lib/walnut-added.js'
import { InjectedLines } from './sessions/transcript-injected.js'
import { sendTargetRefs } from '../lib/send-targets.js'
import { cutEnd } from './text-cut.js'
import { rawTextOf } from '../lib/raw-reply.js'
import { replyCardPlaces, type ReplyCardPlace } from '../lib/reply-card-places.js'
import { EDGE_ROWS } from './sessions/turn-end-transcript.js'
import { archiveHeadOf, noteTailWritten, saveTranscriptExportMemo, sourceUnchanged, tailDigest, tailSourcesOf, tailUnchanged, UNCHANGED_TAIL_REWRITE_MS, withConfirmedAge, type ArchiveHead } from './transcript-export-memo.js'
import type { ReplyThread } from './org/reply-thread.js'
import { tasksByIdOf } from './tasks-by-id.js'
import { handOverMarks } from './session-channel/handover-marks.js'
import { refusedHosts } from './sessions/transcript-refused-hosts.js'

/** LEGACY git-synced paths — dual-written while `sync.legacy_projection_files`
 *  is on (see projection-cache.ts); the cache/ paths are the live copies. */
export const SESSION_PROJECTION_FILE = path.join(WALNUT_HOME, 'sessions', 'projection.json')
export const SESSION_TRANSCRIPTS_DIR = path.join(WALNUT_HOME, 'sessions', 'transcripts')

/**
 * Retention window for TERMINAL sessions. Applies to `error` as well as
 * `stopped`: an errored session is just as dead, but it used to fall through the
 * `stopped`-only gate into the eligible set forever — a slow unbounded leak that
 * would eventually eat the budget with rows from years ago (25 error rows in the
 * store today, 2 of them listable, all currently inside the window, so closing
 * this changes nothing now and cannot grow later).
 */
const STOPPED_RETENTION_DAYS = 14
/** Terminal statuses the retention window applies to. */
const TERMINAL_STATUSES = new Set(['stopped', 'error'])
const DEBOUNCE_MS = 3_000
const DESCRIPTION_MAX = 300
/**
 * Row budget — a payload-safety backstop, NOT the visibility rule. The
 * visibility rule is STOPPED_RETENTION_DAYS, and the budget must be big enough
 * that the documented window actually fits, otherwise the budget silently
 * BECOMES the rule. At 500 it did: 962 retention-eligible sessions on a real
 * box meant 462 in-window rows were dropped and the effective window shrank to
 * 8.1 days. 88 of those dropped rows were SESSIONS owned by a pinned task, and
 * they were the only session row for 86 distinct pinned board tasks — the phone
 * (GET /api/v1/sessions, no paging) then re-routed those 86 task rows into a New
 * Session draft. 1500 is measured headroom over today's 962, not a
 * guess, and it is the budget that normally binds: at the measured ~645B/row it
 * is ~967KB, comfortably inside the byte ceiling below.
 */
const MAX_SESSIONS = 1_500
/**
 * Byte ceiling — the backstop the row cap cannot provide, because titles/cwd
 * have no clip and one fat row is unbounded. This list rides ONE bridge frame
 * and pushProjectionToCloud SKIPS an oversized payload rather than erroring, so
 * the cloud replica would freeze on its last copy forever (which is exactly what
 * the task projection did at 1.15MB). 80% of the LIST-lane frame budget, so the
 * builder always discovers the ceiling before the wire does, and so this never
 * sits below MAX_SESSIONS' own worst case (~967KB) — two budgets that contradict
 * each other make the documented row cap unreachable.
 * Measured on real data: 962 rows = 620KB, ~645B/row.
 */
const PROJECTION_BYTE_BUDGET = Math.floor(PROJECTION_PUSH_MAX_BYTES * 0.8)
/** Transcript tail shipped per session (slim rows, not full JSONL). */
const TRANSCRIPT_TAIL = 100
/**
 * Most history messages one `visible` read may span. A coding turn can run a
 * few hundred tool calls between two lines of prose, so the extension needs
 * room; it stays bounded because the whole page is one response.
 */
const TRANSCRIPT_PAGE_MAX = 600
/** Upper bound a caller may ask for with `visible` (the route clamps to it). */
export const TRANSCRIPT_VISIBLE_MAX = 200
/** How far a page start may move back to keep a same-timestamp run whole. */
const TIMESTAMP_RUN_MAX = 50
/** Min gap between transcript export sweeps (remote reads go over SSH). */
const TRANSCRIPT_THROTTLE_MS = 60_000

/** Slim session shape shipped to the companion — frozen v1 contract (additive-only). */
export interface ProjectedSession {
  id: string
  title?: string
  /** Owning task (sessions are normally spawned from a task). */
  task_id?: string
  task_title?: string
  project?: string
  /** Local-only FOLDER the owning task sits in (Task.group_id). Additive: the
   *  "where does the caller stand" half of GET /api/v1/sessions scopes on it,
   *  so a session can ask for the sessions NEAR it instead of the whole list. */
  group_id?: string
  /** The folder's own label. A nested folder contributes its OWN label, not the
   *  ancestor chain, so the row names the folder the task actually sits in. */
  group_label?: string
  /** '' = the primary box itself; otherwise the remote host alias. */
  host: string
  /** Additive: the host's label from the primary's config (config.yaml never
   *  syncs, so a companion and a phone know a host by its alias alone without
   *  it). Every sentence about the host says this name. Absent: no label set. */
  host_label?: string
  process_status: string
  stopRequest?: SessionRecord['stopRequest']
  /** Additive: 'host' when the session's host runs and judges it itself (sessions/session-row-owner.ts): the companion never sends it direct to a daemon. */
  judge?: 'host'
  model?: string
  /** The CLI --model the session runs with (additive): the companion's model picker reads it while the Mac is away. */
  cli_model?: string
  /** An ACP session's own model id and its display name (additive). */
  acp_model?: string
  acp_model_name?: string
  /** The reasoning effort in effect (additive, same reader). */
  effort?: string
  mode?: string
  /** The agent engine when it is not Claude Code (additive): the companion sends
   *  Claude Code's own control lines to a session only when this is absent. */
  engine?: string
  started_at: string
  last_active_at: string
  message_count: number
  cwd?: string
  /** Derived from the owning task's pin state at export time. */
  pinned?: boolean
  focus_tier?: string
  /** First 300 chars — enough for a list preview. */
  description?: string
}

export interface SessionProjection {
  version: 1
  exportedAt: string
  sessions: ProjectedSession[]
  /**
   * Set (additive, omitted when false) when a budget dropped eligible rows.
   * No consumer infers deletion from absence here TODAY — unlike the task
   * projection, whose replica importer does exactly that and would have deleted
   * the dropped rows (see TaskProjection.truncated). This is deliberate
   * headroom: the ONLY thing standing between this list and that same class of
   * bug is that nobody has written the reconcile pass yet, and the ceiling is
   * just 1.56x above today's payload. A consumer that starts treating absence
   * as meaningful must check this flag first.
   */
  truncated?: true
  /**
   * Each host's model catalog (core/host-model-catalog.ts), keyed as the
   * session records name hosts ('__local__' = the Mac). Only on the copy pushed
   * to the companion: its model picker answers from it while the Mac is away.
   */
  host_model_catalogs?: Record<string, { models: SessionModelCatalogEntry[]; fetchedAt: string }>
}

/** Folder id → label. Passed in rather than looked up per row: the registry is
 *  one small table and this projection is built inline on polled routes. */
export type FolderLabels = ReadonlyMap<string, string>

/** Exported: the mobile events feed (events-v1) maps single rows with it. */
export function projectSession(
  s: SessionRecord,
  task: Task | undefined,
  folderLabels?: FolderLabels,
  hostLabels?: ReadonlyMap<string, string>,
  /** The leading machine's own host rows (hosts/this-machine-row.ts ownRowsNow): a session on one is on this machine, so it reads as a local one. */
  ownRows?: ReadonlySet<string>,
): ProjectedSession {
  const description = (s.description || '').trim()
  // Folder membership lives on the TASK (local-only, never synced), so a session
  // with no task simply has no folder. The label is optional on purpose: a caller
  // that has no label map still gets the id, which is what scoping keys on.
  const groupId = task?.group_id
  const groupLabel = groupId ? folderLabels?.get(groupId) : undefined
  return {
    id: s.claudeSessionId,
    ...(s.title ? { title: s.title } : {}),
    ...(s.taskId ? { task_id: s.taskId } : {}),
    ...(task?.title ? { task_title: task.title } : {}),
    ...(s.project || task?.project ? { project: s.project || task?.project } : {}),
    ...(groupId ? { group_id: groupId } : {}),
    ...(groupLabel ? { group_label: groupLabel } : {}),
    host: s.host && !ownRows?.has(s.host) ? s.host : '',
    ...(s.host && !ownRows?.has(s.host) && hostLabels?.get(s.host) ? { host_label: hostLabels.get(s.host) } : {}),
    process_status: s.process_status,
    ...(s.stopRequest ? { stopRequest: s.stopRequest } : {}),
    ...(s.judge === 'host' ? { judge: 'host' as const } : {}),
    ...(s.model ? { model: s.model } : {}),
    ...(s.cliModel ? { cli_model: s.cliModel } : {}),
    // An ACP session's model after a switch (AcpSession.setModel writes only these): the companion's menu shows it.
    ...(s.acpModel ? { acp_model: s.acpModel } : {}),
    ...(s.acpModelName ? { acp_model_name: s.acpModelName } : {}),
    ...(s.effectiveEffort || s.effort ? { effort: s.effectiveEffort || s.effort } : {}),
    ...(s.mode ? { mode: s.mode } : {}),
    ...(normalizeEngine(s.engine) ? { engine: normalizeEngine(s.engine) } : {}),
    started_at: s.startedAt,
    last_active_at: s.lastActiveAt,
    message_count: s.messageCount ?? 0,
    ...(s.cwd ? { cwd: s.cwd } : {}),
    ...(task?.pinned ? { pinned: true } : {}),
    ...(task?.pinned && task?.focus_tier ? { focus_tier: task.focus_tier } : {}),
    ...(description
      // Cut on a code-point boundary (core/text-cut.ts): a description ending
      // mid-emoji ships a lone surrogate, which a strict JSON decoder rejects for the
      // whole projection, not just this row.
      ? { description: description.length > DESCRIPTION_MAX ? description.slice(0, cutEnd(description, DESCRIPTION_MAX)) + '…' : description }
      : {}),
  }
}

/** The leading machine's own host rows by this server's config, none when it cannot be read (a row then keeps its name). */
export async function ownRowsOfConfig(): Promise<ReadonlySet<string>> {
  try {
    return new Set((await import('./hosts/this-machine-row.js')).ownRowsOf(await (await import('./config-manager.js')).getConfig()))
  } catch { return new Set() }
}

/**
 * Each configured host's label, by alias (the hosts with one). Read from the
 * primary's config, which is the only place a label lives. Never throws: a
 * config that can't be read leaves the rows with their aliases, as before.
 */
export async function configuredHostLabels(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  try {
    const { getConfig } = await import('./config-manager.js')
    for (const [alias, def] of Object.entries((await getConfig()).hosts ?? {})) {
      const label = (def as { label?: unknown } | undefined)?.label
      if (typeof label === 'string' && label.trim()) out.set(alias, label.trim())
    }
  } catch { /* aliases only */ }
  return out
}

/**
 * Build the projection in memory (primary box). Shared by the file export
 * below and the mobile events feed's snapshot frame (events-v1), which needs
 * the same rows without paying a disk round trip. This function is the ONLY
 * writer of the session projection's contents — see the single-writer note at
 * GET /api/v1/sessions (src/web/routes/api-v1.ts) before adding a second one.
 *
 * Selection is an ORDER, not a slice. It used to be `sort by recency → take
 * 500`, which quietly made the budget the visibility rule and evicted pinned
 * board tasks' only session row (see MAX_SESSIONS). Now the eligible set is
 * filled in priority order: sessions owned by a PINNED task first (those rows
 * are what the phone's board needs to route a tap into the existing session
 * rather than a New Session draft), then everything else newest-first. Output
 * order stays recency-descending, as before.
 *
 * That ordered fill is only paid when a budget can ACTUALLY bite. This runs
 * inline per request on routes the phone polls (GET /api/v1/sessions,
 * session-extras-v1, and the events-v1 SSE snapshot on every connect), so the
 * common answer — "everything fits" — takes one row count check and ONE
 * whole-array measurement, not a per-row serialize plus two extra sorts.
 */
export async function buildSessionProjection(from: {
  /** The sessions to project instead of this server's registry (the companion's copy of the Mac's, stage 2c). */
  sessions?: SessionRecord[]
  /** The host labels instead of this server's config (the companion: its copy of the Mac's). */
  hostLabels?: Map<string, string>
} = {}): Promise<SessionProjection> {
  // Lazy imports keep cloud boxes (which never export) from touching the
  // session registry / task store at module load.
  const { sessionStoreView, isListableSession } = await import('./session-tracker.js')
  const { taskStoreSnapshot, listFolderLabels } = await import('./task-manager.js')

  // listFolderLabels is a one-table SELECT, deliberately not listGroups(): this
  // runs inline on routes the phone polls and a second whole-store read to learn
  // a handful of folder names would be the most expensive field on the row.
  const [allSessions, allTasks, folderLabels, hostLabels, ownRows] = await Promise.all([
    // The stores' own rows, read only: projectSession builds new rows from them.
    from.sessions ?? sessionStoreView(), taskStoreSnapshot(), listFolderLabels(), from.hostLabels ?? configuredHostLabels(), ownRowsOfConfig(),
  ])
  const taskById = tasksByIdOf(allTasks)
  const cutoff = Date.now() - STOPPED_RETENTION_DAYS * 24 * 60 * 60 * 1000

  // ISO-8601 timestamps are byte-ordered, so relational compare is the same
  // order localeCompare gives at a fraction of the cost (no ICU collation).
  const newestFirst = (a: string | undefined, b: string | undefined) => {
    const x = a ?? '', y = b ?? ''
    return x < y ? 1 : x > y ? -1 : 0
  }

  const eligible = allSessions
    .filter((s) => {
      // isListableSession excludes BOTH environment sessions and lane-bound ones
      // (a lane session backs a UI conversation surface, not a listed session).
      if (!isListableSession(s) || s.archived) return false
      if (TERMINAL_STATUSES.has(s.process_status)) {
        const at = Date.parse(s.lastActiveAt ?? s.startedAt)
        return Number.isFinite(at) && at >= cutoff
      }
      return true
    })
    .sort((a, b) => newestFirst(a.lastActiveAt, b.lastActiveAt))

  // projectSession stamps `pinned` from the owning task, so the rows carry
  // everything the priority order below needs — no second task lookup, and the
  // priority can never disagree with the stamped flag.
  const rows = eligible.map((s) => projectSession(s, s.taskId ? taskById.get(s.taskId) : undefined, folderLabels, hostLabels, ownRows))
  const exportedAt = () => new Date().toISOString()

  // FAST PATH — prove no budget can bite, then skip the ordered fill entirely.
  // `rows` is already in the output order (eligible was sorted newest-first), so
  // this IS the answer. What this saves is the ORDERING work, which measurement
  // showed dominates: a wrapper object per row, a priority sort and a re-sort
  // (0.31ms of a 2.11ms session selection, 0.54ms of a 3.14ms task one). The
  // accounting uses the same per-row formula as the fill below, so both paths
  // agree exactly on the budget boundary.
  if (rows.length <= MAX_SESSIONS) {
    let fastBytes = 0
    for (const row of rows) fastBytes += Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
    if (fastBytes <= PROJECTION_BYTE_BUDGET) {
      return { version: 1, exportedAt: exportedAt(), sessions: rows }
    }
  }

  // SLOW PATH — a budget bites, so order matters. filter() is stable, so both
  // groups stay newest-first inside themselves.
  const ordered = [...rows.filter((r) => r.pinned), ...rows.filter((r) => !r.pinned)]

  const sessions: ProjectedSession[] = []
  let bytes = 0
  let dropped = 0
  let droppedPinned = 0
  let bytesBound = false
  for (const row of ordered) {
    // +1 for the comma this row costs inside the serialized array.
    const rowBytes = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
    const overRows = sessions.length >= MAX_SESSIONS
    const overBytes = bytes + rowBytes > PROJECTION_BYTE_BUDGET
    if (overRows || overBytes) {
      // Keep counting rather than breaking: the warn below is only useful if it
      // reports how much of the documented window was actually lost.
      if (overBytes) bytesBound = true
      dropped++
      if (row.pinned) droppedPinned++
      continue
    }
    sessions.push(row)
    bytes += rowBytes
  }
  sessions.sort((a, b) => newestFirst(a.last_active_at, b.last_active_at))

  if (dropped > 0) {
    // ONE warn per export (not per row). The 500-row cap shrank the window from
    // 14 days to 8 in total silence for months; whichever budget binds, that
    // now shows up in the log with the numbers needed to raise it. Both binders
    // are reported — reporting only 'rows' hid a payload that was ALSO at its
    // byte ceiling, which is the one that can silently kill the push.
    const rowsBound = sessions.length >= MAX_SESSIONS
    log.session.warn('session projection truncated by budget', {
      eligible: eligible.length,
      shipped: sessions.length,
      dropped,
      droppedPinned,
      boundBy: rowsBound && bytesBound ? 'rows+bytes' : rowsBound ? 'rows' : 'bytes',
      rowBudget: MAX_SESSIONS,
      byteBudget: PROJECTION_BYTE_BUDGET,
      bytes,
      retentionDays: STOPPED_RETENTION_DAYS,
      oldestShipped: sessions[sessions.length - 1]?.last_active_at,
    })
  }

  return {
    version: 1,
    exportedAt: exportedAt(),
    sessions,
    // Symmetry with TaskProjection: absence is not evidence of deletion here.
    ...(dropped > 0 ? { truncated: true as const } : {}),
  }
}

/**
 * Export the current session list: keep it as the projection cache (its file is
 * written at most once every PROJECTION_FILE_GAP_MS, projection-cache.ts), push
 * it to the cloud over the bridge (fire-and-forget), and — while the
 * `sync.legacy_projection_files` knob is on — also rewrite the legacy
 * git-synced file (atomic writes throughout).
 */
export async function exportSessionProjection(): Promise<number> {
  const projection = await buildSessionProjection()
  await writeProjectionCache('sessions', projection, Date.now(), { spaced: true })
  if (await legacyProjectionFilesEnabled()) {
    await writeJsonFile(SESSION_PROJECTION_FILE, projection)
  }
  pushProjectionToCloud('projection-upsert', { which: 'sessions', data: await sessionsPushPayload(projection) })
  return projection.sessions.length
}

/**
 * The sessions projection as the companion gets it: with each host's model
 * catalog beside the rows. Every push of the sessions projection goes through
 * here, the export above and the 5-minute self-heal sweep alike (which re-pushes
 * the Mac's own cache file, kept without the catalogs).
 */
export async function sessionsPushPayload<T extends object>(projection: T): Promise<T | (T & { host_model_catalogs: NonNullable<SessionProjection['host_model_catalogs']> })> {
  const catalogs = await hostCatalogsForCompanion()
  return catalogs ? { ...projection, host_model_catalogs: catalogs } : projection
}

/** The host model catalogs, slimmed for the companion's copy; null when there are none. */
async function hostCatalogsForCompanion(): Promise<SessionProjection['host_model_catalogs'] | null> {
  try {
    const { listHostModelCatalogs } = await import('./host-model-catalog.js')
    const out: NonNullable<SessionProjection['host_model_catalogs']> = {}
    for (const [host, c] of Object.entries(await listHostModelCatalogs())) {
      if (c?.models?.length) out[host] = { models: c.models, fetchedAt: c.fetchedAt }
    }
    return Object.keys(out).length > 0 ? out : null
  } catch {
    return null
  }
}

// ── Transcript tails (the "open session" payload) ──────────────────────────

/** Slim transcript row — mirrors the mobile chat message shape. */
export interface ProjectedTranscriptMessage {
  role: string
  text: string
  timestamp: string
  /** "tool" rows carry the tool name in text; "thinking" a short excerpt. */
  kind?: 'tool' | 'thinking'
  /** kind:'tool' only (additive) — one-line input summary, e.g. "ls docs/". */
  detail?: string
  /** kind:'tool' only (additive) — clipped tool output for the expanded card. */
  resultPreview?: string
  /** kind:'tool' only (additive, `full` reads only) — the tool INPUT rendered
   *  for the expanded card's Input section (`key: value` lines, ≤2000 chars,
   *  secrets masked). `detail` stays the collapsed ≤160 one-liner. */
  inputPreview?: string
  /** kind:'thinking' only (additive, `full` reads only) — fuller reasoning
   *  excerpt (≤2000 chars) for the expanded card; `text` stays the collapsed
   *  ≤160 line. */
  thinkingText?: string
  /** Assistant text rows only (additive, `rich`/`full` reads only, 2026-11-25): the lines Walnut
   *  left out of `text` (its status lines: history-parse `hidden`), which a developer's phone shows
   *  folded under the reply when `ui.show_hidden_lines` is on. */
  hidden?: string
  /** Assistant text rows only (additive, 2026-12-29), on a reply that has any: whose words are whose
   *  in this row's own `text` (UTF-16 offsets, lib/reply-card-places.ts), for a chat that draws thread cards. */
  cards?: ReplyCardPlace[]
  /** Assistant text rows only (additive, 2026-12-02): this reply is the rewrite of one the turn-end
   *  reply-language check sent back (history-parse `sentBack`); the user never saw that one as a
   *  reply. An agent reading a task's history (task_history) counts this row, never the one before. */
  rewroteSentBack?: true
  /** kind:'tool' | kind:'thinking' only (additive, `rich`/`full` reads only) —
   *  opaque token for the on-demand FULL text of this row
   *  (`GET /api/v1/activity/detail?ref=…`, see core/activity-detail.ts).
   *
   *  Present only when the excerpt above is NOT the whole thing, so a client can
   *  use its presence directly as "there is more to fetch": a ref on a complete
   *  row would offer a fuller read that returns the same text. Absent also for a
   *  row that cannot be addressed at all (no message id — an ACP journal row, a
   *  hand-written JSONL line), where the excerpt is all there is. */
  detailRef?: string
  /** Task/Agent tool rows only (additive) — the subagent's name/label
   *  (team agent name, `name` input, or `subagent_type`), so mobile can show
   *  which agent a delegated run belongs to. The subagent's own transcript
   *  lives in a separate subagents/*.jsonl and is not inlined here. */
  agent?: string
  /** kind:'tool' only (additive) — the call's result came back `is_error`, so a
   *  client folding consecutive tool rows into one line can count the failures
   *  the way the web console's "N failed" badge does. Absent = succeeded. */
  isError?: true
  /** kind:'tool' only (additive, 2026-10-30) — a send's targets (`task_send`, by
   *  MCP or the CLI), in order: `ref` as the call or its answer printed it (an id
   *  or id prefix, lib/send-targets.ts), `taskId` and `title` when it resolved to
   *  one task. A loop over several tasks is one row with several. A client names
   *  the send by them ("Sent to Brief task") instead of "another session". */
  sentTo?: { ref: string; taskId?: string; title?: string }[]
  /** User text rows only (additive, 2026-10): who put the row into the session.
   *  `person` = a person's own message, `agent` = a delivery from another task or
   *  from Walnut (a peer note, a reply, a notification, a trigger), `cli` = a line
   *  the CLI wrote itself (the interrupt marker, a skill dump). Decided here, from
   *  the row's full stored text, by the same rule the web console splits turns
   *  with (lib/history-turn-window.ts), so a client never guesses it from a
   *  clipped preview. Absent on an older server. */
  sentBy?: TranscriptSentBy
  /** User rows: the emoji the agent put on it in place of words that only say it was received (lib/card-react.ts). */
  reactions?: Array<{ emoji: string; at: string }>
  /** A `person` row that also carries envelopes (a notice, another session's mail): only the words outside them. */
  personText?: string
  /** `person` rows only (additive): the app the message was sent from and how it was entered, as its
   *  `sent-from` hint says (core/sessions/sent-from.ts). Absent on rows that carry no hint, older rows included. */
  sentFrom?: SentFrom
  /** User rows only (additive): the row brings the report of a task whose work ended (core/sessions/line-taken.ts). */
  taskReport?: true
  /** User text rows only (additive): the queue row id (`qm-…`) this line delivered, when
   *  Walnut bound it (echo-claims.ts), the same id a client posted the message under, so its waiting
   *  bubble or queue card is replaced by this row by id rather than by text. */
  walnutMessageId?: string
  /** `aside` rows only (additive): said-aloud-row.ts. */
  saidFor?: string
  saidInstead?: string[]
  saidParts?: SaidPart[]
  /** User text rows only (additive, 2026-10-29): what Walnut added to the row besides
   *  its notes in front (which a client splits from `text` itself): the context blocks
   *  Walnut put first. A client shows them on every message (`ui.show_walnut_additions`,
   *  default on) or on request. Message hints are never among them: they are written
   *  for the model, not for a reader. Absent when none. */
  added?: WalnutAddedItem[]
  /** With `added` context blocks: `text` without them (its notes in front kept), the
   *  person's words to draw. `text` stays whole for an older client. */
  textWithoutContext?: string
  /** Assistant text rows (additive, 2026-10-31): the tasks the message is about, at most 6
   *  (the history parse's `about`, core/org/message-about.ts), and `aboutTagged` when the
   *  message named them itself with its `<walnut-about>` line. A client draws them as live
   *  task pills under the replies of Main's and a lead's session. Absent when none. */
  about?: string[]
  aboutTagged?: true
  /** User and assistant text rows (additive, 2026-11-20, experiment `reply_thread_line`): the
   *  thread his message was filed under, or the one the answer answers (core/org/reply-thread.ts),
   *  as it is now: its title, the task holding it when that is not this session's, `closed`, or
   *  `gone` (no longer kept: shown, opens nothing). A client draws "↳ <title>" under the row.
   *  Absent with the experiment off and in a chat that keeps no Threads. */
  thread?: ReplyThread
  /** Assistant text rows (additive, 2026-11-06): the row is Claude Code's own error reply,
   *  `text` reading "Claude Code: Prompt is too long" (or "Claude Code: API Error: ..."), not
   *  the model's answer. It stays role `assistant`, the turn's last words, for every reader of
   *  the turn; a client draws it as an error line, never a reply bubble. Absent otherwise. */
  cliError?: true
  /** Any row (additive, 2026-11-19): the CLI began a new turn on this row from a line no
   *  row shows (a background agent's notification). A client starts a turn here as it does
   *  at a sent user row, so a session its background agents wake reads as one short turn
   *  per wake-up, never one long turn. Absent otherwise. */
  opensTurn?: true
  /** With `opensTurn` (additive, 2026-12-23): the turn is the one of the reply above, which a Stop
   *  hook's note sent on. A client draws it as its own turn, so that reply stays the answer it was
   *  read as; a reader of what answered whom takes both as one turn. Absent otherwise. */
  afterStop?: true
  /** With `afterStop`: the note asked for the whole reply again, so this turn holds the answer alone. */
  wholeAgain?: true
  /** Any row, only on a read that asked for `ids`: the id of the history message the row is
   *  drawn from, which a reader passes back as `beforeId` to page back from this row's place. */
  msgId?: string
  /** Any row (additive, 2026-10-30): the lines the CLI put in right after it, a
   *  loaded skill's text or a hook's added context (transcript-injected.ts). */
  injectedAfter?: CliAddedItem[]
  /** The first row only: such lines from before every row of this read. */
  injectedBefore?: CliAddedItem[]
}

/** A user row's `added` / `textWithoutContext`, clipped like `text` unless the read is `full`. */
function projectWalnutAdded(
  text: string,
  clip: 'live' | 'tail' | null,
): Pick<ProjectedTranscriptMessage, 'added' | 'textWithoutContext'> {
  const { items, textWithoutContext } = walnutAddedOf(text)
  const cut = (t: string) => (clip ? clipTranscriptText(t, clip) : t)
  return {
    ...(items.length ? { added: items.map((i) => ({ ...i, text: cut(i.text) })) } : {}),
    ...(textWithoutContext !== undefined ? { textWithoutContext: cut(textWithoutContext.trim()) } : {}),
  }
}

export interface SessionTranscript {
  version: 1
  sessionId: string
  exportedAt: string
  /** True when the tail was truncated to TRANSCRIPT_TAIL rows. */
  truncated: boolean
  /**
   * Only on a page built with `since`, when the builder can tell: true when no row before
   * the page is after `since` (the page reached it), false when the page stopped at its own
   * ceiling with rows after `since` still before it (sinceReachedBy).
   */
  sinceReached?: boolean
  messages: ProjectedTranscriptMessage[]
}

let lastTranscriptSweep = 0
let transcriptSweepRunning = false
/** The sweep owed to a change the throttle turned away (see exportSessionTranscripts). */
let owedTranscriptSweep: NodeJS.Timeout | null = null

/**
 * Options for {@link buildSessionTranscript}. Additive: absent = the slim tail
 * every existing caller gets (last TRANSCRIPT_TAIL rows, text clipped).
 */
export interface BuildTranscriptOptions {
  /**
   * Serve the WHOLE conversation, unclipped: no TRANSCRIPT_TAIL slice and no
   * clipTranscriptText.
   *
   * For the one consumer that must be able to page a conversation to its start
   * (GET /api/v1/conversations/:id/messages — a lane-bound conversation's
   * transcript IS this file, and its message ids are positional, so a sliding
   * 100-row tail made every id mean a different message after each turn).
   *
   * NOT a new read cost: the reader has already parsed the JSONL before this
   * option is consulted — the tail and the clip are applied AFTER that parse,
   * purely to shrink what the sweep ships. The reader's own 4 MB byte ceiling
   * still applies (a whale JSONL degrades to a bounded sliding window), so
   * `full` removes the ROW cap, not every bound.
   *
   * One caveat, because it is easy to state too strongly: the reader's mtime
   * parse cache (session-history.ts readSessionHistoryInner) covers files UNDER
   * that 4 MB ceiling only. Over it, readSessionHistoryTailWindow deliberately
   * writes no cache entry (session-history.ts, "Over-ceiling DISPLAY dead-set
   * memo"), so a whale re-reads and re-parses its 4 MB window on EVERY build —
   * measured 19.9ms vs 3.1ms p50 for an under-ceiling session. Nothing here is a
   * reason to call this builder twice for one response.
   *
   * Implies {@link BuildTranscriptOptions.rich} — a consumer that pages a whole
   * conversation wants the expanded-card fields too, and that is the shape
   * GET /api/v1/conversations/:id/messages has shipped since 2026-09.
   */
  full?: boolean
  /**
   * Add the expanded-card fields (`inputPreview`, `thinkingText`) and NOTHING
   * else: the TRANSCRIPT_TAIL slice and `truncated` behave exactly as they do
   * without this flag. (A rich read is always a live one, so it also gets the
   * `live` text budget; see that option.)
   *
   * Split out of `full` because `full` is not a field switch, and reading it as
   * one is what produced the defect this exists to fix: the fields were only
   * reachable via `full`, so GET /api/v1/sessions/:id/transcript (a ~100-row
   * tail the phone refetches at every turn end) could not have them without also
   * becoming the whole unclipped conversation. `rich` is what that route's
   * `?rich=1` passes.
   *
   * Deliberately NOT set by the export sweep or the bridge push: the slim tail
   * is pushed to the cloud under a 1MB frame cap and an oversized payload is
   * SKIPPED (projection-cache.ts), which freezes the replica's copy of that
   * session forever. Worst case these two fields add ~2KB per row. Reasoning at
   * the tool row in buildSessionTranscript.
   */
  rich?: boolean
  /**
   * The build answers a client right now and is never swept or pushed: text rows
   * clip at the LIVE budget (clipTranscriptText `'live'`, 16K prose / 48K markup)
   * instead of the pushed tail's 4K. Every inline build of
   * GET /api/v1/sessions/:id/transcript and of the companion's relay sets it; the
   * export sweep and every other caller keep the default. At 4K a reply the phone
   * had watched stream in whole was cut to its head plus "…" by the turn-end
   * refetch (transcript-clip.ts). The row clip is raised, never dropped, so one
   * row stays bounded.
   */
  live?: boolean
  /**
   * Page backwards: only history messages strictly OLDER than this ISO
   * timestamp (the oldest row the client already holds). Rows of one history
   * message share its timestamp, so the boundary never splits a message.
   * Reaching past a bounded read window costs one full read of a small file, or a
   * few bounded window reads of a large one (session-history-pages.ts olderPageRead).
   */
  before?: string
  /**
   * With `before`: the id (`msgId`) of the history message stamped `before` that the page
   * ends just before. A page cut by its place, not by time: the time alone cannot name a
   * place when a row stamped out of time order sits near it (2026-11-24: a reply written
   * with its clock 16 minutes behind made task_history ask the same page again and again).
   * A row that is gone (the file was rewritten) leaves the cut to `before` alone.
   */
  beforeId?: string
  /** Each row carries the `msgId` of its history message: a reader's place to page back from (`beforeId`). */
  ids?: boolean
  /**
   * Extend the slice back until it holds at least this many messages a reader
   * sees as text (the human's, or the assistant's prose), never fewer than
   * TRANSCRIPT_TAIL and never more than TRANSCRIPT_PAGE_MAX history messages.
   * A client that folds tool calls into one line sees a 100-message tail of a
   * busy turn as a few lines with nothing above them.
   */
  visible?: number
  /**
   * Extend the slice back to the first history message at or after this ISO
   * timestamp (the newest row the client holds), within the same
   * TRANSCRIPT_PAGE_MAX bound. A refetch that sends it overlaps what the client
   * already has, so stitching the two can never leave a hole: a turn of more
   * than TRANSCRIPT_TAIL messages pushed its own start out of a plain tail, and
   * the client kept the rows before the tail with the turn's head missing.
   */
  since?: string
  /**
   * Read only the transcript's last `tailBytes` (default: the history tail reader's 4 MB window), and
   * keep no window of it: for a one-off reader of the newest rows that checks itself whether they hold
   * what it needs (sessions/turn-end-transcript.ts reads the 4 MB tail when they do not).
   */
  tailBytes?: number
  /**
   * Told what the rows were built from: how many history messages the read held, and the
   * TRANSCRIPT_TAIL the rows keep of them. A reader of a short tail tells by it a read whose rows are
   * the wide read's too (more messages than the tail keeps). Never serialized.
   * `start`: where a page's rows begin among those messages (a page past the read's edge is the
   * wide read's page too). `reached`: with `reach`, whether they hold that turn's start.
   */
  onHistory?: (shape: { messages: number; tail: number; start?: number; reached?: boolean }) => void
  /**
   * The reader needs the rows from this time on and the start of the turn they begin in, no older
   * row (the thread answers: org/thread-answers.ts). An older page of a file past one window reads
   * windows only until they hold it (session-history-pages.ts holdsTurnStartBy), never the whole file
   * nor windows for `visible` rows it does not need; `onHistory` says whether a read held it.
   */
  reach?: string
  /**
   * The reader takes only the rows' words, never a card's details (the thread answers): an older page
   * on another host asks its windows lean (sessions/history-lean-rows.ts), and no tool or thinking row
   * carries its detail, previews, drawer handle or send targets.
   */
  lean?: boolean
  /** No message's text is clipped (the rows, their count and their other fields as they are): a page a person reads on the web. */
  wholeText?: boolean
}

/** A message a reader sees as text, the unit `visible` counts. */
function isVisibleHistoryMessage(m: import('./session-history.js').SessionHistoryMessage): boolean {
  if (m.role === 'user') return !m.injected && m.text.trim() !== ''
  return m.role === 'assistant' && m.text.trim() !== ''
}

/**
 * The [start, end) slice of `history` a read returns. `end` excludes every
 * message at or after `before`, scanning from the end so a rare out-of-order
 * timestamp far from the boundary cannot move it.
 */
export function transcriptSliceBounds(
  history: readonly import('./session-history.js').SessionHistoryMessage[],
  opts: { before?: string; beforeId?: string; visible?: number; since?: string },
): { start: number; end: number } {
  let end = history.length
  if (opts.before) {
    const at = opts.beforeId === undefined ? -1 : rowPlace(history, opts.beforeId, opts.before)
    if (at >= 0) end = at
    else while (end > 0 && history[end - 1].timestamp >= opts.before) end--
  }
  let start = Math.max(0, end - TRANSCRIPT_TAIL)
  const want = Math.min(opts.visible ?? 0, TRANSCRIPT_VISIBLE_MAX)
  if (want > 0) {
    const floor = Math.max(0, end - TRANSCRIPT_PAGE_MAX)
    let seen = 0
    let i = end - 1
    for (; i >= floor; i--) {
      if (isVisibleHistoryMessage(history[i])) seen++
      if (seen >= want) break
    }
    start = Math.min(start, Math.max(i, floor))
  }
  if (opts.since) {
    const floor = Math.max(0, end - TRANSCRIPT_PAGE_MAX)
    while (start > floor && history[start - 1].timestamp >= opts.since) start--
  }
  // Never start inside a run of messages that share a timestamp: the client's
  // next `before` is that timestamp, which excludes the WHOLE run, so the part
  // this page cut off would never be read. Bounded, so a clock that stood still
  // (or a fixture) cannot turn one page into the whole history.
  for (let back = 0; start > 0 && start < end && back < TIMESTAMP_RUN_MAX
    && history[start - 1].timestamp === history[start].timestamp; back++) start--
  return { start, end }
}

/**
 * transcriptSliceBounds for a read that may be a bounded window: a `beforeId` the window does not
 * hold is older than all of it, so the page is before the window (empty here, the caller reads on),
 * never a cut by the stamp inside it.
 */
function pageBounds(
  history: readonly import('./session-history.js').SessionHistoryMessage[],
  windowed: boolean,
  opts: BuildTranscriptOptions,
): { start: number; end: number } {
  if (windowed && opts.before && opts.beforeId !== undefined && rowPlace(history, opts.beforeId, opts.before) < 0) return { start: 0, end: 0 }
  return transcriptSliceBounds(history, opts)
}

/**
 * Whether the builder below draws this history message as rows of its own (its loop's skips): a
 * system line only as Claude Code's error reply, a CLI-injected user line only when it is a Walnut
 * message (the rest ride the row before them).
 */
function drawsOwnRow(m: import('./session-history.js').SessionHistoryMessage): boolean {
  if (m.role === 'system') return m.cliError === true
  if (m.role === 'user' && m.injected) return cliAddedOf(m.text || '') === 'message'
  return true
}

/**
 * Whether a page starting at `start` reached `since`: no row before it is after `since`.
 *
 * task_history used to learn this by reading the page before (2026-11-24: an audit script
 * paging 24 h of many tasks' history sent that second read on every page, 251 of 1,472
 * transcript reads in an hour, each a windows read over the tunnel for a whale on another
 * host). The builder holds those rows already. It looks back as far as that read would
 * (TRANSCRIPT_TAIL rows); with fewer rows in hand, a bounded window that starts at the page
 * is the one case it cannot tell (undefined), and the reader asks the page before as before.
 * Only messages the page before would draw count, as that read saw only its rows: a system
 * line or a CLI-injected one stamped after `since` must not send the reader to a page that
 * shows nothing new.
 */
export function sinceReachedBy(
  history: readonly import('./session-history.js').SessionHistoryMessage[],
  start: number,
  since: string,
  windowed: boolean,
): boolean | undefined {
  const after = Date.parse(since)
  if (!Number.isFinite(after)) return undefined
  const floor = Math.max(0, start - TRANSCRIPT_TAIL)
  for (let i = start - 1; i >= floor; i--) {
    if (drawsOwnRow(history[i]) && Date.parse(history[i].timestamp) > after) return false
  }
  // Nothing in hand before the page of a window that does not begin the file: unknown.
  return start === 0 && windowed ? undefined : true
}

/**
 * Build the slim transcript tail for one session by reading its history NOW
 * (local disk or SSH). Throws when the session is unreachable. Used by the
 * sweep below and by the api-v1 live view (?fresh=1), which needs sub-sweep
 * freshness for a single session without paying for a full sweep.
 */
export async function buildSessionTranscript(
  sessionId: string,
  opts?: BuildTranscriptOptions,
): Promise<SessionTranscript> {
  if (opts?.before === undefined) return buildSessionTranscriptNow(sessionId, opts)
  // Before any await: the frames above are the reader that asked (the range read note below the
  // page builder loses them across its awaits).
  noteOlderPage()
  // An older page: one build per page, kept a short while, so a read that missed its
  // deadline leaves its answer to the retry (transcript-page-share.ts).
  const { sharedPageBuild, pageKey, pageIsSettled } = await import('./transcript-page-share.js')
  if (!pageIsSettled(opts.before)) return buildSessionTranscriptNow(sessionId, opts)
  const page = await sharedPageBuild(pageKey(sessionId, { ...opts }), () => buildSessionTranscriptNow(sessionId, opts), transcriptChars)
  return { ...page, messages: page.messages.slice() }
}

/** Who asks for older pages (memory-ledger.ts copyCallerCounter, the `olderPagesBy` note): each reads up to 16 MB of transcript. */
const noteOlderPage = copyCallerCounter('olderPages', 1, 3)

/** About how much text a transcript holds: its rows' string fields. */
function transcriptChars(t: SessionTranscript): number {
  let n = 0
  for (const m of t.messages) {
    for (const v of Object.values(m)) if (typeof v === 'string') n += v.length
  }
  return n
}

async function buildSessionTranscriptNow(
  sessionId: string,
  opts?: BuildTranscriptOptions,
): Promise<SessionTranscript> {
  const { readSessionHistoryTail, readSessionHistory, isWindowedHistory } = await import('./session-history.js')
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  const {
    toolDetail, toolResultPreview, toolInputPreview, thinkingLine, thinkingExcerpt,
    thinkingHasFullText, toolHasFullText,
  } = await import('./tool-summary.js')
  const { activityRef } = await import('./activity-detail.js')
  const record = await getSessionByClaudeId(sessionId)
  // ACP/codex sessions have no claude JSONL — their history lives in the ACP
  // journal (acpJournalPath / <runtimeId>.acp.jsonl). The claude-only read
  // below silently returned [] for them, so every export/fresh=1/cloud tail
  // was an empty transcript on a session with a full visible conversation
  // (2026-08-16: cache/transcripts/<sid>.json stuck at messages:[] while the
  // web console showed the whole thread). Same branch the /history route takes.
  let history: import('./session-history.js').SessionHistoryMessage[] = []
  const paging = opts?.before !== undefined || opts?.visible !== undefined || opts?.since !== undefined
  let bounds: { start: number; end: number } | null = null
  let windowed = false
  const acp = !!record && engineCaps(record.engine).historySource === 'acp-journal'
  /** An older page read in bounded windows, set when that read answered. */
  let older: { messages: typeof history; reachedStart: boolean } | null = null
  // Past the full read's byte ceiling the full read only serves the same tail
  // again, and a large file on any host costs too much to read whole for one
  // page (session-history-pages.ts olderPageRead): both page in bounded windows.
  const pages = opts?.before !== undefined && !acp ? await import('./session-history-pages.js') : null
  const before = opts?.before
  const readWindows = () => pages!.readSessionHistoryBefore(sessionId, record?.cwd, record?.host, before!, {
    minMessages: TRANSCRIPT_TAIL,
    minText: Math.min(opts?.visible ?? 0, TRANSCRIPT_VISIBLE_MAX),
    isText: isVisibleHistoryMessage,
    ...(opts?.beforeId !== undefined ? { beforeId: opts.beforeId } : {}),
    // The page keeps at most TRANSCRIPT_PAGE_MAX messages, and a run of one stamp before them
    // (transcriptSliceBounds), past the edge a window read may cut: windows past that would be read for nothing.
    ...(opts?.reach !== undefined ? { reach: opts.reach, maxMessages: TRANSCRIPT_PAGE_MAX + TIMESTAMP_RUN_MAX + EDGE_ROWS } : {}),
    ...(opts?.lean ? { lean: true } : {}),
  })
  const how = pages ? await pages.olderPageRead(sessionId, record?.cwd, record?.host, opts?.reach !== undefined ? { windowsOver: pages.WINDOW_BYTES } : undefined) : 'full'
  // Such a page goes straight to its windows: the newest tail it would read first
  // is a window of its own (about 1.5 s over the tunnel), and a page from far back
  // finds none of its rows there. 2026-11-16: with the tail read first, a cold page
  // of a 41 MB session on a dev host took longer than the route's 5 s deadline.
  if (pages && how !== 'full') older = await readWindows()
  if (!older) {
    if (acp) {
      const { readAcpSessionHistory } = await import('../providers/acp-session-history.js')
      history = await readAcpSessionHistory(record!)
    } else {
      // Tail-bounded: this export keeps only the last TRANSCRIPT_TAIL messages, so
      // whales must not be fully transferred per sweep (pre-fix: the 60s sweep
      // full-read every alive session — dominant share of 167 GB/day of reads).
      // A short tail (`tailBytes`, a one-off turn-end read: sessions/turn-end-transcript.ts) keeps no window.
      history = await readSessionHistoryTail(sessionId, record?.cwd, record?.host, record?.outputFile, opts?.tailBytes, { poll: opts?.tailBytes === undefined }) ?? []
    }
    // A whale's tail read is a bounded window: a page that reaches its start may
    // still have older messages before it, which only the full read holds.
    windowed = isWindowedHistory(history)
    bounds = paging ? pageBounds(history, windowed, opts!) : null
    // Windows cannot read every session (in-place rewinds): the full read can, under its ceiling.
    if (pages && bounds && bounds.start === 0 && windowed && how !== 'windows-only') {
      history = await readSessionHistory(sessionId, record?.cwd, record?.host, record?.outputFile, { skipSubagents: true })
      windowed = isWindowedHistory(history)
      bounds = pageBounds(history, windowed, opts!)
      if (bounds.start === 0 && windowed && how === 'full') older = await readWindows()
    }
  }
  if (older) {
    history = older.messages
    windowed = !older.reachedStart
    // Every row the windows answered is already older than the cut (by its place when they found
    // `beforeId`): the stamp is not applied again, which would drop a row stamped out of order.
    bounds = transcriptSliceBounds(history, { ...opts!, before: undefined, beforeId: undefined })
  }
  if (opts?.onHistory) {
    const reached = opts.reach === undefined ? undefined : (await import('./session-history-pages.js')).holdsTurnStartBy(history, opts.reach)
    opts.onHistory({ messages: history.length, tail: TRANSCRIPT_TAIL, ...(bounds ? { start: bounds.start } : {}), ...(reached !== undefined ? { reached } : {}) })
  }
  const { withoutWentOnRows } = await import('../lib/went-on-rows.js')
  const window = withoutWentOnRows(opts?.full
    ? history
    : bounds ? history.slice(bounds.start, bounds.end) : history.slice(-TRANSCRIPT_TAIL), record?.wentOn)
  // The thread each row belongs to, in a chat that keeps Threads (experiment reply_thread_line).
  const { replyThreadChat, withReplyThreads } = await import('./org/reply-thread-index.js')
  const replyChat = await replyThreadChat(record)
  const tail: Array<typeof window[number] & { thread?: ReplyThread }> = replyChat ? await withReplyThreads(window, replyChat) : window
  // `full` implies `rich`: a consumer paging a whole conversation wants the
  // expanded-card fields, and that is the shape the mobile CHAT read has shipped.
  // Computed once, ABOVE the loop, so the two field gates below cannot drift.
  const wantRich = opts?.rich === true || opts?.full === true
  // A card's fields: none for a reader of the words alone (`lean`), whatever else it asked.
  const cards = wantRich && opts?.lean !== true
  const lean = opts?.lean === true
  const messages: ProjectedTranscriptMessage[] = []
  const injected = new InjectedLines(opts?.full ? null : (opts?.live || wantRich ? 'live' : 'tail'))
  // A turn the CLI began on a hidden line (history-parse.ts `opensTurn`) opens on the first row
  // drawn from there on: a row left out here (a notice, a line riding the row before) passes it on.
  // One that goes on after a Stop hook's note (`afterStop`) is told both ways: a phone from before the
  // second name draws by the first.
  let opensTurn = false
  let afterStop = false
  let wholeAgain = false
  for (const row of tail) {
    if (row.opensTurn || row.afterStop) { opensTurn = true; afterStop = !row.opensTurn; wholeAgain = afterStop && !!row.wholeAgain }
    // Claude Code's own error reply ("Prompt is too long") is how its turn ended: it stays the
    // turn's last words here, as the CLI wrote it (a notice says it answered nothing: noticeText).
    const m = row.role === 'system' && row.cliError ? { ...row, role: 'assistant' as const } : row
    if (m.role === 'system') continue
    // CLI-injected user lines (a skill's text, a hook's added context, a
    // compaction summary) are not something the human typed: they ride the row
    // before them as one closed row (transcript-injected.ts), clipped like text.
    // One that is only a Walnut message is drawn as that message.
    if (m.role === 'user' && m.injected && injected.take(m.text || '', messages) !== 'message') continue
    const firstRow = messages.length
    // Thinking FIRST, then text, then tools: `kind?: 'thinking'` has been part of
    // this shape (and of the api-v1 doc) all along with nobody producing it, so
    // the phone had no reasoning to show at all and rendered a bare blinking
    // "Thinking…". The order matches the other producers of these rows (api-v1
    // normalizeEntries, the cloud's bridge builder) and the real sequence of one
    // API message: the model reasons, says what it is about to do, then calls
    // the tools, and the message ends at the tool calls. It cannot be taken from
    // the block order itself: SessionHistoryMessage collapses one message's
    // thinking blocks into a single joined string and its tools into a list. A
    // client that folds consecutive tool rows into one line relies on the text
    // sitting ABOVE its tools: below them it would split the run that follows.
    if (m.thinking) {
      const line = thinkingLine(m.thinking)
      // `rich` only (and `full`, which implies it) — see the tool row below for
      // why the fat fields are gated at all, and why the gate is not `full`.
      const excerpt = cards ? thinkingExcerpt(m.thinking) : undefined
      // The drawer's on-demand read rides the same opt-in as the excerpt: a slim
      // row has no expanded card to open, and the slim tail is what the sweep
      // pushes over the bridge under a frame cap (see the tool row below).
      const ref = cards && thinkingHasFullText(m.thinking)
        ? activityRef(sessionId, m.msgId, { kind: 'thinking' })
        : undefined
      if (line) {
        messages.push({
          role: 'assistant', text: line, timestamp: m.timestamp, kind: 'thinking',
          ...(excerpt ? { thinkingText: excerpt } : {}),
          ...(ref ? { detailRef: ref } : {}),
        })
      }
    }
    const text = (m.text || '').trim()
    // Words the session said aloud beside a running step are its own, and no reply of this turn (said-aloud-row.ts).
    const said = saidAloudRow(m)
    if (said) {
      messages.push({ ...said, timestamp: m.timestamp, ...(m.walnutMessageId ? { walnutMessageId: m.walnutMessageId } : {}) })
    } else if (text) {
      const sent = opts?.full || opts?.wholeText ? text : clipTranscriptText(text, opts?.live || wantRich ? 'live' : 'tail')
      // The threads' parts of the very text sent (the slim tail too: a few numbers, on a reply with card lines only).
      const places = m.role === 'assistant' && !lean ? replyCardPlaces(rawTextOf(m), sent, m) : undefined
      // A reply cut here is read out whole in voice mode: its handle on the rest.
      const wholeRef = m.role === 'assistant' && wantRich && sent !== text
        ? activityRef(sessionId, m.msgId, { kind: 'message' })
        : undefined
      messages.push({
        role: m.role,
        text: sent,
        timestamp: m.timestamp,
        // From the whole text, before the clip: an envelope cut short reads as prose.
        // An injected line that got here is a Walnut message the CLI delivered: read as one.
        ...(m.role === 'user' ? sentByOf(m.injected ? { ...m, injected: false } : m) : {}),
        ...(m.role === 'user' ? projectWalnutAdded(text, opts?.full || opts?.wholeText ? null : (opts?.live || wantRich ? 'live' : 'tail')) : {}),
        ...(m.role === 'user' && m.reactions ? { reactions: m.reactions } : {}),
        ...(m.role === 'user' && m.walnutMessageId ? { walnutMessageId: m.walnutMessageId } : {}),
        // The tasks the reply is about (history parse, core/org/message-about.ts), for the phone's pills.
        ...(m.role === 'assistant' && m.about?.length ? { about: m.about, ...(m.aboutTagged ? { aboutTagged: true as const } : {}) } : {}),
        // The thread his message was filed under, or the answer's (experiment reply_thread_line).
        ...(m.thread ? { thread: m.thread } : {}),
        // Claude Code's own error reply, drawn as its error line on the phone (history twin: session-history cliError).
        ...(m.cliError ? { cliError: true as const } : {}),
        // What Walnut hid from the reply, for a developer's fold (rich reads only: the slim tail rides the bridge).
        ...(m.role === 'assistant' && wantRich && m.hidden ? { hidden: m.hidden } : {}),
        ...(places ? { cards: places } : {}),
        ...(wholeRef ? { detailRef: wholeRef } : {}),
        ...(m.role === 'assistant' && m.sentBack ? { rewroteSentBack: true as const } : {}),
      })
    }
    // Indexed: the tool's position in ITS OWN message is what makes a row
    // addressable for the drawer's full-text read (core/activity-detail.ts) — the
    // row's position in this tail is not, because the tail slides.
    const tools = m.tools ?? []
    for (let ti = 0; ti < tools.length; ti++) {
      const t = tools[ti]
      if (lean) {
        messages.push({ role: 'assistant', text: t.name, timestamp: m.timestamp, kind: 'tool', ...(t.isError ? { isError: true as const } : {}) })
        continue
      }
      const detail = toolDetail(t.name, t.input)
      const resultPreview = toolResultPreview(t.result)
      // Subagent attribution (additive): Task/Agent rows carry the subagent's
      // label. Sources, most→least specific: team agent name (Agent tool,
      // parsed from tool input by session-history), the tool input's `name`,
      // then `subagent_type` (Task tool). Full nested lane transcripts stay in
      // subagents/*.jsonl — this only labels the delegation row itself.
      let agent: string | undefined
      if (t.name === 'Task' || t.name === 'Agent') {
        const input = t.input as Record<string, unknown>
        agent = t.teamAgentName
          ?? (typeof input.name === 'string' && input.name ? input.name : undefined)
          ?? (typeof input.subagent_type === 'string' && input.subagent_type ? input.subagent_type : undefined)
      }
      // `inputPreview` and `thinkingText` ride an OPT-IN read only (`rich`, or
      // `full` which implies it) — never a default one.
      //
      // Not because of the row budget: TRANSCRIPT_TAIL slices `history`, i.e.
      // source MESSAGES, before this loop expands each one into rows — a message
      // with five tool calls is already six rows — so extra kind rows cannot
      // crowd a real message out of anyone's tail. What binds is BYTES on the
      // slim path, and that path has the one failure mode worth engineering
      // around: the sweep's tail is pushed over the bridge under a 1MB cap, and
      // an oversized payload is SKIPPED (projection-cache.ts), which freezes the
      // cloud replica's copy of that session forever. Worst case these two fields
      // add ~2KB per row to a 100-message tail that already carries 4-12KB text
      // rows; "it probably still fits" is not a bet worth taking against a
      // silent-freeze failure. The slim path is also polled every few seconds by
      // the live session view over cellular, and the cloud's own slim builder
      // (session-stream-v1 buildTranscriptViaBridge) is a separate implementation
      // that would then disagree with this one.
      //
      // An opt-in read has neither problem: no bridge push, no sweep, one HTTP
      // response to one client that asked.
      //
      // Why the gate is `rich` and not `full`, which is where it started. `full`
      // ALSO drops the tail slice and the clip, so the ONE default-shaped read
      // that needed these fields (GET /api/v1/sessions/:id/transcript?rich=1, a
      // ~100-row tail the phone refetches at every turn end) could not opt in
      // without also becoming the whole unclipped conversation. Routing it
      // through `full` and narrowing afterwards is worse, not better: it means
      // calling this builder twice per request, and over the 4 MB ceiling the
      // second call re-reads and re-parses the window (measured 19.9 → 29.7ms
      // p50, 3.99 → 7.98 MiB read per request) — and on a REMOTE session those
      // are daemon reads, so it ships the same 4 MB across the tunnel twice.
      const inputPreview = cards ? toolInputPreview(t.input) : undefined
      // Same opt-in, same reason: `detailRef` is the drawer's handle on the text
      // these two previews had to cut, and it must not widen the slim tail.
      const ref = cards && toolHasFullText(t.input, t.result)
        ? activityRef(sessionId, m.msgId, { kind: 'tool', index: ti })
        : undefined
      messages.push({
        role: 'assistant', text: t.name, timestamp: m.timestamp, kind: 'tool',
        ...(detail ? { detail } : {}),
        ...(inputPreview ? { inputPreview } : {}),
        ...(resultPreview ? { resultPreview } : {}),
        ...(ref ? { detailRef: ref } : {}),
        ...(agent ? { agent } : {}),
        ...(t.isError ? { isError: true as const } : {}),
        ...sendTargetsOf(t),
      })
    }
    if (opensTurn && messages.length > firstRow) {
      messages[firstRow].opensTurn = true
      if (afterStop) messages[firstRow].afterStop = true
      if (wholeAgain) messages[firstRow].wholeAgain = true
      opensTurn = false
    }
    if (opts?.ids && m.msgId) for (let i = firstRow; i < messages.length; i++) messages[i].msgId = m.msgId
  }
  injected.finish(messages)
  await nameSendTargets(messages)
  const sinceReached = opts?.since && bounds && !opts.full ? sinceReachedBy(history, bounds.start, opts.since, windowed) : undefined
  return {
    version: 1,
    sessionId,
    exportedAt: new Date().toISOString(),
    // A whale's bounded window holds older messages before it even when it is
    // shorter than the tail, so `windowed` alone already means "there is more".
    truncated: !opts?.full && ((bounds ? bounds.start > 0 : history.length > TRANSCRIPT_TAIL) || windowed),
    ...(sinceReached !== undefined ? { sinceReached } : {}),
    messages,
  }
}

/** `walnut tools call task_send` where a command starts (not inside a grep's pattern):
 *  the line's start, after a separator, a subshell or a loop's `do`/`then`/`else`. */
const CLI_SEND = /(?:^|[;&|(\n]|\b(?:do|then|else)\b)\s*(?:\w+=\S*\s+)*(?:open-)?walnut\s+tools\s+call\s+(?:task|session)_send\b/

/** A send call's targets, unresolved (`sentTo` with refs only), or nothing. */
function sendTargetsOf(t: { name: string; input?: Record<string, unknown>; result?: string }): Pick<ProjectedTranscriptMessage, 'sentTo'> {
  const command = typeof t.input?.command === 'string' ? t.input.command : undefined
  const isSend = /^mcp__.+__(?:task|session)_send$/.test(t.name)
    || (t.name === 'Bash' && !!command && CLI_SEND.test(command))
  if (!isSend) return {}
  const refs = sendTargetRefs(t.input, command, t.result)
  return refs.length > 0 ? { sentTo: refs.map((ref) => ({ ref })) } : {}
}

/** Resolve each send target to its task (an id, a unique prefix or a session id), once per ref. */
async function nameSendTargets(messages: ProjectedTranscriptMessage[]): Promise<void> {
  const rows = messages.filter((m) => m.sentTo)
  if (rows.length === 0) return
  const { getTask } = await import('./task-manager.js')
  // The name the web shows (Main is the CEO, a lead its VP), so both read the same.
  const { orgDisplayTitle } = await import('./org/org-tree.js')
  const { getSessionByClaudeId } = await import('./session-tracker.js')
  const known = new Map<string, { taskId: string; title: string } | null>()
  for (const row of rows) {
    for (const target of row.sentTo!) {
      if (!known.has(target.ref)) {
        // A task id or its prefix; else a session id, which a same-host delivery answers with.
        const task = await getTask(target.ref).catch(async () => {
          const record = await getSessionByClaudeId(target.ref)
          return record?.taskId ? getTask(record.taskId).catch(() => null) : null
        })
        known.set(target.ref, task ? { taskId: task.id, title: orgDisplayTitle(task) } : null)
      }
      const hit = known.get(target.ref)
      if (hit) Object.assign(target, hit)
    }
  }
}

/**
 * True when a STOPPED session's exported tail was written before the session's
 * last activity, so it may lack the final turn. The sweep exports alive
 * sessions at most once a minute and freezes a stopped one's tail as its
 * archive, so a session that ended inside that minute kept a tail without its
 * last reply for good (found 2026-10-26 beside the just-completed 404: a
 * leader reads a subtask's result right when it ends). Same clock on both
 * sides: the record and the export are both written by the primary.
 *
 * Only inside REFREEZE_WINDOW_MS of that activity. The stop write itself bumps
 * lastActiveAt, so almost every archive exported while its session was alive
 * looks older than the end; without the window the first sweep after an upgrade
 * re-read every stopped session of the last 14 days, and every open of an old
 * one read its JSONL. Past the window an archive is served as it is, as before.
 */
export function archivePredatesEnd(
  transcript: Pick<SessionTranscript, 'exportedAt'>,
  lastActiveAt: string | undefined,
  now = Date.now(),
): boolean {
  const exported = Date.parse(transcript.exportedAt)
  const active = Date.parse(lastActiveAt ?? '')
  return Number.isFinite(exported) && Number.isFinite(active) && exported < active
    && now - active < REFREEZE_WINDOW_MS
}

const REFREEZE_WINDOW_MS = 24 * 60 * 60 * 1000
/** Re-freezes per sweep, newest end first, so a burst of stops (or a backlog)
 *  is spread over sweeps instead of holding one sweep for minutes. */
const REFREEZE_PER_SWEEP = 10

/** sid → the last_active_at a stale archive was rebuilt for. One rebuild per end,
 *  so a session whose JSONL is gone is not re-read by every sweep. */
const refrozenFor = new Map<string, string>()
const REFROZEN_MAX = 5_000

/** Tests: lift the sweep's throttle (past re-freezes are remembered). */
export function _resetTranscriptSweepForTesting(): void {
  lastTranscriptSweep = 0
  if (owedTranscriptSweep) { clearTimeout(owedTranscriptSweep); owedTranscriptSweep = null }
}

/**
 * Export transcript tails for alive sessions (+ recently-stopped ones whose
 * CACHE copy is missing or predates their end — the cache is the archive
 * now). Each written tail is also pushed to the cloud (`transcript-upsert`);
 * legacy git files ride along while the `sync.legacy_projection_files` knob is on. Throttled: remote
 * session reads ride SSH, so sweeps are at most one per
 * TRANSCRIPT_THROTTLE_MS and never concurrent; an ask the throttle turns
 * away runs once when the window ends.
 */
export async function exportSessionTranscripts(): Promise<number> {
  // A sweep asked for inside the window (or while one runs) is owed, not dropped:
  // the change that asked may be the last for a long while (an idle session's
  // final turn), and with no later sweep its tail stayed stale for good
  // (2026-11-02: task_history never showed a reply that landed 0.3 s after a sweep).
  const left = lastTranscriptSweep + TRANSCRIPT_THROTTLE_MS - Date.now()
  if (transcriptSweepRunning || left > 0) {
    oweTranscriptSweep(Math.max(left, 1_000))
    return 0
  }
  transcriptSweepRunning = true
  lastTranscriptSweep = Date.now()
  try {
    // The Mac's own exported file (the exporter runs on the Mac only).
    const projection = await readPushedSessionProjection()
    if (!projection) return 0
    const legacy = await legacyProjectionFilesEnabled()
    if (legacy) await fsp.mkdir(SESSION_TRANSCRIPTS_DIR, { recursive: true })

    let exported = 0
    // A session whose hand-over to its host waits for the host's word (providers/host-handover.ts)
    // is not read here: its transcript is its host's to give, and a host that holds its resume
    // unacted on answers "read it where you are", so this leader parsed the whole file itself
    // (2026-12-15, a restart inside the window: host-judge-handover-restart-e2e W2). The host's row
    // that ends the window sets off the sweep that saves its tail.
    const handedOver = new Set((handOverMarks() ?? []).map((m) => m.sid))
    // Stopped sessions whose read failed on a host Walnut does not dial: not read again, and no
    // re-freeze spent on them, until that changes (sessions/transcript-refused-hosts.ts).
    const refused = await refusedHosts(projection.sessions)
    // Stale stopped archives this sweep may rebuild: the newest ends only.
    const refreezeAllowed = new Set<string>()
    const staleStopped: Array<{ id: string; at: string }> = []
    /** The archives read here, so the loop below reads each file once. */
    // Parsed only when the saved file changed since this process last read it (transcript-export-memo.ts).
    const archives = new Map<string, ArchiveHead | null>()
    for (const s of projection.sessions) {
      if (s.process_status === 'running' || s.process_status === 'idle' || handedOver.has(s.id)) continue
      // It stopped: the tail its last live pass built is its archive, in the file before anything reads it as one.
      await landTranscriptTail(s.id)
      const archived = await archiveHeadOf(s.id, async () => parseTranscript(await readTranscriptCache(s.id)))
      archives.set(s.id, archived)
      if (refrozenFor.get(s.id) === s.last_active_at || refused.waits(s)) continue
      // A copy that looks older than the end may have been confirmed since its save (an
      // unchanged tail is not rewritten): its age is the later of the two, as readers serve it.
      if (archived && archivePredatesEnd(archived, s.last_active_at)
        && archivePredatesEnd((await withConfirmedAge(s.id, async () => archived))!, s.last_active_at)) {
        staleStopped.push({ id: s.id, at: s.last_active_at })
      }
    }
    staleStopped.sort((a, b) => b.at.localeCompare(a.at))
    for (const s of staleStopped.slice(0, REFREEZE_PER_SWEEP)) refreezeAllowed.add(s.id)
    // What each alive tail is built from, asked of the hosts before any read (one stat per
    // session there): a tail whose source has not moved since its save is not read at all
    // (transcript-export-memo.ts sourceUnchanged). Taken before the reads, so a change during
    // the pass reads as a change next pass.
    const sources = await tailSourcesOf(projection.sessions.filter((s) => s.process_status === 'running' || s.process_status === 'idle'))
    for (const s of projection.sessions) {
      if (handedOver.has(s.id)) continue
      const alive = s.process_status === 'running' || s.process_status === 'idle'
      if (!alive) {
        // Stopped sessions keep their last exported tail (their frozen
        // archive); export once if the cache copy is absent. Upgrade path:
        // seed the cache from the legacy git-synced file instead of re-reading
        // history (old sessions' JSONLs may be purged/unreachable) — and push
        // the seeded tail so the cloud archive matches.
        const archived = archives.get(s.id) ?? null
        if (archived) {
          if (!refreezeAllowed.has(s.id)) continue
          if (refrozenFor.size >= REFROZEN_MAX) refrozenFor.clear()
          refrozenFor.set(s.id, s.last_active_at)
          try {
            const transcript = await buildSessionTranscript(s.id)
            // Never trade an archive for an empty read: the JSONL may be gone.
            if (transcript.messages.length === 0) continue
            await writeTranscriptCache(s.id, transcript)
            if (legacy) await writeJsonFile(path.join(SESSION_TRANSCRIPTS_DIR, `${s.id}.json`), transcript)
            pushProjectionToCloud('transcript-upsert', { sid: s.id, data: transcript })
            exported++
          } catch (err) {
            // Unreachable (host away): try again next sweep. An EMPTY read stays remembered.
            refrozenFor.delete(s.id)
            refused.failed(s)
            log.session.debug('transcript re-freeze skipped', { sessionId: s.id, error: String(err) })
          }
          continue
        }
        const fromLegacy = await readLegacyTranscriptFile(s.id)
        if (fromLegacy) {
          try {
            await writeTranscriptCache(s.id, fromLegacy)
            pushProjectionToCloud('transcript-upsert', { sid: s.id, data: fromLegacy })
            exported++
          } catch (err) {
            log.session.debug('transcript cache seed failed', { sessionId: s.id, error: String(err) })
          }
          continue
        }
        /* absent everywhere — freeze the final tail below (once) */
        if (refused.waits(s)) continue
      }
      const source = alive ? sources.get(s.id) : undefined
      if (source !== undefined && await sourceUnchanged(s.id, source)) continue
      // Taken before the build reads: a confirmation dates what was read, never a turn or a
      // stop that landed while the build ran (the stopped-session check trusts it).
      const readFrom = Date.now()
      try {
        const transcript = await buildSessionTranscript(s.id)
        // A live session's empty build never replaces a saved copy with rows in it: the
        // builder answers empty for a host it cannot read yet (2026-11-12, the Mac's first
        // sweep after a reboot emptied a 91 MB clouddev session's copy, and task_history,
        // which serves that copy when the live read is slow, then showed nothing).
        if (alive && transcript.messages.length === 0
          && (parseTranscript(await readTranscriptCache(s.id))?.messages.length ?? 0) > 0) {
          log.session.debug('transcript export kept the saved copy over an empty read', { sessionId: s.id })
          continue
        }
        // The same tail as this process last saved: no write. The build confirms the save
        // (transcript-export-memo.ts), and readers serve that as the copy's age; the cloud's
        // copy hears it from the self-heal sweep (projection-cache.ts; a push that only moves
        // the age is held back while the cloud's copy is recent). Before 2026-12-10 the
        // confirmation was a rewrite of the whole file every UNCHANGED_TAIL_REWRITE_MS.
        const digest = tailDigest(transcript)
        if (await tailUnchanged(s.id, digest, readFrom, source)) {
          // The git-synced legacy file has no memo beside it: an older host reading it still
          // sees its age move, once per interval.
          if (legacy) await refreshLegacyTranscript(s.id, transcript)
          continue
        }
        // A live session's tail differs a little every minute: its file follows at most once per
        // TRANSCRIPT_FILE_GAP_MS, the readers here and the push below take this one now.
        await writeTranscriptCache(s.id, transcript, { spaced: alive })
        await noteTailWritten(s.id, digest, Date.now(), source)
        if (legacy) await writeJsonFile(path.join(SESSION_TRANSCRIPTS_DIR, `${s.id}.json`), transcript)
        pushProjectionToCloud('transcript-upsert', { sid: s.id, data: transcript })
        exported++
      } catch (err) {
        // One unreachable session (SSH down, purged JSONL) must not kill the sweep.
        if (!alive) refused.failed(s)
        log.session.debug('transcript export skipped', { sessionId: s.id, error: String(err) })
      }
    }
    await saveTranscriptExportMemo()
    return exported
  } finally {
    transcriptSweepRunning = false
  }
}

/** One sweep when the window ends, however many asks it absorbs. */
function oweTranscriptSweep(ms: number): void {
  if (owedTranscriptSweep) return
  owedTranscriptSweep = setTimeout(() => {
    owedTranscriptSweep = null
    exportSessionTranscripts().catch((err) => log.session.debug('owed transcript sweep failed', { error: String(err) }))
  }, ms)
  owedTranscriptSweep.unref?.()
}

/** Envelope gate shared by the cache and legacy transcript sources. */
function parseTranscript(raw: unknown): SessionTranscript | null {
  const parsed = raw as SessionTranscript | null
  if (parsed?.version !== 1 || !Array.isArray(parsed.messages)) return null
  return parsed
}

/** LEGACY git-synced transcript file. Null when absent/corrupt. */
async function readLegacyTranscriptFile(sessionId: string): Promise<SessionTranscript | null> {
  try {
    const raw = await fsp.readFile(path.join(SESSION_TRANSCRIPTS_DIR, `${sessionId}.json`), 'utf-8')
    return parseTranscript(JSON.parse(raw))
  } catch {
    return null
  }
}

/**
 * Read a transcript tail (both boxes): the projection cache (written locally
 * on the primary, bridge-pushed on the cloud) vs the legacy git-synced file
 * (transition fallback — first boot after upgrade on the primary, pre-push
 * history on the cloud), fresher exportedAt wins. Null when absent/corrupt.
 */
export async function readSessionTranscript(sessionId: string): Promise<SessionTranscript | null> {
  // The id lands in a filename — refuse anything but the safe id alphabet.
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null
  return pickFresherEnvelope(
    await withConfirmedAge(sessionId, async () => parseTranscript(await readTranscriptCache(sessionId))),
    await readLegacyTranscriptFile(sessionId),
  )
}

/** Rewrite an unchanged tail's legacy file once its last write is UNCHANGED_TAIL_REWRITE_MS old. */
async function refreshLegacyTranscript(sessionId: string, transcript: SessionTranscript): Promise<void> {
  const file = path.join(SESSION_TRANSCRIPTS_DIR, `${sessionId}.json`)
  const st = await fsp.stat(file).catch(() => null)
  if (st && Date.now() - st.mtimeMs < UNCHANGED_TAIL_REWRITE_MS) return
  await writeJsonFile(file, transcript)
}

/** Envelope gate shared by the cache and legacy projection sources. */
function parseSessionProjection(raw: unknown): SessionProjection | null {
  const parsed = raw as SessionProjection | null
  if (parsed?.version !== 1 || !Array.isArray(parsed.sessions)) return null
  return parsed
}

/**
 * Read the session projection, every server's one seam for it. On the cloud
 * companion holding the Mac's sessions copy (stage 2c), the projection built from
 * that copy (companion-sessions.ts); anywhere else, and before the copy is held,
 * the pushed one (readPushedSessionProjection). Null when there is neither.
 */
export async function readSessionProjection(): Promise<SessionProjection | null> {
  return (await readSessionProjectionWithAsOf()).projection
}

/** readSessionProjection, plus when the copy it came from was the Mac's (null: not from a copy). */
export async function readSessionProjectionWithAsOf(): Promise<{ projection: SessionProjection | null; copyAsOf: number | null }> {
  try {
    const fromCopy = await (await import('./companion-sessions.js')).companionSessionList()
    if (fromCopy) return { projection: fromCopy.projection, copyAsOf: fromCopy.asOf }
  } catch (err) {
    log.session.warn('companion: the sessions copy could not be read, serving the pushed projection', { error: err instanceof Error ? err.message : String(err) })
  }
  return { projection: await readPushedSessionProjection(), copyAsOf: null }
}

/**
 * The pushed session projection (both boxes): projection cache vs the legacy
 * git-synced transition fallback, fresher exportedAt wins. Null when
 * absent/corrupt.
 */
export async function readPushedSessionProjection(): Promise<SessionProjection | null> {
  const cached = parseSessionProjection(await readProjectionCache('sessions'))
  let legacy: SessionProjection | null = null
  try {
    legacy = parseSessionProjection(JSON.parse(await fsp.readFile(SESSION_PROJECTION_FILE, 'utf-8')))
  } catch { /* absent/corrupt legacy file */ }
  return pickFresherEnvelope(cached, legacy)
}

let debounceTimer: NodeJS.Timeout | null = null
let exporting = false
let dirtyWhileExporting = false

function scheduleExport(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    if (exporting) { dirtyWhileExporting = true; return }
    exporting = true
    exportSessionProjection()
      .then((count) => log.session.debug('session projection exported', { count }))
      .then(() => exportSessionTranscripts())
      .then((count) => { if (count > 0) log.session.debug('session transcripts exported', { count }) })
      .catch((err) => log.session.warn('session projection export failed', { error: String(err) }))
      .finally(() => {
        exporting = false
        if (dirtyWhileExporting) { dirtyWhileExporting = false; scheduleExport() }
      })
  }, DEBOUNCE_MS)
}

/**
 * Primary-box wiring: export at startup, then re-export (debounced) whenever
 * any session event fires. Returns a stop function for clean shutdown.
 */
export function startSessionProjectionExport(): { stop: () => void } {
  scheduleExport() // initial export shortly after boot (debounce absorbs the startup storm)
  bus.subscribe('session-projection', () => scheduleExport(), {
    global: true,
    // Lifecycle + status only — NOT the high-frequency stream deltas
    // (text-delta/thinking-delta fire per token and would thrash the timer).
    interest: ['session:started', 'session:ended', 'session:status-changed', 'session:result', 'session:error'],
  })
  return {
    stop: () => {
      bus.unsubscribe('session-projection')
      if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
      if (owedTranscriptSweep) { clearTimeout(owedTranscriptSweep); owedTranscriptSweep = null }
    },
  }
}

/** A user row's `sentBy`, and for a `person` row that also carries envelopes, the typed words alone. */
function sentByOf(row: { role: string; text: string; injected?: boolean; agentOrigin?: boolean; hints?: ReadonlyArray<{ kind: string; arg?: string }> }): { sentBy: TranscriptSentBy; personText?: string; sentFrom?: SentFrom; taskReport?: true } {
  const sentBy = transcriptSentBy(row)
  const personText = sentBy === 'person' ? personTextOf(row.text) : undefined
  // Which app his words came from, as the hint they carried says (core/sessions/sent-from.ts).
  const sentFrom = sentBy === 'person' ? sentFromOfHints(row.hints) : undefined
  return { sentBy, ...(personText !== undefined ? { personText } : {}), ...(sentFrom ? { sentFrom } : {}), ...(sentBy !== 'person' && isTaskReport(row.text) ? { taskReport: true as const } : {}) }
}

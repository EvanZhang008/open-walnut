/**
 * Automatic import of sessions started OUTSIDE Walnut.
 *
 * Why: a session opened by hand (`claude` in a terminal, Claude Desktop, the
 * codex TUI) is invisible to Walnut — no history view, no task link, no way to
 * resume it from the UI. This importer closes that gap without the human having
 * to notice and run `session_import` per session.
 *
 * Shape:
 *   1. Ask each connected daemon (local + every remote host) to scan ITS OWN
 *      transcript dirs. The walk + parse stay host-local by design — a host has
 *      thousands of transcript files and only a small descriptor list crosses
 *      the tunnel (see external-session-scan-core.ts).
 *   2. Drop anything Walnut already tracks (ids are sent to the daemon so it
 *      never even parses those files).
 *   3. Per host, ONE PROJECT ("Imported from <host>"), and inside it ONE TASK
 *      PER SESSION, titled with the session's own auto-generated name. This is
 *      the normal task↔session shape (1 session per task, session in the slot),
 *      so imported sessions behave exactly like native ones — status circle,
 *      click-through, resume. The run that makes a host's project puts it under
 *      the VP of the other import projects (import-project-vp.ts).
 *   4. Import each candidate as a `stopped` session record with its real title,
 *      its task filed as started (IMPORTED_PHASE): its session already ran, and
 *      Not started means no session ever did.
 *   5. Record the run's folders in frequent-dirs (one write), so a user whose
 *      history lives in their own Claude Code install finds those folders as
 *      quick paths in the folder picker.
 *
 * Lifecycle of an imported task (all of it runs inside the SAME 10-minute tick;
 * there is no second timer and no model call anywhere in this file):
 *   - Type: every minted task carries EXTERNAL_SESSION_IMPORT_TAG. The web shows
 *     it as an "Imported" pill; the tag is what the rules below key on. A run a
 *     plugin claimed for its program (sessionImports.include) carries
 *     PROGRAM_RUN_TAG too and is filed read: it waits on that program, and no VP
 *     or Main hears it (stampProgramRuns gives older ones the tag).
 *   - Folder: inside "Imported from <host>" the task sits in a sub-folder per
 *     working directory (label = the cwd's last two segments). Identity is the
 *     members' cwd, never the label. Old imports without a folder are backfilled
 *     a bounded number per tick, so an existing install converges on its own.
 *   - Title: a task whose title is a compaction summary or the minted fallback
 *     ("<Engine> session <id>") stays OUT of knownSessionIds, so the daemon keeps
 *     re-offering the session and the first tick that yields a real title
 *     renames the task in place (identity, notes, pins, phase all preserved).
 *   - Idle sweep: an imported task whose session has been idle for
 *     `auto_complete_after_days` (default 7) is auto-completed. Rolling: a task
 *     imported today is completed the tick it crosses the line, not before. It
 *     covers the per-host projects, and any project a plugin that files imports
 *     elsewhere extended it to (extendImportLifecycle). A program's run a plugin's
 *     job runs in Walnut (PLUGIN_RUN_TAG, an imported run its program took over
 *     included) is swept the same way once it is finished: phase NEED_ACTION, its
 *     stored status the program-run wait (user-status.ts isProgramRunWait), and
 *     nothing holding it open (sessions/program-run-holds.ts) (2026-12-17: 20
 *     finished ticket runs sat open for weeks). The sweep writes the row only.
 *   - Adoption: a person's message to the session, or any message into a person's
 *     own import, removes the tag (adoptImportedTask, from phase.ts adoptOnInput).
 *     The task keeps its project and folder but leaves the imported type: no pill,
 *     never swept. Any other message into an imported program run takes it over
 *     and keeps it the program's run (PLUGIN_RUN_TAG).
 *
 * v1 grouped everything under one bucket task per host; that fought the 1-slot
 * model (sessions had to hide in session_ids history) and read as one opaque
 * row. cleanupLegacyBuckets() below removes those v1 buckets and lets the
 * normal scan re-import their sessions in this shape — one code path, no
 * bespoke migration of titles/timestamps.
 */

import { importNoteFor } from './imported-mode.js';
import os from 'node:os';
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import { isExcludedExternalCwd, isSyntheticUserText, titleFromSource, type ExternalSessionCandidate } from '../../providers/external-session-scan-core.js';
import { CREDENTIAL_MASK } from '../credential-text.js';
import { ENGINE_REGISTRY, engineCaps, normalizeEngine } from '../agents/engine-registry.js';
import { EXTERNAL_SESSION_IMPORT_TAG, PLUGIN_RUN_TAG, PROGRAM_RUN_MARKERS, PROGRAM_RUN_TAG, isExternalImportTask, isProgramRunTask, withPluginRunMarker, type Task } from '../types.js';
import { phaseDerivedFields, readMarkerForPhase } from '../phase.js';
import type { DirectoryUse } from '../frequent-dirs.js';
import { placeNewImportProject, projectRegistered } from './import-project-vp.js';
import { needCapability } from '../../providers/daemon-capability-need.js';
import { folderRecord } from './folder-record.js';

/** Daemon capability gating the scan RPC. */
const SCAN_CAPABILITY = 'external-scan-v1';
/** Daemon capability for re-reading specific transcripts by id (retitle of
 *  placeholder-titled imports whose files aged out of the scan window). */
const DESCRIBE_CAPABILITY = 'external-describe-v1';
/** Daemon capability: its scanner imports only sessions a person started, and
 *  describe says 'programmatic' for a program's run. */
const HUMAN_ONLY_CAPABILITY = 'external-human-v1';
/** Placeholder-titled sessions re-read per host per run. */
const RETITLE_LIMIT_PER_RUN = 100;
/** The scan walks directories on the host; give it room but never hang a tick. */
const SCAN_RPC_TIMEOUT_MS = 60_000;
/** Default lookback. Older transcripts are archaeology, not "sessions I'm using". */
export const DEFAULT_EXTERNAL_SCAN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Per-host cap on candidates returned by one scan. */
const PER_HOST_CANDIDATE_LIMIT = 200;
/** Per-run cap on actual imports, so one huge backlog can't hog a tick. */
const PER_RUN_IMPORT_LIMIT = 100;
/** Per-run cap on idle auto-completions. Bounded so the first tick on an
 *  install with thousands of old imports drains them over a few ticks instead
 *  of one write storm; the web refreshes once per tick either way. */
const SWEEP_LIMIT_PER_RUN = 300;
/** Per-run cap on folder backfills for imports that predate cwd folders. */
const FOLDER_BACKFILL_LIMIT_PER_RUN = 300;
/** Older Not started imports filed as started per run (fileOlderImportsAsStarted). */
const STARTED_BACKFILL_LIMIT_PER_RUN = 100;
/** Per-run cap on imports re-read to check they really were outside sessions. */
const AUDIT_LIMIT_PER_RUN = 100;
/** Claimed sessions looked up per host per run (sessionImports.include). */
const CLAIM_DESCRIBE_LIMIT = 100;
/** Claimed runs already on the board stamped with PROGRAM_RUN_TAG per run (stampProgramRuns). */
const PROGRAM_RUN_STAMP_LIMIT_PER_RUN = 100;
/** Most session ids one claimant may claim on one host. */
const CLAIM_MAX_IDS = 50_000;
/** Idle window before an imported task is auto-completed (config override:
 *  external_session_import.auto_complete_after_days). */
export const DEFAULT_AUTO_COMPLETE_AFTER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Marker tag on every imported task, so imports are identifiable and the v1
 *  bucket cleanup can find its targets. */
const HOLDER_TAG = EXTERNAL_SESSION_IMPORT_TAG;
// The CLI's title can arrive late: only a placeholder title is ever replaced,
// and the task is renamed in place, never rebuilt.
const FALLBACK_TITLE_RE = new RegExp(
  `^(${[...ENGINE_REGISTRY.values()]
    // Same source as the minted title below (engineCaps().displayName), escaped
    // because a display name may carry regex metacharacters ("Custom (ACP)").
    .map((caps) => caps.displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')}) session [0-9a-f]{8}$`,
);
/** v1-only per-host tag — its presence is what identifies a legacy bucket. */
const LEGACY_HOST_TAG_PREFIX = 'walnut:host:';
/** v1 project the buckets were filed under; removed once its buckets are gone. */
const LEGACY_PROJECT = 'Imported Sessions';
/** The source of the ONE coarse task:updated that ends a run which changed the board
 *  (plugins hear it through sessionImports.onRun). */
export const EXTERNAL_IMPORT_EVENT_SOURCE = 'external-session-import';

/**
 * Per-host project the imported tasks live in — the host IS the grouping
 * ("where did these come from"), so it's the project name. Auto-created on
 * first import (an unknown name mints a `source:'local'` registry row), so a
 * sync provider can never claim it.
 */
export function externalImportProject(host: string): string {
  return host === '__local__' ? 'Imported from this Mac' : `Imported from ${host}`;
}

/**
 * A title this importer may still replace: the minted fallback ("Claude session
 * 1a2b3c4d") or text the scanner now knows is never a title (a compaction
 * summary, an injected preamble, a Walnut warm-up turn) that an older scanner
 * took for the first prompt. Anything else is treated as real and kept.
 */
export function isStaleImportTitle(title: string): boolean {
  return FALLBACK_TITLE_RE.test(title) || isSyntheticUserText(title);
}

/** Common home roots (macOS, Linux, and a "/local/home" layout) — collapsed to
 *  "~" so a remote cwd reads the way the user types it. */
const HOME_ROOT_RE = /^\/(?:Users|home|local\/home)\/[^/]+(?=\/|$)/;

/**
 * Folder label for a working directory: the last two path segments of the
 * home-collapsed path ("myCode/walnut", "src/server", "~/.claude").
 * Two segments keep sibling dirs with the same basename tellable apart; the
 * folder's identity is its members' full cwd, so a label collision never merges
 * two directories. `homeDir` is the scanning host's home when known (local).
 */
export function importFolderLabel(cwd: string, homeDir?: string): string {
  let collapsed = cwd.replace(/\/+$/, '') || '/';
  if (homeDir) {
    const home = homeDir.replace(/\/+$/, '');
    if (home && (collapsed === home || collapsed.startsWith(home + '/'))) {
      collapsed = '~' + collapsed.slice(home.length);
    }
  }
  if (!collapsed.startsWith('~')) collapsed = collapsed.replace(HOME_ROOT_RE, '~');
  const parts = collapsed.split('/').filter(Boolean);
  if (parts.length === 0) return '/';
  return parts.slice(-2).join('/');
}

export interface ExternalImportResult {
  /** Sessions newly imported into Walnut (each as its own task). */
  imported: number;
  /** Placeholder-titled tasks renamed in place this run. */
  retitled: number;
  /** Imported tasks auto-completed this run (idle past the window). */
  completed: number;
  /** Imports that predate cwd folders and were filed into one this run. */
  foldered: number;
  /** Imports removed because they were never outside sessions (Walnut's own
   *  forks, reply-less probes). */
  removed: number;
  /** Candidates found but skipped (already tracked, or bad data). */
  skipped: number;
  /** Hosts actually scanned. */
  hostsScanned: string[];
  /** Hosts not scanned: no connected daemon advertised the capability, or the row is a
   *  machine found in ~/.ssh/config that joined since (its joined row is scanned). */
  hostsSkipped: string[];
  /** True when a per-host or per-run cap clipped the work — logged, never silent. */
  truncated: boolean;
  /** Project name per host that received imports this run. */
  projectByHost: Record<string, string>;
  /** v1 bucket tasks removed this run (their sessions re-import per-task). */
  cleanedLegacyBuckets: number;
  /** Older imports still filed as Not started, moved to IMPORTED_PHASE this run. */
  started: number;
  /** Claimed runs already on the board that gained PROGRAM_RUN_TAG this run (stampProgramRuns). */
  programRuns: number;
}

/**
 * The phase an imported session's task is filed in. Its session already ran (it
 * may still run in a terminal, which the importer cannot see), so it is never
 * TODO: Not started means no session (2026-11-16, the user: "not starrted means
 * no sesisonc reate"). Its last turn ended outside Walnut, so what it left is
 * there to read, as for a turn Walnut ran; the idle sweep closes it later.
 */
export const IMPORTED_PHASE = 'NEED_ACTION' as const;

/**
 * File one imported task as started: TODO to IMPORTED_PHASE, only while it is
 * still the TODO the importer minted (no phase move since, which a person's
 * reopen or a turn would be). Raw write, like the sweep's. A program's run
 * (PROGRAM_RUN_TAG) is filed read: nobody asked for what it left.
 */
async function fileAsStarted(taskId: string, emitEvent: boolean): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const res = await updateTaskRaw(taskId, (current) => ({
    phase: IMPORTED_PHASE,
    ...readMarkerForPhase(IMPORTED_PHASE, current),
  }), {
    // shouldUpdate writes only over the minted TODO, never a WAITING task: leaveHeld changes nothing here.
    emitEvent, push: false, source: EXTERNAL_IMPORT_EVENT_SOURCE, leaveHeld: true,
    shouldUpdate: (current) => current.phase === 'TODO' && !current.phase_changed_at && !!current.session_id,
  });
  return res.changed;
}

/**
 * The one-time move of imports minted before IMPORTED_PHASE (they sat under Not
 * started with a finished session, 2026-11-16): every held import still in the
 * TODO it was minted in, with its session in the slot. Bounded per run like the
 * folder backfill; runs every tick and finds nothing once an install has converged.
 */
async function fileOlderImportsAsStarted(imports: Task[], limit: number): Promise<number> {
  let moved = 0;
  for (const task of imports) {
    if (moved >= limit) break;
    if (task.phase !== 'TODO' || task.phase_changed_at || !task.session_id || isLegacyBucket(task)) continue;
    try {
      if (await fileAsStarted(task.id, false)) moved++;
    } catch (err) {
      log.session.warn('external import could not file an older import as started', {
        taskId: task.id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return moved;
}

/**
 * Hosts worth scanning: the local machine plus every host with a live pooled
 * daemon connection. Deliberately NEVER dials — an import tick must not pay SSH
 * connect costs, so a host that isn't warm is simply picked up on a later tick.
 * One machine is scanned once: an ~/.ssh/config row that joinedTwins() names as
 * a joined machine's is left out (hosts/joined-twins.ts).
 */
async function scanTargets(excludedCwds: Record<string, string[]>): Promise<{ scannable: string[]; skipped: string[] }> {
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  const { getConfig } = await import('../config-manager.js');
  const hosts = new Set<string>(['__local__']);
  const scannable: string[] = [];
  const skipped: string[] = [];
  try {
    const config = await getConfig();
    const { joinedTwins } = await import('../hosts/joined-twins.js');
    const twins = new Set(joinedTwins(config.hosts ?? {}, config.net).map((t) => t.alias));
    const { withoutOwnRows } = await import('../hosts/this-machine-row.js');
    // Not the leading machine's own row: it is this machine, scanned as `__local__` above.
    for (const [name, entry] of withoutOwnRows(config, Object.entries(config.hosts ?? {}))) {
      // A disabled host is hidden from the UI; don't scan it either.
      if (entry && entry.enabled === false) continue;
      // A machine found in ~/.ssh/config that joined since is one machine: only its
      // joined row is scanned, so its sessions never land under two projects.
      if (twins.has(name)) { skipped.push(name); continue; }
      hosts.add(name);
    }
  } catch { /* config unavailable — local-only is still useful */ }

  for (const host of hosts) {
    const conn = getConnectedDaemonConnection(host);
    if (!conn || !conn.hasCapability(SCAN_CAPABILITY)) {
      skipped.push(host);
    } else if (excludedCwds[host]?.length && !conn.hasCapability('external-scan-filter-v1')) {
      skipped.push(host);
      log.session.info('external session scan requires daemon filter capability', { host });
    } else {
      scannable.push(host);
    }
  }
  return { scannable, skipped };
}

/** One host's scan. Returns [] on any failure — a bad host never fails the run. */
async function scanHost(
  host: string,
  knownSessionIds: string[],
  windowMs: number,
  excludedCwds: string[],
): Promise<{ candidates: ExternalSessionCandidate[]; truncated: boolean }> {
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  const conn = getConnectedDaemonConnection(host);
  if (!conn || !conn.hasCapability(SCAN_CAPABILITY)) return { candidates: [], truncated: false };
  try {
    const res = await conn.send('sessions.discoverExternal', {
      sinceMs: windowMs,
      knownSessionIds,
      excludedCwds,
      limit: PER_HOST_CANDIDATE_LIMIT,
    }, SCAN_RPC_TIMEOUT_MS);
    if (!res.ok || !Array.isArray(res.candidates)) return { candidates: [], truncated: false };
    const candidates = (res.candidates as ExternalSessionCandidate[])
      .filter((c) => c && typeof c.sessionId === 'string' && c.sessionId.length > 0);
    return { candidates, truncated: res.truncated === true };
  } catch (err) {
    log.session.warn('external session scan failed for host', {
      host, error: err instanceof Error ? err.message : String(err),
    });
    return { candidates: [], truncated: false };
  }
}

/**
 * Remove v1 holder-bucket tasks ("Sessions opened outside Walnut (<host>)") and
 * their session records, so the normal scan re-imports every one of those
 * sessions in the current one-task-per-session shape. Reuses the import path
 * instead of migrating in place — one code path, and titles/timestamps come
 * back from the transcripts (source of truth), not from the v1 rows.
 *
 * Identified by the v1-only per-host tag, NOT by title, so a task a user
 * created themselves can never be swept up. Runs on every tick; no-op once the
 * buckets are gone.
 */
async function cleanupLegacyBuckets(excludedCwds: Record<string, string[]>): Promise<number> {
  const { queryTasks, deleteTask, deleteProject } = await import('../task-manager.js');
  const { getSessionsForTask, deleteSessionRecords } = await import('../session-tracker.js');
  const buckets = (await queryTasks({ tagsAll: [HOLDER_TAG] }))
    .filter((t) => (t.tags ?? []).some((tag) => tag.startsWith(LEGACY_HOST_TAG_PREFIX)));
  if (buckets.length === 0) return 0;

  let cleaned = 0;
  for (const bucket of buckets) {
    const hosts = (bucket.tags ?? []).filter(tag => tag.startsWith(LEGACY_HOST_TAG_PREFIX))
      .map(tag => tag.slice(LEGACY_HOST_TAG_PREFIX.length));
    // An exclusion could block the re-import, so keep the bucket and its history.
    if (hosts.some(host => excludedCwds[host]?.length)) {
      log.session.info('legacy session bucket retained while host exclusions are configured', { taskId: bucket.id, hosts });
      continue;
    }
    try {
      // Drop the session rows FIRST: their ids must vanish from the tracker so
      // the next scan's knownSessionIds doesn't hide them from re-import.
      const sessions = await getSessionsForTask(bucket.id);
      // The one-session-per-task split detached all but one of a bucket's rows
      // and listed them on it: they are the bucket's too.
      await deleteSessionRecords(
        new Set([...sessions.map((s) => s.claudeSessionId), ...(bucket.legacy_session_ids ?? [])]),
        'external-import v1 bucket migration (re-imported as one task per session)',
        // They come back under the same ids: their saved messages (Save for later) wait for them.
        { keepSaved: true },
      );
      await deleteTask(bucket.id);
      cleaned++;
      log.session.info('removed v1 external-session bucket (sessions re-import per-task)', {
        taskId: bucket.id, title: bucket.title, sessions: sessions.length,
      });
    } catch (err) {
      log.session.warn('v1 bucket cleanup failed; will retry next tick', {
        taskId: bucket.id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  // Retire the v1 project once it's empty. Non-empty means the user filed their
  // own tasks there — leave it alone.
  try {
    const remaining = await queryTasks({ projects: [LEGACY_PROJECT] });
    if (remaining.length === 0) await deleteProject(LEGACY_PROJECT);
  } catch { /* project may not exist (fresh install) — fine */ }
  return cleaned;
}

/** Does this session own the (stale) title on its task? A minted fallback names
 *  its session by id prefix; a synthetic-text title names none, so every
 *  session filed under the task qualifies (in practice exactly one). */
function sessionMayRetitle(title: string, sessionId: string): boolean {
  if (!isStaleImportTitle(title)) return false;
  if (FALLBACK_TITLE_RE.test(title)) return title.endsWith(` session ${sessionId.slice(0, 8)}`);
  return true;
}

// Completing a task clears its session slot, so the stale-title lookup goes
// through the session association (session.task_id), not the slot. Keyed by
// session id → host key ('__local__' for a record with no host).
async function retitleableSessions(): Promise<Map<string, string>> {
  const { queryTasks } = await import('../task-manager.js');
  const { getSessionsForTask } = await import('../session-tracker.js');
  const stuck = (await queryTasks({ tagsAll: [HOLDER_TAG] }))
    .filter((t) => isStaleImportTitle(t.title));
  const byId = new Map<string, string>();
  for (const task of stuck) {
    for (const session of await getSessionsForTask(task.id)) {
      if (sessionMayRetitle(task.title, session.claudeSessionId)) byId.set(session.claudeSessionId, session.host || '__local__');
    }
  }
  return byId;
}

/**
 * Ask one host about specific transcripts by id (no mtime window): full
 * descriptors for a retitle, or with activityOnly just each file's mtime.
 * Returns null when there is no answer (no connected daemon, no capability, a
 * failed call) so callers can tell "the file is gone" from "no evidence".
 */
async function describeHost(
  host: string,
  sessionIds: string[],
  activityOnly: boolean,
): Promise<{ candidates: ExternalSessionCandidate[]; activity: Map<string, number> } | null> {
  if (sessionIds.length === 0) return { candidates: [], activity: new Map() };
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  const conn = getConnectedDaemonConnection(host);
  if (!conn || !conn.hasCapability(DESCRIBE_CAPABILITY)) return null;
  try {
    const res = await conn.send('sessions.describeExternal', { sessionIds, activityOnly }, SCAN_RPC_TIMEOUT_MS);
    if (!res.ok) return null;
    const candidates = (Array.isArray(res.candidates) ? res.candidates as ExternalSessionCandidate[] : [])
      .filter((c) => c && typeof c.sessionId === 'string' && c.sessionId.length > 0);
    const activity = new Map<string, number>();
    for (const a of Array.isArray(res.activity) ? res.activity as Array<{ sessionId?: unknown; lastActiveAt?: unknown }> : []) {
      const at = typeof a?.lastActiveAt === 'string' ? Date.parse(a.lastActiveAt) : NaN;
      if (typeof a?.sessionId === 'string' && Number.isFinite(at)) activity.set(a.sessionId, at);
    }
    return { candidates, activity };
  } catch (err) {
    log.session.warn('external session describe failed for host', {
      host, error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** When each placeholder-titled session was last re-read, so a run always asks
 *  for the least recently asked ones first and a transcript that can never
 *  yield a title does not starve the rest. Process memory is enough: a restart
 *  just starts the rotation over. */
const lastRetitleAsk = new Map<string, number>();

function pickRetitleBatch(ids: string[], limit: number, now: number): string[] {
  const batch = [...ids]
    .sort((a, b) => (lastRetitleAsk.get(a) ?? 0) - (lastRetitleAsk.get(b) ?? 0))
    .slice(0, limit);
  for (const id of batch) lastRetitleAsk.set(id, now);
  return batch;
}

// ── cwd folders ───────────────────────────────────────────────────────────

/** Per-run memo: project → (cwd → folder id). Filled lazily from EVERY task in
 *  the project with a cwd and a folder (adopted ones included: adoption keeps
 *  the filing), so identity is "the folder other sessions from this cwd are in"
 *  and a label collision can never merge two directories. */
type FolderIndex = Map<string, Map<string, string>>;

async function importFolderFor(
  index: FolderIndex,
  project: string,
  cwd: string,
  homeDir?: string,
): Promise<{ groupId: string; created: boolean }> {
  const { queryTasks, createFolder, listGroups } = await import('../task-manager.js');
  let byCwd = index.get(project);
  if (!byCwd) {
    byCwd = new Map();
    for (const t of await queryTasks({ projects: [project] })) {
      if (t.cwd && t.group_id && !byCwd.has(t.cwd)) byCwd.set(t.cwd, t.group_id);
    }
    index.set(project, byCwd);
  }
  const hit = byCwd.get(cwd);
  if (hit) return { groupId: hit, created: false };
  // A folder of this cwd whose members all left (deleted, moved) is still the
  // folder for it: reuse a same-label folder that holds nothing from any OTHER
  // directory rather than minting a twin.
  const label = importFolderLabel(cwd, homeDir);
  const { getTask } = await import('../task-manager.js');
  for (const g of await listGroups()) {
    if ((g.project ?? '').toLowerCase() !== project.toLowerCase() || g.label !== label || g.parent_id) continue;
    const members = await Promise.all(g.member_ids.map((id) => getTask(id).catch(() => null)));
    if (members.every((m) => !m || !m.cwd || m.cwd === cwd)) {
      byCwd.set(cwd, g.group_id);
      return { groupId: g.group_id, created: false };
    }
  }
  const created = await createFolder(label, project);
  byCwd.set(cwd, created.group_id);
  bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: created.group_id, label: created.label }, ['web-ui'], { source: 'external-session-import' });
  return { groupId: created.group_id, created: true };
}

/** File imports that predate cwd folders (or lost theirs) into the folder for
 *  their cwd. Only inside the per-host import projects: a task the user moved to
 *  a project of their own is filed the way they filed it. Bounded per run; a
 *  task with no recorded cwd stays at the project root (nothing to group by). */
async function backfillImportFolders(index: FolderIndex, imports: Task[], limit: number): Promise<number> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const importProjects = await importProjectNames();
  const loose = imports.filter((t) => t.cwd && !t.group_id && !isLegacyBucket(t)
    && importProjects.has((t.project ?? '').toLowerCase()));
  let moved = 0;
  for (const task of loose.slice(0, limit)) {
    const cwd = task.cwd as string;
    const project = task.project ?? '';
    try {
      // The project name says which host: only the local one has a known home.
      const homeDir = project === externalImportProject('__local__') ? os.homedir() : undefined;
      const { groupId } = await importFolderFor(index, project, cwd, homeDir);
      const res = await updateTaskRaw(task.id, { group_id: groupId }, {
        emitEvent: false, push: false, source: 'external-session-import',
        shouldUpdate: (current) => isExternalImportTask(current) && !current.group_id
          && current.cwd === cwd && (current.project ?? '') === project,
      });
      if (res.changed) moved++;
    } catch (err) {
      log.session.warn('external import folder backfill failed', {
        taskId: task.id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return moved;
}

/** Found ~/.ssh/config rows that are a joined machine's (hosts/joined-twins.ts), each with
 *  the joined row's alias; [] when config is unavailable. */
async function joinedTwinRows(): Promise<Array<{ alias: string; joined: string }>> {
  try {
    const { getConfig } = await import('../config-manager.js');
    const config = await getConfig();
    const { joinedTwins } = await import('../hosts/joined-twins.js');
    return joinedTwins(config.hosts ?? {}, config.net);
  } catch { return []; }
}

/** The folders a user excluded on a found twin hold for the joined row scanned in its
 *  place: one machine, so its excluded folders stay out under the joined project too. */
function withTwinExclusions(
  excluded: Record<string, string[]>,
  twins: ReadonlyArray<{ alias: string; joined: string }>,
): Record<string, string[]> {
  const out = { ...excluded };
  for (const { alias, joined } of twins) {
    const extra = excluded[alias] ?? [];
    if (extra.length) out[joined] = [...new Set([...(out[joined] ?? []), ...extra])];
  }
  return out;
}

/** The per-host import projects this install can have (every configured host
 *  plus the local machine), whether or not a daemon is connected right now. */
async function importProjectNames(): Promise<Set<string>> {
  const names = new Set<string>([externalImportProject('__local__').toLowerCase()]);
  try {
    const { getConfig } = await import('../config-manager.js');
    for (const host of Object.keys((await getConfig()).hosts ?? {})) names.add(externalImportProject(host).toLowerCase());
  } catch { /* config unavailable — local project only */ }
  return names;
}

/** Projects outside the per-host ones whose imported tasks the idle sweep keeps covering
 *  (lower-cased name → holders). A plugin that files imports into a project of its own
 *  (plugin API `sessionImports.extendTo`) would otherwise take them out of the sweep's reach,
 *  and the Imported pill's promise ("completed once idle") would stop being true. */
const extendedSweepProjects = new Map<string, number>();

/** Keep the idle sweep on imported tasks in `project`; the returned function releases it. */
export function extendImportLifecycle(project: string): () => void {
  const key = (project ?? '').trim().toLowerCase();
  if (!key) throw new Error('Project name cannot be empty.');
  extendedSweepProjects.set(key, (extendedSweepProjects.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (extendedSweepProjects.get(key) ?? 1) - 1;
    if (left > 0) extendedSweepProjects.set(key, left);
    else extendedSweepProjects.delete(key);
  };
}

/** Days an imported session may sit idle before the sweep completes its task (0 = never). */
export async function importAutoCompleteAfterDays(): Promise<number> {
  const { getConfig } = await import('../config-manager.js');
  const days = (await getConfig()).external_session_import?.auto_complete_after_days;
  return typeof days === 'number' && Number.isFinite(days) && days >= 0 ? days : DEFAULT_AUTO_COMPLETE_AFTER_DAYS;
}

/** Test seam: forget every extension (module state outlives a test). */
export function _resetImportLifecycleForTesting(): void {
  extendedSweepProjects.clear();
}

function isLegacyBucket(task: Task): boolean {
  return (task.tags ?? []).some((tag) => tag.startsWith(LEGACY_HOST_TAG_PREFIX));
}

// ── idle sweep ────────────────────────────────────────────────────────────

/** The imported session(s) behind a task and the newest recorded activity.
 *  The record's lastActiveAt is the transcript mtime at import time, refreshed
 *  by the sweep below whenever the host reports a newer one. */
async function importActivity(task: Task): Promise<{ sessions: Array<{ id: string; host: string }>; recorded: number }> {
  const { getSessionsForTask } = await import('../session-tracker.js');
  let recorded = 0;
  const sessions: Array<{ id: string; host: string }> = [];
  for (const s of await getSessionsForTask(task.id)) {
    sessions.push({ id: s.claudeSessionId, host: s.host || '__local__' });
    const at = Date.parse(s.lastActiveAt ?? '') || Date.parse(s.startedAt ?? '') || 0;
    if (at > recorded) recorded = at;
  }
  if (!recorded) recorded = Date.parse(task.last_session_update ?? '') || Date.parse(task.updated_at) || 0;
  return { sessions, recorded };
}

/**
 * What the idle sweep may complete, judged on the row as it is: an imported task (any phase but
 * COMPLETE), or a program's run Walnut runs for its program (types.ts PROGRAM_RUN_MARKERS, no import
 * tag: a plugin job's own run, or an imported run its program took over) that looks finished: its
 * stored status is the program-run wait (user-status.ts isProgramRunWait, a turn that ended with
 * nothing really asked) and its phase NEED_ACTION. Not IN_PROGRESS, which a send leaves as it is,
 * so nothing could tell a stale one from a run its program just wrote to. Never a real ask, a WAITING
 * park, or a run someone adopted (its marker is gone). What else holds it open is read from each
 * source before the write (sessions/program-run-holds.ts). Null for anything else.
 */
function sweepKind(task: Readonly<Task>, programRunWait: (status: Task['user_status']) => boolean): 'import' | 'program-run' | null {
  if (task.phase === 'COMPLETE' || isLegacyBucket(task)) return null;
  if (isExternalImportTask(task)) return 'import';
  if (!isProgramRunTask(task) || task.phase !== 'NEED_ACTION') return null;
  return programRunWait(task.user_status) ? 'program-run' : null;
}

/** The row's own clocks: a phase move (phase_changed_at), a session's send or start into it
 *  (last_session_update) and any updateTask write (updated_at). Equal clocks: nobody touched it. */
function rowClocks(task: Readonly<Task>): string {
  return `${task.phase_changed_at ?? ''}|${task.last_session_update ?? ''}|${task.updated_at ?? ''}`;
}

/** Every program run not in `imports` that may be due (types.ts PROGRAM_RUN_MARKERS; the query keeps
 *  NEED_ACTION, and sweepKind judges each row): a plugin job's own runs carry no import tag. */
async function programRunsBeside(imports: readonly Task[]): Promise<Task[]> {
  const { queryTasks } = await import('../task-manager.js');
  const seen = new Set(imports.map((t) => t.id));
  const runs: Task[] = [];
  for (const marker of PROGRAM_RUN_MARKERS) {
    for (const task of await queryTasks({ tagsAll: [...marker], phases: ['NEED_ACTION'] })) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      runs.push(task);
    }
  }
  return runs;
}

/**
 * Ids asked per describe call: the host's describe answers at most this many and drops the rest
 * without a word (external-session-scan-core.ts DESCRIBE_LIMIT, which is in the host server's version
 * hash, so it is not imported here; tests/core/program-run-sweep.test.ts holds the two equal). Also
 * the most ids an import by id may name.
 */
export const DESCRIBE_IDS_PER_CALL = 300;

/** Each id's transcript time on `host`, asked in calls of at most `perCall` ids. `asked` holds only the
 *  ids of calls that answered: an id outside it has no evidence, never a transcript that is gone. */
async function describeActivity(host: string, ids: readonly string[], perCall: number): Promise<{ asked: Set<string>; activity: Map<string, number> }> {
  const asked = new Set<string>();
  const activity = new Map<string, number>();
  for (let i = 0; i < ids.length; i += perCall) {
    const chunk = ids.slice(i, i + perCall);
    const answer = await describeHost(host, chunk, true);
    if (!answer) continue;
    for (const id of chunk) asked.add(id);
    for (const [id, at] of answer.activity) activity.set(id, at);
  }
  return { asked, activity };
}

/**
 * Auto-complete imported tasks whose session has been idle past the window, and finished program
 * runs (sweepKind) idle as long that nothing else holds open (sessions/program-run-holds.ts).
 *
 * Idle is judged on the transcript, not on the record: an imported session is
 * in knownSessionIds, so the scan never re-reads it, and a session someone keeps
 * using in a terminal would otherwise be "idle" a week after import. Every task
 * that looks due by its record is checked against its host (stat only, one RPC
 * per host and DESCRIBE_IDS_PER_CALL ids); a newer mtime is written back to the
 * session record and the task stays open. No answer from the host (not connected,
 * old daemon, failed call) means no evidence, and nothing is completed for it this
 * run. A transcript the host no longer has is a dead session: the recorded clock stands.
 *
 * Oldest-idle first so a capped run always retires the longest-idle rows; the
 * remainder goes next tick. Raw writes with events off: the run emits ONE coarse
 * task:updated afterwards, which the web answers with a single refetch instead of
 * hundreds of row patches. Adopted tasks (tag gone) are not in `imports`, and a
 * task the user filed into a project of their own is theirs: only tasks still in
 * a per-host import project, or in a project a plugin extended the sweep to, are swept.
 *
 * The write changes the row only, and only a row nobody touched since the sweep read it (rowClocks);
 * a program run's sessions are read again right before it, and one at work or written since keeps the
 * run open. The sweep never signals or stops a session's process: an idle CLI is the idle reaper's.
 * What a person's close (task-manager.ts completeTask) does beside the row write, and what the sweep
 * does of it: the row's derived fields (status, completion times, a Done status, every session slot)
 * are the ones applyPhase derives (phase.ts phaseDerivedFields); a program run's isolated workspace
 * is handed to its cleanup (workspaces/cleanup.ts), which asks each session's host whether its process
 * still runs and keeps the workspace while one may (workspaces/still-working.ts). No sync push and no
 * phase event: nobody hears of it (a program's run reports to no VP or Main anyway, org-follow.ts),
 * and what that event's listeners close (letters, approvals, asks, triggers) is a hold that kept the
 * run open, so it is not there to close.
 */
async function sweepIdleImports(imports: Task[], idleMs: number, now: number, limit: number, describePerCall = DESCRIBE_IDS_PER_CALL): Promise<number> {
  if (!(idleMs > 0)) return 0;
  const { updateTaskRaw } = await import('../task-manager.js');
  const { getSessionsForTask, updateSessionRecordConditionally } = await import('../session-tracker.js');
  const { isProgramRunWait } = await import('../user-status.js');
  const importProjects = new Set([...await importProjectNames(), ...extendedSweepProjects.keys()]);
  type Due = { task: Task; kind: 'import' | 'program-run'; recorded: number; sessions: Array<{ id: string; host: string }> };
  let due: Due[] = [];
  for (const task of imports) {
    const kind = sweepKind(task, isProgramRunWait);
    if (!kind) continue;
    if (!importProjects.has((task.project ?? '').toLowerCase())) continue;
    const { sessions, recorded } = await importActivity(task);
    if (recorded > 0 && now - recorded >= idleMs) due.push({ task, kind, recorded, sessions });
  }
  // Why each due program run was not completed, by reason (the run's one log line below).
  const runsDue = due.filter((d) => d.kind === 'program-run').length;
  const skipped: Record<string, number> = {};
  const skip = (why: string) => { skipped[why] = (skipped[why] ?? 0) + 1; };
  let runsCompleted = 0;
  if (runsDue > 0) {
    const { programRunHolds } = await import('./program-run-holds.js');
    const holds = await programRunHolds(due.filter((d) => d.kind === 'program-run').map((d) => d.task.id));
    due = due.filter((d) => {
      if (d.kind === 'import') return true;
      const held = holds?.get(d.task.id);
      if (!holds) skip('facts-unreadable');
      else if (!held) skip('not-open');
      else for (const why of held) skip(why);
      return !!held && held.length === 0;
    });
  }
  due.sort((a, b) => a.recorded - b.recorded);
  const batch = due.slice(0, limit);
  for (const d of due.slice(limit)) if (d.kind === 'program-run') skip('cap');

  // Stat-only RPCs per host for every session behind the batch, at most describePerCall ids each.
  const idsByHost = new Map<string, string[]>();
  for (const d of batch) for (const s of d.sessions) idsByHost.set(s.host, [...(idsByHost.get(s.host) ?? []), s.id]);
  const liveByHost = new Map<string, { asked: Set<string>; activity: Map<string, number> }>();
  for (const [host, ids] of idsByHost) liveByHost.set(host, await describeActivity(host, ids, describePerCall));

  // The holds again, now that the hosts answered (one describe may take a minute): a letter opened or a
  // trigger armed meanwhile moves none of the row's clocks, so the write's guard would not see it.
  const heldSince = new Map<string, string>();
  const runsInBatch = batch.filter((d) => d.kind === 'program-run').map((d) => d.task.id);
  if (runsInBatch.length > 0) {
    const { programRunHolds } = await import('./program-run-holds.js');
    const again = await programRunHolds(runsInBatch);
    for (const id of runsInBatch) {
      const held = again?.get(id);
      if (!again) heldSince.set(id, 'facts-unreadable');
      else if (!held) heldSince.set(id, 'not-open');
      else if (held.length > 0) heldSince.set(id, held[0]!);
    }
  }

  let completed = 0;
  for (const { task, kind, recorded, sessions } of batch) {
    let latest = recorded;
    let evidence = sessions.length > 0;
    for (const s of sessions) {
      const live = liveByHost.get(s.host);
      if (!live?.asked.has(s.id)) { evidence = false; continue; }
      const at = live.activity.get(s.id);
      if (at === undefined || at <= latest) continue;
      latest = at;
      // Keep the record honest so the next run needs no RPC to know it.
      await updateSessionRecordConditionally(s.id, {}, (current) => current.taskId === task.id,
        { setLastActiveAt: new Date(at).toISOString() }).catch(() => null);
    }
    if (!evidence) { if (kind === 'program-run') skip('no-evidence'); continue; }
    if (now - latest < idleMs) { if (kind === 'program-run') skip('active'); continue; }
    if (kind === 'program-run') {
      const held = heldSince.get(task.id);
      if (held) { skip(held); continue; }
      // Its sessions again, right before the write: a turn in flight, or any activity recorded since
      // the sweep judged it (its program's message resumed it), keeps the run open.
      const records = await getSessionsForTask(task.id);
      if (records.some((r) => r.process_status === 'running')) { skip('running'); continue; }
      if (records.some((r) => (Date.parse(r.lastActiveAt ?? '') || 0) > latest)) { skip('active-since'); continue; }
    }
    const clocks = rowClocks(task);
    try {
      // The fields applyPhase derives for COMPLETE (phase.ts phaseDerivedFields: the read marker, the
      // completion times, a Done status, and every session slot cleared; null is the raw path's clear).
      const res = await updateTaskRaw(task.id, (cur) => {
        const derived = phaseDerivedFields(cur, 'COMPLETE', new Date(now).toISOString());
        const patch: Record<string, unknown> = { phase: 'COMPLETE', ...derived.set };
        for (const f of derived.clear) if (cur[f] !== undefined) patch[f] = null;
        return patch as Partial<Task>;
      }, {
        emitEvent: false, push: false, source: 'external-session-import',
        // Against the row as it is now: the same kind of sweepable task, in the same project, and
        // untouched since the sweep read it.
        shouldUpdate: (current) => sweepKind(current, isProgramRunWait) === kind
          && (current.project ?? '') === (task.project ?? '') && rowClocks(current) === clocks,
      });
      if (!res.changed) { if (kind === 'program-run') skip('moved'); continue; }
      completed++;
      if (kind !== 'program-run') continue;
      runsCompleted++;
      if (res.task?.workspace) {
        void import('../workspaces/cleanup.js').then(({ onTaskCompleted }) => onTaskCompleted(task.id)).catch((err: unknown) => {
          log.session.warn('external import idle sweep: workspace cleanup failed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
        });
      }
    } catch (err) {
      log.session.warn('external import idle sweep failed for task', {
        taskId: task.id, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (runsDue > 0) log.session.info('external import idle sweep: program runs', { due: runsDue, completed: runsCompleted, skipped });
  return completed;
}

// ── claimed sessions ──────────────────────────────────────────────────────

/**
 * A program's runs are left out of the import (only a session a person started
 * is an outside session), but a plugin that owns such a program can put them on
 * the board: it names its runs by id (plugin API `sessionImports.include`) and
 * the importer looks each one up through describe and files it like any other
 * import. The id is the claim, so nothing is guessed from the transcript. Process
 * memory: a plugin claims on every pass, and a claim ends when the plugin stops.
 * claimant → host → ids.
 */
const importClaims = new Map<string, Map<string, Set<string>>>();
/** Claimed ids the host said can never be imported (Walnut's own, a fork), or
 *  that are older than the scan window: never looked up again in this process. */
const settledClaims = new Set<string>();
/** When each claimed id was last looked up, so a capped run asks the least
 *  recently asked first (a run still starting has no reply yet: asked again). */
const lastClaimAsk = new Map<string, number>();

const CLAIM_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function claimHost(host: string): string {
  const h = (host ?? '').trim();
  return h === '' || h === 'local' ? '__local__' : h;
}

/** `claimant`'s runs on `host` are these ids (replacing its earlier list there). */
export function claimSessionImports(claimant: string, host: string, sessionIds: readonly string[]): number {
  if (!Array.isArray(sessionIds)) throw new Error('sessionIds must be an array of session ids.');
  if (sessionIds.length > CLAIM_MAX_IDS) throw new Error(`At most ${CLAIM_MAX_IDS} session ids per host.`);
  const ids = new Set(sessionIds.filter((id) => typeof id === 'string' && CLAIM_ID_RE.test(id)));
  const byHost = importClaims.get(claimant) ?? new Map<string, Set<string>>();
  byHost.set(claimHost(host), ids);
  importClaims.set(claimant, byHost);
  return ids.size;
}

/** Drop every claim `claimant` made (its plugin stopped). */
export function releaseSessionImportClaims(claimant: string): void {
  importClaims.delete(claimant);
}

/** Does any claimant name this session on this host? */
export function isClaimedImport(host: string, sessionId: string): boolean {
  const key = claimHost(host);
  for (const byHost of importClaims.values()) if (byHost.get(key)?.has(sessionId)) return true;
  return false;
}

/** Does any claimant name this session id on any host? (stampProgramRuns' cheap first look.) */
function claimedOnAnyHost(sessionId: string): boolean {
  for (const byHost of importClaims.values()) for (const ids of byHost.values()) if (ids.has(sessionId)) return true;
  return false;
}

/**
 * Claimed runs an older build filed as plain imports (before PROGRAM_RUN_TAG): each gains the
 * tag and loses the read marker, so it reads as its program's work (user-status.ts) and no VP
 * or Main hears it (org-follow.ts). Only an open task the importer still owns (nobody wrote to
 * it) whose own session in the slot is claimed on its host; never a phase move. Bounded per run,
 * and finds nothing once an install has converged. The write announces the row (task:updated),
 * which is what derives its status again (user-status-sync.ts).
 */
async function stampProgramRuns(imports: Task[], limit: number): Promise<number> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const { updateTaskRaw } = await import('../task-manager.js');
  let stamped = 0;
  for (const task of imports) {
    if (stamped >= limit) break;
    const sid = task.session_id;
    if (!sid || task.phase === 'COMPLETE' || isProgramRunTask(task) || isLegacyBucket(task) || !claimedOnAnyHost(sid)) continue;
    try {
      const rec = await getSessionByClaudeId(sid);
      if (!rec || rec.taskId !== task.id || !isClaimedImport(rec.host ?? '', sid)) continue;
      const res = await updateTaskRaw(task.id, (current) => (
        isExternalImportTask(current) && !isProgramRunTask(current) && current.phase !== 'COMPLETE'
          ? { tags: [...(current.tags ?? []), PROGRAM_RUN_TAG], unread: false }
          : null
      ), { emitEvent: true, push: false, source: EXTERNAL_IMPORT_EVENT_SOURCE });
      if (res.changed) stamped++;
    } catch (err) {
      log.session.warn('external import could not mark a claimed run as a program run', {
        taskId: task.id, sessionId: sid, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return stamped;
}

/** Test seam: forget every claim and what was learned about claimed ids. */
export function _resetImportClaimsForTesting(): void {
  importClaims.clear();
  settledClaims.clear();
  lastClaimAsk.clear();
}

/** Reasons a claim cannot overrule: the session is Walnut's own, a copy of
 *  another one, or was driven by a Walnut. 'no-reply' is asked again later. */
const UNCLAIMABLE = new Set(['walnut-spawned', 'fork', 'walnut-driven']);

/** This host's claimed sessions to import now: looked up by id (at most
 *  CLAIM_DESCRIBE_LIMIT per run) and kept when the host calls them a real
 *  session (an older daemon judges none) written within the scan window. */
async function claimedCandidates(
  host: string,
  skip: (sessionId: string) => boolean,
  windowMs: number,
): Promise<ExternalSessionCandidate[]> {
  const wanted = new Set<string>();
  const key = claimHost(host);
  for (const byHost of importClaims.values()) {
    for (const id of byHost.get(key) ?? []) if (!skip(id) && !settledClaims.has(id)) wanted.add(id);
  }
  if (wanted.size === 0) return [];
  const now = Date.now();
  const batch = [...wanted]
    .sort((a, b) => (lastClaimAsk.get(a) ?? 0) - (lastClaimAsk.get(b) ?? 0))
    .slice(0, CLAIM_DESCRIBE_LIMIT);
  for (const id of batch) lastClaimAsk.set(id, now);
  const answer = await describeHost(host, batch, false);
  if (!answer) return [];
  const out: ExternalSessionCandidate[] = [];
  for (const c of answer.candidates) {
    if (c.notExternal && UNCLAIMABLE.has(c.notExternal)) { settledClaims.add(c.sessionId); continue; }
    if (c.notExternal && c.notExternal !== 'programmatic') continue;
    if (!(Date.parse(c.lastActiveAt) >= now - windowMs)) { settledClaims.add(c.sessionId); continue; }
    const { notExternal: _verdict, spawnedBy: _spawn, ...candidate } = c;
    out.push(candidate);
  }
  return out;
}

// ── provenance audit ──────────────────────────────────────────────────────

/** Session ids whose host already answered the audit in this process, and
 *  their tasks (so a settled task costs no session lookup on later ticks), each
 *  with the rule level that answered. A host whose daemon later learns a rule
 *  is asked again about everything an older scanner let through. */
const auditedSessions = new Map<string, number>();
const auditedTasks = new Map<string, { host: string; level: number }>();

/** The audit rules a host's scanner applies: 0 = it cannot be asked, 1 = the
 *  provenance rules, 2 = only sessions a person started (external-human-v1). */
function auditRuleLevel(conn: { hasCapability(cap: string): boolean } | null | undefined): number {
  if (!conn?.hasCapability(DESCRIBE_CAPABILITY)) return 0;
  return conn.hasCapability(HUMAN_ONLY_CAPABILITY) ? 2 : 1;
}

/** Test seam: forget which imports were audited (module state outlives a test). */
export function _resetImportAuditForTesting(): void {
  auditedSessions.clear();
  auditedTasks.clear();
}

/**
 * Remove imports that were never outside sessions. Older scanners imported
 * Walnut's own forks (side threads minted by another Walnut instance on the same
 * host, whose records this server never held), one-shot probes that never
 * got a reply, and every run of a program driving the CLI (a script's
 * `claude -p` fan-out filed hundreds of tasks a day); the scan now skips all of
 * them, and this pass cleans up what they left. A program's run a plugin claims
 * (sessionImports.include), or one tagged as such (PROGRAM_RUN_TAG), stays. Each import is re-read through describe once
 * per process and host rule level (a daemon that learns a rule is asked again),
 * open tasks first (one imported by this process was classified by its host's
 * rules already); a host with no answer is asked again next tick. Only tasks
 * still tagged and still in a per-host import project are touched: an adopted
 * task, or one the user filed elsewhere, is theirs. The session row goes too,
 * so nothing points at the removed task; the scan keeps skipping the
 * transcript by the same rule.
 */
async function auditImports(imports: Task[], limit: number): Promise<number> {
  const { getSessionsForTask, deleteSessionRecords } = await import('../session-tracker.js');
  const { getTask, deleteTasksByIds } = await import('../task-manager.js');
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  const importProjects = await importProjectNames();
  // Only hosts that can answer now take a slot: a disconnected host's backlog
  // would otherwise fill the batch every tick and starve the reachable ones.
  const levels = new Map<string, number>();
  const levelOf = (host: string): number => {
    if (!levels.has(host)) levels.set(host, auditRuleLevel(getConnectedDaemonConnection(host)));
    return levels.get(host) ?? 0;
  };
  const pending: Array<{ task: Task; sessionId: string; host: string; level: number }> = [];
  const ordered = [...imports].sort((a, b) => Number(a.phase === 'COMPLETE') - Number(b.phase === 'COMPLETE'));
  for (const task of ordered) {
    if (pending.length >= limit) break;
    const settled = auditedTasks.get(task.id);
    if (settled && (settled.level === Infinity || settled.level >= levelOf(settled.host))) continue;
    if (isLegacyBucket(task)) continue;
    if (!importProjects.has((task.project ?? '').toLowerCase())) continue;
    const sessions = await getSessionsForTask(task.id);
    // One session per import; anything else was reshaped by hand, leave it.
    if (sessions.length !== 1) {
      auditedTasks.set(task.id, { host: '', level: Infinity });
      continue;
    }
    const sessionId = sessions[0].claudeSessionId;
    const host = sessions[0].host || '__local__';
    const level = levelOf(host);
    if ((auditedSessions.get(sessionId) ?? 0) >= Math.max(level, 1)) {
      auditedTasks.set(task.id, { host, level: auditedSessions.get(sessionId) as number });
      continue;
    }
    if (level > 0) pending.push({ task, sessionId, host, level });
  }

  const idsByHost = new Map<string, string[]>();
  for (const p of pending) idsByHost.set(p.host, [...(idsByHost.get(p.host) ?? []), p.sessionId]);
  const verdicts = new Map<string, { reason: string; spawnedBy?: unknown }>();
  for (const [host, ids] of idsByHost) {
    const answer = await describeHost(host, ids, false);
    if (!answer) continue;
    const byId = new Map(answer.candidates.map((c) => [c.sessionId, c]));
    for (const p of pending) {
      if (p.host !== host) continue;
      const c = byId.get(p.sessionId);
      // No key = a daemon older than the rule: no verdict, ask again after it
      // upgrades. No candidate = no transcript left, nothing to judge.
      if (c && c.notExternal === undefined) continue;
      auditedSessions.set(p.sessionId, p.level);
      auditedTasks.set(p.task.id, { host: p.host, level: p.level });
      // A program's run a plugin put on the board stays: claimed now, or tagged as one (the tag is
      // the fact, so a restart before the plugin claims again, or a run before its first claim,
      // never removes it and imports it again under a new task).
      if (c?.notExternal === 'programmatic' && (isClaimedImport(p.host, p.sessionId) || isProgramRunTask(p.task))) continue;
      if (c?.notExternal) verdicts.set(p.sessionId, { reason: c.notExternal, spawnedBy: c.spawnedBy });
    }
  }

  let removed = 0;
  for (const { task, sessionId } of pending) {
    const verdict = verdicts.get(sessionId);
    if (!verdict) continue;
    const { reason } = verdict;
    try {
      // Re-read: a message sent meanwhile adopted it, and then it stays.
      const current = await getTask(task.id).catch(() => null);
      if (!current || !isExternalImportTask(current) || (current.project ?? '') !== (task.project ?? '')) continue;
      if (reason === 'programmatic' && isProgramRunTask(current)) continue;
      await deleteSessionRecords(new Set([sessionId]), 'external-import: not an outside session (' + reason + ')');
      const res = await deleteTasksByIds([task.id], { force: true });
      if (res.deleted.length) removed++;
      log.session.info('removed an import that was not an outside session', {
        taskId: task.id, sessionId, reason, title: task.title,
        // Which Walnut started it (data dir, task, fork parent), from the host's spawn journal.
        ...(verdict.spawnedBy ? { spawnedBy: verdict.spawnedBy } : {}),
      });
    } catch (err) {
      log.session.warn('external import audit removal failed', {
        taskId: task.id, sessionId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return removed;
}

/**
 * Someone sent the session a message: the task is adopted and leaves the
 * imported type, and a program's run a person wrote to stops being one
 * (PROGRAM_RUN_TAG): from then on it reads and reports like any task. Idempotent; a no-op for anything
 * the importer never owned. Called from one place only, applySessionPhase's
 * session:input (phase.ts), which every path that puts a message into a session
 * passes (ratchet: tests/core/import-adoption-one-place.test.ts).
 *
 * `asProgramRun`: the message into its imported program run is no person's (the program's own,
 * phase.ts PROGRAM_RUN_SEND_SOURCE, another task's, or Walnut's: phase.ts adoptOnInput). The
 * importer's tags still come off (Walnut runs the session now), and the run stays its program's:
 * PLUGIN_RUN_TAG goes on in the same write (types.ts).
 */
export async function adoptImportedTask(taskId: string, via: string, opts: { asProgramRun?: boolean } = {}): Promise<boolean> {
  const { getTask, updateTask, updateTaskRaw } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  if (!task || !isExternalImportTask(task)) return false;
  if (opts.asProgramRun === true && isProgramRunTask(task)) {
    // Inside the write, against the row as it is then: only a run still the importer's program run
    // is taken over, so a person's adoption that landed first is never marked the program's again.
    const res = await updateTaskRaw(taskId, (cur) => isExternalImportTask(cur) && isProgramRunTask(cur)
      ? { tags: withPluginRunMarker((cur.tags ?? []).filter((t) => t !== HOLDER_TAG && t !== PROGRAM_RUN_TAG), true) }
      : null, { emitEvent: true, push: true, source: 'external-session-import', pluginRunMarker: true });
    if (!res.changed) return false;
    log.session.info('imported program run taken over by its program; it stays a program run', { taskId, via });
    return true;
  }
  // remove_tags is applied inside the task write lock against the row as it is
  // then, so a tag someone adds meanwhile survives; updateTask announces the
  // change as task:updated whatever the phase (never a second "completed").
  await updateTask(taskId, { remove_tags: [HOLDER_TAG, PROGRAM_RUN_TAG, PLUGIN_RUN_TAG] }, { source: 'external-session-import', pluginRunMarker: true });
  log.session.info('imported session adopted; task leaves the imported type', { taskId, via });
  return true;
}

/**
 * The title of a candidate as this leader cuts it from the words its host sent (scan core titleSource), or the
 * host's own title: when the host sent none, or when the host's rule masked more than this leader's does (a host
 * on a newer release during an update), its masked title is the one kept.
 */
export function leaderTitle(candidate: Pick<ExternalSessionCandidate, 'title' | 'titleSource'>): string | undefined {
  const cut = titleFromSource(candidate.titleSource);
  if (cut === undefined) return candidate.title;
  const masks = (t: string | undefined): number => (t ?? '').split(CREDENTIAL_MASK).length - 1;
  return masks(cut) < masks(candidate.title) ? candidate.title : cut;
}

async function importCandidate(
  candidate: ExternalSessionCandidate,
  host: string,
  folders: FolderIndex,
  /** Asked for by a person (importSessionsById): theirs from the start, so no
   *  imported type (no pill, no idle sweep, no audit). */
  opts: { onRequest?: boolean } = {},
): Promise<'imported' | 'retitled' | 'skipped'> {
  const { getSessionByClaudeId, importSessionRecord, updateSessionRecordConditionally } =
    await import('../session-tracker.js');
  const { addTask, linkSession, getTask, updateTaskRaw } =
    await import('../task-manager.js');
  // The title is cut here from the words the host sent (scan core titleSource), right before the
  // stores keep it: the rule tells credential-originals.ts each line it masks, so the task's and the
  // session's title keep their original and a better rule redoes them. A title the host masked
  // itself, in its own process, has none. A host that sent no source: its title as it is.
  await import('../credential-originals.js');
  const candidateTitle = leaderTitle(candidate);

  // Re-check under no lock: the scan list was built before any of this ran, and
  // a normal Walnut launch may have claimed the id in between.
  const existing = await getSessionByClaudeId(candidate.sessionId);
  if (existing) {
    if (!existing.taskId) return 'skipped';
    const owner = await getTask(existing.taskId).catch(() => null);
    if (!owner || !isExternalImportTask(owner) || !sessionMayRetitle(owner.title, candidate.sessionId)) return 'skipped';
    // A real title the session record already carries wins (it may have arrived
    // through another path); else the transcript's. Never trade one stale title
    // for another.
    const realTitle = (t: string | undefined): string | undefined =>
      t && t !== owner.title && !isStaleImportTitle(t) ? t : undefined;
    const title = realTitle(existing.title) ?? realTitle(candidateTitle);
    if (!title) return 'skipped';
    const session = await updateSessionRecordConditionally(candidate.sessionId, { title },
      current => current.taskId === owner.id && current.title === existing.title,
      { preserveLastActiveAt: true });
    if (!session) return 'skipped';
    const updated = await updateTaskRaw(owner.id, { title }, {
      push: true,
      source: 'external-session-import',
      shouldUpdate: current => current.title === owner.title && isExternalImportTask(current),
    });
    // Announce as an update by hand: updateTaskRaw's own emit would call a
    // rename of an already-completed task "task:completed".
    if (updated.changed) {
      bus.emit(EventNames.TASK_UPDATED, { task: updated.task }, ['web-ui'], { source: 'external-session-import' });
    }
    return updated.changed ? 'retitled' : 'skipped';
  }

  const title = candidateTitle && !isStaleImportTitle(candidateTitle)
    ? candidateTitle
    : `${engineCaps(candidate.engine).displayName} session ${candidate.sessionId.slice(0, 8)}`;
  const project = externalImportProject(host);
  const importedEngine = normalizeEngine(candidate.engine);
  // One sub-folder per working directory inside the host project; the local
  // host's home is known, so its labels collapse to "~/…".
  const folder = candidate.cwd
    ? await importFolderFor(folders, project, candidate.cwd, host === '__local__' ? os.homedir() : undefined)
    : undefined;
  const groupId = folder?.groupId;

  // Task title = the session's own auto-generated name. Normal 1-session-per-
  // task shape, so the session goes in the task's SLOT (linkSession), exactly
  // like a session Walnut started itself.
  const { task } = await addTask({
    title,
    project,
    source: 'local',
    priority: 'none',
    // A plugin's claimed run is its program's work, not a person's (PROGRAM_RUN_TAG).
    tags: opts.onRequest ? [] : isClaimedImport(host, candidate.sessionId) ? [HOLDER_TAG, PROGRAM_RUN_TAG] : [HOLDER_TAG],
    // The folder on the host the session ran on (Task.cwd_place).
    ...(candidate.cwd ? folderRecord(candidate.cwd, host) : {}),
    ...(groupId ? { group_id: groupId } : {}),
    description: opts.onRequest
      ? `Imported on request — session started outside Walnut (${candidate.origin}).`
      : `Imported automatically — session started outside Walnut (${candidate.origin}).`,
    _skipPluginOps: true,
  });

  try {
    await importSessionRecord({
      claudeSessionId: candidate.sessionId,
      taskId: task.id,
      project,
      ...(candidate.cwd ? { cwd: candidate.cwd } : {}),
      // '__local__' is the in-memory key for "this machine"; session records
      // store local as absent host, so don't persist the sentinel.
      ...(host === '__local__' ? {} : { host }),
      title,
      ...(candidate.startedAt ? { startedAt: candidate.startedAt } : {}),
      lastActiveAt: candidate.lastActiveAt,
      messageCount: candidate.messageCount,
      // Set at CREATE time, never patched after: updateSessionRecord bumps
      // lastActiveAt on every write, which would replace the transcript's real
      // last-activity time with "now" and make every imported session sort as
      // if it had just been active.
      provider: 'cli',
      // engine drives which history reader the UI uses — a codex record read as
      // claude renders an empty transcript.
      ...(importedEngine ? { engine: importedEngine } : {}),
      human_note: importNoteFor(!!opts.onRequest, candidate.origin),
    });
  } catch (err) {
    // importSessionRecord throws on an id that raced in — remove the task we
    // just minted for it so a lost race can't leave an empty orphan behind.
    const { deleteTask, deleteFolder, listGroups } = await import('../task-manager.js');
    try { await deleteTask(task.id); } catch { /* best-effort */ }
    // A folder minted for this very task would be left empty: remove it too.
    if (folder?.created) {
      try {
        const g = (await listGroups()).find((x) => x.group_id === folder.groupId);
        if (g && g.member_ids.length === 0) {
          await deleteFolder(folder.groupId);
          folders.get(project)?.delete(candidate.cwd as string);
        }
      } catch { /* best-effort */ }
    }
    log.session.debug('external session import skipped', {
      sessionId: candidate.sessionId, error: err instanceof Error ? err.message : String(err),
    });
    return 'skipped';
  }

  await linkSession(task.id, candidate.sessionId);
  await fileAsStarted(task.id, true);
  return 'imported';
}

// The REST trigger and the background tick share one queue so two overlapping
// runs can never mint the same task twice.
let importQueue: Promise<unknown> = Promise.resolve();

export interface ImportExternalSessionsOptions {
  windowMs?: number;
  /** Clock for the idle sweep (tests advance it; production leaves it unset). */
  now?: number;
  /** Per-run caps (test seam; production uses the module constants). */
  /** `describe`: ids per describe call of the idle sweep (default DESCRIBE_IDS_PER_CALL, the host's own cap). */
  limits?: { sweep?: number; folderBackfill?: number; retitle?: number; audit?: number; started?: number; programRuns?: number; describe?: number };
  /**
   * Ends the pass at its next row: the server's shutdown aborts it, so a stop never
   * waits on a whole pass (2026-11-12: a deploy's smoke boot bailed waiting on one).
   */
  signal?: AbortSignal;
}

export function importExternalSessions(options: ImportExternalSessionsOptions = {}): Promise<ExternalImportResult> {
  const run = importQueue.then(() => runImport(options));
  importQueue = run.catch(() => {});
  return run;
}

async function runImport(options: ImportExternalSessionsOptions): Promise<ExternalImportResult> {
  const windowMs = options.windowMs ?? DEFAULT_EXTERNAL_SCAN_WINDOW_MS;
  const now = options.now ?? Date.now();
  const result: ExternalImportResult = {
    imported: 0, retitled: 0, completed: 0, foldered: 0, removed: 0, skipped: 0, hostsScanned: [], hostsSkipped: [],
    truncated: false, projectByHost: {}, cleanedLegacyBuckets: 0, started: 0, programRuns: 0,
  };

  const { getConfig } = await import('../config-manager.js');
  const settings = (await getConfig()).external_session_import ?? {};
  const excludedCwds = withTwinExclusions(settings.excluded_cwds ?? {}, await joinedTwinRows());
  const idleMs = (settings.auto_complete_after_days ?? DEFAULT_AUTO_COMPLETE_AFTER_DAYS) * DAY_MS;
  const folders: FolderIndex = new Map();
  const { scannable, skipped } = await scanTargets(excludedCwds);
  result.hostsSkipped = skipped;
  const { signal } = options;
  const stopped = (phase: string): boolean => {
    if (!signal?.aborted) return false;
    log.session.info('external session import stopped before its end', { phase, imported: result.imported });
    return true;
  };

  if (scannable.length > 0 && !stopped('scan')) {
    await scanAndImport(scannable, {
      windowMs, excludedCwds, folders, retitleLimit: options.limits?.retitle ?? RETITLE_LIMIT_PER_RUN, signal,
    }, result);
  }
  if (stopped('audit')) return result;

  // Maintenance of what is already imported needs no daemon, so it runs even
  // when no host is warm: the provenance audit (it asks hosts, and skips any
  // that don't answer), folders for old imports, then the idle sweep.
  const { queryTasks } = await import('../task-manager.js');
  const imports = await queryTasks({ tagsAll: [HOLDER_TAG] });
  result.removed = await auditImports(imports, options.limits?.audit ?? AUDIT_LIMIT_PER_RUN);
  if (stopped('folders')) return result;
  const kept = result.removed > 0 ? await queryTasks({ tagsAll: [HOLDER_TAG] }) : imports;
  result.foldered = await backfillImportFolders(folders, kept, options.limits?.folderBackfill ?? FOLDER_BACKFILL_LIMIT_PER_RUN);
  if (stopped('program-runs')) return result;
  // Before the started backfill, which then files a stamped TODO as read.
  result.programRuns = await stampProgramRuns(kept, options.limits?.programRuns ?? PROGRAM_RUN_STAMP_LIMIT_PER_RUN);
  if (stopped('started')) return result;
  result.started = await fileOlderImportsAsStarted(kept, options.limits?.started ?? STARTED_BACKFILL_LIMIT_PER_RUN);
  if (stopped('sweep')) return result;
  // A program's run a plugin's job runs in Walnut has no import tag: the sweep reads it beside the
  // imports, and only while the sweep is on.
  const swept = idleMs > 0 ? [...kept, ...await programRunsBeside(kept)] : kept;
  result.completed = await sweepIdleImports(swept, idleMs, now, options.limits?.sweep ?? SWEEP_LIMIT_PER_RUN, options.limits?.describe);

  if (result.imported > 0 || result.retitled > 0 || result.completed > 0 || result.foldered > 0 || result.removed > 0 || result.started > 0 || result.programRuns > 0) {
    // One coarse refresh — addTask already emitted per-task events; this nudges
    // list surfaces that coalesce on task:updated (and is the ONLY signal for the
    // sweep/backfill writes, which deliberately emit nothing per row).
    bus.emit(EventNames.TASK_UPDATED, {}, [], { source: EXTERNAL_IMPORT_EVENT_SOURCE });
    log.session.info('imported external sessions', {
      imported: result.imported, retitled: result.retitled, completed: result.completed,
      foldered: result.foldered, removed: result.removed, skipped: result.skipped, started: result.started,
      programRuns: result.programRuns, hosts: result.hostsScanned.join(','),
      projects: Object.values(result.projectByHost).join(','),
    });
  }
  return result;
}

async function scanAndImport(
  scannable: string[],
  ctx: { windowMs: number; excludedCwds: Record<string, string[]>; folders: FolderIndex; retitleLimit: number; signal?: AbortSignal },
  result: ExternalImportResult,
): Promise<void> {
  const { windowMs, excludedCwds, folders, retitleLimit, signal } = ctx;
  // v1 buckets go first: dropping their session rows makes those ids unknown
  // again, so the scans below re-import them in the one-task-per-session shape.
  result.cleanedLegacyBuckets = await cleanupLegacyBuckets(excludedCwds);

  const { listAllSessionIds } = await import('../session-tracker.js');
  // Placeholder-titled imports stay OUT of knownSessionIds: the daemon re-offers
  // them each tick, and importCandidate upgrades one in place as soon as its
  // transcript yields a real title.
  const retitleable = await retitleableSessions();
  const tracked = await listAllSessionIds();
  const knownSessionIds = [...tracked].filter((id) => !retitleable.has(id));
  // Folders of the sessions imported this run, for the picker's quick paths.
  const uses: DirectoryUse[] = [];

  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  for (const host of scannable) {
    if (signal?.aborted) break;
    const hostExclusions = excludedCwds[host] ?? [];
    const hostLevel = auditRuleLevel(getConnectedDaemonConnection(host));
    const scanned = await scanHost(host, knownSessionIds, windowMs, hostExclusions);
    result.hostsScanned.push(host);
    // Placeholder-titled sessions the window no longer reaches: ask for them by
    // id. Whatever the scan already offered is not asked for twice.
    const offered = new Set(scanned.candidates.map((c) => c.sessionId));
    const stale = [...retitleable].filter(([id, h]) => h === host && !offered.has(id)).map(([id]) => id);
    const described = await describeHost(host, pickRetitleBatch(stale, retitleLimit, Date.now()), false);
    // A plugin's claimed runs the scan leaves out (see claimSessionImports).
    const claimed = await claimedCandidates(host, (id) => tracked.has(id) || offered.has(id), windowMs);
    const candidates = [...scanned.candidates, ...(described?.candidates ?? []), ...claimed];
    const truncated = scanned.truncated;
    if (truncated) {
      result.truncated = true;
      log.session.warn('external session scan hit the per-host cap', {
        host, limit: PER_HOST_CANDIDATE_LIMIT,
      });
    }
    if (candidates.length === 0) continue;
    // The run that makes this host's project puts it beside the other import projects.
    const projectIsNew = !(await projectRegistered(externalImportProject(host)).catch(() => true));
    const importedBefore = result.imported;

    for (const candidate of candidates) {
      if (signal?.aborted) break;
      if (result.imported >= PER_RUN_IMPORT_LIMIT) {
        result.truncated = true;
        log.session.warn('external session import hit the per-run cap; remainder waits for the next tick', {
          host, limit: PER_RUN_IMPORT_LIMIT, remaining: candidates.length - result.imported,
        });
        break;
      }
      try {
        const outcome = isExcludedExternalCwd(candidate.cwd, hostExclusions)
          ? 'skipped' : await importCandidate(candidate, host, folders);
        result[outcome]++;
        if (outcome === 'imported') {
          result.projectByHost[host] = externalImportProject(host);
          // Classified by this host's rules just now: nothing for the audit to
          // ask until the host learns a newer one.
          auditedSessions.set(candidate.sessionId, hostLevel);
          if (candidate.cwd) {
            uses.push({
              cwd: candidate.cwd, host: host === '__local__' ? null : host,
              project: externalImportProject(host), usedAt: candidate.lastActiveAt,
            });
          }
        }
      } catch (err) {
        result.skipped++;
        log.session.warn('external session import failed', {
          host, sessionId: candidate.sessionId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (projectIsNew && result.imported > importedBefore) await placeNewImportProject(externalImportProject(host), await importProjectNames());
  }

  // Their folders become the picker's quick paths (a native start records its own
  // at spawn; an import never spawns). One write per run, and a failure here never
  // fails the import.
  if (uses.length > 0) {
    const { recordDirectoryUses } = await import('../frequent-dirs.js');
    await recordDirectoryUses(uses).catch((err) => {
      log.session.warn('external import could not record folders for the picker', {
        count: uses.length, error: err instanceof Error ? err.message : String(err),
      });
    });
  }
}

export interface ImportByIdResult {
  imported: string[];
  /** Why each other id was not imported: already-tracked, not-found (no
   *  transcript on that host), or the host's reason (walnut-spawned, fork,
   *  walnut-driven). */
  skipped: Array<{ sessionId: string; reason: string }>;
}


/**
 * Import these sessions on `host` because a person asked for them by id: the
 * manual path for a session the scan leaves out (a program started it, or it is
 * older than the window). Same task shape and project as an automatic import,
 * but without the imported type: someone asked for it, so it is theirs. Only
 * Walnut's own sessions and copies of them are refused. A found ~/.ssh/config row
 * of a joined machine imports through the joined row, into its project. Serialized
 * with the background runs.
 */
export function importSessionsById(host: string, sessionIds: readonly string[]): Promise<ImportByIdResult> {
  const run = importQueue.then(() => runImportById(claimHost(host), sessionIds));
  importQueue = run.catch(() => {});
  return run;
}

async function runImportById(asked: string, sessionIds: readonly string[]): Promise<ImportByIdResult> {
  const ids = [...new Set(sessionIds.filter((id) => typeof id === 'string' && CLAIM_ID_RE.test(id)))];
  if (ids.length === 0) throw new Error('Name at least one session id.');
  // One describe call answers them all (the host's describe limit).
  if (ids.length > DESCRIBE_IDS_PER_CALL) throw new Error(`At most ${DESCRIBE_IDS_PER_CALL} session ids per request.`);
  // One machine, one project: a found twin of a joined machine imports through the joined
  // row (same machine, same transcripts), as the scan does, never into a project of its own.
  const host = asked === '__local__' ? asked : (await joinedTwinRows()).find((t) => t.alias === asked)?.joined ?? asked;
  if (host !== asked) log.session.info('import by id: a found row of a joined machine imports under the joined row', { asked, host });
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  const described = getConnectedDaemonConnection(host);
  if (!described || !needCapability(described, DESCRIBE_CAPABILITY)) {
    const named = host === asked ? host : `${host} (the same machine as ${asked})`;
    throw new Error(`Host ${named} is not connected, or its Walnut server is too old to look sessions up by id.`);
  }
  const { listAllSessionIds } = await import('../session-tracker.js');
  const tracked = await listAllSessionIds();
  const result: ImportByIdResult = { imported: [], skipped: [] };
  const ask = ids.filter((id) => {
    if (!tracked.has(id)) return true;
    result.skipped.push({ sessionId: id, reason: 'already-tracked' });
    return false;
  });
  const answer = ask.length ? await describeHost(host, ask, false) : { candidates: [] };
  if (!answer) throw new Error(`Host ${host} did not answer.`);
  const byId = new Map(answer.candidates.map((c) => [c.sessionId, c]));
  const folders: FolderIndex = new Map();
  const projectIsNew = !(await projectRegistered(externalImportProject(host)).catch(() => true));
  try {
    for (const id of ask) {
      const c = byId.get(id);
      if (!c) { result.skipped.push({ sessionId: id, reason: 'not-found' }); continue; }
      if (c.notExternal && UNCLAIMABLE.has(c.notExternal)) { result.skipped.push({ sessionId: id, reason: c.notExternal }); continue; }
      const { notExternal: _verdict, spawnedBy: _spawn, ...candidate } = c;
      const outcome = await importCandidate(candidate, host, folders, { onRequest: true });
      if (outcome === 'imported') result.imported.push(id);
      else result.skipped.push({ sessionId: id, reason: 'already-tracked' });
    }
  } finally {
    // A later id that throws must not leave the project this request made without its VP.
    if (projectIsNew && result.imported.length > 0) await placeNewImportProject(externalImportProject(host), await importProjectNames());
  }
  if (result.imported.length > 0) {
    bus.emit(EventNames.TASK_UPDATED, {}, [], { source: EXTERNAL_IMPORT_EVENT_SOURCE });
    log.session.info('imported sessions on request', { host, imported: result.imported.length, skipped: result.skipped.length });
  }
  return result;
}

// ── Periodic runner ───────────────────────────────────────────────────────
// setTimeout self-reschedule (not setInterval): the next tick is armed only
// after the current one finishes, so a slow host scan can never stack
// concurrent runs. First tick is delayed so it doesn't compete with the
// startup burst (health monitor, prewarmer, session recovery) — and so the
// daemon pool has time to warm, since we never dial.
const FIRST_TICK_DELAY_MS = 90_000;
const TICK_INTERVAL_MS = 10 * 60 * 1000;

export interface ExternalSessionImporterHandle {
  stop: () => Promise<void>;
  /** Run one import now (used by the manual REST trigger). */
  runNow: () => Promise<ExternalImportResult>;
}

/**
 * Start the background importer. Disable with WALNUT_EXTERNAL_SESSION_IMPORT=0.
 */
export function startExternalSessionImporter(): ExternalSessionImporterHandle {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let inflight: Promise<ExternalImportResult> | null = null;
  const abort = new AbortController();

  const runOnce = async (): Promise<ExternalImportResult> => {
    // Coalesce: a manual trigger during a tick joins that tick.
    if (inflight) return inflight;
    inflight = importExternalSessions({ signal: abort.signal }).finally(() => { inflight = null; });
    return inflight;
  };

  const scheduleNext = (delayMs: number): void => {
    if (stopped) return;
    timer = setTimeout(() => { void tick(); }, delayMs);
    timer.unref?.();
  };

  const tick = async (): Promise<void> => {
    try {
      await runOnce();
    } catch (err) {
      log.session.warn('external session importer tick failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      scheduleNext(TICK_INTERVAL_MS);
    }
  };

  if (process.env.WALNUT_EXTERNAL_SESSION_IMPORT === '0') {
    log.session.info('external session importer disabled by env');
    return { stop: async () => {}, runNow: runOnce };
  }

  scheduleNext(FIRST_TICK_DELAY_MS);
  log.session.info('external session importer started', { intervalMs: TICK_INTERVAL_MS });

  return {
    stop: async () => {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
      // A pass in flight ends at its next row; only that row's write is waited for.
      abort.abort();
      if (inflight) { try { await inflight; } catch { /* already logged */ } }
    },
    runNow: runOnce,
  };
}

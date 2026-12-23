/**
 * Projection cache — the NON-git home for the "cache trio" (session projection,
 * task projection, transcript tails) plus the Mac→cloud bridge push that keeps
 * the cloud copy warm. Phase 3 of the data-architecture plan: these snapshots
 * used to be git-tracked files whose 3s-debounced rewrites made up ~87% of all
 * data-repo commits — git was acting as a message bus. Now the payloads live
 * under WALNUT_HOME/cache/ (gitignored) on BOTH boxes and travel over the
 * daemon's dialed-out /bridge websocket instead of git-sync.
 *
 * Files (same layout on primary and cloud):
 *   cache/projections/sessions.json   — SessionProjection envelope
 *   cache/projections/tasks.json      — TaskProjection envelope
 *   cache/transcripts/<sid>.json      — SessionTranscript tail per session
 *
 * Writers:
 *   Primary: session-projection.ts / task-projection.ts exporters (debounced),
 *     which also call pushProjectionToCloud() after each write.
 *   Cloud: events-v1.ts handleBridgeMobileEvent routes the pushed
 *     'projection-upsert' / 'transcript-upsert' frames here.
 *
 * Readers: ONLY via the three seam functions (readSessionProjection /
 * readSessionTranscript / readTaskProjection), which try these cache paths
 * first and fall back to the legacy git-synced files during the transition.
 *
 * Modeled on history-disk-cache.ts: local-disk persistence (survives restarts —
 * the pushed data is authoritative on the cloud box), null on missing/corrupt.
 * Writes are atomic via writeJsonFile (which also mkdir -p's the parent).
 *
 * The leader's own exports reach their file at most once every PROJECTION_FILE_GAP_MS
 * (writeProjectionCache `spaced`); its readers get the newest export from memory
 * (readProjectionCache), and the push to the companion is not held back. The sweep's transcript
 * tails go to their files the same way (writeTranscriptCache `spaced`, TRANSCRIPT_FILE_GAP_MS).
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { PROJECTION_CACHE_DIR, TRANSCRIPT_CACHE_DIR, WALNUT_HOME } from '../constants.js';
import { writeJsonFile, writeJsonText } from '../utils/fs.js';
import { createSpacedWrites } from '../utils/spaced-writes.js';
import { log } from '../logging/index.js';
import { registerMemoryHolder } from './observability/memory-ledger.js';
import { isFollower } from './server-role.js';
import { accountDoorsGuarded, onOutwardDoorsOpened, outwardDoorRefusal } from './leader/switch/doors.js';
import * as ingest from './cloud-ingest.js';
import {
  DELIVERY_BOUND_MS, INGEST_LANE, SELF_HEAL_INTERVAL_MS, alreadyHeld, forgetDelivery, noteUnread, preparePush, rememberDelivery, unreadResting,
  _resetProjectionPushStateForTesting,
} from './projection-push-state.js';

export { preparePush } from './projection-push-state.js';

export type ProjectionKind = 'sessions' | 'tasks';

/** Same safe-id alphabet the transcript seam enforces (ids land in filenames). */
const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;

/** Bridge frame budget. The ws maxPayload is 32MB, but one oversized frame
 *  (1009 close) kills every in-flight RPC on the shared bridge socket
 *  (2026-08-09 incident) — cap far below it. Transcripts are pre-clipped
 *  (TRANSCRIPT_TAIL rows × TEXT_MAX chars) so this should never fire.
 *
 *  Exported because a LIST projection can genuinely reach it: a payload past
 *  this cap is skipped outright below, so the cloud replica keeps serving its
 *  previous copy forever (silent staleness, not an error). The session exporter
 *  therefore sizes its own row budget against this number instead of guessing —
 *  see PROJECTION_BYTE_BUDGET in session-projection.ts.
 *
 *  This is the budget for the TRANSCRIPT lane, whose content is user-shaped
 *  (message text) and therefore the thing a tight guard is actually for. */
export const PUSH_MAX_BYTES = 1_048_576; // 1MB

/**
 * Frame budget for the two LIST projections ('projection-upsert'). Deliberately
 * larger than PUSH_MAX_BYTES, because sizing them off the transcript guard was
 * itself a bug: the task projection reached 1,152,724 bytes at 3,079 rows and
 * every export since has been SKIPPED, freezing the cloud replica's task list
 * on its last-pushed copy. Trimming rows to fit 1MB was the wrong trade — the
 * same projection is what GET /api/v1/tasks serves to the LOCAL phone, and that
 * route filters (q/project/tag/status) over these rows with no paging, so a
 * dropped row is a task the phone cannot list OR find.
 *
 * 4MB is sized against the REAL limits on the path, all verified: the cloud's
 * WebSocketServer answers a frame past `maxPayload` with a 1009 close at 32MB
 * (src/web/ws/handler.ts), the daemon's own send queue closes a slow client at
 * 256MB (SEND_QUEUE_MAX_BYTES in daemon-standalone.ts), and daemon-connection
 * keeps the ws default 100MB. So this sits 8x below the nearest kill line while
 * carrying today's payload with 3.5x headroom. The list builders still enforce
 * their own byte budget beneath it (80% of this) so the frame can never be the
 * thing that discovers the ceiling — see PROJECTION_BYTE_BUDGET in
 * task-projection.ts / session-projection.ts.
 */
export const PROJECTION_PUSH_MAX_BYTES = 4 * 1_048_576; // 4MB

export function projectionCachePath(which: ProjectionKind): string {
  return path.join(PROJECTION_CACHE_DIR, `${which}.json`);
}

export function transcriptCachePath(sessionId: string): string {
  return path.join(TRANSCRIPT_CACHE_DIR, `${sessionId}.json`);
}

/**
 * What this process last wrote to each projection file, so an export whose rows did not move
 * leaves the file alone.
 *
 * Why (2026-12-09): the live server wrote 89 GiB to disk in a day. The task list (1.4 MB) was
 * written 53 times in 10 minutes and the session list (0.8 MB) 43 times, most of them the same
 * rows under a fresh `exportedAt` (the push side has skipped those since 2026-09-27,
 * projection-push-state.ts). `hash` is that push's hash of the envelope without its stamp.
 *
 * `fileStamp` is the `exportedAt` the file holds and `latestStamp` the newest envelope's with the
 * same rows: readProjectionCache hands out the newest, so a reader in this process (the phone's
 * "Synced X ago", the sweep's re-push) sees the stamp it would have read from a rewritten file.
 * The file itself is written again once it is PROJECTION_FILE_REFRESH_MS old, so another reader
 * of it never finds a stamp further behind than that.
 */
interface HeldProjectionFile { hash: string; at: number; fileStamp: unknown; latestStamp: unknown }
const heldFiles = new Map<ProjectionKind, HeldProjectionFile>();
/** The last write asked of each kind's file, done or not: the next one runs after it. */
const writeChains = new Map<ProjectionKind, Promise<void>>();

/** The longest a projection file keeps an older `exportedAt` while exports bring the same rows. */
export const PROJECTION_FILE_REFRESH_MS = DELIVERY_BOUND_MS['projection-upsert'];

/**
 * The least time between two writes of a projection file by the exporter of this process
 * (`spaced`). The first export after a quiet stretch is written at once (unless the file is
 * younger than the gap: a restart does not start it anew); the ones after it wait
 * here, the newest replacing the one before, and go to the file when the gap is up or the server
 * stops (flushProjectionFiles).
 *
 * Why (2026-12-10): the leader wrote its task list (1.2 MB) 15 to 29 times in ten minutes and its
 * session list (0.7 MB) 18 times, one whole file for each small change, and nothing but this
 * process reads those files while it runs: every reader goes through readProjectionCache, which
 * hands out the export that waits. What a crash costs: the file is up to this far behind, also
 * across the next start, whose exporters build the rows anew from the stores a few seconds after
 * it and hand them to this process's readers at once: the gap counts from the file's own time, so
 * a file the stop wrote is not written again by the start (utils/spaced-writes.ts `lastWrittenAt`).
 * The receiving side (a pushed frame, events-v1.ts) is never spaced: its import reads the file it
 * was just given.
 */
export const PROJECTION_FILE_GAP_MS = 5 * 60_000;

/** An envelope as its file holds it: its JSON, the hash of its rows (preparePush) and its `exportedAt`. */
interface EnvelopeText { data: string; hash: string; stamp: unknown }
/** The newest export of each kind not yet in its file. */
const waitingFiles = new Map<ProjectionKind, EnvelopeText>();
const fileWrites = createSpacedWrites<ProjectionKind>({
  gapMs: PROJECTION_FILE_GAP_MS,
  write: (which) => writeWaitingProjection(which),
  lastWrittenAt: (which) => fsp.stat(projectionCachePath(which)).then((st) => st.mtimeMs, () => undefined),
  onError: (which, err) => log.session.warn('projection-cache: a projection file was not written; the next export writes it', {
    which, error: err instanceof Error ? err.message : String(err),
  }),
});

/** The export that waits goes to its file, in the kind's order of writes; it stops waiting once the file holds it. */
async function writeWaitingProjection(which: ProjectionKind): Promise<void> {
  const waiting = waitingFiles.get(which);
  if (!waiting) return;
  await inKindOrder(which, () => writeEnvelopeNow(which, waiting, Date.now()));
  if (waitingFiles.get(which) === waiting) waitingFiles.delete(which);
}

/** The server stops: every export and every session's tail that waits is written now. Never throws. */
export async function flushProjectionFiles(): Promise<void> {
  const tails = waitingTails.size > 0;
  await Promise.all([fileWrites.flush(), tailWrites.flush()]);
  // The saves' memo names the files just written, so the next start reads only what moved since.
  if (tails) await import('./transcript-export-memo.js').then((m) => m.saveTranscriptExportMemo()).catch(() => { /* every tail is built once then */ });
}

/** Atomic write of a projection envelope. Throws on I/O failure (callers on
 *  the export path treat a failed cache write as a failed export). An envelope
 *  whose rows are the ones the file holds is not written again: the shared
 *  write helper leaves a file alone when it holds the content this process
 *  last wrote to it (utils/fs.ts lastWritten), named here by the rows' hash,
 *  and moves its mtime as a write would (the companion's import is gated on it).
 *  Compact JSON: every reader parses it, and the indent was a third of the bytes.
 *  `spaced` (the exporters of this process): the envelope is kept for this process's readers at
 *  once and written at most once every PROJECTION_FILE_GAP_MS (above). An export the gap does not
 *  hold back is in the file when the promise resolves; one it holds back resolves at once. A
 *  failed write is logged, not thrown. */
export function writeProjectionCache(which: ProjectionKind, payload: unknown, now = Date.now(), opts: { spaced?: boolean } = {}): Promise<void> {
  // Serialized here, in the caller's turn: the payload is the caller's to change afterwards.
  const prep = preparePush({ which, data: payload });
  const stamp = (payload as { exportedAt?: unknown } | null)?.exportedAt;
  const envelope: EnvelopeText | null = prep && prep.data !== undefined ? { data: prep.data, hash: prep.hash, stamp } : null;
  if (opts.spaced && envelope) {
    waitingFiles.set(which, envelope);
    return fileWrites.askNow(which);
  }
  // Written now: an export that waits is older than this one.
  waitingFiles.delete(which);
  fileWrites.drop(which);
  return inKindOrder(which, async () => {
    if (envelope) return writeEnvelopeNow(which, envelope, now);
    // Not a stamped envelope: nothing to compare it by.
    heldFiles.delete(which);
    await writeJsonFile(projectionCachePath(which), payload);
  });
}

/**
 * The writes of one kind's file run one after another, in the order they were asked. Each decides
 * what the file holds only once the one before it is done: two exports of the same rows at once (a
 * route's read beside the debounced export of one change) write the file once, and an export of
 * older rows never lands after one of newer rows.
 */
function inKindOrder(which: ProjectionKind, write: () => Promise<void>): Promise<void> {
  const run = (writeChains.get(which) ?? Promise.resolve()).then(write);
  const tail = run.then(() => {}, () => {});
  writeChains.set(which, tail);
  void tail.then(() => { if (writeChains.get(which) === tail) writeChains.delete(which); });
  return run;
}

async function writeEnvelopeNow(which: ProjectionKind, { data, hash, stamp }: EnvelopeText, now: number): Promise<void> {
  const file = projectionCachePath(which);
  const kept = heldFiles.get(which);
  // Written whatever the file holds when its stamp is not known here, or is due its refresh.
  const always = !kept || kept.hash !== hash || now - kept.at >= PROJECTION_FILE_REFRESH_MS;
  const wrote = await writeJsonText(file, `${data}\n`, { contentKey: hash, always });
  if (wrote) heldFiles.set(which, { hash, at: now, fileStamp: stamp, latestStamp: stamp });
  // Left out: `kept` is still this file (the same rows, never `always`).
  else if (kept) kept.latestStamp = stamp;
}

/** Parsed cache content or null (missing/corrupt/empty). Validation of the
 *  envelope (version gate etc.) stays with the seam functions. A file this
 *  process left alone for an export of the same rows reads with that export's
 *  `exportedAt` (heldFiles), and an export that waits for its write (`spaced`)
 *  is what is read, not the older file. */
export async function readProjectionCache(which: ProjectionKind): Promise<unknown | null> {
  const waiting = waitingFiles.get(which);
  if (waiting) return JSON.parse(waiting.data) as unknown;
  try {
    const parsed = JSON.parse(await fsp.readFile(projectionCachePath(which), 'utf-8')) as unknown;
    const kept = heldFiles.get(which);
    if (kept && kept.latestStamp !== kept.fileStamp && parsed && typeof parsed === 'object'
      && (parsed as { exportedAt?: unknown }).exportedAt === kept.fileStamp) {
      (parsed as { exportedAt?: unknown }).exportedAt = kept.latestStamp;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** One write of a session's tail at a time in this process (the only writer of these files). */
const transcriptWrites = new Map<string, Promise<void>>();
function withTranscriptWrite<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const before = transcriptWrites.get(sessionId) ?? Promise.resolve();
  const run = before.then(fn, fn);
  const settled = run.then(() => undefined, () => undefined);
  transcriptWrites.set(sessionId, settled);
  void settled.then(() => { if (transcriptWrites.get(sessionId) === settled) transcriptWrites.delete(sessionId); });
  return run;
}

/**
 * The least time between two writes of one session's tail by the sweep of this process (`spaced`).
 *
 * Why (2026-12-22): the sweep builds the tail of every session at work once a minute, and each build
 * differs from the last by a few rows, so each session's whole tail (about 130 KB) was written again
 * every minute: 1,125 writes and 146 MB an hour for about 20 sessions. Nothing but this process
 * reads these files while it runs, and every reader goes through readTranscriptCache, which hands
 * out the tail that waits; the push to the companion takes the tail itself, each minute as before.
 *
 * What goes to the file when: the first tail after a quiet stretch at once (unless the file is
 * younger than the gap: a restart does not start it anew), then the newest once per gap, a session's
 * last one when it stops (landTranscriptTail: a stopped session's file is its archive), and all that
 * wait at the server's stop (flushProjectionFiles). What a crash costs: a file is up to this far
 * behind. The next start's first sweep, seconds after it, builds the tail of every live session anew
 * (the memo never vouches for a tail that did not reach its file), and the file of one that ended
 * with the crash says an export time before its end, so it is rebuilt as any such archive
 * (session-projection.ts archivePredatesEnd).
 */
export const TRANSCRIPT_FILE_GAP_MS = 10 * 60_000;

/** A session's newest tail not yet in its file: its JSON, and what names it for transcriptStamp. */
interface WaitingTail { text: string; token: string }
const waitingTails = new Map<string, WaitingTail>();
let tailSeq = 0;
type TailLanded = (sessionId: string, token: string, stamp: string | null) => void;
let tailLanded: TailLanded | null = null;

registerMemoryHolder({
  name: 'projection-cache.waiting-tails',
  budgetBytes: 32 * 1_048_576,
  read: () => ({ entries: waitingTails.size, bytes: [...waitingTails.values()].reduce((n, t) => n + t.text.length * 2, 0) }),
});

const tailWrites = createSpacedWrites<string>({
  gapMs: TRANSCRIPT_FILE_GAP_MS,
  write: (sessionId) => writeWaitingTail(sessionId),
  lastWrittenAt: (sessionId) => fsp.stat(transcriptCachePath(sessionId)).then((st) => st.mtimeMs, () => undefined),
  onError: (sessionId, err) => log.session.warn('projection-cache: a session tail was not written; its next change writes it', {
    sessionId, error: err instanceof Error ? err.message : String(err),
  }),
});

/** Compact: every reader parses it. */
const tailText = (payload: unknown): string => `${JSON.stringify(payload)}\n`;

async function fileStamp(sessionId: string): Promise<string | null> {
  const st = await fsp.stat(transcriptCachePath(sessionId)).catch(() => null);
  return st ? `${st.ino}:${st.size}:${st.mtimeMs}` : null;
}

/** The tail that waits goes to its file; it is read from memory until the file holds it. */
async function writeWaitingTail(sessionId: string): Promise<void> {
  await withTranscriptWrite(sessionId, async () => {
    const waiting = waitingTails.get(sessionId);
    if (!waiting) return;
    await writeJsonText(transcriptCachePath(sessionId), waiting.text);
    const stamp = await fileStamp(sessionId);
    // In one step: whoever asks for the stamp sees the token before it and the file's after it.
    if (waitingTails.get(sessionId) === waiting) waitingTails.delete(sessionId);
    tailLanded?.(sessionId, waiting.token, stamp);
  });
}

/**
 * Names the copy readTranscriptCache hands out now: the file's inode, size and mtime, or a name of
 * its own (isWaitingStamp) while a newer tail waits in memory. Null with neither.
 */
export async function transcriptStamp(sessionId: string): Promise<string | null> {
  const before = waitingTails.get(sessionId);
  if (before) return before.token;
  const stamp = await fileStamp(sessionId);
  // A tail that came to wait meanwhile is the newer copy.
  return waitingTails.get(sessionId)?.token ?? stamp;
}

/** The name of a tail only this process's memory holds: it means nothing to the next process. */
export const isWaitingStamp = (stamp: string): boolean => stamp.startsWith('waiting:');

/** Told when a tail named `token` reached its file, which `stamp` now names (transcript-export-memo.ts). */
export function onTranscriptLanded(fn: TailLanded): void { tailLanded = fn; }

/** A session stopped: a tail of it that waits goes to its file now. Never throws. */
export async function landTranscriptTail(sessionId: string): Promise<void> {
  if (waitingTails.has(sessionId)) await tailWrites.flush(sessionId);
}

/**
 * Atomic write of one session's transcript tail. Rejects unsafe ids. `spaced` (the sweep, for a live
 * session): kept for this process's readers at once and written at most once every
 * TRANSCRIPT_FILE_GAP_MS; a failed write of it is logged, not thrown.
 */
export async function writeTranscriptCache(sessionId: string, payload: unknown, opts: { spaced?: boolean } = {}): Promise<void> {
  if (!SAFE_ID_RE.test(sessionId)) return;
  if (opts.spaced) {
    waitingTails.set(sessionId, { text: tailText(payload), token: `waiting:${++tailSeq}` });
    await tailWrites.askNow(sessionId);
    return;
  }
  // Written now: a tail that waits is older than this one.
  waitingTails.delete(sessionId);
  tailWrites.drop(sessionId);
  await withTranscriptWrite(sessionId, async () => { await writeJsonText(transcriptCachePath(sessionId), tailText(payload)); });
}

/**
 * Writes the tail only while the file still holds `expectedRaw`, the text a caller read before it
 * changed its copy: the check and the write are one step among this process's writes, so a tail
 * another writer saved meanwhile (the export sweep) is never written over with an older copy
 * (sessions/archive-sender-repair.ts). False when the file changed, is gone, a newer tail waits for
 * it, or the id is unsafe.
 */
export async function writeTranscriptCacheIf(sessionId: string, expectedRaw: string, payload: unknown): Promise<boolean> {
  if (!SAFE_ID_RE.test(sessionId)) return false;
  return withTranscriptWrite(sessionId, async () => {
    const file = transcriptCachePath(sessionId);
    const now = await fsp.readFile(file, 'utf-8').catch(() => null);
    if (now !== expectedRaw || waitingTails.has(sessionId)) return false;
    await writeJsonText(file, tailText(payload));
    return true;
  });
}

export async function readTranscriptCache(sessionId: string): Promise<unknown | null> {
  if (!SAFE_ID_RE.test(sessionId)) return null;
  const waiting = waitingTails.get(sessionId);
  if (waiting) return JSON.parse(waiting.text) as unknown;
  try {
    return JSON.parse(await fsp.readFile(transcriptCachePath(sessionId), 'utf-8')) as unknown;
  } catch {
    return null;
  }
}

/**
 * A saved tail with its age as the transcript sweep last confirmed it: an unchanged alive tail is
 * not rewritten, so its file's own `exportedAt` can be hours old (transcript-export-memo.ts).
 * The memo imports this module, so it is loaded when asked.
 */
async function readTranscriptCacheConfirmed(sessionId: string): Promise<unknown | null> {
  const { withConfirmedAge } = await import('./transcript-export-memo.js');
  let other: unknown = null;
  const dated = await withConfirmedAge(sessionId, async () => {
    const raw = await readTranscriptCache(sessionId);
    if (raw && typeof raw === 'object' && typeof (raw as { exportedAt?: unknown }).exportedAt === 'string') return raw as { exportedAt: string };
    other = raw;
    return null;
  });
  return dated ?? other;
}

// ── Transition arbitration ──────────────────────────────────────────────────

/** Prefer the envelope with the newer exportedAt (ties → cache). Blind
 *  cache-first would serve a stale cache over a fresher git-synced legacy
 *  file during a long bridge outage while `sync.legacy_projection_files` is
 *  on; with it off (the default) the legacy files stop moving, so the first
 *  push that lands wins and this degenerates to cache-only. */
export function pickFresherEnvelope<T extends { exportedAt?: string }>(cache: T | null, legacy: T | null): T | null {
  if (!cache) return legacy;
  if (!legacy) return cache;
  const cacheAt = Date.parse(cache.exportedAt ?? '') || 0;
  const legacyAt = Date.parse(legacy.exportedAt ?? '') || 0;
  return legacyAt > cacheAt ? legacy : cache;
}

// ── Legacy git-file dual-write knob ─────────────────────────────────────────

let legacyFlagCache: { value: boolean; at: number } | null = null;
const LEGACY_FLAG_TTL_MS = 30_000;

/**
 * config `sync.legacy_projection_files`: while TRUE, the exporters ALSO write
 * the legacy git-tracked files (sessions/projection.json, tasks/projection.json,
 * sessions/transcripts/) so a cloud box still running pre-cache code keeps
 * working off git-sync. OFF by default since stage 4d of
 * docs/plan/walnut-companion-unified-replica.md: a current companion reads its
 * copies of the Mac's tasks and sessions, and the pushed cache for the rest (the
 * task list's extras, the project order and folders, the transcript tails), and
 * reads these files only as the fallback pickFresherEnvelope passes over once a
 * push lands; the rewrites were most of the Mac's git churn into the box. The
 * files stay tracked, never removed (an untrack would delete them on every box
 * that pulls it), so a box on an older build keeps the last ones. `true` turns
 * the rewrites back on. TTL-cached: the flag is read on every debounced export
 * and on inline exports (GET /tasks, GET /sessions on the primary).
 */
export async function legacyProjectionFilesEnabled(): Promise<boolean> {
  if (legacyFlagCache && Date.now() - legacyFlagCache.at < LEGACY_FLAG_TTL_MS) {
    return legacyFlagCache.value;
  }
  let value = false; // an unreadable config is the default: no legacy rewrites
  try {
    const { getConfig } = await import('./config-manager.js');
    const config = await getConfig();
    value = config.sync?.legacy_projection_files === true;
  } catch { /* unreadable config → the default */ }
  legacyFlagCache = { value, at: Date.now() };
  return value;
}

/** Tests only — drop the TTL'd flag and the pending-push retry set. */
export function _resetProjectionCacheForTesting(): void {
  legacyFlagCache = null;
  pendingTranscriptPushSids.clear();
  heldFiles.clear();
  writeChains.clear();
  waitingFiles.clear();
  fileWrites.clear();
  waitingTails.clear();
  tailWrites.clear();
  _resetProjectionPushStateForTesting();
}

// ── Mac → cloud push (the git-sync replacement) ─────────────────────────────

/** Transcript sids whose push was skipped or failed (bridge down at write
 *  time). The self-heal sweep re-pushes these from cache — without this, a
 *  session that STOPS during a bridge outage would never deliver its frozen
 *  final tail (alive sessions get re-swept every cycle; a stopped one is
 *  written exactly once). Bounded: past PENDING_PUSH_MAX the oldest entry is
 *  dropped (the cloud keeps its previous tail — stale, not absent). */
const pendingTranscriptPushSids = new Set<string>();
const PENDING_PUSH_MAX = 500;

function payloadSid(payload: unknown): string | null {
  const sid = (payload as { sid?: unknown } | null)?.sid;
  return typeof sid === 'string' && sid ? sid : null;
}

function notePendingTranscriptPush(payload: unknown): void {
  const sid = payloadSid(payload);
  if (!sid) return;
  if (pendingTranscriptPushSids.size >= PENDING_PUSH_MAX && !pendingTranscriptPushSids.has(sid)) {
    const oldest = pendingTranscriptPushSids.values().next().value;
    if (oldest !== undefined) pendingTranscriptPushSids.delete(oldest);
  }
  pendingTranscriptPushSids.add(sid);
}

/** Tests only. */
export function _pendingTranscriptPushSidsForTesting(): ReadonlySet<string> {
  return pendingTranscriptPushSids;
}

function pushKey(kind: 'projection-upsert' | 'transcript-upsert', payload: unknown): string | null {
  if (kind === 'projection-upsert') {
    const which = (payload as { which?: unknown } | null)?.which;
    return typeof which === 'string' ? `projection:${which}` : null;
  }
  const sid = payloadSid(payload);
  return sid ? `transcript:${sid}` : null;
}

export type ProjectionPushOutcome = 'sent' | 'unchanged' | 'skipped' | 'failed';


/**
 * Push a cache payload to the cloud companion: POST /bridge/ingest first, else
 * the legacy mobile-event lane (local daemon → its dialed-out /bridge WS → cloud
 * bridge-registry, hard-filtered to '__local__'). Both end in events-v1
 * applyBridgeCacheFrame → the cache writers above.
 *
 * Kinds (additive to the feed-event kinds, but routed to DISK, never to
 * phone SSE):
 *   'projection-upsert' → { which: 'sessions' | 'tasks', data: <envelope> }
 *   'transcript-upsert' → { sid, data: <SessionTranscript> }
 *
 * Fire-and-forget, and deliberately UNCONDITIONAL — unlike the feed events
 * this is NOT gated on hasFeedConsumers(): the cloud cache must stay warm
 * with no phone connected, otherwise the first phone attach after a quiet
 * period reads a stale cache. Bridge down / old daemon → silently skipped;
 * the 5-minute self-heal sweep (session/task-projection) re-pushes, bounding
 * staleness after an outage.
 */
export function pushProjectionToCloud(
  kind: 'projection-upsert' | 'transcript-upsert',
  payload: unknown,
): void {
  void pushProjectionToCloudNow(kind, payload);
}

/**
 * The awaitable form. Never rejects. Lanes, in order:
 *   1. POST /bridge/ingest (core/cloud-ingest.ts), one request in flight per
 *      key with only the newest payload waiting. A failure there is 'failed',
 *      and deliberately NOT retried on the bridge (see that file).
 *   2. The daemon's bridge `mobile-event`, when the replica has no ingest route
 *      or no companion is configured.
 * Neither, while the key rests after the replica answered a push of it `unread`
 * (the companion reading its sessions copy: projection-push-state.ts noteUnread).
 * `bridgeConnId` lets the sweep ask the daemon which bridge connection is up
 * once instead of per push.
 */
export async function pushProjectionToCloudNow(
  kind: 'projection-upsert' | 'transcript-upsert',
  payload: unknown,
  opts?: { bridgeConnId?: () => Promise<string | null> },
): Promise<ProjectionPushOutcome> {
  // Only the leader pushes: the companion receives, and a host replica has its own copy route.
  if (isFollower()) return 'skipped';
  // The replica said it does not read this (its sessions copy serves its readers):
  // not sent on either lane, and not even serialized, until the rest ends.
  if (unreadResting(pushKey(kind, payload))) return 'unchanged';
  try {
    let prepared: { wire: string; hash: string } | null;
    try {
      prepared = preparePush(payload);
    } catch {
      prepared = null;
    }
    if (!prepared) return 'skipped'; // unserializable payload: nothing sane to send
    const size = Buffer.byteLength(prepared.wire, 'utf8');
    // Per-kind budget: the list lane is bounded and essential, the transcript
    // lane carries user-shaped text. See the two constants above.
    const cap = kind === 'projection-upsert' ? PROJECTION_PUSH_MAX_BYTES : PUSH_MAX_BYTES;
    if (size > cap) {
      log.session.warn('projection-cache: push skipped — payload exceeds frame cap', {
        kind, size, cap,
      });
      return 'skipped';
    }
    const key = pushKey(kind, payload);
    const bridge = (): Promise<ProjectionPushOutcome> =>
      pushViaBridge(kind, key, prepared.hash, payload, opts?.bridgeConnId ?? currentBridgeConnId);
    if (!key) return await bridge();
    // BOTH lanes run inside the key's order, so a push that finds the lane
    // resting cannot overtake an ingest request of the same key still in flight.
    return await ingest.runLatestPerKey(key, async (): Promise<ProjectionPushOutcome> => {
      if (unreadResting(key)) return 'unchanged'; // answered `unread` while this one waited
      if (ingest.cloudIngestResting()) return bridge();
      if (alreadyHeld(kind, key, prepared.hash, INGEST_LANE)) {
        settleTranscript(kind, payload);
        return 'unchanged';
      }
      const outcome = await ingest.postToCloudIngest(kind, prepared.wire);
      if (outcome === 'sent' || outcome === 'unread') {
        rememberDelivery(key, prepared.hash, INGEST_LANE);
        settleTranscript(kind, payload);
        if (outcome === 'unread') noteUnread(key);
        return 'sent';
      }
      if (outcome === 'failed') {
        forgetDelivery(key); // it may have landed anyway: what the replica holds is unknown
        if (kind === 'transcript-upsert') notePendingTranscriptPush(payload);
        return 'failed';
      }
      return bridge(); // this replica has no ingest route (or no companion is set up)
    });
  } catch (err) {
    forgetDelivery(pushKey(kind, payload));
    if (kind === 'transcript-upsert') notePendingTranscriptPush(payload);
    // Non-fatal by design — the periodic sweep heals any gap.
    log.session.debug('projection-cache: cloud push failed', {
      kind, error: err instanceof Error ? err.message : String(err),
    });
    return 'failed';
  }
}

function settleTranscript(kind: 'projection-upsert' | 'transcript-upsert', payload: unknown): void {
  if (kind !== 'transcript-upsert') return;
  const sid = payloadSid(payload);
  if (sid) pendingTranscriptPushSids.delete(sid);
}

/** The legacy lane: local daemon `mobile-event` → its dialed-out /bridge WS. */
async function pushViaBridge(
  kind: 'projection-upsert' | 'transcript-upsert',
  key: string | null,
  hash: string,
  payload: unknown,
  bridgeConnId: () => Promise<string | null>,
): Promise<ProjectionPushOutcome> {
  // The outward door (the ingest lane asks it in cloud-ingest.ts): a server without the write
  // permission uploads nothing; the periodic sweep of one that may send heals the gap.
  if (accountDoorsGuarded() && outwardDoorRefusal('companion-upload', `bridge:${kind}`)) {
    forgetDelivery(key);
    if (kind === 'transcript-upsert') notePendingTranscriptPush(payload);
    return 'failed';
  }
  const { getConnectedDaemonConnection } = await import('../providers/daemon-connection.js');
  const conn = getConnectedDaemonConnection('__local__');
  if (!conn || !conn.hasCapability('mobile-event')) {
    forgetDelivery(key);
    if (kind === 'transcript-upsert') notePendingTranscriptPush(payload);
    return 'skipped';
  }
  if (alreadyHeld(kind, key, hash, await bridgeConnId())) {
    settleTranscript(kind, payload);
    return 'unchanged';
  }
  // `home`: this Walnut's own bridge link on a daemon several Walnuts share.
  const res = await conn.send('mobile-event', { kind, data: payload, home: WALNUT_HOME });
  // An older daemon acks without `relayed`; `relayed: false` means its bridge
  // was down (or the uplink refused the frame), so nothing reached the replica.
  if (res?.relayed === false) {
    forgetDelivery(key);
    if (kind === 'transcript-upsert') notePendingTranscriptPush(payload);
    return 'failed';
  }
  // An ack without a connId (older daemon) cannot be matched to a connection
  // later, so it proves nothing a skip could use.
  if (typeof res?.connId === 'string' && res.connId) rememberDelivery(key, hash, res.connId);
  else forgetDelivery(key);
  settleTranscript(kind, payload);
  return 'sent';
}

/**
 * The daemon's live bridge connection id, or null when the daemon cannot say
 * (no bridge-uplink-v1) or its bridge is down. Asked once per sweep, and per
 * write-time push that takes the bridge lane (a local RPC).
 */
async function currentBridgeConnId(): Promise<string | null> {
  try {
    const { getConnectedDaemonConnection } = await import('../providers/daemon-connection.js');
    const conn = getConnectedDaemonConnection('__local__');
    if (!conn || !conn.hasCapability('bridge-uplink-v1')) return null;
    const res = await conn.send('bridge.status', { home: WALNUT_HOME });
    return res?.connected === true && typeof res.connId === 'string' ? res.connId : null;
  } catch {
    return null;
  }
}

// ── Periodic self-heal (primary only) ───────────────────────────────────────

// Re-push cadence: SELF_HEAL_INTERVAL_MS (projection-push-state.ts, 5 minutes).
// Bounds cloud staleness after a bridge outage without needing a
// bridge-reconnected hook: worst case the cloud cache lags by one sweep interval
// once the link is back. The skip windows are derived from it.

/**
 * Every 5 minutes, re-push both projections and the transcript tails of
 * currently-alive sessions from the LOCAL CACHE FILES (cheap — no session
 * registry / task store / SSH reads; the debounced exporters keep those files
 * fresh). Fire-and-forget pushes; a down bridge just means the next sweep
 * retries, and one more sweep runs each time the outward doors open (doors.ts).
 * Primary only, interval unref'd (never holds the process open).
 */
export function startProjectionCacheSelfHeal(): { stop: () => void } {
  const timer = setInterval(() => { void runProjectionSelfHealSweep(); }, SELF_HEAL_INTERVAL_MS);
  timer.unref?.();
  // A push the closed door refused (this server not holding the write permission yet) goes when the doors open, not a sweep later.
  const unwatchDoors = onOutwardDoorsOpened(() => { void runProjectionSelfHealSweep(); });
  return { stop: () => { clearInterval(timer); unwatchDoors(); } };
}

/**
 * One sweep, pushes awaited one after another (not a burst), each skipped when
 * the replica already holds that content on the lane it would take.
 * Exported for tests.
 */
export async function runProjectionSelfHealSweep(): Promise<Record<ProjectionPushOutcome, number>> {
  const counts: Record<ProjectionPushOutcome, number> = { sent: 0, unchanged: 0, skipped: 0, failed: 0 };
  // Asked at most once per sweep, and only if a push actually takes the bridge.
  let connIdAsked: Promise<string | null> | undefined;
  let bridgeConnId: string | null | undefined;
  const askConnId = (): Promise<string | null> => (connIdAsked ??= currentBridgeConnId().then((id) => (bridgeConnId = id)));
  const push = async (kind: 'projection-upsert' | 'transcript-upsert', payload: unknown): Promise<void> => {
    counts[await pushProjectionToCloudNow(kind, payload, { bridgeConnId: askConnId })]++;
  };
  try {
    const sessions = await readProjectionCache('sessions');
    if (sessions != null) {
      // The companion's copy carries the host model catalogs, which the cache
      // file does not (session-projection.ts sessionsPushPayload).
      const data = typeof sessions === 'object'
        ? await import('./session-projection.js').then((m) => m.sessionsPushPayload(sessions), () => sessions)
        : sessions;
      await push('projection-upsert', { which: 'sessions', data });
    }
    const tasks = await readProjectionCache('tasks');
    if (tasks != null) {
      await push('projection-upsert', { which: 'tasks', data: tasks });
    }
    // Alive sessions' tails only — stopped sessions' frozen tails were
    // pushed when written; re-sending hundreds of archives every sweep
    // would be pure bridge noise.
    const pushedThisSweep = new Set<string>();
    const rows = (sessions as { sessions?: Array<{ id?: string; process_status?: string }> } | null)?.sessions;
    if (Array.isArray(rows)) {
      for (const s of rows) {
        if (!s?.id || (s.process_status !== 'running' && s.process_status !== 'idle')) continue;
        const tail = await readTranscriptCacheConfirmed(s.id);
        if (tail != null) {
          await push('transcript-upsert', { sid: s.id, data: tail });
          pushedThisSweep.add(s.id);
        }
      }
    }
    // …plus tails whose write-time push was lost to a bridge outage —
    // typically sessions that STOPPED during it (their frozen tail is
    // written exactly once, so no later sweep would carry it). Success
    // removes the sid inside pushProjectionToCloud; failure re-notes it.
    for (const sid of [...pendingTranscriptPushSids]) {
      if (pushedThisSweep.has(sid)) continue;
      const tail = await readTranscriptCacheConfirmed(sid);
      if (tail == null) { pendingTranscriptPushSids.delete(sid); continue; }
      await push('transcript-upsert', { sid, data: tail });
    }
  } catch (err) {
    log.session.debug('projection-cache: self-heal sweep failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (counts.sent > 0 || counts.failed > 0) {
    log.session.debug('projection-cache: self-heal sweep', { ...counts, bridgeConnId });
  }
  return counts;
}

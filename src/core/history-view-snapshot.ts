/**
 * The last conversation view the history route served for a REMOTE session, kept so the next open
 * paints at once (2026-11-08, the user: "open asap, if need load more load later").
 *
 * A remote session's first paint (the history route's `source=streams` phase) has no local
 * transcript to read, so it served only the disk cache (history-disk-cache.ts). That cache holds
 * whole parses, never a windowed one, so a long session (over the 4 MB cold window, or over the
 * reader's byte ceiling) never had one: every open showed "Loading remote session..." until the
 * host answered, 4.4 to 5.7 s on a link that drops large transfers.
 *
 * This is a separate store on purpose: it holds the tail the route last SERVED (fork prefix joined,
 * rewind cut applied, images rewritten), so it is a picture for the first paint only. The stale
 * fallbacks and the mtime fast path read history-disk-cache.ts and must never adopt a partial view.
 * It never seeds a cursor: the first paint carries none, and the full fetch that follows replaces it.
 *
 * Files: <HISTORY_CACHE_DIR>/views/<sessionId>.json, stamped with HISTORY_CACHE_SCHEMA (a parse shape
 * change drops them like the disk cache), coalesced writes, bounded by count, bytes and age, the
 * least recently used going first: an open touches its view, so the background refresher's writes
 * never push out what the user opens (2026-11-16: at 600 files the store held only the last 6.5 h
 * while 645 sessions were refreshed, so a session opened after a few idle hours had no copy and
 * waited 11 s for its host).
 *
 * Two writers since 2026-11-11: the history route (what it served, `origin` absent) and the
 * session's daemon (`origin: 'ready'`, its ready view, history-ready-view.ts), which also carries
 * `readyKey`, the key the daemon gave that view. Beside each view a small `<sessionId>.meta` holds
 * `{savedAt, readyKey?, contentAt?}`, so the background refresher compares keys without reading
 * whole views. An older Walnut reads the same `.json` files (the new fields are optional and it
 * ignores them) and never touches the `.meta` files.
 *
 * Older content never replaces newer. Every writer says when the read behind its view began
 * (`contentAt`, this server's clock, from beginHistoryViewRead): the view holds at least what the
 * transcript held then. A save whose read began before the kept view's did is dropped, so a host's
 * answer that arrives late (a slow link, a background build) never puts back a picture the history
 * route already moved past, and the refresher knows which turns a kept view already covers.
 *
 * A save of the rows the file already holds rewrites only the `.meta` (2026-12-09: the live server
 * wrote 89 GiB to disk in a day; these views were 118 MiB of every 10 minutes in 181 writes, a
 * 1 to 2 MB file written again for each answer of the history route, an empty delta too). The view
 * file then keeps the `savedAt`, `contentAt` and ready key of its last rewrite, and the `.meta`
 * holds the current ones: a view read from disk takes them from its `.meta` (readHistoryView).
 * The same rows with other bookkeeping around them (history-view-tail.ts) are such a save too: the
 * `.meta` then carries that as `tail`.
 *
 * A session's view file is written at most once every VIEW_WRITE_GAP_MS (below): while it waits,
 * the newest view is in memory, where every open of this process reads it first.
 *
 * A write of changed rows appends what changed to `<sessionId>.steps` when that is the smaller write
 * (row-steps.ts, 2026-12-22): a server start keeps the views of about a hundred sessions whose
 * transcripts moved by a few rows, more than memory holds, and each let go of was written whole (67 to
 * 115 views, 80 to 136 MB, in the first ten minutes of five starts). The rows are then the view file's
 * with its steps applied. An older Walnut reads the view file alone, an older picture with its own
 * stamps: the `.meta` names both files (`view`), and keeps the ready key of the newest rows where only
 * this version looks (`stepsReadyKey`), so an older refresher asks for the view again.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { HISTORY_CACHE_DIR } from '../constants.js';
import { log } from '../logging/index.js';
import { textDigest } from '../utils/fs.js';
import { createSpacedWrites } from '../utils/spaced-writes.js';
import { noteDiskWrite, noteDiskWriteSkipped } from './observability/disk-writes.js';
import { HISTORY_CACHE_SCHEMA } from './history-disk-cache.js';
import { registerMemoryHolder } from './observability/memory-ledger.js';
import { HeldRowFiles, appendRowStep, readRowSteps, rowLinesOf, type HeldRows, type RowLines, type SteppedRows } from './row-steps.js';
import { VIEW_COMPARE_MAX_CHARS, parseViewTail, viewTailOver, withViewTail, type HistoryViewTail } from './history-view-tail.js';
import type { SessionHistoryMessage } from './session-history.js';

export interface HistoryViewSnapshot {
  messages: SessionHistoryMessage[];
  /** The served payload's `total` (its own count space, a window's length when `windowed`). */
  total: number;
  windowed?: boolean;
  forkedFromSessionId?: string;
  /** Index into `messages`. */
  forkBoundaryIndex?: number;
  /** Set when the view begins where the fork does: whether its source holds an earlier part (sessions/fork-prefix.ts sourceHoldsEarlier). */
  earlierInSource?: boolean;
  initialUserText?: string;
  finishedAgentIds?: string[];
  /** The daemon's key for this view (history-ready-core.ts readyViewKey); only on a ready view. */
  readyKey?: string;
  /** Who wrote it: absent = the history route, 'ready' = the session's daemon. */
  origin?: 'ready';
  /** When the read behind it began (ms, this server's clock); absent on a view an older Walnut wrote. */
  contentAt?: number;
  savedAt: string;
}

/** What the `.meta` beside a view says: when it was written, when its read began, its ready key. */
export interface HistoryViewMeta {
  savedAt: string;
  readyKey?: string;
  contentAt?: number;
  /**
   * Which view file this describes (viewFileId: its inode and size, and the size of its steps). A save of the same rows moves only the
   * `.meta`, so a reader takes a `.meta` over its view's own stamps only when it names the file
   * that was read: one read between a new view's rename and its `.meta` is never mixed with the other's.
   */
  view?: string;
  /** What the kept view differs in from that file with no row changed (history-view-tail.ts); absent: nothing. */
  tail?: HistoryViewTail;
}

/** Taken before a read whose result may be saved: a rewind meanwhile, or a newer save, drops it. */
export interface HistoryViewRead {
  generation: number;
  /** When the read began (ms). */
  at: number;
}

/** The most rows a view keeps: the client asks for 400 or ten turns, whichever is more. */
export const VIEW_MAX_MESSAGES = 1200;
const MEMORY_MAX = 40;
const WRITE_COALESCE_MS = 2_000;
/**
 * Room for the sessions the refresher keeps current (history-ready-refresh.ts: about 650 of the
 * last week on the maintainer's Mac in 2026-11); the byte budget bounds the disk. A remote host's
 * window is the age limit below, which can hold more sessions than the budget views (1,394 and
 * 861 MB on 2026-12-10): the refresher then adds a view only while there is room (historyViewsRoom).
 */
export const VIEW_MAX_FILES = 3000;
export const VIEW_MAX_TOTAL_BYTES = 768 * 1024 * 1024;
export const VIEW_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

/** A view written as JSON past this is not kept: its first paint would cost what it saves. */
export const VIEW_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The least time between two writes of one session's view file. The first save after a quiet
 * stretch is written WRITE_COALESCE_MS later, as before (unless the file is younger than the gap:
 * a restart, below); the saves after it stay in memory and the
 * newest goes to the file when the gap is up, when memory lets the view go (remember), or when the
 * server stops (flushHistoryViews).
 *
 * Why (2026-12-10): a session at work got its whole view (about 1 MB) written again for each turn:
 * 28 to 71 writes and 33 to 71 MB in ten minutes on the live server, for about ten sessions. A view
 * is the picture of an open's first paint, and while this process runs that picture comes from
 * memory. What a crash costs: a session's file is up to this far behind, so its first open after
 * the restart paints that older tail until the full read replaces it, as it does after any save.
 *
 * Thirty minutes since 2026-12-11 (ten before): about seventeen sessions at work still had their
 * views written 102 times an hour, 128 MB, the largest file writer left after the databases; and
 * a restart no longer starts the gap anew (a view the stop wrote is not written again seconds
 * after the start: the file's own time counts, utils/spaced-writes.ts `lastWrittenAt`).
 */
export const VIEW_WRITE_GAP_MS = 30 * 60_000;

const memory = new Map<string, HistoryViewSnapshot>();
/** Views memory let go while their write waited: kept, and read, until that write has run. */
const leaving = new Map<string, HistoryViewSnapshot>();
/** Bumped by every delete: a read that began before a rewind must not save the rows it cut. */
const generations = new Map<string, number>();
/** Which sessions' files wait to be written, and when; one file write per session at a time. */
const viewWrites = createSpacedWrites<string>({
  gapMs: VIEW_WRITE_GAP_MS,
  settleMs: WRITE_COALESCE_MS,
  write: (sessionId) => flush(sessionId),
  // A same-rows save and an open (touchView) move the file's time too: the gap then counts from
  // there, so after a restart the file can hold rows older than the gap until its next write
  // (its readers in this process read memory; a crash before that write loses those rows of the
  // view, which the next open reads from the transcript again).
  lastWrittenAt: (sessionId) => fsp.stat(viewPath(sessionId)).then((st) => st.mtimeMs, () => undefined),
});
/**
 * The rows this process last wrote to each view file (a digest of the view without what its
 * `.meta` carries) and the file as that write left it (inode and size): a save of the same rows
 * to a file nobody replaced since writes no view. Bounded: the oldest entry goes first. Kept here
 * and not by the shared write helper (utils/fs.ts lastWritten): this write has a rewind check
 * between its temp file and its rename, and a `.meta` that moves when the view does not.
 */
interface WrittenView {
  digest: string;
  file: string;
  /** The last row's id: another one is a new row, and the file is not read to compare. */
  newest?: string;
  /** What the view of that digest differs in from the file with no row changed (its `.meta` says it). */
  tail?: HistoryViewTail;
}
const written = new Map<string, WrittenView>();
const WRITTEN_MAX = 4_000;
let lastPruneAt = 0;
let tmpSeq = 0;

/** What each view file and its steps hold, row by row: what a next step is appended to. */
const HELD_ROWS_MAX = 200_000;
const heldRows = new HeldRowFiles<HeldRows>(HELD_ROWS_MAX);
registerMemoryHolder({ name: 'history-view-snapshot.row-hashes', budgetBytes: HELD_ROWS_MAX * 8, read: () => heldRows.use() });

const stepsPathOf = (file: string): string => file.replace(/\.json$/, '.steps');
/** The name of a view file with `stepsBytes` of steps beside it (0: none). */
const viewIdOf = (base: string, stepsBytes: number): string => (stepsBytes > 0 ? `${base}+${stepsBytes}` : base);
/** A file's inode and size, null when it is gone: what a view file's steps name it by. */
async function baseIdOf(file: string): Promise<string | null> {
  const st = await fsp.stat(file).catch(() => null);
  return st ? `${st.ino}:${st.size}` : null;
}
/** Which view this is on disk: its file and its steps, null when the file is gone. */
async function viewFileId(file: string): Promise<string | null> {
  const [base, steps] = await Promise.all([baseIdOf(file), fsp.stat(stepsPathOf(file)).catch(() => null)]);
  return base && viewIdOf(base, steps?.size ?? 0);
}

/** What a step keeps beside its rows: the view's other fields, what the `.meta` also carries, and the digest of its rows' text. */
interface ViewStepRest { fields: Record<string, unknown>; stamps: Record<string, unknown>; digest: string }

/** A view file's parsed content with its steps applied; `digest`: of the last step's rows, when one counts. */
async function withSteps(file: string, base: string, whole: Record<string, unknown>): Promise<{ view: Record<string, unknown>; digest?: string; got: SteppedRows }> {
  const got = await readRowSteps(stepsPathOf(file), base, Array.isArray(whole.messages) ? whole.messages : [], null);
  const last = got.rests.at(-1) as unknown as ViewStepRest | undefined;
  return last ? { view: { schema: whole.schema, ...last.fields, ...last.stamps, messages: got.rows }, digest: last.digest, got } : { view: whole, got };
}

/** Append the view's changed rows to its files, when this process knows what they hold (read back first if need be). A file too large to read back gets none. */
async function appendViewStep(file: string, now: RowLines, rest: ViewStepRest): Promise<HeldRows | null> {
  let h = heldRows.get(file);
  const at = await viewFileId(file);
  if (!at) return null;
  if (!h || viewIdOf(h.base, h.stepsBytes) !== at) h = await readHeldRows(file) ?? undefined;
  return h && h.bytes <= VIEW_COMPARE_MAX_CHARS ? appendRowStep(stepsPathOf(file), h, now, rest) : null;
}

/** What the view's files hold, read back from them; null when they are gone, of another schema (a step would leave them stamped with it), too large to compare, or end in a step cut short. */
async function readHeldRows(file: string): Promise<HeldRows | null> {
  try {
    const base = await baseIdOf(file);
    const text = await fsp.readFile(file, 'utf-8');
    if (text.length > VIEW_COMPARE_MAX_CHARS) return null;
    const whole = JSON.parse(text) as Record<string, unknown>;
    if (whole.schema !== HISTORY_CACHE_SCHEMA) return null;
    const { got } = await withSteps(file, base!, whole);
    if (!got.clean) return null;
    const { hashes } = await rowLinesOf(got.rows);
    if (await viewFileId(file) !== viewIdOf(base!, got.stepsBytes)) return null;
    return { base: base!, bytes: Buffer.byteLength(text), steps: got.rests.length, stepsBytes: got.stepsBytes, hashes };
  } catch { return null; }
}

/** Remember what a session's file holds. */
function noteWritten(sessionId: string, entry: WrittenView): WrittenView {
  written.set(sessionId, entry);
  if (written.size > WRITTEN_MAX) written.delete(written.keys().next().value as string);
  return entry;
}

/**
 * What the session's view file holds, when it is these rows: the rows come first in the file and
 * what the `.meta` also carries last (flush), so a file that starts with the rows' text holds them;
 * and a file with the same rows and other bookkeeping around them holds them too, with a `tail`
 * (history-view-tail.ts). Remembered as if this process had written it; null otherwise.
 *
 * Why (2026-12-10): `written` is empty after a restart, so the first route answer of every session
 * wrote its view again as the file already had it: 518 views and 320 MB in the ten minutes after
 * one start of the live server, which restarts dozens of times a day. A read of the file instead.
 */
async function heldByFile(sessionId: string, file: string, view: ViewRows, body: string, digest: string): Promise<WrittenView | null> {
  let handle: fsp.FileHandle | null = null;
  try {
    handle = await fsp.open(file, 'r');
    const st = await handle.stat();
    const rows = body.slice(0, -1);
    const text = await handle.readFile('utf-8');
    const base = `${st.ino}:${st.size}`;
    const stepsBytes = (await fsp.stat(stepsPathOf(file)).catch(() => null))?.size ?? 0;
    const stepped = stepsBytes > 0 && text.length <= VIEW_COMPARE_MAX_CHARS ? await withSteps(file, base, JSON.parse(text) as Record<string, unknown>) : null;
    if (stepped?.digest !== undefined) {
      const tail = stepped.digest === digest ? undefined : viewTailOver(JSON.stringify(stepped.view), view);
      return tail === null ? null : noteWritten(sessionId, { digest, file: viewIdOf(base, stepped.got.stepsBytes), newest: newestId(view), ...(tail ? { tail } : {}) });
    }
    // Steps none of which count are of a file an older Walnut replaced: they would only blur this one's name.
    if (stepsBytes > 0) await fsp.unlink(stepsPathOf(file)).catch(() => {});
    // The rows, then straight what the `.meta` also carries: a file with one more row field after
    // the same beginning holds other rows.
    const whole = text.startsWith(`${rows},`) && /^"(?:readyKey|origin|contentAt|savedAt)":/.test(text.slice(rows.length + 1, rows.length + 16));
    const tail = whole ? undefined : viewTailOver(text, view);
    if (tail === null) return null;
    return noteWritten(sessionId, { digest, file: base, newest: newestId(view), ...(tail ? { tail } : {}) });
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** A view without what its `.meta` also carries, as its file holds it. */
type ViewRows = Omit<HistoryViewSnapshot, 'savedAt' | 'contentAt' | 'readyKey' | 'origin'> & { schema: number };
const newestId = (view: Pick<ViewRows, 'messages'>): string | undefined => view.messages[view.messages.length - 1]?.msgId;

/** The session's rewind generation (bumped by every delete). */
export function historyViewGeneration(sessionId: string): number {
  return generations.get(sessionId) ?? 0;
}

/** Capture before the read whose result will be saved; pass it to saveHistoryView. */
export function beginHistoryViewRead(sessionId: string, now = Date.now()): HistoryViewRead {
  return { generation: historyViewGeneration(sessionId), at: now };
}

/** The kept view's read began after this one's: this one holds older content. */
export const olderThanKept = (keptAt: number | undefined, at: number): boolean => keptAt !== undefined && keptAt > at;

function remember(sessionId: string, view: HistoryViewSnapshot): void {
  memory.delete(sessionId);
  memory.set(sessionId, view);
  leaving.delete(sessionId);
  while (memory.size > MEMORY_MAX) {
    const oldest = memory.keys().next().value as string;
    const gone = memory.get(oldest)!;
    memory.delete(oldest);
    // Its file still waits for it, or a write of the session is under way (it may have taken an
    // older view): written now, from here, after that one, or the save would be lost with it.
    if (viewWrites.busy(oldest)) { leaving.set(oldest, gone); viewWrites.ask(oldest, 0); void viewWrites.flush(oldest); }
  }
}

function viewsDir(): string { return path.join(HISTORY_CACHE_DIR, 'views'); }
function viewPath(sessionId: string): string { return path.join(viewsDir(), `${sessionId}.json`); }
function metaPath(sessionId: string): string { return path.join(viewsDir(), `${sessionId}.meta`); }

/**
 * Keep `view` as the session's first paint, unless a rewind moved the generation since `read` or
 * the kept view comes from a later read. Only the newest `VIEW_MAX_MESSAGES` rows are kept.
 * Returns whether it was taken (the disk copy is checked again when it is written).
 */
export function saveHistoryView(sessionId: string, view: Omit<HistoryViewSnapshot, 'savedAt' | 'contentAt'>, read: HistoryViewRead): boolean {
  if (view.messages.length === 0 || read.generation !== historyViewGeneration(sessionId)) return false;
  // A view on its way out of memory still is the kept one until its file holds it.
  if (olderThanKept((memory.get(sessionId) ?? leaving.get(sessionId))?.contentAt, read.at)) return false;
  const drop = Math.max(0, view.messages.length - VIEW_MAX_MESSAGES);
  const boundary = view.forkBoundaryIndex != null && view.forkBoundaryIndex >= drop ? view.forkBoundaryIndex - drop : undefined;
  const kept: HistoryViewSnapshot = {
    messages: drop > 0 ? view.messages.slice(drop) : view.messages,
    total: view.total,
    ...(view.windowed ? { windowed: true } : {}),
    ...(view.forkedFromSessionId ? { forkedFromSessionId: view.forkedFromSessionId } : {}),
    ...(boundary != null ? { forkBoundaryIndex: boundary } : {}),
    ...(view.earlierInSource !== undefined ? { earlierInSource: view.earlierInSource } : {}),
    ...(view.initialUserText ? { initialUserText: view.initialUserText } : {}),
    ...(view.finishedAgentIds?.length ? { finishedAgentIds: view.finishedAgentIds } : {}),
    ...(view.origin === 'ready' && view.readyKey ? { readyKey: view.readyKey, origin: 'ready' as const } : {}),
    contentAt: read.at,
    savedAt: new Date().toISOString(),
  };
  remember(sessionId, kept);
  viewWrites.ask(sessionId);
  return true;
}

/** The `.meta` on disk, whatever memory holds. */
async function readMetaFile(sessionId: string): Promise<HistoryViewMeta | null> {
  try {
    const parsed = JSON.parse(await fsp.readFile(metaPath(sessionId), 'utf-8')) as Partial<HistoryViewMeta & { stepsReadyKey: string }>;
    if (typeof parsed?.savedAt !== 'string') return null;
    const readyKey = parsed.readyKey ?? parsed.stepsReadyKey;
    return {
      savedAt: parsed.savedAt,
      ...(typeof readyKey === 'string' ? { readyKey } : {}),
      ...(typeof parsed.contentAt === 'number' && Number.isFinite(parsed.contentAt) ? { contentAt: parsed.contentAt } : {}),
      ...(typeof parsed.view === 'string' ? { view: parsed.view } : {}),
      ...(parsed.tail ? { tail: parseViewTail(parsed.tail) } : {}),
    };
  } catch {
    return null;
  }
}

const metaOf = (view: HistoryViewSnapshot): HistoryViewMeta => ({
  savedAt: view.savedAt,
  ...(view.readyKey ? { readyKey: view.readyKey } : {}),
  ...(view.contentAt !== undefined ? { contentAt: view.contentAt } : {}),
});

/**
 * The `.meta` whole or not at all (a temp file, then a rename): after a save of the same rows it
 * alone holds the view's newest stamps, so a reader must never meet half of one. Never throws.
 */
async function writeMeta(sessionId: string, meta: HistoryViewMeta): Promise<void> {
  const file = metaPath(sessionId);
  const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
  // The key of rows that are in the steps: an older Walnut, which reads the view file alone, must not take it for that file's.
  const { readyKey, ...rest } = meta;
  const text = JSON.stringify(readyKey !== undefined && meta.view?.includes('+') ? { ...rest, stepsReadyKey: readyKey } : meta);
  try {
    await fsp.writeFile(tmp, text, 'utf-8');
    await fsp.rename(tmp, file);
    noteDiskWrite(file, Buffer.byteLength(text));
  } catch {
    await fsp.unlink(tmp).catch(() => {});
  }
}

/** The session's newest view goes to its file: the one in memory, else the one memory let go while this write waited. */
async function flush(sessionId: string): Promise<void> {
  const left = leaving.get(sessionId);
  try {
    await writeView(sessionId, memory.get(sessionId) ?? left);
  } finally {
    // Kept until here: an open meanwhile reads it, never the older file.
    if (left && leaving.get(sessionId) === left) leaving.delete(sessionId);
  }
}

async function writeView(sessionId: string, view: HistoryViewSnapshot | undefined): Promise<void> {
  if (!view) return;
  const generation = historyViewGeneration(sessionId);
  const file = viewPath(sessionId);
  const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
  // Memory may have lost the newer view (evicted, a restart): the disk copy decides then.
  const onDisk = view.contentAt !== undefined ? await readMetaFile(sessionId) : null;
  if (onDisk && olderThanKept(onDisk.contentAt, view.contentAt!)) {
    if (memory.get(sessionId) === view) memory.delete(sessionId);
    return;
  }
  try {
    // The rows first, what the `.meta` also carries last: the digest is of the rows alone.
    const { savedAt, contentAt, readyKey, origin, ...rows } = view;
    const inFile: ViewRows = { schema: HISTORY_CACHE_SCHEMA, ...rows };
    const body = JSON.stringify(inFile);
    const payload = `${body.slice(0, -1)},${JSON.stringify({ ...(readyKey ? { readyKey } : {}), ...(origin ? { origin } : {}), ...(contentAt !== undefined ? { contentAt } : {}), savedAt }).slice(1)}`;
    if (payload.length > VIEW_MAX_BYTES) {
      memory.delete(sessionId);
      log.session.debug('history view too large to keep', { sessionId, bytes: payload.length });
      return;
    }
    const digest = textDigest(body);
    // Not the rows this process last wrote (or its first save of the view): what the file holds is
    // read from the file, unless a new last row says already that it holds other rows.
    let kept: WrittenView | null = written.get(sessionId) ?? null;
    if (!kept || (kept.digest !== digest && kept.newest === newestId(inFile))) kept = await heldByFile(sessionId, file, inFile, body, digest);
    if (kept && kept.digest === digest && kept.file === await viewFileId(file)) {
      // The file holds these rows: only its `.meta` moves, and its mtime (a prune ranks by it).
      const at = new Date();
      await fsp.utimes(file, at, at).catch(() => {});
      // A rewind meanwhile removed the view and its `.meta`: no `.meta` comes back without its view.
      if (generation !== historyViewGeneration(sessionId)) return;
      await writeMeta(sessionId, { ...metaOf(view), view: kept.file, ...(kept.tail ? { tail: kept.tail } : {}) });
      noteDiskWriteSkipped(Buffer.byteLength(payload));
    } else {
      written.delete(sessionId);
      const lines = await rowLinesOf(rows.messages);
      const { messages: _messages, ...fields } = rows;
      const after = await appendViewStep(file, lines, { fields, stamps: { ...(readyKey ? { readyKey } : {}), ...(origin ? { origin } : {}), ...(contentAt !== undefined ? { contentAt } : {}), savedAt }, digest });
      if (after) {
        // A rewind while this was appended: its delete already ran, and a step without its view says nothing.
        if (generation !== historyViewGeneration(sessionId)) { await fsp.unlink(stepsPathOf(file)).catch(() => {}); return; }
        heldRows.set(file, after);
        const id = viewIdOf(after.base, after.stepsBytes);
        noteWritten(sessionId, { digest, file: id, newest: newestId(inFile) });
        // The view was written now: the next start's gap and the prune go by the view file's own time.
        const at = new Date();
        await fsp.utimes(file, at, at).catch(() => {});
        await writeMeta(sessionId, { ...metaOf(view), view: id });
      } else {
        await fsp.mkdir(viewsDir(), { recursive: true });
        await fsp.writeFile(tmp, payload, 'utf-8');
        // Which file this write makes, read before the check below: nothing may wait between that check and the rename.
        const id = await baseIdOf(tmp);
        // A rewind while this was written: its delete already ran, so this must not bring the rows back.
        if (generation !== historyViewGeneration(sessionId)) { await fsp.unlink(tmp).catch(() => {}); return; }
        heldRows.delete(file);
        await fsp.rename(tmp, file);
        noteDiskWrite(file, Buffer.byteLength(payload));
        // The steps of the file before this one name that one: they count no more, only their room is left to free.
        await fsp.unlink(stepsPathOf(file)).catch(() => {});
        if (id) heldRows.set(file, { base: id, bytes: Buffer.byteLength(payload), steps: 0, stepsBytes: 0, hashes: lines.hashes });
        if (id) noteWritten(sessionId, { digest, file: id, newest: newestId(inFile) });
        // The meta follows its view: a route view clears a ready key the daemon gave an older one.
        await writeMeta(sessionId, { ...metaOf(view), ...(id ? { view: id } : {}) });
      }
    }
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    log.session.debug('history view write failed', { sessionId, error: err instanceof Error ? err.message : String(err) });
  }
  if (Date.now() - lastPruneAt > PRUNE_EVERY_MS) { lastPruneAt = Date.now(); void pruneHistoryViews(); }
}

/**
 * A view read from disk with what its `.meta` says now: a save of the same rows moved only the
 * `.meta` (flush), so the file's own `savedAt`, `contentAt` and ready key are those of its last
 * rewrite, and what a `tail` carries is as the last save had it. A view with no `.meta`, with one older than itself, or with one that names another
 * file than the one read (`file`: its inode and size) is taken as it is.
 */
function withMeta(view: HistoryViewSnapshot, meta: HistoryViewMeta | null, file: string): HistoryViewSnapshot {
  if (!meta || meta.view !== file || !(meta.savedAt >= view.savedAt)) return view;
  const { readyKey: _readyKey, origin: _origin, contentAt: _contentAt, ...rest } = meta.tail ? withViewTail(view, meta.tail) : view;
  return {
    ...rest,
    ...(meta.readyKey ? { readyKey: meta.readyKey, origin: 'ready' as const } : {}),
    ...(meta.contentAt !== undefined ? { contentAt: meta.contentAt } : {}),
    savedAt: meta.savedAt,
  };
}

/**
 * Parse shapes a first paint still shows: this one and the FIRST_PAINT_SHAPE_GRACE before it. A
 * view is only a picture until the full read replaces it, so one a parse change made slightly
 * wrong (a row the new parse hides, shown for a second) costs far less than an open with nothing
 * to show (2026-11-17: schema 14 -> 15 made 243 of 603 kept views unreadable at once, and every
 * remote host's daemon answered in the old shape until it updated). A newer schema (a downgrade) is
 * never shown; a same-schema answer of another parser version may be older or newer.
 */
export const FIRST_PAINT_SHAPE_GRACE = 2;
export function firstPaintShape(schema: unknown): boolean {
  return typeof schema === 'number' && Number.isInteger(schema)
    && schema <= HISTORY_CACHE_SCHEMA && schema >= HISTORY_CACHE_SCHEMA - FIRST_PAINT_SHAPE_GRACE;
}

/** The session's kept view: memory, else disk; null when none or written by a parse shape a first
 *  paint does not show (firstPaintShape). */
export async function readHistoryView(sessionId: string): Promise<HistoryViewSnapshot | null> {
  const hot = memory.get(sessionId) ?? leaving.get(sessionId);
  if (hot) { touchView(sessionId); return hot; }
  const generation = historyViewGeneration(sessionId);
  try {
    // The file's identity from the handle its text is read through: the `.meta` must name this file.
    const handle = await fsp.open(viewPath(sessionId), 'r');
    let text: string;
    let file: string;
    try {
      const st = await handle.stat();
      file = `${st.ino}:${st.size}`;
      text = await handle.readFile('utf-8');
    } finally { await handle.close(); }
    const stepped = await withSteps(viewPath(sessionId), file, JSON.parse(text) as Record<string, unknown>);
    const parsed = stepped.view as unknown as HistoryViewSnapshot & { schema: number };
    if (stepped.digest !== undefined) file = viewIdOf(file, stepped.got.stepsBytes);
    if (!firstPaintShape(parsed?.schema) || !Array.isArray(parsed.messages) || parsed.messages.length === 0) return null;
    const { schema: _schema, ...fromFile } = parsed;
    if (typeof fromFile.total !== 'number') return null;
    const view = withMeta(fromFile, await readMetaFile(sessionId), file);
    // A rewind while this read: these rows are cut, and memory must not keep them.
    if (generation !== historyViewGeneration(sessionId)) return null;
    // An older shape is shown, never kept in memory: flush() would write it back as this one.
    if (parsed.schema === HISTORY_CACHE_SCHEMA) remember(sessionId, view);
    touchView(sessionId);
    return view;
  } catch {
    return null;
  }
}

/** An open read this view: it is the last to go at a prune (ranked by mtime). Never awaited;
 *  at most once per TOUCH_EVERY_MS a session, so a column re-reading it costs no file op. */
const TOUCH_EVERY_MS = 10 * 60 * 1000;
const touchedAt = new Map<string, number>();
function touchView(sessionId: string): void {
  const now = Date.now();
  if (now - (touchedAt.get(sessionId) ?? 0) < TOUCH_EVERY_MS) return;
  touchedAt.delete(sessionId);
  touchedAt.set(sessionId, now);
  while (touchedAt.size > 2000) touchedAt.delete(touchedAt.keys().next().value as string);
  const at = new Date(now);
  void fsp.utimes(viewPath(sessionId), at, at).catch(() => { /* not written yet, or vanished */ });
}

/**
 * When the session's view was written and its ready key, without reading the view: memory, else
 * the `.meta` beside it. null when there is no view, or only one an older Walnut wrote (no meta).
 */
export async function readHistoryViewMeta(sessionId: string): Promise<HistoryViewMeta | null> {
  const hot = memory.get(sessionId) ?? leaving.get(sessionId);
  if (hot) return metaOf(hot);
  const meta = await readMetaFile(sessionId);
  if (!meta) return null;
  // A meta whose view is gone (pruned, deleted at a rewind) describes nothing.
  const files = await viewFileId(viewPath(sessionId));
  if (!files) return null;
  // The key of rows in the steps, beside other files (a copied or restored home: steps name their view
  // by its inode, so they do not count there): the view shown is older than that key, and is asked for again.
  if (meta.view?.includes('+') && meta.view !== files) {
    const { readyKey: _readyKey, ...rest } = meta;
    return rest;
  }
  return meta;
}

/** Forget the session's view: its parse became wrong without new bytes (a rewind). */
export async function deleteHistoryView(sessionId: string): Promise<void> {
  generations.set(sessionId, historyViewGeneration(sessionId) + 1);
  memory.delete(sessionId);
  written.delete(sessionId);
  leaving.delete(sessionId);
  heldRows.delete(viewPath(sessionId));
  viewWrites.drop(sessionId);
  try { await fsp.unlink(viewPath(sessionId)); } catch { /* already gone */ }
  try { await fsp.unlink(stepsPathOf(viewPath(sessionId))); } catch { /* none */ }
  try { await fsp.unlink(metaPath(sessionId)); } catch { /* already gone */ }
}

export interface ViewLimits { maxAgeMs?: number; maxFiles?: number; maxTotalBytes?: number; now?: number }

/** The view files (and, with `temps`, the temp files of writes) with their last use and size, a view's steps counted with it. Throws when there is no folder. */
async function viewFiles(temps: boolean): Promise<Array<{ file: string; mtimeMs: number; size: number }>> {
  const entries: Array<{ file: string; mtimeMs: number; size: number }> = [];
  for (const name of await fsp.readdir(viewsDir())) {
    if (!name.endsWith('.json') && !(temps && name.endsWith('.tmp'))) continue;
    const file = path.join(viewsDir(), name);
    try {
      const st = await fsp.stat(file);
      const steps = name.endsWith('.json') ? await fsp.stat(stepsPathOf(file)).catch(() => null) : null;
      entries.push({ file, mtimeMs: st.mtimeMs, size: st.size + (steps?.size ?? 0) });
    } catch { /* vanished */ }
  }
  return entries;
}

/**
 * How much of each limit stays free of views nobody asked to see. Of the byte budget never less
 * than one view at its largest (VIEW_MAX_BYTES): a prune leaves less than one view under the
 * budget, so a store just pruned has no room, whatever its views weigh.
 */
const ROOM_MARGIN = 1 / 16;

/** What the store can still take before a prune would drop a view for it. */
export interface HistoryViewsRoom {
  /** Views of a typical size it takes with ROOM_MARGIN of its limits left free: 0 when it is full. */
  views: number;
  /** When the least recently used view was last used (ms); null with no view. */
  oldestUsedMs: number | null;
}

/**
 * The room left in the store, for a writer that adds views nobody asked to see (the background
 * refresher's reconnect pass, history-ready-refresh.ts). A view it writes is the newest by last use,
 * so in a full store the prune drops the least recently used one for it.
 *
 * Why (2026-12-10): the store held 861 MB under a limit of 768 MB. Every start pruned the 115 least
 * recently used views, and the reconnect pass, which keeps a view of every session of the last 30
 * days on a remote host, fetched the same 115 back from the host and wrote them again, byte for
 * byte: 106 views and 53 MB in the three minutes after one start, about 24 MB of them over the
 * host's link, at every one of the day's restarts. Never throws: no folder is an empty store.
 */
export async function historyViewsRoom(opts: ViewLimits = {}): Promise<HistoryViewsRoom> {
  const maxFiles = opts.maxFiles ?? VIEW_MAX_FILES;
  const maxTotalBytes = opts.maxTotalBytes ?? VIEW_MAX_TOTAL_BYTES;
  const maxAgeMs = opts.maxAgeMs ?? VIEW_MAX_AGE_MS;
  const now = opts.now ?? Date.now();
  // A view past the age limit goes at the next prune whatever comes: it holds no room.
  const kept = (await viewFiles(false).catch(() => [])).filter((e) => now - e.mtimeMs <= maxAgeMs);
  const bytes = kept.reduce((n, e) => n + e.size, 0);
  const typical = kept.length ? Math.max(1, Math.ceil(bytes / kept.length)) : 512 * 1024;
  const byFiles = Math.floor(maxFiles * (1 - ROOM_MARGIN)) - kept.length;
  const byBytes = Math.floor((maxTotalBytes - Math.max(maxTotalBytes * ROOM_MARGIN, VIEW_MAX_BYTES) - bytes) / typical);
  return {
    views: Math.max(0, Math.min(byFiles, byBytes)),
    oldestUsedMs: kept.length ? kept.reduce((m, e) => Math.min(m, e.mtimeMs), Infinity) : null,
  };
}

/**
 * Drop views older than `maxAgeMs`, then the least recently used (written or opened) past
 * `maxFiles` or past `maxTotalBytes` together. Never throws.
 */
export async function pruneHistoryViews(opts: ViewLimits = {}): Promise<number> {
  const maxAgeMs = opts.maxAgeMs ?? VIEW_MAX_AGE_MS;
  const maxFiles = opts.maxFiles ?? VIEW_MAX_FILES;
  const maxTotalBytes = opts.maxTotalBytes ?? VIEW_MAX_TOTAL_BYTES;
  const now = opts.now ?? Date.now();
  let removed = 0;
  try {
    const entries = await viewFiles(true);
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let bytes = 0;
    for (const [i, e] of entries.entries()) {
      bytes += e.size;
      if (i < maxFiles && bytes <= maxTotalBytes && now - e.mtimeMs <= maxAgeMs) continue;
      try { await fsp.unlink(e.file); removed++; } catch { /* vanished */ }
      if (!e.file.endsWith('.json')) continue;
      for (const beside of ['.meta', '.steps']) await fsp.unlink(e.file.slice(0, -'.json'.length) + beside).catch(() => {});
    }
    // A meta or steps left without their view (an older Walnut pruned the view) go too.
    for (const name of await fsp.readdir(viewsDir())) {
      if (!name.endsWith('.meta') && !name.endsWith('.steps')) continue;
      const view = path.join(viewsDir(), name.replace(/\.(?:meta|steps)$/, '.json'));
      try { await fsp.access(view); } catch { await fsp.unlink(path.join(viewsDir(), name)).catch(() => {}); }
    }
  } catch { /* no dir yet */ }
  return removed;
}

/** Tests: drop memory and pending writes. */
export function _resetHistoryViewsForTesting(): void {
  memory.clear();
  leaving.clear();
  touchedAt.clear();
  viewWrites.clear();
  generations.clear();
  written.clear();
  heldRows.clear();
  lastPruneAt = 0;
}

/** Every view that waits for its file is written now (the server's stop, and tests). Never throws. */
export async function flushHistoryViews(): Promise<void> {
  await viewWrites.flush();
}

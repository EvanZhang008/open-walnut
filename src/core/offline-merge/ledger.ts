/**
 * The applied-ops ledger (docs/plan/walnut-replica-servers-impl.md sections 3 and 5).
 *
 * Every client write carries an op id (`x-walnut-op-id`), and a host journal record
 * keeps it. The same user action can reach this server twice: a forward the Mac
 * answered too late (the client retried it, the replica journaled the retry), or a
 * web client retrying a timed-out write about 300 ms after it gave up, while the
 * first attempt is still in its handler. The ledger makes that one apply:
 *
 *   - durable rows `(hostKey, home, opId, rev)` with appliedAt and the outcome, in
 *     `WALNUT_HOME/cache/applied-ops.sqlite`, kept 30 days; written RIGHT AFTER an
 *     apply (there is no shared transaction with tasks.sqlite; a crash in between is
 *     harmless because every kind is idempotent on its own, section 5);
 *   - in-memory reservations `(hostKey, home, opId)` taken when a request arrives: a
 *     duplicate that arrives while the first is still running waits for the first
 *     answer and returns it, never applying again.
 *
 * The key carries the host: two journals both holding `v1-<hash>` style ids (or two
 * replicas minting the same id by chance) never shadow each other.
 *
 * A row says who wrote it (`source`: the HTTP middleware or a drain) and, for a direct
 * write, its route: a journaled retry of a write the Mac REFUSED over HTTP is lettered on
 * drain (its answer never reached the user), and the same id on another route is caught.
 * An answer naming a credential is never stored (a duplicate gets its status only), and
 * the file is owner-only. A second table keeps the ids this Mac re-minted for a host's
 * creates whose id was taken, so later records of that task follow it in every drain.
 */

import fs from 'node:fs';
import path from 'node:path';
import Database, { type Database as DatabaseType } from '../../lib/sqlite.js';
import { WALNUT_HOME } from '../../constants.js';
import { reopenIfWiped } from '../../lib/sqlite-wiped.js';
import { log } from '../../logging/index.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { readOffThread } from '../../lib/sqlite-read-worker.js';
import { backgroundTurn } from '../background-turns.js';
import { SECRET_KEYS } from '../../lib/secret-keys.js';

/** The host a write came through: a daemon's host key, or LOCAL_HOST for this server's own clients. */
export const LOCAL_HOST = 'local';
/** How long an applied op id is remembered. */
export const LEDGER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A stored HTTP answer larger than this keeps only its status (the duplicate gets a short body). */
const MAX_STORED_BODY = 16 * 1024;
// A JSON answer naming a secret key (src/lib/secret-keys.ts SECRET_KEYS) is never stored: a
// duplicate gets its status and a short body. A device pairing answers its live bearer token
// once, and the token itself is never kept anywhere (device-store.ts); the ledger must not
// become the place it is.

export interface LedgerKey {
  hostKey: string;
  home: string;
  opId: string;
  /** A journal record's rev (a coalesced save appends rev + 1); a direct write is rev 1. */
  rev?: number;
}

/**
 * What happened to an op: applied (or a no-op that equals applied), refused by this server, given up,
 * or cut: its request was still running when this server stopped (markOpsCutByStop), so it may have
 * applied in part, in full or not at all, and it is never run again under its id.
 */
export interface LedgerOutcome {
  outcome: 'applied' | 'refused' | 'given-up' | 'noop' | 'cut';
  /** The HTTP answer a direct write got, so a duplicate gets the same one. */
  status?: number;
  body?: string;
  contentType?: string;
  /** A short reason, for the log and the conflict letter. */
  detail?: string;
  /** Who recorded it: a direct HTTP write (the middleware) or a host drain. */
  source?: 'http' | 'drain';
  /** `METHOD /path` of the direct write, so the same id on another route is caught. */
  route?: string;
}

export interface LedgerEntry extends LedgerOutcome {
  appliedAt: number;
}

let db: DatabaseType | null = null;
let dbFile = '';
/** Rows kept in memory when the file cannot be opened: dedupe still works until a restart. */
const memoryRows = new Map<string, LedgerEntry>();

/**
 * The prune of rows past LEDGER_TTL_MS runs on a timer of its own, a small batch at a time, and
 * never inside a write. It ran in the first recordApplied after a start (and hourly after): one
 * DELETE of every row due, whose pages lie all over the 800 MB file (the key is a random op id),
 * held the loop thread for 1,803 ms on the Mac on 2026-12-12 (214 rows; 330 ms of it on the CPU,
 * the rest waiting for the disk), and the write's request with it. Every read treats a row past
 * the TTL as absent, so when it is deleted changes no answer. A batch is sized so it holds the
 * loop about PRUNE_STEP_TARGET_MS: halved after a slower one, doubled after a fast full one. Each
 * pass starts small again, because an hour later the rows' pages are no longer in memory (that
 * prune cost the Mac about 8 ms a row), and a batch stays at most PRUNE_BATCH_MAX rows (each row
 * reads about 11 pages of the table and its two indexes, so 8 rows read about 370 KB).
 *
 * Those pages are a month old, so the OS no longer caches them: the first batches after a start
 * held the Mac 104 to 114 ms (2026-12-12), where the same batch spends 3 ms of CPU on a copy of his
 * ledger whose pages are cached; it waits for the disk, one page at a time. So a worker thread
 * reads the next batches' rows first (runPruneStep), and the DELETE on the loop finds its pages in
 * the OS cache. The DELETE still picks its rows itself: the
 * read ahead is a hint, and a row it missed is only fetched the slow way.
 *
 * Each step runs in a background turn (core/background-turns.ts): a timer that came due while the
 * Mac slept fires at the wake with every other one, so after a wake the step waits for its turn,
 * and then reads ahead again (what it read before the sleep may be cold). 7 to 17 s after the wake
 * of 2026-12-15T06:29Z three batches held the loop 277, 251 and 22 ms, 1 to 2 ms of each on the CPU.
 */
const PRUNE_EVERY_MS = 60 * 60 * 1000;
/** The first pass, after the ledger opens: past the start's burst of requests. */
const PRUNE_START_DELAY_MS = 60_000;
/** Between two batches of one pass: the loop serves what queued meanwhile. */
const PRUNE_STEP_GAP_MS = 250;
/** After a failed batch (the file locked by another connection, a read error): try again later. */
const PRUNE_RETRY_MS = 5 * 60_000;
const PRUNE_STEP_TARGET_MS = 10;
const PRUNE_BATCH_FIRST = 2;
const PRUNE_BATCH_MAX = 8;
/** Rows read ahead at a time: about 8 batches of a pass. */
const PRUNE_READ_AHEAD_ROWS = 64;
/** Rows read on each side of a due row: a table leaf holds about 3 of his rows, so its neighbours' leaves. */
const PRUNE_READ_AHEAD_NEIGHBOURS = 8;
/** A read ahead that takes longer is given up (the batch fetches its pages itself). */
const PRUNE_READ_AHEAD_DEADLINE_MS = 30_000;
/** Rows of the pass the last read ahead covered that no batch has deleted yet. */
let readAheadRows = 0;
/** A read ahead of this pass failed: the rest of the pass reads none (a hung read would hold each batch for its deadline). */
let readAheadOff = false;
/** Bumped when the file changes (tests): a step that awaited across it stops. */
let ledgerGeneration = 0;
/** The step the timer runs now, for tests to await. */
let pruneRunning: Promise<unknown> | null = null;
let pruneTimer: ReturnType<typeof setTimeout> | null = null;
let pruneBatch = PRUNE_BATCH_FIRST;
/** A pass is under way: its next batch keeps the size the last one tuned. */
let pruneInPass = false;

/** The ledger file. Tests point it elsewhere with `_setLedgerFileForTesting`. */
function ledgerFile(): string {
  return dbFile || path.join(WALNUT_HOME, 'cache', 'applied-ops.sqlite');
}

function open(): DatabaseType | null {
  const file = ledgerFile();
  if (db) {
    db = reopenIfWiped(file, db, () => openLedger(file), (old) => old.close());
    return db;
  }
  try {
    db = openLedger(file);
    if (!pruneTimer) armPrune(PRUNE_START_DELAY_MS);
    return db;
  } catch (err) {
    log.web.error('applied-ops ledger: could not open its file; op ids are remembered in memory until a restart', {
      file, error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** Open the ledger file (open, and a test's reopen after a wipe). */
function openLedger(file: string): DatabaseType {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const handle = new Database(file);
  try {
    // Answers may name task content: owner-only, like the rest of WALNUT_HOME's caches.
    for (const f of [file, `${file}-wal`, `${file}-shm`]) { try { fs.chmodSync(f, 0o600); } catch { /* not there yet */ } }
    handle.pragma('journal_mode = WAL');
    handle.pragma('busy_timeout = 2000');
    handle.pragma('synchronous = NORMAL');
    handle.exec(`CREATE TABLE IF NOT EXISTS applied_ops (
      host_key TEXT NOT NULL, home TEXT NOT NULL, op_id TEXT NOT NULL, rev INTEGER NOT NULL,
      applied_at INTEGER NOT NULL, outcome TEXT NOT NULL,
      PRIMARY KEY (host_key, home, op_id, rev)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS applied_ops_at ON applied_ops (applied_at);
    CREATE INDEX IF NOT EXISTS applied_ops_op ON applied_ops (op_id);
    CREATE TABLE IF NOT EXISTS create_remap (
      host_key TEXT NOT NULL, home TEXT NOT NULL, minted TEXT NOT NULL, task_id TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (host_key, home, minted)
    ) WITHOUT ROWID;`);
    for (const f of [`${file}-wal`, `${file}-shm`]) { try { fs.chmodSync(f, 0o600); } catch { /* not there yet */ } }
    return handle;
  } catch (err) {
    try { handle.close(); } catch { /* the open failed anyway */ }
    throw err;
  }
}

function rowKey(k: LedgerKey): string {
  return JSON.stringify([k.hostKey, k.home, k.opId, k.rev ?? 1]);
}

/** The entry for this exact `(hostKey, home, opId, rev)`, or null. Expired rows read as absent. */
export function lookupApplied(key: LedgerKey, now = Date.now()): LedgerEntry | null {
  if (!key.opId) return null;
  const handle = open();
  if (!handle) {
    const hit = memoryRows.get(rowKey(key));
    return hit && now - hit.appliedAt < LEDGER_TTL_MS ? hit : null;
  }
  try {
    const row = handle.prepare('SELECT applied_at, outcome FROM applied_ops WHERE host_key = ? AND home = ? AND op_id = ? AND rev = ?')
      .get(key.hostKey, key.home, key.opId, key.rev ?? 1) as { applied_at: number; outcome: string } | undefined;
    if (!row || now - row.applied_at >= LEDGER_TTL_MS) return null;
    return { ...(JSON.parse(row.outcome) as LedgerOutcome), appliedAt: row.applied_at };
  } catch (err) {
    log.web.warn('applied-ops ledger: read failed; the op is treated as new', { ...key, error: err instanceof Error ? err.message : String(err) });
    return memoryRows.get(rowKey(key)) ?? null;
  }
}

/**
 * A host drain's row for this op id, any rev, under `hostKey` or, when it is omitted,
 * under ANY host. A client that sent an action through a replica (which journaled it, and
 * a drain applied it) and then retries it straight at this server arrives as LOCAL_HOST:
 * the middleware must still find that apply, or the action runs twice. Only drain rows:
 * an HTTP row is keyed by the host its request came through. Expired rows read as absent.
 */
export function lookupDrained(home: string, opId: string, hostKey?: string, now = Date.now()): LedgerEntry | null {
  if (!opId) return null;
  const pick = (rows: Array<{ hostKey: string; entry: LedgerEntry }>): LedgerEntry | null => {
    const names = hostKey === undefined ? null : journalNamesOf(hostKey);
    const hits = rows.filter((r) => (names === null || names.includes(r.hostKey)) && r.entry.source === 'drain' && now - r.entry.appliedAt < LEDGER_TTL_MS);
    return hits.sort((a, b) => b.entry.appliedAt - a.entry.appliedAt)[0]?.entry ?? null;
  };
  const fromMemory = (): LedgerEntry | null => pick([...memoryRows.entries()].flatMap(([k, entry]) => {
    const [h, hm, op] = JSON.parse(k) as [string, string, string];
    return hm === home && op === opId ? [{ hostKey: h, entry }] : [];
  }));
  const handle = open();
  if (!handle) return fromMemory();
  try {
    const rows = handle.prepare('SELECT host_key, applied_at, outcome FROM applied_ops WHERE op_id = ? AND home = ?')
      .all(opId, home) as Array<{ host_key: string; applied_at: number; outcome: string }>;
    return pick(rows.map((r) => ({ hostKey: r.host_key, entry: { ...(JSON.parse(r.outcome) as LedgerOutcome), appliedAt: r.applied_at } }))) ?? fromMemory();
  } catch (err) {
    log.web.warn('applied-ops ledger: read failed; the op is treated as new', { home, opId, error: err instanceof Error ? err.message : String(err) });
    return fromMemory();
  }
}

/**
 * Record an op as applied (or refused / given up). Called right after the apply. Never throws.
 * Answers false when the row is kept only in this process's memory (the file could not be opened or
 * written): it is gone with the process.
 */
export function recordApplied(key: LedgerKey, outcome: LedgerOutcome, now = Date.now()): boolean {
  if (!key.opId) return false;
  const stored: LedgerOutcome = { ...outcome };
  if (stored.body !== undefined && (stored.body.length > MAX_STORED_BODY || SECRET_KEYS.test(stored.body))) delete stored.body;
  const handle = open();
  if (!handle) {
    memoryRows.set(rowKey(key), { ...stored, appliedAt: now });
    return false;
  }
  try {
    handle.prepare('INSERT OR REPLACE INTO applied_ops (host_key, home, op_id, rev, applied_at, outcome) VALUES (?, ?, ?, ?, ?, ?)')
      .run(key.hostKey, key.home, key.opId, key.rev ?? 1, now, JSON.stringify(stored));
    return true;
  } catch (err) {
    log.web.warn('applied-ops ledger: write failed; kept in memory', { ...key, error: err instanceof Error ? err.message : String(err) });
    memoryRows.set(rowKey(key), { ...stored, appliedAt: now });
    return false;
  }
}

function armPrune(delayMs: number): void {
  if (pruneTimer) clearTimeout(pruneTimer);
  pruneTimer = setTimeout(() => {
    pruneTimer = null;
    if (!pruneInPass) { pruneBatch = PRUNE_BATCH_FIRST; readAheadRows = 0; readAheadOff = false; }
    const generation = ledgerGeneration;
    const run = pruneStepInTurn(generation).catch((err): 'failed' => {
      // An open that threw (a wiped file's reopen): pruning tries again later, never stops for good.
      log.web.warn('applied-ops ledger: a prune step failed; it runs again later', { error: err instanceof Error ? err.message : String(err) });
      return 'failed';
    }).then((left) => {
      if (generation !== ledgerGeneration) return;
      // A leader switch stopped this home's writes: the prune waits for the next hour (or the next open).
      if (left === 'stopped') { pruneInPass = false; armPrune(PRUNE_EVERY_MS); return; }
      pruneInPass = left === 'more';
      armPrune(left === 'more' ? PRUNE_STEP_GAP_MS : left === 'failed' ? PRUNE_RETRY_MS : PRUNE_EVERY_MS);
    });
    pruneRunning = run;
    void run.finally(() => { if (pruneRunning === run) pruneRunning = null; });
  }, delayMs);
  pruneTimer.unref?.();
}

/** One step in its background turn: at once outside a wake window, after its wait in one. */
async function pruneStepInTurn(generation: number): Promise<'more' | 'done' | 'failed' | 'stopped'> {
  const turn = backgroundTurn('applied-ops-prune');
  const held = typeof turn !== 'function';
  const release = typeof turn === 'function' ? turn : await turn;
  if (!release || homeWritesStopped() || generation !== ledgerGeneration) { release?.(); return 'stopped'; }
  try {
    // It waited out a wake: the pass starts small again and reads its rows ahead again.
    if (held) { pruneBatch = PRUNE_BATCH_FIRST; readAheadRows = 0; }
    return await runPruneStep();
  } finally {
    release();
  }
}

/**
 * The rows the next batches delete, read on a worker: their table, index and overflow pages, and
 * each key's neighbours in the table and the op index, and the time index past them (a delete of a
 * key an interior page holds moves its neighbour up from a leaf, and an emptied leaf is merged with
 * the one beside it).
 */
const READ_AHEAD_SQL = `SELECT sum(length(a.outcome)) AS bytes,
  sum((SELECT count(*) FROM applied_ops AS o INDEXED BY applied_ops_op WHERE o.op_id = a.op_id)) AS ops,
  sum((SELECT sum(n.rev) FROM (SELECT b.rev FROM applied_ops AS b WHERE b.host_key = a.host_key AND b.home = a.home AND b.op_id < a.op_id
    ORDER BY b.op_id DESC LIMIT ${PRUNE_READ_AHEAD_NEIGHBOURS}) AS n)) AS before,
  sum((SELECT sum(n.rev) FROM (SELECT b.rev FROM applied_ops AS b WHERE b.host_key = a.host_key AND b.home = a.home AND b.op_id > a.op_id
    ORDER BY b.op_id LIMIT ${PRUNE_READ_AHEAD_NEIGHBOURS}) AS n)) AS after,
  count((SELECT o.op_id FROM applied_ops AS o INDEXED BY applied_ops_op WHERE o.op_id < a.op_id ORDER BY o.op_id DESC LIMIT 1)) AS op_before,
  count((SELECT o.op_id FROM applied_ops AS o INDEXED BY applied_ops_op WHERE o.op_id > a.op_id ORDER BY o.op_id LIMIT 1)) AS op_after,
  (SELECT count(*) FROM (SELECT 1 FROM applied_ops INDEXED BY applied_ops_at ORDER BY applied_at LIMIT ?2 + 256)) AS at_ahead
  FROM applied_ops AS a WHERE (a.host_key, a.home, a.op_id, a.rev) IN
  (SELECT host_key, home, op_id, rev FROM applied_ops WHERE applied_at < ?1 ORDER BY applied_at LIMIT ?2)`;

/**
 * One batch of the prune as its timer runs it: the rows of the next batches read ahead on a worker
 * when the last read ahead is used up, then pruneLedgerStep on the loop. `stopped`: this home's
 * writes stopped (a leader switch), or the ledger changed file, before the batch ran.
 */
export async function runPruneStep(): Promise<'more' | 'done' | 'failed' | 'stopped'> {
  if (homeWritesStopped()) return 'stopped';
  const handle = open();
  if (!handle) return 'failed';
  if (readAheadRows < pruneBatch && !readAheadOff) {
    const generation = ledgerGeneration;
    try {
      readAheads++;
      await readAhead(handle, Date.now() - LEDGER_TTL_MS);
      readAheadRows = PRUNE_READ_AHEAD_ROWS;
    } catch (err) {
      // This batch and the rest of the pass fetch their own pages, as before.
      readAheadRows = 0;
      readAheadOff = true;
      log.web.warn('applied-ops ledger: the prune\'s read ahead failed; this pass reads none', { error: err instanceof Error ? err.message : String(err) });
    }
    if (generation !== ledgerGeneration || homeWritesStopped()) return 'stopped';
  }
  return pruneLedgerStep();
}

const readAheadOffThread = (handle: DatabaseType, cutoff: number): Promise<unknown> =>
  readOffThread(handle, [{ sql: READ_AHEAD_SQL, args: [cutoff, PRUNE_READ_AHEAD_ROWS] }], { deadlineMs: PRUNE_READ_AHEAD_DEADLINE_MS });
let readAhead = readAheadOffThread;
let readAheads = 0;

/** Tests: replace the read ahead (null: the worker's), and how many ran. */
export function _setPruneReadAheadForTesting(fn: ((handle: DatabaseType, cutoff: number) => Promise<unknown>) | null): void {
  readAhead = fn ?? readAheadOffThread;
}
export const _pruneReadAheadsForTesting = (): number => readAheads;

/** Tests: cancel the prune's timer (a drive that runs the steps itself). */
export function _stopPruneTimerForTesting(): void {
  if (pruneTimer) clearTimeout(pruneTimer);
  pruneTimer = null;
}

/** Tests: the prune step the timer runs now, settled. */
export async function _pruneSettledForTesting(): Promise<void> {
  while (pruneRunning) await pruneRunning;
}

/**
 * One batch of the prune: the oldest rows past the TTL, at most the current batch size, and the
 * re-minted ids past it once no op row is due. `more`: rows are still due.
 */
export function pruneLedgerStep(now = Date.now()): 'more' | 'done' | 'failed' {
  const handle = open();
  if (!handle) return 'failed';
  const cutoff = now - LEDGER_TTL_MS;
  const limit = pruneBatch;
  const started = performance.now();
  let deleted: number;
  try {
    // The rows by their applied_at index, deleted by their key (a WITHOUT ROWID table has no rowid).
    deleted = handle.prepare(`DELETE FROM applied_ops WHERE (host_key, home, op_id, rev) IN
      (SELECT host_key, home, op_id, rev FROM applied_ops WHERE applied_at < ? ORDER BY applied_at LIMIT ?)`).run(cutoff, limit).changes;
    // A few rows at most (a host's creates whose id was taken): no batches.
    if (deleted < limit) handle.prepare('DELETE FROM create_remap WHERE at < ?').run(cutoff);
  } catch (err) {
    log.web.warn('applied-ops ledger: prune failed; it runs again later', { error: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
  const ms = performance.now() - started;
  readAheadRows = Math.max(0, readAheadRows - deleted);
  if (ms > PRUNE_STEP_TARGET_MS) pruneBatch = Math.max(1, Math.floor(pruneBatch / 2));
  else if (deleted === limit && ms < PRUNE_STEP_TARGET_MS / 2) pruneBatch = Math.min(PRUNE_BATCH_MAX, pruneBatch * 2);
  return deleted < limit ? 'done' : 'more';
}

// -- Re-minted create ids (hostKey, home, minted id) -> the id this server gave the task --

/** Rows kept in memory when the file cannot be opened. */
const memoryRemap = new Map<string, string>();

/**
 * Remember that a task a host created while away (id `minted`) is `taskId` here: its id
 * was taken. Durable, so a later drain (after a stop, a restart) routes the host's later
 * records of that task to it, never to the task that owned the id. Throws when the row
 * cannot be written: the create must not be applied without it.
 */
export function recordRemap(hostKey: string, home: string, minted: string, taskId: string, now = Date.now()): void {
  const handle = open();
  const k = JSON.stringify([hostKey, home, minted]);
  if (!handle) { memoryRemap.set(k, taskId); return; }
  handle.prepare('INSERT OR REPLACE INTO create_remap (host_key, home, minted, task_id, at) VALUES (?, ?, ?, ?, ?)')
    .run(hostKey, home, minted, taskId, now);
}

/** The id this server gave a host's created task whose id `minted` was taken, or undefined. */
export function lookupRemap(hostKey: string, home: string, minted: string): string | undefined {
  // A drain under another name of the same daemon may have made it (journalNamesOf).
  for (const name of journalNamesOf(hostKey)) {
    const hit = lookupRemapUnder(name, home, minted);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function lookupRemapUnder(hostKey: string, home: string, minted: string): string | undefined {
  const k = JSON.stringify([hostKey, home, minted]);
  const handle = open();
  if (!handle) return memoryRemap.get(k);
  try {
    const row = handle.prepare('SELECT task_id FROM create_remap WHERE host_key = ? AND home = ? AND minted = ?')
      .get(hostKey, home, minted) as { task_id: string } | undefined;
    return row?.task_id ?? memoryRemap.get(k);
  } catch {
    return memoryRemap.get(k);
  }
}

// -- In-flight reservations (hostKey, home, opId) --

interface Reservation {
  done: Promise<LedgerOutcome | null>;
  resolve: (o: LedgerOutcome | null) => void;
  /** Resolves when its handler ended (`finish`), also after `release` already freed the id. */
  ended: Promise<void>;
  key: LedgerKey;
  /** A direct write's `METHOD /path` (the op-id middleware, a plugin backend's write): marked cut at a stop. */
  route?: string;
}
const inFlight = new Map<string, Reservation>();
/**
 * Direct writes whose id was freed while their handler still runs (`release`: the op-id middleware's
 * orphan timer, a client gone for ORPHAN_RELEASE_MS): a copy may run now, but a stop still marks this
 * one cut, unless a copy's answer was recorded first.
 */
const freedRunning = new Set<Reservation>();

function flightKey(k: LedgerKey): string {
  return JSON.stringify([k.hostKey, k.home, k.opId]);
}

/**
 * Take the op for this caller. `owner: true`: run it, then `finish(outcome)` (null when
 * nothing was applied and a retry may apply it). `owner: false`: another request with
 * the same id is running; `wait` resolves with its outcome (null when it applied nothing).
 */
export type Reserved =
  | {
    owner: true;
    finish: (outcome: LedgerOutcome | null) => void;
    /** Free the id for a copy while the handler still runs (waiters hear null); `finish` still ends it. */
    release: () => void;
  }
  | { owner: false; wait: Promise<LedgerOutcome | null> };

export function reserveOp(key: LedgerKey, opts: { route?: string } = {}): Reserved {
  const k = flightKey(key);
  const running = inFlight.get(k);
  if (running) return { owner: false, wait: running.done };
  let resolve!: (o: LedgerOutcome | null) => void;
  const done = new Promise<LedgerOutcome | null>((r) => { resolve = r; });
  let end!: () => void;
  const ended = new Promise<void>((r) => { end = r; });
  const res: Reservation = { done, resolve, ended, key: { ...key }, ...(opts.route ? { route: opts.route } : {}) };
  inFlight.set(k, res);
  let finished = false;
  let released = false;
  return {
    owner: true,
    finish: (outcome) => {
      freedRunning.delete(res);
      end();
      if (finished) return;
      finished = true;
      if (inFlight.get(k) === res) inFlight.delete(k);
      resolve(outcome);
    },
    release: () => {
      if (finished || released) return;
      released = true;
      if (inFlight.get(k) === res) inFlight.delete(k);
      if (res.route) freedRunning.add(res);
      resolve(null);
    },
  };
}

/**
 * Wait up to `ms` for every write with an op id still running in this process to record its answer
 * (a handover's `released` waits for it: the reservation is this process's own, so a write the new
 * server is asked again would run there a second time). A write whose id was freed while its handler
 * still runs (`release`, its client gone) counts too: until it ends, only this process's exit marks
 * it cut, and a `released` would let the new server serve before that mark exists. Answers how many
 * still run.
 */
export async function settleOpsInFlight(ms: number): Promise<number> {
  if (inFlight.size === 0 && freedRunning.size === 0) return 0
  let timer: ReturnType<typeof setTimeout> | null = null
  await Promise.race([
    Promise.allSettled([...[...inFlight.values()].map((r) => r.done), ...[...freedRunning].map((r) => r.ended)]),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) }),
  ])
  if (timer) clearTimeout(timer)
  return inFlight.size + freedRunning.size
}

/** What a write still running when this server stopped is answered on every later copy of its id. */
export const CUT_BY_STOP_DETAIL = 'the server stopped while this write was still running: it may have been applied in part, in full or not at all, and it is not run again under this op id';

/** What a stop's mark did: rows written to the ledger file, and marks it could keep only in memory (lost). */
export interface CutMarks { marked: number; notKept: number }

/**
 * Record every direct write still running in this process as `cut` (the process is about to end:
 * markOpsCutOnExit calls it in an exit listener, after the stop's settle). Its handler may already have
 * changed the home, and its answer was never recorded: without this row a resend of its op id to the
 * next server of this home (a client's retry after the reset, a replica's journaled copy) would run it
 * a second time. Only reservations that name a route (the op-id middleware, a plugin backend's write)
 * are marked, also one whose id was freed while it ran (`release`): a host drain records its op after
 * the apply and acks the record only then, and every drained kind is idempotent on its own
 * (section 5). Synchronous, so it can run in an exit listener; never throws. A mark the ledger could
 * not write (the file would not open, or its write failed) is kept only in memory and is gone with the
 * process: counted in `notKept`, so the exit trace says so.
 *
 * Not covered: a process killed outright (SIGKILL, a crash of the runtime) runs no exit listener; and a
 * leader switch's stop: the mark lands in this machine's ledger after the switch's last copy of the
 * home, so the new leader on the other machine does not hold it, and a resend of the id there runs it.
 */
export function markOpsCutByStop(now = Date.now()): CutMarks {
  const out: CutMarks = { marked: 0, notKept: 0 };
  for (const r of [...inFlight.values(), ...freedRunning]) {
    if (!r.route) continue;
    try {
      // Never over an answer the same id already recorded (a finished copy under the same key).
      if (lookupApplied(r.key, now)) continue;
      if (recordApplied(r.key, { outcome: 'cut', source: 'http', route: r.route, detail: CUT_BY_STOP_DETAIL }, now)) out.marked++;
      else out.notKept++;
    } catch { out.notKept++; }
  }
  return out;
}

/** The exit trace's line for a stop's marks, or null when there was none. */
export function cutMarksTraceLine(m: CutMarks): string | null {
  if (m.marked === 0 && m.notKept === 0) return null;
  const parts: string[] = [];
  if (m.marked > 0) parts.push(`${m.marked} write(s) with an op id still running were marked cut; a resend of one is refused`);
  if (m.notKept > 0) parts.push(`${m.notKept} such write(s) could not be marked in the ledger file (kept in memory only, lost with this exit): a resend of one may run it again`);
  return parts.join('; ');
}

let cutOnExit = false;

/**
 * Mark the writes still running as cut when this process ends, on every exit path (a handover's stop
 * past its settle, a stop's bail, any process.exit): an exit listener runs synchronously before the
 * process is gone, and the next server serves only after that (a handover with a write still running
 * sends no `released`, and takeover.ts waits for this process to exit). Installed once per process by
 * startServer (web/server.ts); `onTrace` gets the exit trace's line, when there is one.
 */
export function markOpsCutOnExit(onTrace?: (line: string) => void): void {
  if (cutOnExit) return;
  cutOnExit = true;
  process.on('exit', () => {
    let line: string | null = null;
    try { line = cutMarksTraceLine(markOpsCutByStop()); } catch { /* an exit never fails on it */ }
    if (line) { try { onTrace?.(line); } catch { /* best-effort */ } }
  });
}

/** Is a request with this op id running right now? */
export function opInFlight(key: LedgerKey): boolean {
  return inFlight.has(flightKey(key));
}

/** One write recorded or running under an op id that starts with a call's id (src/lib/op-call-id.ts writeOpId). */
export interface CallWrite {
  opId: string;
  hostKey: string;
  /** `running`: its request has not answered yet. */
  state: 'recorded' | 'running';
  entry?: LedgerEntry;
}

/**
 * Every write of one op call: the rows whose op id starts with `<callId>-` under `home`
 * (any host), and the requests with such an id still running. What `op_result` reads
 * when the call itself is not (or no longer) in memory. Expired rows read as absent.
 */
export function writesOfCall(home: string, callId: string, now = Date.now()): CallWrite[] {
  const prefix = `${callId}-`;
  const out: CallWrite[] = [];
  const seen = new Set<string>();
  const push = (hostKey: string, opId: string, entry: LedgerEntry): void => {
    const k = `${hostKey}\u0000${opId}`;
    if (seen.has(k) || now - entry.appliedAt >= LEDGER_TTL_MS) return;
    seen.add(k);
    out.push({ opId, hostKey, state: 'recorded', entry });
  };
  const handle = open();
  if (handle) {
    try {
      // A range on op_id, so the op_id index answers it (a LIKE would scan the table).
      const rows = handle.prepare('SELECT host_key, op_id, applied_at, outcome FROM applied_ops WHERE op_id >= ? AND op_id < ? AND home = ? LIMIT 200')
        .all(prefix, `${callId}.`, home) as Array<{ host_key: string; op_id: string; applied_at: number; outcome: string }>;
      for (const r of rows) push(r.host_key, r.op_id, { ...(JSON.parse(r.outcome) as LedgerOutcome), appliedAt: r.applied_at });
    } catch (err) {
      log.web.warn('applied-ops ledger: read of a call\'s writes failed', { callId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const [k, entry] of memoryRows) {
    const [h, hm, op] = JSON.parse(k) as [string, string, string];
    if (hm === home && op.startsWith(prefix)) push(h, op, entry);
  }
  for (const k of inFlight.keys()) {
    const [h, hm, op] = JSON.parse(k) as [string, string, string];
    if (hm === home && op.startsWith(prefix) && !seen.has(`${h}\u0000${op}`)) out.push({ opId: op, hostKey: h, state: 'running' });
  }
  return out.sort((a, b) => (a.entry?.appliedAt ?? Infinity) - (b.entry?.appliedAt ?? Infinity));
}

/** Tests only: point the ledger at a file (or back to the default) and forget everything in memory. */
export function _setLedgerFileForTesting(file: string | null): void {
  try { db?.close(); } catch { /* closed */ }
  db = null;
  dbFile = file ?? '';
  memoryRows.clear();
  memoryRemap.clear();
  if (pruneTimer) clearTimeout(pruneTimer);
  pruneTimer = null;
  pruneBatch = PRUNE_BATCH_FIRST;
  pruneInPass = false;
  readAheadRows = 0;
  readAheadOff = false;
  ledgerGeneration++;
  for (const r of inFlight.values()) r.resolve(null);
  inFlight.clear();
  freedRunning.clear();
  journalGroups.clear();
}

// -- A journaled record's op, wherever its direct write was recorded --

/**
 * The keys a journaled record's op id may already be recorded under: its host's, and this
 * server's own clients' (LOCAL_HOST). The op-id middleware keys a forwarded write by the
 * host its socket is tagged with (`tagForwardedSocket(socket, conn.hostKey)`, the forward
 * lane's contract, with exactly the daemon connection's hostKey the drain uses); a forward
 * on a socket nobody tagged is recorded under LOCAL_HOST, and the drain must still find it
 * there, or the forward and its journaled retry both apply.
 */
export function journaledKeys(key: LedgerKey): LedgerKey[] {
  if (key.hostKey === LOCAL_HOST) return [key];
  // Every name of the daemon whose journal it is (noteSameJournal): another link to it may have
  // drained the record under its own name first, and its ack was lost or not sent yet.
  return [key, ...journalNamesOf(key.hostKey).filter((h) => h !== key.hostKey).map((hostKey) => ({ ...key, hostKey })), { ...key, hostKey: LOCAL_HOST }];
}

/**
 * The host names that reach one daemon, and so drain its one journal (src/providers/daemon-connection.ts
 * names them from the daemon's own word before each drain). A row or a remap one of them recorded
 * counts for all. 2026-11-23: `newdev` and `clouddev`, one machine, drained one journal under each
 * name in turn: a record the first applied whose ack was lost would have run again under the second.
 */
const journalGroups = new Map<string, readonly string[]>();

/** Record that these names reach one daemon's journal (each drain says so again). */
export function noteSameJournal(names: readonly string[]): void {
  const group = [...new Set(names.filter((n) => typeof n === 'string' && n && n !== LOCAL_HOST))];
  if (group.length < 2) { for (const n of group) journalGroups.delete(n); return; }
  for (const n of group) journalGroups.set(n, group);
}

/** Every name the journal drained under `hostKey` goes by, `hostKey` first. */
export function journalNamesOf(hostKey: string): readonly string[] {
  const group = journalGroups.get(hostKey);
  return group ? [hostKey, ...group.filter((h) => h !== hostKey)] : [hostKey];
}

/** The ledger entry of a journaled record's op under any of its keys, or null. */
export function lookupJournaled(key: LedgerKey, now = Date.now()): LedgerEntry | null {
  for (const k of journaledKeys(key)) {
    const hit = lookupApplied(k, now);
    if (hit) return hit;
  }
  return null;
}

/** Take a journaled record's op under every key: owner only when none is running. */
export function reserveJournaled(key: LedgerKey): Reserved {
  const taken: Array<Extract<Reserved, { owner: true }>> = [];
  for (const k of journaledKeys(key)) {
    const r = reserveOp(k);
    if (!r.owner) {
      for (const t of taken) t.finish(null);
      return r;
    }
    taken.push(r);
  }
  return { owner: true, finish: (outcome) => { for (const t of taken) t.finish(outcome); }, release: () => { for (const t of taken) t.release(); } };
}

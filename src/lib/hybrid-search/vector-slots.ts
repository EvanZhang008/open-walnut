/**
 * Where a doc's vector rows sit (doc_vec.seq), so a vector whose passage did not change is never
 * written again (2026-12-19).
 *
 * Why: a doc past its passage cap (a working session at the 50 KB body cap or the 40-passage cap,
 * a `spread` note past the cap) loses passages at the front or in the stride and gains new ones at
 * the end, so every kept passage moves to a new position. With seq = position, each change wrote
 * every kept vector again at its new seq: measured on made-up sessions at real size
 * (tests/lib/hybrid-search-resync-writes.test.ts), 35 of a session's 39 vectors were kept and all of
 * them rewritten, 45 of the 121 pages one changed turn wrote to the index, each vector a 1 KB row on
 * an overflow page of its own.
 *
 * The layout. Seq 0 is the digest, written last, as before: its presence still means "fully
 * vectored". Every other row is either
 *   - POSITIONAL: at seq p, the embedding of passage p (every row an older build wrote), or
 *   - a SLOT row: at a seq >= slotBase(n), any of the doc's passages, named by its pkey.
 * A vector that would move goes to a slot row once, and stays there through later changes while
 * its passage is still in the doc. A doc whose passages only grow at the end stays positional.
 *
 * Why slots start at slotBase (not at any free seq): a build from before this file reads a row's
 * seq as its position (the last release's reuse and backfill resume, vector-reuse.ts before
 * 2026-12-14). A row at seq >= n, where n is the passage count, tells such a build the layout is
 * not positional: its reuse drops the doc's vectors (they are embedded again), and its resume
 * embeds every position and deletes seq >= n at the end. A permuted layout inside 0..n-1 would
 * instead be read as the wrong vector for each passage, silently. So a row below slotBase is
 * always at its own position, and slotBase is never below n.
 */

import { MAX_CHUNKS_PER_DOC } from './chunk.js';
import { ZERO_VEC_SQL, type SearchDb } from './db.js';
import type { Statement } from '../sqlite.js';

/** The first slot seq for a doc of `passages` passages: never below the passage count. */
export function slotBase(passages: number): number {
  return Math.max(MAX_CHUNKS_PER_DOC, passages);
}

/**
 * Which stored rows hold which passages of `keys` (the doc's passage keys by position, digest at 0):
 * position -> row. A row below slotBase holds its own position only: by its pkey, or, for a row
 * without one and `keylessIsPositional`, by its seq (rows of the doc's current text: every vector
 * write checks the content hash, writer.ts). A slot row holds the first position with its pkey that
 * no positional row holds. A row that holds nothing (a positional row of another passage, a slot
 * row or an old text's row without a key, a zero marker) is left out.
 */
export function coveredPositions<R extends HeldRow>(rows: readonly R[], keys: readonly string[], keylessIsPositional = true): Map<number, R> {
  const out = new Map<number, R>();
  const base = slotBase(keys.length);
  const slots = new Map<string, R[]>();
  for (const row of rows) {
    if (row.zero ?? isZeroVector(row.vec!)) continue;
    if (row.seq < base) {
      const key = row.pkey ?? (keylessIsPositional ? keys[row.seq] : undefined);
      if (row.seq < keys.length && key === keys[row.seq]) out.set(row.seq, row);
    } else if (row.pkey) {
      const list = slots.get(row.pkey);
      if (list) list.push(row); else slots.set(row.pkey, [row]);
    }
  }
  // The digest is only ever at seq 0.
  for (let p = 1; p < keys.length; p++) {
    if (out.has(p)) continue;
    const row = slots.get(keys[p]!)?.shift();
    if (row) out.set(p, row);
  }
  return out;
}

/** A stored row as the layout reads it: its vector, or only whether it is the zero marker. */
export interface HeldRow { seq: number; pkey: string | null; vec?: Uint8Array; zero?: boolean }

/** The quarantine and empty-doc marker (an all-zero vector): never a passage's vector, never carried over. */
export function isZeroVector(vec: Uint8Array): boolean {
  for (let i = 0; i < vec.length; i++) if (vec[i] !== 0) return false;
  return true;
}

/** Slot seqs from slotBase(n) up that `taken` does not hold, lowest first. */
function freeSlots(passages: number, taken: Set<number>): () => number {
  let next = slotBase(passages);
  return () => {
    while (taken.has(next)) next++;
    taken.add(next);
    return next++;
  };
}

export interface SlotPlan {
  /** The doc's rows after the change: the rows that stay exactly as stored, and the rows to write. */
  rows: Array<{ seq: number; vec: Uint8Array; pkey: string }>;
  /** Positions that got a vector (kept or placed), seq 0 included. */
  kept: number;
  /** Every position has one, seq 0 included. */
  complete: boolean;
  /** Keys of the vectors the new layout holds. */
  placed: Set<string>;
}

/**
 * The rows a changed doc keeps (upsert, vector-reuse.ts): `stored` its rows before the change,
 * `keys` its new passage keys, `reuse` the vectors it can give them by key (its stored ones and its
 * spares). Rows describe the doc's OLD text, so a row without a key holds nothing here (its vector,
 * keyed by the old text's split, is in `reuse`). A row that still holds a passage stays where it is. A vector that would move from a
 * stored row of the doc goes to a slot; one from a spare (or a row without a key) goes to its
 * position when the doc holds no slot row, else to a slot. Seq 0 is placed only when every
 * position is, as before.
 */
export function planChangedRows(
  stored: readonly VecRow[],
  keys: readonly string[],
  reuse: ReadonlyMap<string, Uint8Array>,
): SlotPlan {
  const n = keys.length;
  const covered = coveredPositions(stored, keys, false);
  const rows: SlotPlan['rows'] = [];
  const placed = new Set<string>();
  const taken = new Set<number>();
  for (const [p, row] of covered) {
    if (p === 0) continue;
    rows.push({ seq: row.seq, vec: row.vec, pkey: keys[p]! });
    taken.add(row.seq);
    placed.add(keys[p]!);
  }
  const storedKeys = new Set<string>();
  for (const row of stored) if (row.pkey) storedKeys.add(row.pkey);
  const slotted = rows.some((r) => r.seq >= slotBase(n));
  const slot = freeSlots(n, taken);
  let complete = n > 0;
  for (let p = 1; p < n; p++) {
    if (covered.has(p)) continue;
    const key = keys[p]!;
    const vec = reuse.get(key);
    if (!vec) { complete = false; continue; }
    // Moved from a stored row: the doc shifts, so a slot keeps it from moving again next time.
    const seq = slotted || storedKeys.has(key) ? slot() : p;
    taken.add(seq);
    rows.push({ seq, vec, pkey: key });
    placed.add(key);
  }
  if (complete) {
    const digest = covered.get(0)?.vec ?? reuse.get(keys[0]!);
    if (digest) {
      rows.push({ seq: 0, vec: digest, pkey: keys[0]! });
      placed.add(keys[0]!);
    } else {
      complete = false;
    }
  }
  return { rows, kept: rows.length, complete, placed };
}

export interface ResumePlan {
  /** Rows to write (seq, vec, key). */
  writes: Array<{ seq: number; vec: Uint8Array; pkey: string | null }>;
  /** Every position holds a vector after the writes, seq 0 included. */
  complete: boolean;
  /** Seqs of stored rows that hold no passage, to drop once complete. */
  drops: number[];
}

/**
 * The backfill's resumable write (writer.ts writeVectorsResumable) under this layout: `vectors` by
 * position, for positions no stored row holds. A new vector goes to its position, or to a slot when
 * the doc already holds slot rows (it shifts). Seq 0 is written only once every other position is
 * held; then the rows that hold nothing go.
 */
export function planResumedRows(
  stored: readonly HeldRow[],
  keys: readonly string[],
  vectors: ReadonlyMap<number, Uint8Array>,
): ResumePlan {
  const n = keys.length;
  const covered = coveredPositions(stored, keys);
  // The seqs of the rows that hold a passage, then of the rows written: the rest go once complete.
  const held = new Set<number>();
  for (const [p, row] of covered) if (p !== 0) held.add(row.seq);
  const base = slotBase(n);
  const slotted = [...covered.entries()].some(([p, row]) => p !== 0 && row.seq >= base);
  const slot = freeSlots(n, held);
  const writes: ResumePlan['writes'] = [];
  for (const [p, vec] of vectors) {
    if (p <= 0 || p >= n || covered.has(p)) continue;
    const seq = slotted ? slot() : p;
    held.add(seq);
    writes.push({ seq, vec, pkey: keys[p] ?? null });
    covered.set(p, { seq, pkey: keys[p] ?? null, zero: false });
  }
  let complete = n > 0;
  for (let p = 1; p < n; p++) if (!covered.has(p)) { complete = false; break; }
  const digest = vectors.get(0);
  if (!complete || !digest) return { writes, complete: false, drops: [] };
  writes.push({ seq: 0, vec: digest, pkey: keys[0] ?? null });
  held.add(0);
  const drops = stored.filter((r) => !held.has(r.seq)).map((r) => r.seq);
  return { writes, complete: true, drops };
}

/** A stored vector row, as syncVecRows compares it. */
export interface VecRow { seq: number; vec: Uint8Array; pkey: string | null }

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;

/**
 * Make a doc's vector rows `want`, from `have` (its rows now), writing only the rows that change: a
 * row whose seq, vector and key all stay is not written. Runs inside the caller's transaction.
 */
function syncVecRows(
  stmts: { insert: Statement<unknown[]>; drop: Statement<unknown[]> },
  docId: number,
  have: readonly VecRow[],
  want: readonly VecRow[],
): void {
  const next = new Map(want.map((r) => [r.seq, r]));
  for (const row of have) {
    const w = next.get(row.seq);
    if (!w) { stmts.drop.run(docId, row.seq); continue; }
    if ((w.pkey ?? null) === (row.pkey ?? null) && sameBytes(w.vec, row.vec)) next.delete(row.seq);
  }
  for (const row of next.values()) stmts.insert.run(docId, row.seq, row.vec, row.pkey ?? null);
}

/** The doc_vec statements syncVecRows writes with, prepared once per connection. */
const vecStmts = new WeakMap<SearchDb, { read: Statement<unknown[]>; insert: Statement<unknown[]>; drop: Statement<unknown[]> }>();
function vecRowStmts(db: SearchDb) {
  let s = vecStmts.get(db);
  if (!s) {
    s = {
      read: db.prepare(`SELECT seq, vec, pkey FROM doc_vec WHERE doc_id = ?`),
      insert: db.prepare(`INSERT OR REPLACE INTO doc_vec (doc_id, seq, vec, pkey) VALUES (?, ?, ?, ?)`),
      drop: db.prepare(`DELETE FROM doc_vec WHERE doc_id = ? AND seq = ?`),
    };
    vecStmts.set(db, s);
  }
  return s;
}

/** A doc's vector rows now. */
export function readVecRows(db: SearchDb, docId: number): VecRow[] {
  return vecRowStmts(db).read.all(docId) as VecRow[];
}

const heldStmts = new WeakMap<SearchDb, Statement<unknown[]>>();
/**
 * A doc's rows without their vectors (heldPassages, the resume). A row keeps about 490 bytes in
 * place and the rest of its vector, and its pkey (a column added after vec), on an overflow page:
 * seq 0's vector is read for the zero-marker test, a slot row's pkey because it names the row's
 * passage, and nothing more of a row below the slot base, which sits at its own position.
 */
export function readHeldRows(db: SearchDb, docId: number): HeldRow[] {
  let s = heldStmts.get(db);
  if (!s) {
    s = db.prepare(`SELECT seq, CASE WHEN seq >= ${MAX_CHUNKS_PER_DOC} THEN pkey END AS pkey,
      CASE WHEN seq = 0 THEN ${ZERO_VEC_SQL} ELSE 0 END AS zero FROM doc_vec WHERE doc_id = ?`);
    heldStmts.set(db, s);
  }
  return (s.all(docId) as Array<{ seq: number; pkey: string | null; zero: number }>).map((r) => ({ seq: r.seq, pkey: r.pkey, zero: r.zero === 1 }));
}

/** Make a doc's vector rows `want` (seq, vector, key), writing only those that change. */
export function writeVecRows(db: SearchDb, docId: number, have: readonly VecRow[], want: readonly VecRow[]): void {
  syncVecRows(vecRowStmts(db), docId, have, want);
}

/**
 * hybrid-search write path — upsert / remove / rebuild.
 *
 * Write protocol (single transaction per doc; deviating corrupts the index
 * silently because contentless FTS5 cannot be diffed against `doc`):
 *   1. DELETE FROM doc_fts WHERE rowid = existing id (plain DELETE — the
 *      special 'delete' insert syntax errors on contentless_delete tables)
 *   2. UPDATE/INSERT the doc row, PRESERVING the rowid (doc_vec + ident
 *      reference it; INSERT OR REPLACE would mint a new one)
 *   3. INSERT the tokenized streams into doc_fts at that rowid
 *   4. make the ident rows the new identifiers and names, by their difference
 *      (syncIdentRows)
 *   5. drop doc_vec rows — stale vectors must not rescore new content
 *      (with an embedder, the vectors of passages whose text did not change
 *      stay, and the rest wait in vec_spare by the key of their text for the
 *      backfill to place: vector-reuse.ts). A kept vector keeps its slot, also
 *      when its passage moved (vector-slots.ts), and rows that stay as they
 *      are (same seq, vector and key) are not written (writeVecRows).
 *
 * Steps 4 and 5 write only what changes (2026-12-15): deleting a session's
 * commit SHAs and vector rows to write them again read a random page a row
 * (each SHA on its own leaf of the ident key, each vector on its own overflow
 * page), up to 735 ms on the event loop after a wake. The rows left are the
 * rows the delete-all protocol left (tests/lib/hybrid-search-diff-writes.test.ts).
 * Step 2 keeps the row at its size, so a line added to a long note writes the
 * pages behind it and not the row (doc-row.ts); step 1 leaves the old version
 * in its segment until enough of it is deleted (db.ts FTS_MERGE).
 *
 * A content hash (fields + identifiers, NOT updatedAt) skips unchanged docs;
 * a pure timestamp change costs one UPDATE and no FTS work.
 *
 * Step 5 is why the vector backfill can be cheap: the ONLY in-process way a doc
 * loses its vectors is this transaction, which writes `updated_at` in the same
 * breath. So "which docs need embedding?" can be asked about a timestamp range
 * instead of the whole table (listDocsMissingVectors + minUpdatedAt). The
 * exceptions all wipe doc_vec wholesale at a moment the caller knows about —
 * rebuildAll here, and the schema/embed-model gates in db.ts — so the caller
 * arms a full walk after them rather than trusting a floor.
 */

import { createHash } from 'node:crypto';
import { tokenize } from './tokenizer.js';
import { createFtsTable, NAME_FIELD, REBUILD_PENDING_META, deleteMeta, type SearchDb } from './db.js';
import { createDocRowUpdate } from './doc-row.js';
import { isSqliteBusy, type Statement } from '../sqlite.js';
import { createSpareStore, createVectorReuse, type PassagesOf, type ReuseSet } from './vector-reuse.js';
import { coveredPositions, planChangedRows, planResumedRows, readHeldRows, readVecRows, slotBase, writeVecRows } from './vector-slots.js';

export { readVecRows, writeVecRows, type VecRow } from './vector-slots.js';
import {
  createMissingVecWalk, type MissingVecCursor, type MissingVecOptions, type MissingVecPage,
} from './missing-vectors.js';

export {
  MISSING_VEC_SCAN_LIMIT, type MissingVecCursor, type MissingVecOptions, type MissingVecPage,
} from './missing-vectors.js';

export interface Doc {
  /** Arbitrary caller-defined kind ('task', 'note', …). Never an enum here. */
  kind: string;
  /** Caller's stable id for the doc within its kind. */
  ref: string;
  title: string;
  summary?: string;
  note?: string;
  meta?: string;
  /** Epoch ms. Feeds the recency score component. */
  updatedAt: number;
  /** Exact-match identifiers (ids, ticket numbers, SHAs, URLs). */
  identifiers?: string[];
  /** Names found only by a query word equal to one, never by a prefix of it (the file names a
   *  session touched: a prefix scan would let "lanternhub" find every `lanternhub-*.md`). */
  names?: string[];
}

export interface UpsertResult {
  docId: number;
  /** False when the content hash matched and only (at most) updated_at moved. */
  changed: boolean;
  /** True when the content matched and only updated_at was written (five index pages). */
  touched?: boolean;
  /** Vectors a content change kept because their passage text did not change. */
  reusedVectors?: number;
  /** Passages the new text lays out, when this upsert split it (a changed doc that had vectors
   *  and is under REUSE_MAX_TEXT_CHARS). */
  passages?: number;
  /** How many of those have the text of a passage of the doc's text before (whether or not it had a
   *  vector). Absent when the passages before are not known without splitting that text for it. */
  same?: number;
}

export interface WriterOptions {
  /** A doc's passage texts in seq order, under the index's passage policy (the
   *  same function the backfill embeds from). Given: a content change keeps
   *  the vectors of unchanged passages. Omitted (keyword-only): all dropped. */
  passagesOf?: PassagesOf;
  /** The passages a stored vector without a key was embedded from, by position: the splitter of the
   *  builds that wrote such rows (chunk.ts passagesFromStart). Default: `passagesOf`. */
  keylessPassagesOf?: PassagesOf;
  /** Whether a complete doc of `kind` with `passages` passages keeps its spare
   *  vectors (vector-reuse.ts SpareStore). Default: never. */
  sparesKept?: (kind: string, passages: number) => boolean;
  /** Whether a passage a doc of `kind` lost may come back in a later change (its vector is
   *  spared). Default: always. False for a chronological body, which only grows at its end: then
   *  the passages its window lost off the front are not spared (lostOffTheFront). */
  lostComesBack?: (kind: string) => boolean;
  /** Told the id of every doc whose text or vectors a write changed (null: any
   *  doc may have, after a rebuild). Called inside the write's transaction, so
   *  it must only take note; a rolled-back write leaves a harmless extra note. */
  onChange?: DocChangeListener;
}

export type DocChangeListener = (docId: number | null) => void;

export interface Writer {
  upsert(doc: Doc): UpsertResult;
  remove(kind: string, ref: string): boolean;
  /** Wipe + re-feed everything. Accepts an async source so a large corpus can
   *  stream (docs are batched into transactions, never all held in memory);
   *  call optimize() (via the index handle) afterwards. Each batch goes
   *  through `whenFree` (SearchIndex.whenUnlocked: again while another
   *  connection holds the lock); a rebuild that stops halfway (a throw, a
   *  crash) leaves REBUILD_PENDING_META set, so the next start builds again. */
  rebuildAll(
    docs: Iterable<Doc> | AsyncIterable<Doc>,
    whenFree?: (write: () => void) => Promise<void>,
  ): Promise<{ inserted: number }>;
  /** Re-tokenize doc_fts from the stored doc rows (tokenizer/FTS version bump
   *  path — no source re-read needed). Assumes doc_fts is freshly empty. */
  /** `finish`: written in the last batch's transaction (the version stamps), so a stamp refused
   *  for the lock never throws away a finished re-tokenize. */
  reindexFtsFromDocs(finish?: () => void): { reindexed: number };
  /** Replace a doc's vectors, by passage position. No-op, and false, when the
   *  doc vanished or its content hash is no longer `expectedHash` (the vectors
   *  were computed from text an upsert has since replaced; with `keys`, the key
   *  of each one's passage text, they are kept as the doc's spares then). */
  writeVectors(docId: number, vectors: Int8Array[], expectedHash?: string, keys?: readonly string[]): boolean;
  /**
   * Resumable write, for docs whose passages cannot all be embedded in one
   * quiet window. `vectors` maps seq -> vec for the seqs computed in THIS
   * attempt; `total` is the passage count under the current policy.
   *
   * Inserts those seqs, then writes seq 0 and drops seq >= total ONLY once every
   * seq in 1..total-1 is present. Until seq 0 lands the doc still answers the
   * `seq = 0` probe as missing, so the walk's predicate keeps its exact meaning
   * and a half-embedded doc simply re-lists and resumes. With `expectedHash`
   * set and the doc's hash since moved on, nothing is written (`stale`), and
   * with `keys` (by seq, the key of each passage's text) the vectors computed
   * are kept as the doc's spares, for the passages its new text still has.
   *
   * This exists because the backfill used to discard every vector computed for
   * the in-flight doc when a query arrived. With one chunked kind that wasted a
   * session; with every kind chunked a 40-passage doc under intermittent
   * searching could embed, discard and repeat forever.
   */
  writeVectorsResumable(
    docId: number,
    vectors: Map<number, Int8Array>,
    total: number,
    expectedHash?: string,
    keys?: readonly string[],
  ): { complete: boolean; stale?: boolean };
  /** A doc's spare vectors by passage key (vector-reuse.ts SpareStore). */
  spareVectors(docId: number): Map<string, Buffer>;
  /**
   * Before the backfill goes on with a half-embedded doc: vectors a build before 2026-12-24 left at
   * the positions its splitter gave (vector-slots.ts) go to slots where `keys`, the doc's passages
   * now, still have their text, and to its spares where they do not. True when that completed the doc.
   * No-op when it has none, when its hash is no longer `expectedHash`, and without passagesOf.
   */
  relayOut(docId: number, expectedHash: string, keys: readonly string[]): boolean;
  /** Seqs already stored for a doc. */
  storedVecSeqs(docId: number): Set<number>;
  /** The positions of `keys` (a doc's passage keys under its current text) that a stored vector
   *  holds, whatever seq it sits at (vector-slots.ts): the resume point. */
  heldPassages(docId: number, keys: readonly string[]): Set<number>;
  /** The passages the caller split a doc's text into at content hash `hash`
   *  (the backfill, before it embeds them): the doc's next change does not
   *  split that text again (vector-reuse.ts). No-op without passagesOf. */
  notePassages(docId: number, kind: string, hash: string, passages: string[]): void;
  /** Drop a doc's zero-vector marker (quarantine or empty-doc sentinel) so the
   *  doc reads as missing again. No-op when its hash is not `expectedHash`. */
  clearZeroMarker(docId: number, expectedHash: string): void;
  /** Docs with no vectors yet — the backfill work queue. upsert() drops a
   *  changed doc's vectors, so this walk also self-heals staleness.
   *
   *  Cost is bounded by `scanLimit` doc rows per call, NEVER by the table size:
   *  the batches run on the host thread of a live web server, and this used to
   *  be a full anti-join scan (measured on a 493MB / 11,894-doc index: 590-1006
   *  ms of BLOCKED event loop per call, twice per cycle, growing with the doc
   *  count). Pass `minUpdatedAt` to skip the docs an earlier drained pass
   *  already verified — that turns the steady-state walk into a range seek over
   *  the tail of doc_updated_id (measured: 0.05 ms). Note bodies are fetched by
   *  id for just the returned batch. */
  listDocsMissingVectors(
    limit: number,
    cursor?: MissingVecCursor | null,
    excludeKinds?: string[],
    options?: MissingVecOptions,
  ): MissingVecPage;
}

/** A re-tokenize batch (at the open) refused at BEGIN for the lock goes again this often, this many times. */
const LOCKED_RETRY_MS = 50;
const LOCKED_TRIES = 100;

/** The field of an ident row written from Doc.identifiers. */
const IDENT_FIELD = 'ident';

/**
 * The ident rows (token to field) a doc holds once `idents` and `names` are written over `have`, as
 * the protocol before 2026-12-15 left them: the doc's rows other than names deleted, each identifier
 * inserted unless the token is held (a name keeps it), then the names synced (a name no longer named
 * is deleted, an identifier included; a new name is added unless the token is held). `idents` are
 * tokens as they are stored; names are trimmed and lowercased here.
 */
export function identRowsAfter(have: ReadonlyMap<string, string>, idents: readonly string[], names: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const hadNames = new Set<string>();
  for (const [token, field] of have) if (field === NAME_FIELD) { out.set(token, field); hadNames.add(token); }
  for (const token of idents) if (token && !out.has(token)) out.set(token, IDENT_FIELD);
  const want = new Set<string>();
  for (const raw of names) { const t = raw.trim().toLowerCase(); if (t) want.add(t); }
  for (const token of hadNames) if (!want.has(token)) out.delete(token);
  for (const token of want) if (!hadNames.has(token) && !out.has(token)) out.set(token, NAME_FIELD);
  return out;
}

const identStmts = new WeakMap<SearchDb, { read: Statement<unknown[]>; add: Statement<unknown[]>; drop: Statement<unknown[]>; move: Statement<unknown[]> }>();

/**
 * Make a doc's ident rows its identifiers and names (identRowsAfter), writing only the rows that
 * change: a session's body changes each turn and its commit SHAs and file names do not. Runs inside
 * the caller's transaction.
 */
export function syncIdentRows(db: SearchDb, docId: number, idents: readonly string[], names: readonly string[]): void {
  let s = identStmts.get(db);
  if (!s) {
    s = {
      read: db.prepare(`SELECT token, field FROM ident WHERE doc_id = ?`),
      // OR IGNORE: two tokens that differ as strings can be one stored (lone surrogates each store
      // as U+FFFD), and the second would fail the whole upsert on the key.
      add: db.prepare(`INSERT OR IGNORE INTO ident (token, doc_id, field) VALUES (?, ?, ?)`),
      drop: db.prepare(`DELETE FROM ident WHERE token = ? AND doc_id = ?`),
      move: db.prepare(`UPDATE ident SET field = ? WHERE token = ? AND doc_id = ?`),
    };
    identStmts.set(db, s);
  }
  const have = new Map((s.read.all(docId) as Array<{ token: string; field: string }>).map((r) => [r.token, r.field]));
  const want = identRowsAfter(have, idents, names);
  for (const [token, field] of have) {
    const next = want.get(token);
    if (next === undefined) s.drop.run(token, docId);
    else if (next !== field) s.move.run(next, token, docId);
  }
  for (const [token, field] of want) if (!have.has(token)) s.add.run(token, docId, field);
}

/**
 * The keys of a chronological doc's old passages (by position, digest at 0) that came before the
 * first cover passage its new text kept, and are not in the new text: what its window lost off the
 * front. Empty when it kept none (nothing says the text went on from the old one).
 */
export function lostOffTheFront(oldKeys: readonly string[], newKeys: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const first = oldKeys.findIndex((key, p) => p > 0 && newKeys.has(key));
  if (first < 0) return out;
  for (let p = 0; p < first; p++) if (!newKeys.has(oldKeys[p]!)) out.add(oldKeys[p]!);
  return out;
}

function contentHash(doc: Doc): string {
  const h = createHash('sha1');
  h.update(doc.title);
  h.update('\u0000');
  h.update(doc.summary ?? '');
  h.update('\u0000');
  h.update(doc.note ?? '');
  h.update('\u0000');
  h.update(doc.meta ?? '');
  h.update('\u0000');
  h.update((doc.identifiers ?? []).join('\u0001'));
  // Only when present: a doc without names keeps the hash it had, so adding the field re-feeds nothing.
  if (doc.names?.length) { h.update('\u0002'); h.update(doc.names.join('\u0001')); }
  return h.digest('hex');
}

/** Tokenize the four text fields into the 8 FTS column payloads: orig stream
 *  per field + sub stream per field (per-field sub keeps title-weight for
 *  subword hits and makes cross-field phrase chaining impossible). */
export function buildFtsColumns(doc: Pick<Doc, 'title' | 'summary' | 'note' | 'meta'>): string[] {
  const fields = [doc.title, doc.summary ?? '', doc.note ?? '', doc.meta ?? ''];
  const origCols: string[] = [];
  const subCols: string[] = [];
  for (const field of fields) {
    const { orig, sub } = tokenize(field);
    origCols.push(orig.join(' '));
    subCols.push(sub.join(' '));
  }
  return [...origCols, ...subCols];
}

export function createWriter(db: SearchDb, options: WriterOptions = {}): Writer {
  const selectExisting = db.prepare(
    `SELECT id, hash, updated_at FROM doc WHERE kind = ? AND ref = ?`,
  );
  const touchUpdatedAt = db.prepare(`UPDATE doc SET updated_at = ? WHERE id = ?`);
  const updateDoc = createDocRowUpdate(db);
  const insertDoc = db.prepare(
    `INSERT INTO doc (kind, ref, title, summary, note, meta, updated_at, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteFts = db.prepare(`DELETE FROM doc_fts WHERE rowid = ?`);
  const insertFts = db.prepare(
    `INSERT INTO doc_fts (rowid, title, summary, note, meta, tsub, ssub, nsub, msub)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteVec = db.prepare(`DELETE FROM doc_vec WHERE doc_id = ?`);
  const deleteDoc = db.prepare(`DELETE FROM doc WHERE id = ?`);
  const insertVec = db.prepare(
    `INSERT OR REPLACE INTO doc_vec (doc_id, seq, vec, pkey) VALUES (?, ?, ?, ?)`,
  );
  // A doc written here is no longer the copy its source sent (replica.ts).
  const deleteTag = db.prepare(`DELETE FROM replica_tag WHERE doc_id = ?`);
  const spares = createSpareStore(db, options.sparesKept ?? (() => false));
  const reuser = options.passagesOf ? createVectorReuse(db, options.passagesOf, spares, options.keylessPassagesOf) : null;
  const changed = options.onChange ?? (() => {});
  const lostComesBack = options.lostComesBack ?? (() => true);

  const upsertTx = db.transaction((doc: Doc, hash: string): UpsertResult => {
    const existing = selectExisting.get(doc.kind, doc.ref) as
      | { id: number; hash: string; updated_at: number }
      | undefined;

    if (existing && existing.hash === hash) {
      if (existing.updated_at !== doc.updatedAt) {
        touchUpdatedAt.run(doc.updatedAt, existing.id);
        return { docId: existing.id, changed: false, touched: true };
      }
      return { docId: existing.id, changed: false };
    }

    // Read BEFORE the update: the stored rows describe the old text.
    const stored = existing && reuser ? readVecRows(db, existing.id) : null;
    // Only meta, names or identifiers change: every vector stays as it is.
    const sameText = existing && stored && reuser?.sameText(existing.id, doc, { was: existing.hash, now: hash }, stored);
    const reuse = existing && stored && reuser && !sameText ? reuser.collect(existing.id, stored) : null;
    // A chronological doc's old passages in order (read before the doc row changes): the ones its
    // window lost off the front are not spared (below). Another doc's only when they are at hand.
    const oldKeys = !reuse ? null
      : lostComesBack(doc.kind) ? reuser!.keptKeys(existing!.id, doc.kind, existing!.hash) : reuser!.storedKeys(existing!.id);
    let docId: number;
    if (existing) {
      deleteFts.run(existing.id);
      updateDoc(existing.id, {
        title: doc.title, summary: doc.summary ?? '', note: doc.note ?? '', meta: doc.meta ?? '',
        updatedAt: doc.updatedAt, hash,
      });
      docId = existing.id;
    } else {
      const info = insertDoc.run(
        doc.kind, doc.ref, doc.title, doc.summary ?? '', doc.note ?? '',
        doc.meta ?? '', doc.updatedAt, hash,
      );
      docId = Number(info.lastInsertRowid);
    }

    insertFts.run(docId, ...buildFtsColumns(doc));

    syncIdentRows(db, docId, (doc.identifiers ?? []).map((raw) => raw.trim().toLowerCase()), doc.names ?? []);

    deleteTag.run(docId);
    changed(docId);
    // Keyword only (no reuse), or a new doc: none of its vectors can stay.
    if (!reuser || !stored) {
      deleteVec.run(docId);
      return { docId, changed: true };
    }
    if (sameText) {
      const n = stored.length;
      return { docId, changed: true, reusedVectors: n, ...(stored.some((r) => r.seq === 0) ? { passages: n, same: n } : {}) };
    }
    const plan = reuse ? reuser.restore(docId, doc, hash, reuse.vectors, stored) : null;
    // The rows the new layout holds; every other row goes. A row that stays as it is is not written:
    // a vector whose passage is still in the doc keeps its slot (vector-slots.ts).
    writeVecRows(db, docId, stored, plan?.rows ?? []);
    if (!reuse) return { docId, changed: true };
    // A chronological doc (a session's tail) does not spare the passages its window lost off the
    // front (before the first one it kept): a turn gone out of the window never comes back, and
    // its vector was written and dropped again when the backfill completed the doc, 12 pages a
    // change of a session past the cap (tests/lib/hybrid-search-resync-writes.test.ts). The
    // rest are spared as before: its end (a read that stopped short), all of a text that kept
    // nothing (a body that could not be read this time).
    const offFront = plan && oldKeys && !lostComesBack(doc.kind) ? lostOffTheFront(oldKeys, plan.keys) : null;
    spareTheRest(docId, doc.kind, reuse, plan, offFront);
    if (!plan) return { docId, changed: true };
    const before = oldKeys ? new Set(oldKeys) : null;
    return {
      docId, changed: true, reusedVectors: plan.kept, passages: plan.passages,
      ...(before ? { same: plan.order.filter((key) => before.has(key)).length } : {}),
    };
  });

  /**
   * What the new layout did not place waits as a spare: the backfill takes it before it asks
   * the worker (an unchanged digest, a doc too long to split here, a chunk shown again later).
   * A complete doc keeps its spares only where they can be shown again (sparesKept). Only the
   * difference is written: a spare placed again leaves, a vector not placed joins.
   */
  function spareTheRest(
    docId: number, kind: string, reuse: ReuseSet, plan: { complete: boolean; placed: Set<string>; passages: number } | null, except: Set<string> | null,
  ): void {
    if (plan && plan.complete && !spares.keeps(kind, plan.passages)) { spares.dropAll(docId); return; }
    const now = Date.now();
    const joined: Array<[string, Buffer, number]> = [];
    for (const [key, vec] of reuse.vectors) {
      if (!plan?.placed.has(key) && !reuse.sparedAt.has(key) && !except?.has(key)) joined.push([key, vec, now]);
    }
    spares.drop(docId, [...(plan?.placed ?? [])].filter((key) => reuse.sparedAt.has(key)));
    spares.add(docId, joined);
  }

  const hasPositional = db.prepare(`SELECT 1 FROM doc_vec WHERE doc_id = ? AND seq BETWEEN 1 AND ? LIMIT 1`);
  const relayOutTx = db.transaction((docId: number, expectedHash: string, keys: readonly string[]): boolean => {
    const target = vecTarget(docId, expectedHash);
    if (target.state !== 'ok' || !reuser) return false;
    const stored = readVecRows(db, docId);
    const reuse = reuser.collect(docId, stored, true) ?? { vectors: new Map<string, Buffer>(), sparedAt: new Map<string, number>() };
    const plan = planChangedRows(stored, keys, reuse.vectors);
    writeVecRows(db, docId, stored, plan.rows);
    spareTheRest(docId, target.kind, reuse, { ...plan, passages: keys.length }, null);
    changed(docId);
    return plan.complete;
  });

  const removeTx = db.transaction((kind: string, ref: string): boolean => {
    const existing = selectExisting.get(kind, ref) as { id: number } | undefined;
    if (!existing) return false;
    deleteFts.run(existing.id);
    deleteDoc.run(existing.id); // doc_vec + ident + replica_tag cascade (foreign_keys=ON)
    changed(existing.id);
    return true;
  });

  function upsert(doc: Doc): UpsertResult {
    return upsertTx(doc, contentHash(doc));
  }

  const REBUILD_BATCH = 500;

  async function rebuildAll(
    docs: Iterable<Doc> | AsyncIterable<Doc>,
    whenFree: (write: () => void) => Promise<void> = async (write) => write(),
  ): Promise<{ inserted: number }> {
    // Set before the wipe and cleared after the last batch: an index that holds this marker is
    // half built, and hasDocs() reads it as empty (index.ts), so the next start builds it again.
    // One transaction, through whenFree: refused at once while another connection holds the lock.
    const wipe = db.transaction(() => {
      db.exec(`
        INSERT INTO meta(key, value) VALUES ('${REBUILD_PENDING_META}', '1')
          ON CONFLICT(key) DO UPDATE SET value = excluded.value;
        DELETE FROM ident;
        DELETE FROM doc_vec;
        DELETE FROM vec_spare;
        DELETE FROM replica_tag;
        DELETE FROM doc;
        DROP TABLE IF EXISTS doc_fts;
      `);
      createFtsTable(db);
    });
    await whenFree(() => { wipe(); });
    changed(null);
    let inserted = 0;
    let batch: Doc[] = [];
    const insertBatch = db.transaction((items: Doc[]) => {
      for (const doc of items) {
        upsertTx(doc, contentHash(doc));
        inserted++;
      }
    });
    // A batch refused at BEGIN for another connection's lock (db.ts SEARCH_BEGIN_WAIT_MS) goes
    // again through whenFree, off the loop.
    const insertWhenFree = (items: Doc[]): Promise<void> => whenFree(() => { insertBatch(items); });
    for await (const doc of docs) {
      batch.push(doc);
      if (batch.length >= REBUILD_BATCH) {
        await insertWhenFree(batch);
        batch = [];
      }
    }
    if (batch.length > 0) await insertWhenFree(batch);
    await whenFree(() => deleteMeta(db, REBUILD_PENDING_META));
    return { inserted };
  }

  const docHash = db.prepare(`SELECT hash, kind FROM doc WHERE id = ?`);
  // A transaction, so it fails at BEGIN rather than wait for the lock (db.ts SEARCH_BEGIN_WAIT_MS).
  const clearZeroTx = db.transaction((docId: number, expectedHash: string): void => {
    if (vecTarget(docId, expectedHash).state === 'ok' && clearZero.run(docId).changes > 0) changed(docId);
  });
  const clearZero = db.prepare(
    `DELETE FROM doc_vec WHERE doc_id = ? AND seq = 0 AND vec = zeroblob(length(vec))`,
  );
  /** The doc as these vectors' caller saw it: 'gone', 'stale' (an upsert
   *  replaced its text while the passages were embedding) or 'ok', and its kind. */
  function vecTarget(docId: number, expectedHash?: string): { state: 'gone' | 'stale' | 'ok'; kind: string } {
    const row = docHash.get(docId) as { hash: string; kind: string } | undefined;
    if (!row) return { state: 'gone', kind: '' };
    return { state: expectedHash !== undefined && row.hash !== expectedHash ? 'stale' : 'ok', kind: row.kind };
  }
  const buf = (v: Int8Array): Buffer => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  const hasSeq0 = db.prepare(`SELECT 1 FROM doc_vec WHERE doc_id = ? AND seq = 0`);
  /** Vectors computed for a text an upsert has since replaced: spares of the new one, unless that
   *  one is complete already and keeps no spares (nothing would settle them). */
  const spareStale = (docId: number, kind: string, vectors: Iterable<[number, Int8Array]>, keys?: readonly string[]): void => {
    if (!keys) return;
    if (hasSeq0.get(docId) && !spares.keeps(kind, keys.length)) return;
    const now = Date.now();
    const entries: Array<[string, Buffer, number]> = [];
    for (const [seq, vec] of vectors) if (keys[seq]) entries.push([keys[seq]!, buf(vec), now]);
    spares.add(docId, entries);
  };
  const writeVectorsTx = db.transaction((docId: number, vectors: Int8Array[], expectedHash?: string, keys?: readonly string[]): boolean => {
    // The doc may have been removed or rewritten between the embed request
    // and this write; its new text gets its own vectors on the next walk.
    const target = vecTarget(docId, expectedHash);
    if (target.state === 'stale') spareStale(docId, target.kind, vectors.entries(), keys);
    if (target.state !== 'ok') return false;
    deleteVec.run(docId);
    // As the resumable write lays them out: the digest at 0, every other one in a slot under its key.
    const slots = slotBase(vectors.length);
    for (let p = 0; p < vectors.length; p++) {
      const pkey = keys?.[p] ?? null;
      insertVec.run(docId, p > 0 && pkey ? slots + p - 1 : p, buf(vectors[p]), pkey);
    }
    // A zero marker (quarantine, no text) is not a complete layout: the spares wait for the retry.
    const marker = vectors.length === 1 && vectors[0]!.every((x) => x === 0);
    if (!marker) spares.settle(docId, target.kind, vectors.length);
    changed(docId);
    return true;
  });

  const selectVecSeqs = db.prepare(`SELECT seq FROM doc_vec WHERE doc_id = ?`);
  const deleteVecFrom = db.prepare(`DELETE FROM doc_vec WHERE doc_id = ? AND seq >= ?`);
  const dropVecSeq = db.prepare(`DELETE FROM doc_vec WHERE doc_id = ? AND seq = ?`);
  const writeVectorsResumableTx = db.transaction((
    docId: number,
    vectors: Map<number, Int8Array>,
    total: number,
    expectedHash?: string,
    keys?: readonly string[],
  ): { complete: boolean; stale?: boolean } => {
    const target = vecTarget(docId, expectedHash);
    if (target.state === 'gone') return { complete: true };
    if (target.state === 'stale') {
      spareStale(docId, target.kind, vectors, keys);
      return { complete: false, stale: true };
    }
    // With the passages' keys: each vector in a free slot (vector-slots.ts), seq 0 last.
    if (keys) {
      const given = new Map<number, Buffer>();
      for (const [seq, vec] of vectors) given.set(seq, buf(vec));
      const plan = planResumedRows(readHeldRows(db, docId), keys.slice(0, total), given, !options.keylessPassagesOf);
      for (const row of plan.writes) insertVec.run(docId, row.seq, row.vec, row.pkey);
      if (plan.writes.length > 0) changed(docId);
      if (!plan.complete) return { complete: false };
      for (const seq of plan.drops) dropVecSeq.run(docId, seq);
      spares.settle(docId, target.kind, total);
      return { complete: true };
    }
    // seq 0 is written LAST and only when complete, so it never appears on a
    // partially embedded doc. Stash it until the end.
    const seq0 = vectors.get(0);
    for (const [seq, vec] of vectors) {
      if (seq === 0) continue;
      insertVec.run(docId, seq, buf(vec), keys?.[seq] ?? null);
    }
    if (vectors.size > 0) changed(docId);
    const present = new Set<number>();
    for (const row of selectVecSeqs.all(docId) as Array<{ seq: number }>) present.add(row.seq);
    for (let seq = 1; seq < total; seq++) {
      if (!present.has(seq)) return { complete: false };
    }
    if (!seq0) return { complete: false };
    insertVec.run(docId, 0, buf(seq0), keys?.[0] ?? null);
    // Leftovers from a longer previous layout (same content, so upsert did not
    // clear them) would otherwise linger and be rescored.
    deleteVecFrom.run(docId, total);
    spares.settle(docId, target.kind, total);
    return { complete: true };
  });

  function reindexFtsFromDocs(finish?: () => void): { reindexed: number } {
    const rows = db.prepare(
      `SELECT id, title, summary, note, meta FROM doc ORDER BY id`,
    ).all() as Array<{ id: number; title: string; summary: string; note: string; meta: string }>;
    let reindexed = 0;
    const insertBatch = db.transaction((items: typeof rows, last: boolean) => {
      for (const row of items) {
        insertFts.run(row.id, ...buildFtsColumns(row));
        reindexed++;
      }
      if (last) finish?.();
    });
    // At least one batch, so `finish` runs on an index with no docs too.
    for (let i = 0; i === 0 || i < rows.length; i += REBUILD_BATCH) {
      const items = rows.slice(i, i + REBUILD_BATCH);
      const last = i + REBUILD_BATCH >= rows.length;
      // At the open, synchronously (the index must be queryable when it returns): a batch refused
      // at BEGIN for another connection's lock waits a moment and goes again, as busy_timeout would.
      for (let tries = 1; ; tries++) {
        try { insertBatch(items, last); break; } catch (err) { if (!isSqliteBusy(err) || tries >= LOCKED_TRIES) throw err; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCKED_RETRY_MS);
      }
    }
    return { reindexed };
  }

  return {
    upsert,
    remove: removeTx,
    rebuildAll,
    reindexFtsFromDocs,
    writeVectors: (docId, vectors, expectedHash, keys) => writeVectorsTx(docId, vectors, expectedHash, keys),
    writeVectorsResumable: (docId, vectors, total, expectedHash, keys) =>
      writeVectorsResumableTx(docId, vectors, total, expectedHash, keys),
    spareVectors: (docId) => spares.read(docId),
    clearZeroMarker: (docId, expectedHash) => clearZeroTx(docId, expectedHash),
    storedVecSeqs: (docId) => {
      const out = new Set<number>();
      for (const row of selectVecSeqs.all(docId) as Array<{ seq: number }>) out.add(row.seq);
      return out;
    },
    heldPassages: (docId, keys) => new Set(coveredPositions(readHeldRows(db, docId), keys, !options.keylessPassagesOf).keys()),
    relayOut: (docId, expectedHash, keys) =>
      reuser !== null && hasPositional.get(docId, slotBase(keys.length) - 1) !== undefined && relayOutTx(docId, expectedHash, keys),
    notePassages: (docId, kind, hash, passages) => reuser?.remember(docId, kind, hash, passages),
    listDocsMissingVectors: createMissingVecWalk(db),
  };
}

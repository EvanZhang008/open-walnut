/**
 * hybrid-search storage — one SQLite file, four tables + FTS5 index.
 *
 * Layout (see README.md for the full design):
 *   doc      raw text + metadata; the ONLY source for snippets, rescoring and
 *            rebuilds (FTS is contentless and cannot return text)
 *   doc_fts  contentless FTS5 (`content=''` + `contentless_delete=1`) whose
 *            columns hold OUR pre-tokenized streams, not raw text
 *   doc_vec  int8 embedding blobs, (doc_id, seq) — seq 0 is the digest the
 *            recall lane scans, seq>0 the passages that cover the body;
 *            seq 0 is written LAST so its presence means "fully vectored";
 *            pkey is the key of the passage text a vector embeds (null on a
 *            row an older build or a copy's import wrote)
 *   vec_spare  vectors a doc holds by passage key that its layout does not
 *            show (vector-reuse.ts): never searched, only placed again
 *   ident    exact-identifier lane (ids, ticket numbers, SHAs, URLs)
 *   meta     version stamps; mismatch forces a rebuild
 *   replica_tag  on an index fed from another index (replica.ts): the source's
 *            stamp for each doc as it arrived; empty on a source index
 *   spelling_fix  each word's stored-typo verdict and when it was written (stored-typos.ts
 *            spellingCorrections), so a restart does not look every word up again
 *
 * The FTS tokenizer is unicode61 with `tokenchars '-_.'` so the orig stream's
 * joined tokens (`acme-gateway-dev`, `v1.2.3`) survive as single FTS tokens.
 * Apostrophes are NOT tokenchars (two quoting layers make escaping fragile);
 * both sides tokenize symmetrically, so `don't` splits identically in docs
 * and queries and still phrase-matches.
 */

import fs from 'node:fs';
import path from 'node:path';
import Database, { type Database as DatabaseType } from '../sqlite.js';
import { ensureLateIndexes, hasIndex, type LateIndex, type LateIndexReport } from '../sqlite-late-index.js';
import { addRowPadColumn } from '../sqlite-row-pad.js';
import { setFtsMerge, type FtsMerge } from '../sqlite-fts-merge.js';
import { PASSAGE_POLICY_VERSION } from './chunk.js';

export type SearchDb = DatabaseType;

/** The most a write transaction's BEGIN waits for another connection's lock: not at all (see openSearchDb). */
export const SEARCH_BEGIN_WAIT_MS = 0;

export const SCHEMA_VERSION = 1;

/** The `field` of the ident rows of a doc's `names` (writer.ts Doc.names): exact matches only, so the
 *  identifier prefix scan (query.ts) and a copy's identifier list (replica.ts) leave them out. */
export const NAME_FIELD = 'name';

/** FTS layout version, independent of the doc table: bumping it re-tokenizes
 *  doc_fts from the stored doc rows (seconds) instead of re-reading every
 *  source (minutes). v2 = per-field sub columns — one flat `sub` column gave
 *  every subword hit the same 0.6 weight, so a title subword match could
 *  never outrank body mentions. */
export const FTS_VERSION = 2;

const FTS_TOKENIZE = `unicode61 remove_diacritics 2 tokenchars '-_.'`;

/** tsub/ssub/nsub/msub hold the sub-token stream of the matching orig field;
 *  per-field columns also make cross-field phrase chaining impossible. */
export const FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(
  title, summary, note, meta, tsub, ssub, nsub, msub,
  content='', contentless_delete=1,
  tokenize="${FTS_TOKENIZE}"
);`;

/**
 * How often the full-text segments merge (sqlite-fts-merge.ts).
 *
 * Why (2026-12-22, a made-up index of 700 MB with the changes of about two working days, 8,000 docs of
 * 66 KB each): a changed doc is its row deleted from the segment that holds it and written again as a
 * new one, and the same working tasks and sessions change all day, so a segment had a tenth of its rows
 * deleted soon after it was merged. That tenth is where FTS5 merges a segment alone: a changed doc cost
 * the disk 977 KB, 60% of it segments written again and again for a few deleted rows. At three quarters
 * a small segment of old versions still goes at once and a large one waits for its level's merge: 653
 * KB, and a search takes as long. `automerge` stays FTS5's own 4: at 8 a doc cost 575 KB but a search
 * read half as many segments again and took 5 to 8% longer. FTS5's answers and scores do not depend on
 * how its rows lie in segments. A deleted row's words stay in the file until its segment merges, as
 * before; a locked note's are merged away at once (core/notes/locked-note-residue.ts).
 */
export const FTS_MERGE: FtsMerge = { deletemerge: 75 };

/** An empty doc_fts with its merge settings, after a drop (which beats a bulk DELETE). */
export function createFtsTable(db: SearchDb): void {
  db.exec(FTS_DDL);
  setFtsMerge(db, 'doc_fts', FTS_MERGE);
}

/** The covering index of a doc's short columns by id (DOC_LATE_INDEXES): a read by id names it
 *  in `INDEXED BY` (docHeadHint), since the planner takes the table's rowid for `id IN (...)`
 *  and reads every body. */
export const DOC_HEAD = 'doc_head';

/**
 * Covering indexes (added 2026-11-25): updated_at and hash sit after note in the row, so reading
 * them from the table walks every body's overflow pages (a few MB per hundred docs; 40 to 300 ms
 * a read on a cold 1.2 GB index). doc_head serves the reads by id (replica.ts states, docCards),
 * doc_kind_ref_updated the file sweep's (ref, updated_at) of one kind. Built after the open
 * (sqlite-late-index.ts): on the Mac's index each build reads 305 MB, 22 s on a cold disk.
 */
/**
 * Which docs have vectors, and which of those hold only the zero marker, without reading a
 * vector (added 2026-11-25). A doc_vec row is a 1 KB blob in a WITHOUT ROWID table, over the
 * ~1000 bytes a 4 KB page keeps in place, so every row spills to an overflow page and a seq-0
 * probe costs two random page reads, the zero test a third. The backfill's probe of 128 docs
 * read 262 pages and a replica state slice of 500 docs 2,769 (production: 100 to 280 ms a call,
 * cold); through these two partial indexes 7 and 27. doc_vec_seq0 holds every vectored doc's
 * key (about 40 pages for 21k docs); doc_vec_zero only the zero markers (a handful).
 * The planner prefers the primary key for `doc_id = ? AND seq = 0`, so a read names them
 * (docVecHints), and only once both exist.
 */
export const DOC_VEC_SEQ0 = 'doc_vec_seq0';
export const DOC_VEC_ZERO = 'doc_vec_zero';
/** The zero marker test, written the same in the index and in every read that uses it. */
export const ZERO_VEC_SQL = 'vec = zeroblob(length(vec))';

/**
 * A doc's ident rows with their fields, by doc (added 2026-12-15): ident's key is (token, doc_id), and
 * ident_doc holds (doc_id, token) only, so reading a doc's fields looked up each token in the key, a
 * random page each. A session's tokens are its commit SHAs: on a 3.2 GB index with its pages out of
 * the OS cache, reading the 120 rows of one doc took 300 ms that way and 5 ms through this index.
 * The upsert reads them to write only the rows that change (writer.ts syncIdentRows): the planner
 * takes it on its own there. A copy's export reads one field's tokens in token order (replica.ts),
 * which the planner still takes through ident_doc, so it names this one (identDocFieldHint).
 *
 * Its build (sqlite-late-index.ts) holds the write lock about 10 s once per file on that index (2 M
 * ident rows; 9 to 14 s with the open and a checkpoint, clouddev 2026-12-15). No write on this
 * connection waits for it: a transaction is refused at BEGIN and a single statement as it starts
 * (openSearchDb), and each caller takes its write again (SearchIndex.whenUnlocked, writeHostMeta,
 * lateIndexBuild), so the search lags that long once. It adds 110 MB there (3.4%).
 *
 * It makes ident_doc redundant, but ident_doc stays: an older build's open runs CREATE INDEX IF NOT
 * EXISTS ident_doc (the schema below), and on a file without it that would build it over the whole
 * table, on the loop.
 */
export const IDENT_DOC_FIELD = 'ident_doc_field';

// doc_vec has no rowid: NOT INDEXED does not keep SQLite off a partial index whose WHERE the read
// repeats (doc_vec_zero's warm read doc_vec_seq0), so its warms write the term as +seq = 0.
const DOC_LATE_INDEXES: LateIndex[] = [
  { name: DOC_HEAD, table: 'doc', sql: `CREATE INDEX IF NOT EXISTS ${DOC_HEAD} ON doc(id, kind, ref, hash, updated_at, title, (summary <> ''))`, warm: 'SELECT max(length(hash)) FROM doc NOT INDEXED' },
  { name: 'doc_kind_ref_updated', table: 'doc', sql: 'CREATE INDEX IF NOT EXISTS doc_kind_ref_updated ON doc(kind, ref, updated_at)', warm: 'SELECT max(updated_at) FROM doc NOT INDEXED' },
  { name: DOC_VEC_SEQ0, table: 'doc_vec', sql: `CREATE INDEX IF NOT EXISTS ${DOC_VEC_SEQ0} ON doc_vec(doc_id) WHERE seq = 0`, warm: 'SELECT count(*) FROM doc_vec NOT INDEXED WHERE +seq = 0' },
  { name: DOC_VEC_ZERO, table: 'doc_vec', sql: `CREATE INDEX IF NOT EXISTS ${DOC_VEC_ZERO} ON doc_vec(doc_id) WHERE seq = 0 AND ${ZERO_VEC_SQL}`, warm: `SELECT count(*) FROM doc_vec NOT INDEXED WHERE +seq = 0 AND ${ZERO_VEC_SQL}` },
  // ident has no rowid and ident_doc_field holds all its columns, so a plain read of the table, NOT
  // INDEXED or not, is answered from that index once it exists; a range on the key reads the key.
  { name: IDENT_DOC_FIELD, table: 'ident', sql: `CREATE INDEX IF NOT EXISTS ${IDENT_DOC_FIELD} ON ident(doc_id, field, token)`, warm: "SELECT count(field) FROM ident NOT INDEXED WHERE token >= ''" },
];

/** ` INDEXED BY ident_doc_field` once the index is there, else nothing: a read of one field's tokens
 *  in token order would go through ident_doc for its order, and look each field up in the key. */
export function identDocFieldHint(db: SearchDb): string {
  return hasIndex(db, IDENT_DOC_FIELD) ? ` INDEXED BY ${IDENT_DOC_FIELD}` : '';
}

/** ` INDEXED BY doc_head` once the index is there, else nothing (the read works either way). */
export function docHeadHint(db: SearchDb): string {
  return hasIndex(db, DOC_HEAD) ? ` INDEXED BY ${DOC_HEAD}` : '';
}

/** The INDEXED BY clauses for a seq-0 presence read and a zero-marker read, or null until both indexes exist. */
export function docVecHints(db: SearchDb): { seq0: string; zero: string } | null {
  return hasIndex(db, DOC_VEC_SEQ0) && hasIndex(db, DOC_VEC_ZERO)
    ? { seq0: ` INDEXED BY ${DOC_VEC_SEQ0}`, zero: ` INDEXED BY ${DOC_VEC_ZERO}` }
    : null;
}

const DDL = `
CREATE TABLE IF NOT EXISTS doc (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL,
  ref        TEXT NOT NULL,
  title      TEXT NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  meta       TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  hash       TEXT NOT NULL,
  -- Zeros that keep the row at its size (sqlite-row-pad.ts; added 2026-12-22): no read names them.
  row_pad    BLOB,
  UNIQUE(kind, ref)
);
CREATE INDEX IF NOT EXISTS doc_kind_updated ON doc(kind, updated_at);
-- Backfill walk order: lets the missing-vectors keyset cursor resume mid-walk
-- instead of re-sorting the whole table (with note bodies) on every batch.
CREATE INDEX IF NOT EXISTS doc_updated_id ON doc(updated_at DESC, id DESC);
${FTS_DDL}

CREATE TABLE IF NOT EXISTS doc_vec (
  doc_id INTEGER NOT NULL REFERENCES doc(id) ON DELETE CASCADE,
  seq    INTEGER NOT NULL,
  vec    BLOB NOT NULL,
  pkey   TEXT,
  PRIMARY KEY (doc_id, seq)
) WITHOUT ROWID;

-- The vectors of passages a doc's layout does not show now (vector-reuse.ts SpareStore), by the
-- key of their text, at most SPARES_PER_DOC a doc (added 2026-12-14).
CREATE TABLE IF NOT EXISTS vec_spare (
  doc_id INTEGER NOT NULL REFERENCES doc(id) ON DELETE CASCADE,
  pkey   TEXT NOT NULL,
  vec    BLOB NOT NULL,
  at     INTEGER NOT NULL,
  PRIMARY KEY (doc_id, pkey)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS ident (
  token  TEXT NOT NULL,
  doc_id INTEGER NOT NULL REFERENCES doc(id) ON DELETE CASCADE,
  field  TEXT NOT NULL,
  PRIMARY KEY (token, doc_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ident_doc ON ident(doc_id);

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Each word's typo verdict (stored-typos.ts spellingCorrections), kept across restarts
-- (added 2026-11-25): a server that restarts every few minutes looked every word up again,
-- about 600 vocabulary lookups a rare word, 55 s of the loop in 3.5 hours of stalls.
CREATE TABLE IF NOT EXISTS spelling_fix (
  word TEXT PRIMARY KEY,
  fix  TEXT,
  rare INTEGER NOT NULL,
  at   INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS replica_tag (
  doc_id INTEGER PRIMARY KEY REFERENCES doc(id) ON DELETE CASCADE,
  tag    TEXT NOT NULL
);
`;

export interface OpenOptions {
  /** Absolute path, or ':memory:' for tests. */
  dbPath: string;
  /** Caller passes tokenizer.TOKENIZER_VERSION — stored and gated. */
  tokenizerVersion: number;
  /** Embedding model id, once an embedder is configured. Changing it clears
   *  doc_vec (re-embed) but keeps the keyword index. */
  embedModel?: string;
  /** Told when the indexes built after the open are done (or why not). */
  lateIndexReport?: LateIndexReport;
  /** Told each time a write transaction was refused at BEGIN for the lock (SEARCH_BEGIN_WAIT_MS). */
  onBeginBusy?: () => void;
  /** Test seam only: override the passage-policy version being gated on.
   *  Production always uses chunk.ts's PASSAGE_POLICY_VERSION. */
  passagePolicyVersion?: number;
}

export interface OpenResult {
  db: SearchDb;
  /** True when a version gate wiped the index — the caller must re-feed all
   *  docs (search still works, it just returns nothing until then). */
  needsRebuild: boolean;
  /** True when only the FTS layer was dropped (tokenizer/FTS version bump):
   *  doc rows survived, so re-tokenizing them locally rebuilds the index —
   *  createSearchIndex does this automatically. */
  needsReindex: boolean;
  /** True when doc_vec was emptied (embed-model swap or passage-policy bump)
   *  but doc rows survived. The caller should kick a full backfill pass at once
   *  rather than waiting for the periodic self-heal to notice. */
  vectorsWiped: boolean;
}

/** Set while rebuildAll runs (writer.ts): an index holding it is half built, and reads as empty. */
export const REBUILD_PENDING_META = 'rebuild_pending';

export function getMeta(db: SearchDb, key: string): string | undefined {
  const row = db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

/**
 * Store `value` under `key`, writing only when it differs from what is stored: a write takes the
 * lock even when it changes nothing, and each open stamps its versions here (openSearchDb), so a
 * second open while another connection holds the lock would be refused for writing what is there.
 */
export function setMeta(db: SearchDb, key: string, value: string): void {
  if (getMeta(db, key) === value) return;
  db.prepare(`INSERT INTO meta(key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, value);
}

/** Remove `key`, writing only when it is there (setMeta). */
export function deleteMeta(db: SearchDb, key: string): void {
  if (getMeta(db, key) === undefined) return;
  db.prepare(`DELETE FROM meta WHERE key = ?`).run(key);
}

/**
 * A best-effort write that never waits for another connection's lock: a wait would hold the loop
 * (the connection's busy_timeout is 5 s). Busy, it throws SQLITE_BUSY at once; the caller skips it.
 */
export function writeWithoutWaiting(db: SearchDb, write: () => void): void {
  const was = Number(db.pragma('busy_timeout', { simple: true }));
  db.pragma('busy_timeout = 0');
  try { write(); } finally { db.pragma(`busy_timeout = ${was}`); }
}

/** Drop every content table (NOT meta) so a version bump re-feeds cleanly.
 *  contentless FTS5 has no 'rebuild' command — drop + recreate is the way. */
function wipeIndex(db: SearchDb): void {
  db.exec(`
    DROP TABLE IF EXISTS doc_fts;
    DELETE FROM ident;
    DELETE FROM doc_vec;
    DELETE FROM vec_spare;
    DELETE FROM replica_tag;
    DELETE FROM spelling_fix;
    DELETE FROM doc;
  `);
  db.exec(DDL);
  createFtsTable(db);
}

/** Vectors went away (model swap, passage-policy bump): a replica's stamps
 *  said "this doc arrived with its vectors", so every doc must come again. */
function dropVectors(db: SearchDb): void {
  db.exec(`DELETE FROM doc_vec; DELETE FROM vec_spare; DELETE FROM replica_tag;`);
}

/** doc_vec.pkey on an index made before it (added 2026-12-14): a new nullable column, no rewrite. */
function addPassageKeyColumn(db: SearchDb): void {
  const columns = db.prepare(`PRAGMA table_info(doc_vec)`).all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'pkey')) db.exec(`ALTER TABLE doc_vec ADD COLUMN pkey TEXT`);
}

/**
 * The model the spares were kept under. An older build that swaps the model drops doc_vec and
 * knows nothing of vec_spare, so a spare could outlive its model there: this stamp, unlike
 * `embed_model`, only this code writes, and a spare is kept only under the model it names.
 */
const SPARE_MODEL_META = 'vec_spare_model';


export function openSearchDb(options: OpenOptions): OpenResult {
  // Without its version an open reads the stored one as changed and drops the full-text table to
  // re-tokenize, which only createSearchIndex does: a notes move opened it so (unify/refs.ts, through a
  // cast) and left the index with no full text (2026-12-16).
  if (!Number.isInteger(options.tokenizerVersion)) throw new TypeError(`openSearchDb: tokenizerVersion must be an integer, got ${String(options.tokenizerVersion)}`);
  // SQLite won't create parent directories, and its CANTOPEN error names no
  // path — ensure the directory instead of surfacing that riddle.
  if (options.dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
  }
  // Every transaction of this connection begins IMMEDIATE, and its BEGIN does not wait for the
  // lock (SEARCH_BEGIN_WAIT_MS). The writes here read first (the doc's hash, its stored vectors)
  // and write after, and a deferred transaction takes the write lock only at its first write, where
  // SQLite does not wait for it: another connection holding the lock for a moment (a WAL
  // checkpoint's connection on a worker thread, sqlite-wal-checkpoint.ts; another process) refused
  // it there, halfway, with "database is locked" (the Mac's server log of 2026-12-14: two vector
  // backfill batches and three session syncs). Now such a write fails at BEGIN, having read and
  // written nothing, and its caller's retry takes it again later. It does not wait: these writes
  // run on the server's event loop, and the index is rebuildable, so a write put off costs a few
  // seconds of staleness where a wait would cost the loop up to the 5 s busy timeout.
  // A single statement that writes, outside a transaction, is refused the same way as it starts (a
  // meta write waited the whole busy timeout during a late index build, then failed: review of
  // 2026-12-16). The busy timeout below is then for reads, and statements inside a transaction.
  const db = new Database(options.dbPath, {
    immediateTransactions: true,
    beginBusyTimeoutMs: SEARCH_BEGIN_WAIT_MS,
    ...(options.onBeginBusy ? { onBeginBusy: options.onBeginBusy } : {}),
  });
  // An open that fails (a write of its own refused for another connection's lock: the caller opens
  // again later, wiring.ts startSearchV2WiringWhenUnlocked) leaves no connection behind.
  try {
    return openedSearchDb(db, options);
  } catch (err) {
    try { db.close(); } catch { /* already unusable */ }
    throw err;
  }
}

function openedSearchDb(db: SearchDb, options: OpenOptions): OpenResult {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  // Without a busy timeout any second connection (a diagnostic script, a test
  // server on the same home) makes writes fail INSTANTLY with SQLITE_BUSY —
  // observed as vector-backfill writes dying with "database is locked".
  db.pragma('busy_timeout = 5000');
  // What a delete frees inside a page is zeroed at no extra I/O: a removed doc's text does not
  // linger in the file (a caller that must also clear free pages does that itself).
  db.pragma('secure_delete = FAST');
  db.exec(DDL);
  addPassageKeyColumn(db);
  addRowPadColumn(db, 'doc');
  setFtsMerge(db, 'doc_fts', FTS_MERGE);
  ensureLateIndexes(db, DOC_LATE_INDEXES, { report: options.lateIndexReport });

  let needsRebuild = false;
  let needsReindex = false;
  const storedSchema = getMeta(db, 'schema_version');
  const storedTokenizer = getMeta(db, 'tokenizer_version');
  const storedFts = getMeta(db, 'fts_version');
  const wantSchema = String(SCHEMA_VERSION);
  const wantTokenizer = String(options.tokenizerVersion);
  const wantFts = String(FTS_VERSION);
  const hasDocs = storedSchema !== undefined;

  if (hasDocs && storedSchema !== wantSchema) {
    // The doc table itself changed — stored rows can't be trusted as source.
    wipeIndex(db);
    needsRebuild = true;
  } else if (hasDocs && (
    storedTokenizer !== wantTokenizer || storedFts !== wantFts
    // Docs and not one full-text row, under the stamps of this version: what an open that dropped
    // the table and never re-tokenized left (unify/refs.ts before 2026-12-16), until a write added a
    // row. Two one-row reads, not a count of either table, so a table with some rows is not seen.
    || (hasAnyDoc(db) && !db.prepare(`SELECT rowid FROM doc_fts LIMIT 1`).get())
  )) {
    // Tokenization/FTS layout changed but doc rows are intact: drop only the
    // FTS layer and let the caller re-tokenize from doc (seconds, not a full
    // source re-read). The first write unsets the FTS stamp, so a re-tokenize cut short (a stop,
    // the lock, an open that never re-tokenizes) is taken again by the next open as a version
    // change, even when a write added a row meanwhile (review of 2026-12-17). Refused for another
    // connection's lock, the open throws at once, before the re-tokenize's batches (writer.ts) wait.
    deleteMeta(db, 'fts_version');
    db.exec(`DROP TABLE IF EXISTS doc_fts;`);
    createFtsTable(db);
    needsReindex = true;
  }
  setMeta(db, 'schema_version', wantSchema);
  // With a re-tokenize to do, the versions are stamped once it is done (stampFtsVersions): one that
  // stops halfway (the lock, a crash) leaves fts_version unset, and the next open drops and
  // re-tokenizes again, where a stamp written first left the full-text layer short for good.
  if (!needsReindex) stampFtsVersions(db, options.tokenizerVersion);

  let vectorsWiped = false;
  if (options.embedModel !== undefined) {
    const storedModel = getMeta(db, 'embed_model');
    if (storedModel !== undefined && storedModel !== options.embedModel) {
      dropVectors(db); // keyword index survives a model swap
      vectorsWiped = true;
    }
    setMeta(db, 'embed_model', options.embedModel);
    if (getMeta(db, SPARE_MODEL_META) !== options.embedModel) {
      db.exec(`DELETE FROM vec_spare`);
      setMeta(db, SPARE_MODEL_META, options.embedModel);
    }
  }

  // Passage policy governs the LAYOUT of a doc's vectors. After a policy change
  // every stored vector describes text this policy would no longer produce, so
  // it must re-embed. Only doc_vec is dropped: `doc` rows are the SOURCE the
  // backfill re-embeds from, and the keyword index does not depend on passage
  // layout. Same shape as the embed-model gate above, and for the same reason a
  // wipeIndex() here would be wrong — task and session docs are fed by events
  // only, so an emptied `doc` table would remove untouched tasks from search
  // entirely until something happened to edit them.
  const storedPolicy = getMeta(db, 'passage_policy_version')
    // An index built before this gate existed holds v1 passages. Reading an
    // absent key as "fresh" on an EXISTING index would stamp the current version
    // over v1 vectors and make the whole migration a silent no-op: the backfill
    // only looks for docs with ZERO vectors, so a doc holding one stale vector
    // would never be revisited.
    ?? (hasDocs ? '1' : undefined);
  const wantPolicy = String(options.passagePolicyVersion ?? PASSAGE_POLICY_VERSION);
  if (storedPolicy !== undefined && storedPolicy !== wantPolicy) {
    dropVectors(db);
    vectorsWiped = true;
  }
  setMeta(db, 'passage_policy_version', wantPolicy);

  return { db, needsRebuild, needsReindex, vectorsWiped };
}

export interface IndexStats {
  docs: number;
  byKind: Record<string, number>;
  vectors: number;
  fileBytes: number;
  schemaVersion: number;
  tokenizerVersion: number;
  embedModel?: string;
}

export function countDocs(db: SearchDb): { docs: number; byKind: Record<string, number> } {
  const byKind: Record<string, number> = {};
  let docs = 0;
  for (const row of db.prepare(`SELECT kind, COUNT(*) AS n FROM doc GROUP BY kind`).all() as
    Array<{ kind: string; n: number }>) {
    byKind[row.kind] = row.n;
    docs += row.n;
  }
  return { docs, byKind };
}

/** A doc's stored text and meta (a hit's snippet, a rescore). */
export interface StoredDoc {
  kind: string;
  ref: string;
  title: string;
  summary: string;
  note: string;
  meta: string;
  updatedAt: number;
}

/** The stored doc `kind`/`ref`, or null when the index has none. */
export function readStoredDoc(db: SearchDb, kind: string, ref: string): StoredDoc | null {
  const row = db.prepare(
    `SELECT kind, ref, title, summary, note, meta, updated_at FROM doc
     WHERE kind = ? AND ref = ?`,
  ).get(kind, ref) as
    | { kind: string; ref: string; title: string; summary: string; note: string; meta: string; updated_at: number }
    | undefined;
  if (!row) return null;
  return { kind: row.kind, ref: row.ref, title: row.title, summary: row.summary, note: row.note, meta: row.meta, updatedAt: row.updated_at };
}

export interface DocCard {
  id: number;
  kind: string;
  ref: string;
  title: string;
  updated_at: number;
  /** 1 when the doc has a summary. */
  has_summary: number;
}

/** The short columns of these docs (a result list's cards), from the doc_head index once it is
 *  built: no body is read. An id with no row is left out. */
export function docCards(db: SearchDb, ids: readonly number[]): DocCard[] {
  if (ids.length === 0) return [];
  return db.prepare(
    `SELECT id, kind, ref, title, updated_at, summary <> '' AS has_summary FROM doc${docHeadHint(db)}
     WHERE id IN (${ids.map(() => '?').join(',')})`,
  ).all(...ids) as DocCard[];
}

/** ref -> updated_at of every doc of one kind (a file sweep's comparison set), from the
 *  doc_kind_ref_updated index once it is built: no body is read. */
export function docStampsOfKind(db: SearchDb, kind: string): Map<string, number> {
  const rows = db.prepare(`SELECT ref, updated_at FROM doc WHERE kind = ?`).all(kind) as Array<{ ref: string; updated_at: number }>;
  return new Map(rows.map((r) => [r.ref, r.updated_at]));
}

/** One row read, where COUNT(*) walks the table. Plain prepare().get() with a
 *  falsy check: the same on every SQLite driver (a missing row is undefined in
 *  one and null in another). */
/** The tokenizer and FTS layout the full-text layer is written in (openSearchDb, or the caller once
 *  its re-tokenize is done). */
export function stampFtsVersions(db: SearchDb, tokenizerVersion: number): void {
  setMeta(db, 'tokenizer_version', String(tokenizerVersion));
  setMeta(db, 'fts_version', String(FTS_VERSION));
}

export function hasAnyDoc(db: SearchDb): boolean {
  return Boolean(db.prepare(`SELECT 1 AS one FROM doc LIMIT 1`).get());
}

export function collectStats(db: SearchDb): IndexStats {
  const { docs, byKind } = countDocs(db);
  const vectors = (db.prepare(`SELECT COUNT(*) AS n FROM doc_vec`).get() as { n: number }).n;
  const pageCount = db.pragma('page_count', { simple: true }) as number;
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  return {
    docs,
    byKind,
    vectors,
    fileBytes: pageCount * pageSize,
    schemaVersion: Number(getMeta(db, 'schema_version') ?? 0),
    tokenizerVersion: Number(getMeta(db, 'tokenizer_version') ?? 0),
    embedModel: getMeta(db, 'embed_model'),
  };
}

/** Merge FTS b-tree segments; ~150ms after a bulk build for a ~5x query win. */
export function optimizeIndex(db: SearchDb): void {
  db.prepare(`INSERT INTO doc_fts(doc_fts) VALUES ('optimize')`).run();
}

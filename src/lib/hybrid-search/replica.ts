/**
 * Index-to-index copy: a second host keeps a copy of a source index (doc rows
 * and their vectors) without embedding anything itself. The source pays for
 * passage inference once; the copy only ever embeds queries.
 *
 * Source side: `replicaStates` names every doc with its content hash and the
 * state of its vectors (cheap: no body, no vector blob beyond seq 0), and
 * `exportReplicaDocs` reads the docs a copy asked for, vectors included.
 *
 * Copy side: `importReplicaDocs` writes each doc as the source has it (its
 * hash, its identifier tokens, its vectors) under the same write protocol as
 * writer.ts, re-tokenizing FTS locally, and stamps it with the caller's tag
 * (replica_tag). Any local write to the doc (upsert) drops the stamp, so a
 * caller comparing stamps against the source's manifest asks for it again.
 *
 * One rule decides vectors. A doc whose text did not change (same hash) keeps
 * the vectors it has when the source sends it with fewer: a source that lost
 * its vectors (a rebuild, a policy bump) re-embeds for hours, and the copy
 * should not go blind meanwhile. A complete set (seq 0 present) always wins.
 */

import type { Statement } from '../sqlite.js';
import { NAME_FIELD, docHeadHint, docVecHints, identDocFieldHint, ZERO_VEC_SQL, type SearchDb } from './db.js';
import { createDocRowUpdate } from './doc-row.js';
import { buildFtsColumns, readVecRows, syncIdentRows, writeVecRows } from './writer.js';
import type { DocChangeListener } from './writer.js';

/** Vectors of a doc: 'v' complete, 'z' complete but only the zero marker
 *  (quarantined, or a doc with no text), 'n' none yet or partial. */
export type ReplicaVecState = 'n' | 'z' | 'v';

export interface ReplicaStateRow {
  id: number;
  kind: string;
  ref: string;
  hash: string;
  vec: ReplicaVecState;
}

export interface ReplicaDoc {
  kind: string;
  ref: string;
  title: string;
  summary: string;
  note: string;
  meta: string;
  updatedAt: number;
  hash: string;
  /** Exact-identifier tokens as the source stores them (already lowercased). */
  idents: string[];
  /** Exact-only names (writer.ts Doc.names), lowercased; absent from an older source. */
  names?: string[];
  /** The source's vectors, by seq; empty when it has none yet. */
  vectors: Array<{ seq: number; vec: Buffer; /** The key of the passage it embeds (doc_vec.pkey); absent from an older source. */ pkey?: string }>;
}

export interface ReplicaTagRow {
  id: number;
  kind: string;
  ref: string;
  tag: string;
}

/**
 * The seq-0 state of doc `d`: 'z', 'v', or NULL (none yet). Once the doc_vec partial indexes
 * exist it reads only them (two index probes); the probe of the row itself reads its 1 KB
 * vector off an overflow page to test for the zero marker (a 500-doc slice: 2,769 page reads
 * against 27).
 */
function vecStateSql(db: SearchDb): string {
  const hints = docVecHints(db);
  if (!hints) {
    return `(SELECT CASE WHEN ${ZERO_VEC_SQL} THEN 'z' ELSE 'v' END FROM doc_vec v WHERE v.doc_id = d.id AND v.seq = 0)`;
  }
  return `CASE WHEN EXISTS (SELECT 1 FROM doc_vec v${hints.zero} WHERE v.doc_id = d.id AND v.seq = 0 AND ${ZERO_VEC_SQL})
    THEN 'z' WHEN EXISTS (SELECT 1 FROM doc_vec v${hints.seq0} WHERE v.doc_id = d.id AND v.seq = 0) THEN 'v' END`;
}

/**
 * One slice of the source's doc states in id order, after `afterId`. Each row
 * reads the doc's hash from the doc_head index (in the table it is the last
 * column, after a long body's overflow pages) and one seq-0 probe; a caller on
 * a live event loop still walks the table in small slices.
 */
export function replicaStates(db: SearchDb, afterId: number, limit: number): ReplicaStateRow[] {
  const rows = db.prepare(
    `SELECT d.id, d.kind, d.ref, d.hash, ${vecStateSql(db)} AS vec FROM doc d${docHeadHint(db)}
     WHERE d.id > ? ORDER BY d.id LIMIT ?`,
  ).all(afterId, limit) as Array<Omit<ReplicaStateRow, 'vec'> & { vec: 'z' | 'v' | null }>;
  return rows.map((r) => ({ ...r, vec: r.vec ?? 'n' }));
}

/** The states of these docs; an id with no row is gone (removed). */
export function replicaStatesOf(db: SearchDb, ids: number[]): ReplicaStateRow[] {
  if (ids.length === 0) return [];
  const rows = db.prepare(
    `SELECT d.id, d.kind, d.ref, d.hash, ${vecStateSql(db)} AS vec FROM doc d${docHeadHint(db)}
     WHERE d.id IN (${ids.map(() => '?').join(',')})`,
  ).all(...ids) as Array<Omit<ReplicaStateRow, 'vec'> & { vec: 'z' | 'v' | null }>;
  return rows.map((r) => ({ ...r, vec: r.vec ?? 'n' }));
}

type Stmt = Statement<unknown[]>;
/** Export statements, prepared once per connection (again once ident_doc_field is built): a first copy asks for every doc. */
const exportStmts = new WeakMap<SearchDb, { doc: Stmt; idents: Stmt; names: Stmt; vecs: Stmt; hint: string }>();

/** The docs a copy asked for, as stored (absent keys are skipped). */
export function exportReplicaDocs(db: SearchDb, keys: Array<{ kind: string; ref: string }>): ReplicaDoc[] {
  let stmts = exportStmts.get(db);
  const hint = identDocFieldHint(db);
  if (!stmts || stmts.hint !== hint) {
    stmts = {
      doc: db.prepare(`SELECT id, kind, ref, title, summary, note, meta, updated_at, hash FROM doc WHERE kind = ? AND ref = ?`),
      // A doc's tokens with their fields from ident_doc_field (db.ts), sorted after: through ident_doc
      // for its token order, each field was a lookup in the key, a random page a token.
      idents: db.prepare(`SELECT token FROM ident${hint} WHERE doc_id = ? AND field <> '${NAME_FIELD}' ORDER BY token`),
      names: db.prepare(`SELECT token FROM ident${hint} WHERE doc_id = ? AND field = '${NAME_FIELD}' ORDER BY token`),
      vecs: db.prepare(`SELECT seq, vec, pkey FROM doc_vec WHERE doc_id = ? ORDER BY seq`),
      hint,
    };
    exportStmts.set(db, stmts);
  }
  const { doc: selectDoc, idents: selectIdents, names: selectNames, vecs: selectVecs } = stmts;
  const out: ReplicaDoc[] = [];
  for (const key of keys) {
    const row = selectDoc.get(key.kind, key.ref) as
      | { id: number; kind: string; ref: string; title: string; summary: string; note: string; meta: string; updated_at: number; hash: string }
      | undefined;
    if (!row) continue;
    out.push({
      kind: row.kind,
      ref: row.ref,
      title: row.title,
      summary: row.summary,
      note: row.note,
      meta: row.meta,
      updatedAt: row.updated_at,
      hash: row.hash,
      idents: (selectIdents.all(row.id) as Array<{ token: string }>).map((r) => r.token),
      names: (selectNames.all(row.id) as Array<{ token: string }>).map((r) => r.token),
      vectors: (selectVecs.all(row.id) as Array<{ seq: number; vec: Buffer; pkey: string | null }>).map((r) => ({ seq: r.seq, vec: r.vec, ...(r.pkey ? { pkey: r.pkey } : {}) })),
    });
  }
  return out;
}

/**
 * Docs the search worker exported (search-worker-core.ts, op `export`: exportReplicaDocs on its
 * connection), as exportReplicaDocs gives them here: a vector crosses the thread as a Uint8Array, and
 * the copy's wire encodes a Buffer.
 */
export function replicaDocsFromWorker(docs: readonly ReplicaDoc[]): ReplicaDoc[] {
  return docs.map((d) => ({
    ...d,
    vectors: d.vectors.map((v) => {
      const b = v.vec as Uint8Array;
      return { ...v, vec: Buffer.isBuffer(b) ? b : Buffer.from(b.buffer, b.byteOffset, b.byteLength) };
    }),
  }));
}

/**
 * The stamps' reads, as statements a worker can run too (index.ts reads them off the loop). A
 * stamp's doc gives only its kind and ref, from the doc_head index: the planner takes the table's
 * rowid for the join, and a doc row is a long body (9 KB on average on a host's copy), so each
 * stamp read a page of its own. On a copy of a host's 22,266 stamps with its pages out of the OS
 * cache, the full pass read 9.1 s in all, up to 97 ms a slice of 50; through doc_head 0.5 s and
 * 8.5 ms (2026-12-13), the same rows.
 */
function tagsSelect(db: SearchDb): string {
  return `SELECT d.id, d.kind, d.ref, t.tag FROM replica_tag t JOIN doc d${docHeadHint(db)} ON d.id = t.doc_id`;
}

/** One slice of the copy's stamps in id order (docs with no stamp are left out). */
export function replicaTagsQuery(db: SearchDb, afterId: number, limit: number): { sql: string; args: unknown[] } {
  return { sql: `${tagsSelect(db)} WHERE t.doc_id > ? ORDER BY t.doc_id LIMIT ?`, args: [afterId, limit] };
}

/** The stamps of these docs (a doc with no stamp, or no row, is left out). */
export function replicaTagsOfQuery(db: SearchDb, ids: number[]): { sql: string; args: unknown[] } {
  return { sql: `${tagsSelect(db)} WHERE t.doc_id IN (${ids.map(() => '?').join(',')})`, args: ids };
}

/** replicaTagsQuery, read here. */
export function replicaTags(db: SearchDb, afterId: number, limit: number): ReplicaTagRow[] {
  const q = replicaTagsQuery(db, afterId, limit);
  return db.prepare(q.sql).all(...q.args) as ReplicaTagRow[];
}

/** replicaTagsOfQuery, read here. */
export function replicaTagsOf(db: SearchDb, ids: number[]): ReplicaTagRow[] {
  if (ids.length === 0) return [];
  const q = replicaTagsOfQuery(db, ids);
  return db.prepare(q.sql).all(...q.args) as ReplicaTagRow[];
}

export interface ReplicaImportResult {
  stored: number;
  /** Docs whose text was unchanged and whose own (more complete) vectors were kept. */
  keptVectors: number;
}

export interface ReplicaWriter {
  importDocs(docs: Array<ReplicaDoc & { tag: string }>): ReplicaImportResult;
}

export function createReplicaWriter(db: SearchDb, onChange: DocChangeListener = () => {}): ReplicaWriter {
  const selectExisting = db.prepare(`SELECT id, hash, updated_at FROM doc WHERE kind = ? AND ref = ?`);
  const touch = db.prepare(`UPDATE doc SET updated_at = ? WHERE id = ?`);
  const updateDoc = createDocRowUpdate(db);
  const insertDoc = db.prepare(
    `INSERT INTO doc (kind, ref, title, summary, note, meta, updated_at, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteFts = db.prepare(`DELETE FROM doc_fts WHERE rowid = ?`);
  const insertFts = db.prepare(
    `INSERT INTO doc_fts (rowid, title, summary, note, meta, tsub, ssub, nsub, msub) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const hasSeq0 = db.prepare(`SELECT 1 FROM doc_vec WHERE doc_id = ? AND seq = 0`);
  const setTag = db.prepare(
    `INSERT INTO replica_tag (doc_id, tag) VALUES (?, ?) ON CONFLICT(doc_id) DO UPDATE SET tag = excluded.tag`,
  );

  const importTx = db.transaction((docs: Array<ReplicaDoc & { tag: string }>): ReplicaImportResult => {
    let stored = 0;
    let keptVectors = 0;
    for (const doc of docs) {
      const existing = selectExisting.get(doc.kind, doc.ref) as { id: number; hash: string; updated_at: number } | undefined;
      let docId: number;
      let replaceVectors = true;
      if (existing && existing.hash === doc.hash) {
        // Same text: the FTS and identifier rows already describe it.
        docId = existing.id;
        if (existing.updated_at !== doc.updatedAt) touch.run(doc.updatedAt, docId);
        const incomingComplete = doc.vectors.some((v) => v.seq === 0);
        if (!incomingComplete && hasSeq0.get(docId)) {
          replaceVectors = false;
          keptVectors++;
        }
      } else {
        // writer.ts's protocol: FTS row out, doc row in place (rowid kept), FTS
        // row back from the new text, identifier rows made the source's (only
        // the rows that change are written).
        if (existing) {
          deleteFts.run(existing.id);
          updateDoc(existing.id, doc);
          docId = existing.id;
        } else {
          const info = insertDoc.run(doc.kind, doc.ref, doc.title, doc.summary, doc.note, doc.meta, doc.updatedAt, doc.hash);
          docId = Number(info.lastInsertRowid);
        }
        insertFts.run(docId, ...buildFtsColumns(doc));
        syncIdentRows(db, docId, doc.idents, doc.names ?? []);
      }
      // The source's vectors at the source's seqs, each with the key it sent: a row of another splitter
      // than this build's, or a slot row, is nothing without one (vector-slots.ts). A row that stays as
      // it is is not written.
      if (replaceVectors) writeVecRows(db, docId, readVecRows(db, docId), doc.vectors.map((v) => ({ seq: v.seq, vec: v.vec, pkey: v.pkey ?? null })));
      setTag.run(docId, doc.tag);
      onChange(docId);
      stored++;
    }
    return { stored, keptVectors };
  });

  return { importDocs: (docs) => importTx(docs) };
}

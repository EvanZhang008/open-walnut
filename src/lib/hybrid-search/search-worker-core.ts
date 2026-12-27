/**
 * The search worker's side: every index read a search makes, on a read-only connection of a worker
 * thread (search-worker.ts is the thread's entry, search-reader.ts the loop's side).
 *
 * A search held the server's loop for its whole keyword search, one turn of 40 to 45 statements:
 * the bm25 lanes, the df gate, the word forms' vocabulary reads, the candidates' cards (on a
 * 22,000-doc index 286 ms of CPU at the median and 701 ms at most, 2026-12-15; on the Mac a lane
 * alone held it 368 ms). Here the same code (query.ts keywordHits) reads the same file: the FTS
 * tokenizer is the table's own (unicode61, in its schema), no SQL function is registered on either
 * connection, and the connection is opened by src/lib/sqlite.ts as the loop's is (its pragmas, its
 * page cache of 16 MB).
 *
 * Each request is one read transaction (one snapshot, ended before the answer), so the connection
 * holds no read mark between searches and never holds a checkpoint back.
 */
import Database from '../sqlite.js';
import { createDocMatrix, type DocMatrix } from './doc-matrix.js';
import { readMaxCosines, readRecallCosinesNow, type RecallRead } from './doc-vec-cosine.js';
import { docCards, readStoredDoc, type DocCard, type SearchDb, type StoredDoc } from './db.js';
import { allowedDocIds, keywordHits, VOCAB_DDL, type KeywordHit, type KeywordSearchOptions } from './query.js';
import { exportReplicaDocs, type ReplicaDoc } from './replica.js';

/** The keyword search's options as they cross to the worker (no logger: a function cannot cross). */
export type KeywordWorkerOptions = Omit<KeywordSearchOptions, 'log'>;

export type SearchOp =
  /** The keyword hits of `typed`; with `scope`, also the doc ids of options.kinds and options.refPrefixes. */
  | { op: 'keyword'; typed: string; options: KeywordWorkerOptions; scope?: boolean }
  /** The cards of these doc ids (db.ts docCards). */
  | { op: 'cards'; ids: number[] }
  /** The stored rows of these docs, null where absent. */
  | { op: 'docs'; keys: Array<{ kind: string; ref: string }> }
  /** A copy's export of these docs (replica.ts exportReplicaDocs), absent ones skipped. */
  | { op: 'export'; keys: Array<{ kind: string; ref: string }> }
  /** Max cosine of `vec` per doc of `ids` (doc-vec-cosine.ts); with `firstOnlyUntil`, of each doc's first
   *  passage, stopping at that time (epoch ms). Asked of the vector worker only (vector-reads.ts). */
  | { op: 'cosines'; vec: Int8Array; ids: number[]; firstOnlyUntil?: number }
  /** The index's `k` docs nearest to `vec` (doc-matrix.ts). The vector worker's too. */
  | { op: 'recall'; vec: Int8Array; k: number }
  /** The `max` newest docs that have vectors, newest first: what a borrower's recall reads (borrowed-embedder.ts). */
  | { op: 'recallIds'; max: number };

export interface KeywordAnswer { hits: KeywordHit[]; scopeIds: number[] | null }

export type SearchOpAnswer<O extends SearchOp> =
  O extends { op: 'keyword' } ? KeywordAnswer
    : O extends { op: 'cards' } ? DocCard[]
      : O extends { op: 'export' } ? ReplicaDoc[]
        : O extends { op: 'cosines' } ? RecallRead
          : O extends { op: 'recall' } ? Array<{ docId: number; cos: number }>
            : O extends { op: 'recallIds' } ? number[]
              : Array<StoredDoc | null>;

/**
 * The newest docs that have vectors. Walked in doc_updated_id's order, which stops at the limit: left to
 * itself SQLite read every doc's whole row, its long texts with it, to sort them (88 to 1,194 ms against
 * 6 on 20,000 docs with long notes).
 */
export const RECALL_IDS_SQL = `SELECT id FROM doc INDEXED BY doc_updated_id
  WHERE id IN (SELECT doc_id FROM doc_vec WHERE seq = 0) ORDER BY updated_at DESC, id DESC LIMIT ?`;

/** A connection's matrix (doc-matrix.ts), by vector length. */
const matrices = new WeakMap<SearchDb, { dims: number; matrix: DocMatrix }>();
function matrixOf(db: SearchDb, dims: number): DocMatrix {
  const held = matrices.get(db);
  if (held?.dims === dims) return held.matrix;
  const matrix = createDocMatrix(dims);
  matrices.set(db, { dims, matrix });
  return matrix;
}

/** One request's answer, every read on `db` (a worker's connection, or an index no other thread can open). */
export function answerSearchOp<O extends SearchOp>(db: SearchDb, req: O): SearchOpAnswer<O> {
  switch (req.op) {
    case 'keyword': {
      const hits = keywordHits(db, req.typed, req.options);
      const scope = req.scope ? allowedDocIds(db, req.options.kinds, req.options.refPrefixes) : null;
      return { hits, scopeIds: scope ? [...scope] : null } as SearchOpAnswer<O>;
    }
    case 'cards':
      return docCards(db, req.ids) as SearchOpAnswer<O>;
    case 'docs':
      return req.keys.map((k) => readStoredDoc(db, k.kind, k.ref)) as SearchOpAnswer<O>;
    case 'export':
      return exportReplicaDocs(db, req.keys) as SearchOpAnswer<O>;
    case 'cosines':
      return (req.firstOnlyUntil !== undefined
        ? readRecallCosinesNow(db, req.vec, req.ids, req.firstOnlyUntil)
        : { best: readMaxCosines(db, req.vec, req.ids), partial: false }) as SearchOpAnswer<O>;
    case 'recall': {
      const matrix = matrixOf(db, req.vec.length);
      const held = matrix.nearest(req.vec, req.k);
      if (held) return held as SearchOpAnswer<O>; // however old: serveSearchWorker reads it again after the answer
      matrix.readNow(db);
      return matrix.nearest(req.vec, req.k) as SearchOpAnswer<O>;
    }
    case 'recallIds':
      return (db.prepare(RECALL_IDS_SQL).all(req.max) as Array<{ id: number }>).map((r) => r.id) as SearchOpAnswer<O>;
  }
}

/** The worker's connection: read-only, opened as the loop's is, with the vocabulary view the word forms read. */
export function openSearchWorkerDb(file: string): SearchDb {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    // TEMP, the connection's own: made outside any read transaction (query.ts makes it on first use otherwise).
    db.exec(VOCAB_DDL);
  } catch {
    // The word forms then read nothing, as on a connection whose vocabulary view failed.
  }
  return db;
}

/**
 * `db` whose every statement first checks `dropped()`, and throws when it says so: a request the
 * caller dropped (the loop writes the request's id into a shared buffer, which this
 * thread reads between statements, since its message handler cannot take a message while it runs).
 * The search's own catches turn the throws into empty reads, so what is left of it is plain JS, and
 * its answer is dropped.
 */
export function droppableDb(db: SearchDb, dropped: () => boolean): SearchDb {
  const guard = <T extends object>(stmt: T): T => {
    const guarded: T = new Proxy(stmt, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        if (prop === 'get' || prop === 'all' || prop === 'run' || prop === 'iterate') {
          return (...args: unknown[]) => {
            if (dropped()) throw new Error('the search was dropped');
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        // A statement method that returns the statement (a mode switch) returns this guarded one.
        return (...args: unknown[]) => {
          const out = (value as (...a: unknown[]) => unknown).apply(target, args);
          return out === target ? guarded : out;
        };
      },
    });
    return guarded;
  };
  return new Proxy(db, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop === 'prepare') return (sql: string) => guard(target.prepare(sql) as object);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

export interface SearchWorkerPort {
  on(event: 'message', listener: (value: unknown) => void): unknown;
  postMessage(value: unknown): void;
}

/** A request on the wire. `close`: end the connection and say so. `shrink`: give back what is held between searches. */
export type SearchWorkerMessage = { id: number; req: SearchOp } | { close: true } | { shrink: true };
export type SearchWorkerReply =
  | { id: number; ok: true; answer: unknown }
  | { id: number; ok: false; message: string; dropped?: true }
  | { closed: true }
  /** Sent once, when the connection is open: the worker started. */
  | { ready: true };

/**
 * Answers requests on `port`, one at a time in the order they came, each in its own read transaction.
 * `drop`: a shared buffer whose first slot the loop sets to the id of a request it no longer wants.
 */
export function serveSearchWorker(port: SearchWorkerPort, file: string, drop?: SharedArrayBuffer): void {
  const conn = openSearchWorkerDb(file);
  const dropFlag = drop ? new Int32Array(drop) : null;
  let current = 0;
  const db = dropFlag ? droppableDb(conn, () => Atomics.load(dropFlag, 0) === current) : conn;
  port.on('message', (raw) => {
    const m = raw as SearchWorkerMessage;
    if ('close' in m) {
      try { conn.close(); } catch { /* closed */ }
      port.postMessage({ closed: true } satisfies SearchWorkerReply);
      return;
    }
    if ('shrink' in m) {
      // Idle: the connection's page cache and this thread's garbage go; the thread and its compiled
      // code stay, so the next search pays no start.
      try { conn.exec('PRAGMA shrink_memory'); } catch { /* closed */ }
      matrices.delete(db);
      (globalThis as { Bun?: { gc?: (force: boolean) => void } }).Bun?.gc?.(true);
      return;
    }
    let reply: SearchWorkerReply;
    let open = false;
    current = m.id;
    try {
      conn.exec('BEGIN');
      open = true;
      const answer = answerSearchOp(db, m.req);
      reply = dropFlag && Atomics.load(dropFlag, 0) === m.id
        ? { id: m.id, ok: false, message: 'the search was dropped', dropped: true }
        : { id: m.id, ok: true, answer };
    } catch (error) {
      reply = { id: m.id, ok: false, message: error instanceof Error ? error.message : String(error) };
    } finally {
      current = 0;
    }
    let ended = !open;
    if (open) {
      try { conn.exec('COMMIT'); ended = true; } catch { try { conn.exec('ROLLBACK'); ended = true; } catch { /* below */ } }
    }
    try {
      port.postMessage(reply);
    } catch (error) {
      // An answer that cannot cross to the loop: this read fails, not the worker.
      port.postMessage({ id: m.id, ok: false, message: `its answer could not be sent: ${error instanceof Error ? error.message : String(error)}` } satisfies SearchWorkerReply);
    }
    // A read transaction that would not end: every later BEGIN would fail, so the thread ends, and
    // the reader starts another for the next read.
    if (!ended) throw new Error('the search worker could not end its read transaction');
    // The recall answered from the matrix it held; an old one is read again now, a slice between two
    // requests, so neither that recall nor the rescore after it waits for the whole read.
    if (m.req.op === 'recall') {
      const matrix = matrixOf(db, m.req.vec.length);
      // `conn`: `db` checks the drop flag of the request being answered, and this read is of none.
      if (matrix.due()) matrix.refresh(conn, () => new Promise((resolve) => { setImmediate(resolve); })).catch(() => { /* the next recall tries again */ });
    }
  });
  port.postMessage({ ready: true } satisfies SearchWorkerReply);
}

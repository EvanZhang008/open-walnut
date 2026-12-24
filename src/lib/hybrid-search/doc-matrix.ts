/**
 * The recall by meaning over every doc: the first passage's vector of each, held as one matrix, and
 * the best `k` by cosine. Brute force on purpose (12k docs, 12 MB, 10 to 20 ms). Run by the embed
 * worker with a query it just embedded (embed-worker.ts), and by the vector worker with one embedded
 * elsewhere (vector-reads.ts); never on a host's event loop. Imports nothing but types.
 *
 * A search never waits for a matrix to be read AGAIN. Every vector sits on a page of its own, so a
 * read is two random page reads a doc: 80 ms with the pages in memory, 4 s without them (21,000 docs,
 * measured 2026-12-24). It was read whole inside the first search 30 s after the last read, which on
 * a machine short of memory outlasted the 2.5 s an agent's search waits: most of those searches ranked
 * by keyword alone. So a matrix past MATRIX_TTL_MS still answers while the next one is read in slices,
 * and the caller's own jobs run between two slices. What an old one can get wrong is small: a doc
 * indexed since is missing from the recall (the keyword lanes have it), and the rescore reads every
 * candidate's vectors afresh, so a doc is never ranked by an old one.
 */
import type { VecReader } from './doc-vec-cosine.js';

/** A matrix older than this is due: the next recall starts reading it again. */
export const MATRIX_TTL_MS = 30_000;
/** Docs per statement of a read: about 50 ms of cold pages, the longest a job waits behind it. */
export const MATRIX_SLICE_DOCS = 256;

/** How long a search waits for a matrix that is only past its time: with its pages in memory the read ends within this. */
export const DUE_MATRIX_WAIT_MS = 200;
/** The longest any job waits for the first one, whatever its time. */
const FIRST_MATRIX_WAIT_MAX_MS = 30_000;

/** How long an answer waits for the read under way: never past `by` (epoch ms), and only a moment when one is held. */
export function matrixWaitMs(held: boolean, by: number, now: number): number {
  return Math.min(held ? DUE_MATRIX_WAIT_MS : FIRST_MATRIX_WAIT_MAX_MS, Math.max(0, by - now));
}

export interface RecallDoc { docId: number; cos: number }

export interface DocMatrix {
  /** Best `k` docs by cosine, best first, of the matrix held now, however old; null before the first read
   *  ended. All-zero vectors (quarantined docs) never surface. */
  nearest(query: Int8Array, k: number): RecallDoc[] | null;
  /** One is held. */
  ready(): boolean;
  /** None is held, or it is past its time. */
  due(): boolean;
  /** Read it again, `between` before every slice after the first. One read at a time: a call during one
   *  joins it. Rejects when the read fails, and the matrix held stays. */
  refresh(db: VecReader, between: () => Promise<void>): Promise<void>;
  /** The same read in one go, for a thread that has nothing to answer with yet. Throws when it fails. */
  readNow(db: VecReader): void;
  /** The index is another file now: drop the matrix, and a read under way with it. */
  forget(): void;
}

/** The ids of the docs with vectors, through the small index of them where the file has it (db.ts DOC_VEC_SEQ0). */
function vectoredDocs(db: VecReader): number[] {
  const read = (hint: string) => (db.prepare(`SELECT doc_id FROM doc_vec${hint} WHERE seq = 0`).all() as Array<{ doc_id: number }>).map((r) => r.doc_id);
  try { return read(' INDEXED BY doc_vec_seq0'); } catch { return read(''); }
}

interface Matrix { ids: number[]; mat: Int8Array }

/** One read of the matrix: a `yield` before every statement after the first. */
function* matrixRead(db: VecReader, dims: number): Generator<void, Matrix> {
  const docs = vectoredDocs(db);
  const ids: number[] = [];
  const mat = new Int8Array(docs.length * dims);
  for (let from = 0; from < docs.length; from += MATRIX_SLICE_DOCS) {
    yield;
    const slice = docs.slice(from, from + MATRIX_SLICE_DOCS);
    const rows = db.prepare(`SELECT doc_id, vec FROM doc_vec WHERE doc_id IN (${slice.map(() => '?').join(',')}) AND seq = 0`)
      .all(...slice) as Array<{ doc_id: number; vec: Uint8Array }>;
    for (const row of rows) {
      if (row.vec.byteLength !== dims) continue; // model changed mid-flight
      mat.set(new Int8Array(row.vec.buffer, row.vec.byteOffset, dims), ids.length * dims);
      ids.push(row.doc_id);
    }
  }
  return { ids, mat: mat.subarray(0, ids.length * dims) };
}

export function createDocMatrix(dims: number, now: () => number = Date.now): DocMatrix {
  let held: (Matrix & { readAt: number }) | null = null;
  let reading: Promise<void> | null = null;
  /** Raised by forget(): a read that began before it is of the old file. */
  let epoch = 0;

  return {
    ready: () => held !== null,
    due: () => !held || now() - held.readAt >= MATRIX_TTL_MS,
    forget() { epoch++; held = null; reading = null; },
    readNow(db) {
      const read = matrixRead(db, dims);
      for (;;) {
        const step = read.next();
        if (step.done) { held = { ...step.value, readAt: now() }; return; }
      }
    },
    refresh(db, between) {
      if (reading) return reading;
      const began = epoch;
      const run = (async () => {
        const read = matrixRead(db, dims);
        for (;;) {
          // Before the statement: the old file's connection may be closed by now.
          if (began !== epoch) return;
          const step = read.next();
          if (step.done) { held = { ...step.value, readAt: now() }; return; }
          await between();
        }
      })().finally(() => { if (reading === run) reading = null; });
      reading = run;
      return run;
    },
    nearest(query, k) {
      if (!held) return null;
      let qNorm = 0;
      for (let i = 0; i < dims; i++) qNorm += query[i]! * query[i]!;
      if (qNorm === 0 || k <= 0) return [];
      const m = held;
      const top: RecallDoc[] = [];
      for (let r = 0; r < m.ids.length; r++) {
        const off = r * dims;
        let dot = 0;
        let dNorm = 0;
        for (let i = 0; i < dims; i++) {
          const d = m.mat[off + i]!;
          dot += query[i]! * d;
          dNorm += d * d;
        }
        if (dNorm === 0) continue;
        const cos = dot / Math.sqrt(qNorm * dNorm);
        if (top.length < k) {
          top.push({ docId: m.ids[r]!, cos });
          if (top.length === k) top.sort((a, b) => a.cos - b.cos);
        } else if (cos > top[0]!.cos) {
          top[0] = { docId: m.ids[r]!, cos };
          top.sort((a, b) => a.cos - b.cos);
        }
      }
      return top.sort((a, b) => b.cos - a.cos);
    },
  };
}

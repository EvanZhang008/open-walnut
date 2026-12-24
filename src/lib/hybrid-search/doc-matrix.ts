/**
 * The recall by meaning over every doc: the first passage's vector of each, held as one matrix for a
 * moment, and the best `k` by cosine. Brute force on purpose (12k docs, 12 MB, 10 to 20 ms). Run by
 * the embed worker with a query it just embedded (embed-worker.ts), and by the vector worker with one
 * embedded elsewhere (vector-reads.ts); never on a host's event loop. Imports nothing but types.
 */
import type { VecReader } from './doc-vec-cosine.js';

/** A matrix older than this is read again (a recall tolerates that staleness). */
export const MATRIX_TTL_MS = 30_000;

export interface DocMatrix {
  /** Best `k` docs by cosine, best first. All-zero vectors (quarantined docs) never surface. Throws when the read fails. */
  topK(db: VecReader, query: Int8Array, k: number): Array<{ docId: number; cos: number }>;
  forget(): void;
}

export function createDocMatrix(dims: number, now: () => number = Date.now): DocMatrix {
  let matrix: { ids: number[]; mat: Int8Array; loadedAt: number } | null = null;

  function load(db: VecReader) {
    if (matrix && now() - matrix.loadedAt < MATRIX_TTL_MS) return matrix;
    const rows = db.prepare('SELECT doc_id, vec FROM doc_vec WHERE seq = 0').all() as Array<{ doc_id: number; vec: Uint8Array }>;
    const ids: number[] = [];
    const mat = new Int8Array(rows.length * dims);
    for (const row of rows) {
      if (row.vec.byteLength !== dims) continue; // model changed mid-flight
      mat.set(new Int8Array(row.vec.buffer, row.vec.byteOffset, dims), ids.length * dims);
      ids.push(row.doc_id);
    }
    matrix = { ids, mat: mat.subarray(0, ids.length * dims), loadedAt: now() };
    return matrix;
  }

  return {
    forget() { matrix = null; },
    topK(db, query, k) {
      let qNorm = 0;
      for (let i = 0; i < dims; i++) qNorm += query[i]! * query[i]!;
      if (qNorm === 0 || k <= 0) return [];
      const m = load(db);
      const top: Array<{ docId: number; cos: number }> = [];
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

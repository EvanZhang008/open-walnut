/**
 * A doc's vector rows as positions (src/lib/hybrid-search/vector-slots.ts): a row that holds
 * passage p reads as seq p, wherever it sits, so a test can compare what a doc holds with the
 * passages it should hold. A row that holds no passage keeps its own seq (an extra row then shows).
 * Also checks the layout's rule for older builds: a row below slotBase sits at its own position.
 */
import { coveredPositions, slotBase } from '../../src/lib/hybrid-search/vector-slots.js';

export function rowsByPosition<R extends { seq: number; vec: Uint8Array; pkey: string | null }>(rows: readonly R[], keys: readonly string[]): R[] {
  const base = slotBase(keys.length);
  for (const r of rows) {
    if (r.seq < base && r.pkey !== null && r.pkey !== keys[r.seq] && r.vec.some((x) => x !== 0)) {
      throw new Error(`vector row at seq ${r.seq} holds another passage (below the slot base ${base})`);
    }
  }
  const positionOf = new Map<number, number>();
  for (const [p, row] of coveredPositions(rows, keys)) positionOf.set(row.seq, p);
  return rows.map((r) => (positionOf.has(r.seq) ? { ...r, seq: positionOf.get(r.seq)! } : r)).sort((a, b) => a.seq - b.seq);
}

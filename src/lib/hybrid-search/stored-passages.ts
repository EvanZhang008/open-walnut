/**
 * Passages this index already holds vectors for, with those vectors: what another machine's vectors
 * are compared with before its first ones are stored beside them (embed-elsewhere.ts). The key a row
 * keeps of its passage's text (vector-reuse.ts) says the vector is of exactly this text.
 */
import type { SearchDb } from './db.js';
import { passageKey } from './vector-reuse.js';

export interface StoredPassage {
  kind: string;
  ref: string;
  text: string;
  vec: Int8Array;
}

/** Vector rows looked at, from the newest doc that has any (after a long time without a model the
 *  newest docs have none). Keys alone, so about a millisecond. */
const ROWS_SCANNED = 1_000;
/** Short docs only: their whole text is read and split on the host's thread. */
const MAX_PASSAGES = 4;

export function sampleStoredPassages(
  db: SearchDb,
  passagesOf: (doc: { kind: string; title: string; summary: string; note: string }) => string[],
  dims: number,
  limit: number,
  allow: (doc: { kind: string; ref: string }) => boolean,
): StoredPassage[] {
  const out: StoredPassage[] = [];
  const digest = db.prepare('SELECT vec, pkey FROM doc_vec WHERE doc_id = ? AND seq = 0');
  const body = db.prepare('SELECT title, summary, note FROM doc WHERE id = ?');
  const head = db.prepare('SELECT id, kind, ref FROM doc WHERE id = ?');
  const rows = db.prepare('SELECT doc_id, seq FROM doc_vec ORDER BY doc_id DESC, seq DESC LIMIT ?').all(ROWS_SCANNED) as Array<{ doc_id: number; seq: number }>;
  let last = -1;
  for (const { doc_id: id, seq } of rows) {
    if (out.length >= limit) break;
    // A doc's first row here is its last passage.
    if (id === last) continue;
    last = id;
    if (seq >= MAX_PASSAGES) continue;
    const doc = head.get(id) as { id: number; kind: string; ref: string } | undefined;
    if (!doc || !allow({ kind: doc.kind, ref: doc.ref })) continue;
    const row = digest.get(doc.id) as { vec: Uint8Array; pkey: string | null } | undefined;
    if (!row?.pkey || row.vec.byteLength !== dims) continue;
    const vec = new Int8Array(row.vec.buffer, row.vec.byteOffset, dims).slice();
    if (vec.every((v) => v === 0)) continue;
    const text = body.get(doc.id) as { title: string; summary: string; note: string } | undefined;
    const first = text ? passagesOf({ kind: doc.kind, ...text })[0] : undefined;
    if (first && passageKey(first) === row.pkey) out.push({ kind: doc.kind, ref: doc.ref, text: first, vec });
  }
  return out;
}

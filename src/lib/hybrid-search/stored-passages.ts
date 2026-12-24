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

/** Docs looked at, newest first: a few row reads each, so the whole sample stays a few milliseconds. */
const DOCS_SCANNED = 48;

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
  const newest = db.prepare('SELECT id, kind, ref FROM doc ORDER BY updated_at DESC LIMIT ?').all(DOCS_SCANNED) as Array<{ id: number; kind: string; ref: string }>;
  for (const doc of newest) {
    if (out.length >= limit) break;
    if (!allow({ kind: doc.kind, ref: doc.ref })) continue;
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

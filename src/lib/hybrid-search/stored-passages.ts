/**
 * Passages this index already holds vectors for, with those vectors: what another machine's vectors
 * are compared with before its first ones are stored beside them (embed-elsewhere.ts). The key a row
 * keeps of its passage's text (vector-reuse.ts) says the vector is of exactly this text.
 */
import type { SearchDb } from './db.js';
import { passageKey } from './vector-reuse.js';
import { slotBase } from './vector-slots.js';

export interface StoredPassage {
  kind: string;
  ref: string;
  text: string;
  vec: Int8Array;
}

/** Docs looked at, from the newest that has vectors (after a long time without a model the newest docs
 *  have none), two key seeks each. */
const DOCS_SCANNED = 150;
/** A doc's whole text is read and split on the host's thread: short ones, or with none of those the
 *  shortest long one, so an index of long docs alone is compared too. */
const SHORT_PASSAGES = 4;
/** The scan gives the event loop its turn after this long (8 to 27 ms in one go on a loaded machine). */
const SLICE_MS = 2;

export async function sampleStoredPassages(
  db: SearchDb,
  passagesOf: (doc: { kind: string; title: string; summary: string; note: string }) => string[],
  dims: number,
  limit: number,
  allow: (doc: { kind: string; ref: string }) => boolean,
  opts: { closed?: () => boolean; now?: () => number; turn?: () => Promise<void> } = {},
): Promise<StoredPassage[]> {
  const now = opts.now ?? (() => performance.now());
  const turn = opts.turn ?? (() => new Promise<void>((resolve) => { setImmediate(resolve); }));
  let since = now();
  /** False: the index was closed meanwhile. */
  const goOn = async (): Promise<boolean> => {
    if (now() - since >= SLICE_MS) { await turn(); since = now(); }
    return opts.closed?.() !== true;
  };
  const before = db.prepare('SELECT doc_id, seq FROM doc_vec WHERE doc_id < ? ORDER BY doc_id DESC, seq DESC LIMIT 1');
  const head = db.prepare('SELECT kind, ref FROM doc WHERE id = ?');
  const digest = db.prepare('SELECT vec, pkey FROM doc_vec WHERE doc_id = ? AND seq = 0');
  const body = db.prepare('SELECT title, summary, note FROM doc WHERE id = ?');
  const sampleOf = (id: number, doc: { kind: string; ref: string }): StoredPassage | null => {
    const row = digest.get(id) as { vec: Uint8Array; pkey: string | null } | undefined;
    if (!row?.pkey || row.vec.byteLength !== dims) return null;
    const vec = new Int8Array(row.vec.buffer, row.vec.byteOffset, dims).slice();
    if (vec.every((v) => v === 0)) return null;
    const text = body.get(id) as { title: string; summary: string; note: string } | undefined;
    const first = text ? passagesOf({ kind: doc.kind, ...text })[0] : undefined;
    return first && passageKey(first) === row.pkey ? { kind: doc.kind, ref: doc.ref, text: first, vec } : null;
  };
  const out: StoredPassage[] = [];
  const long: Array<{ id: number; seq: number; doc: { kind: string; ref: string } }> = [];
  let last = Number.MAX_SAFE_INTEGER;
  for (let n = 0; n < DOCS_SCANNED && out.length < limit; n++) {
    if (!await goOn()) return [];
    // A doc's last passage says how long it is.
    const at = before.get(last) as { doc_id: number; seq: number } | undefined;
    if (!at) break;
    last = at.doc_id;
    const doc = head.get(at.doc_id) as { kind: string; ref: string } | undefined;
    if (!doc || !allow({ kind: doc.kind, ref: doc.ref })) continue;
    // Slot rows (vector-slots.ts) are given out from slotBase up, so the last one says about the same.
    const seq = at.seq < slotBase(0) ? at.seq : at.seq - slotBase(0) + 1;
    if (seq >= SHORT_PASSAGES) { long.push({ id: at.doc_id, seq, doc }); continue; }
    if (!await goOn()) return [];
    const got = sampleOf(at.doc_id, doc);
    if (got) out.push(got);
  }
  if (out.length > 0 || limit < 1) return out;
  for (const l of long.sort((a, b) => a.seq - b.seq).slice(0, 3)) {
    if (!await goOn()) return [];
    const got = sampleOf(l.id, l.doc);
    if (got) return [got];
  }
  return out;
}

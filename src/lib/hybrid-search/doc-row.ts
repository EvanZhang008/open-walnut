/** The one UPDATE of a stored doc row (writer.ts, replica.ts): it keeps the row's size (sqlite-row-pad.ts). */

import { blobSerial, rowPadFor, serialOf, textSerial } from '../sqlite-row-pad.js';
import type { SearchDb } from './db.js';

export interface DocRowText {
  title: string;
  summary: string;
  note: string;
  meta: string;
  updatedAt: number;
  hash: string;
}

/** Writes `doc` over the row `id`. Called inside the caller's transaction. */
export function createDocRowUpdate(db: SearchDb): (id: number, doc: DocRowText) => void {
  // octet_length reads a length from the row's header, never the text.
  const sizes = db.prepare(
    `SELECT octet_length(kind) AS kind, octet_length(ref) AS ref, octet_length(title) AS title,
       octet_length(summary) AS summary, octet_length(note) AS note, octet_length(meta) AS meta,
       updated_at, octet_length(hash) AS hash, octet_length(row_pad) AS pad FROM doc WHERE id = ?`,
  );
  const update = db.prepare(
    `UPDATE doc SET title = ?, summary = ?, note = ?, meta = ?, updated_at = ?, hash = ?, row_pad = zeroblob(?)
     WHERE id = ?`,
  );
  return (id, doc) => {
    const at = sizes.get(id) as Record<'kind' | 'ref' | 'title' | 'summary' | 'note' | 'meta' | 'updated_at' | 'hash', number> & { pad: number | null };
    // In the table's order; the id is the rowid, stored as NULL.
    const own = [0, textSerial(at.kind), textSerial(at.ref)];
    const pad = rowPadFor(
      [...own, textSerial(at.title), textSerial(at.summary), textSerial(at.note), textSerial(at.meta), serialOf(at.updated_at), textSerial(at.hash), at.pad === null ? 0 : blobSerial(at.pad)],
      [...own, ...[doc.title, doc.summary, doc.note, doc.meta, doc.updatedAt, doc.hash].map(serialOf)],
    );
    update.run(doc.title, doc.summary, doc.note, doc.meta, doc.updatedAt, doc.hash, pad, id);
  };
}

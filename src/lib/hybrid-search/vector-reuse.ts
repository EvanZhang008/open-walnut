/**
 * Vector reuse across a content change (writer.ts, upsert step 5).
 *
 * A changed doc used to lose EVERY vector, so a session that gained two turns
 * paid for all of its passages again: up to 40 inferences of a 1400-char
 * passage, minutes on a loaded machine, every time the 10-minute session sync
 * re-read it. Most of those passages have the same text as before, and the
 * splitter keeps it so: a chunk's boundaries depend on the text near them
 * (split-anchors.ts), not on where a session's window starts. Measured on
 * made-up sessions and tasks (tests/lib/passage-day-sim.ts, 2026-12-24): a
 * session changes 3.2 of its 32 passages an upsert (4.5 of 31 with the splitter
 * before), a task 2 of its 15 (as before). A change to meta only (project, tags, host)
 * keeps all of them, and is not split at all (sameText).
 *
 * A passage's identity is the hash of its TEXT (`passageKey`). A vector the
 * backfill or this reuse writes carries the key of the text it embeds
 * (doc_vec.pkey). A row without one (written by a build before 2026-12-14, or by
 * a copy's import from a source that sent none) is keyed from the stored doc row
 * before the update: stored vector `seq` is the embedding of passage `seq` of the
 * old text under the splitter of THAT build (`keylessPassagesOf`, chunk.ts
 * passagesFromStart), because every vector write is guarded by the doc's content
 * hash (writer.ts). Through today's splitter it would name another text. Rows
 * written before that guard existed may hold an embed that raced an upsert;
 * reusableVectors drops a doc's rows when their layout shows it.
 * After the update, each new passage whose text hash has a stored vector keeps
 * that vector, in a slot row that stays where it is from then on (vector-slots.ts:
 * the layout, and why older builds still read it right). seq 0 is restored only when EVERY new passage got one, so seq 0 still
 * means "fully vectored" and the backfill's resume path (heldPassages) embeds
 * exactly the passages that are missing.
 *
 * SPARES (vec_spare). A vector the new layout does not place is kept by its key
 * instead of being dropped, and the backfill takes a passage's vector from there
 * before it asks the worker (index.ts backfillVectors). Measured 2026-12-14 on
 * the same synthetic docs, 20 changes each, passages embedded before and after
 * spares (tests/lib/hybrid-search-spare-vectors.test.ts pins each):
 *  - the digest (seq 0) of a growing doc: its text did not change, but it waited
 *    for the rest and was embedded again on every change (session 59 -> 42);
 *  - a doc past REUSE_MAX_TEXT_CHARS (a session whose summary holds a plan, a
 *    task with a long log): every change embedded all 40 passages (764 and 800
 *    for 20 changes), now only the new ones;
 *  - a structured doc past the passage cap (`spread`): one more chunk moves
 *    which chunks are kept, and a chunk kept again had lost its vector (153 for
 *    a 50k note). Its spares stay after it is complete, at most SPARES_PER_DOC;
 *  - an embed that raced an upsert: its vectors are spares of the new text.
 * Spares of any other doc go once it is complete. A spare is a vector of the
 * index's model (db.ts drops them all when the model or the passage policy
 * changes, and when another build changed the model meanwhile).
 *
 * Splitting runs on the host thread, inside the upsert's transaction, so a
 * change splits once: the old side is read from the keys its rows carry, else
 * from the passage keys a doc was last split into (the new text of its previous
 * change, or the text the backfill embedded), kept by doc id and content hash
 * for the most recent KEY_CACHE_DOCS docs, and split again only when neither is
 * there (rows of an older build, at the first change of a doc in a process).
 */

import { createHash } from 'node:crypto';
import { MAX_CHUNKS_PER_DOC } from './chunk.js';
import type { SearchDb } from './db.js';
import { isZeroVector, planChangedRows, type VecRow } from './vector-slots.js';

/**
 * Docs longer than this (title + summary + note) are not split by an upsert:
 * their vectors wait as spares, and the backfill, which splits the doc anyway to
 * embed it, places them (no inference for a passage whose text it had). The
 * upsert runs on the host's event loop, and the reuse splits the new text into
 * passages (and the old one when its keys are not kept) and copies the kept rows.
 * Measured on one changed session upsert: p50 0.9 ms without the reuse, 2.9 ms with
 * it at 50 KB, 6.7 ms at 95 KB (the splitter of 2026-12-24 takes about two thirds
 * of the time of the one before on those, and 0.6 ms more on the next). The worst
 * shape under the bound, a 63.9k-character note of 3-character paragraphs, took
 * 141 ms an upsert with the old splitter and takes 4.4 ms, 2.9 to 3.5 ms when
 * its keys are kept (measured 2026-10-09, load 16 to 20). A session body is
 * capped at 50 KB, but its summary (the session's and its task's, a plan) is
 * not, so a session doc passes this bound too.
 */
export const REUSE_MAX_TEXT_CHARS = 64_000;

/** Docs whose last passage keys are kept (about 40 keys of 40 hex chars each
 *  at most): the ones a sync is changing now. */
export const KEY_CACHE_DOCS = 256;

/**
 * Spare vectors one doc keeps (vec_spare), newest first: twice what it shows at once. A doc past
 * REUSE_MAX_TEXT_CHARS spares all it shows at each change (MAX_CHUNKS_PER_DOC), and the chunks a
 * `spread` stride stopped showing must survive beside them: at one doc's worth, the 80k note
 * below embedded 168 passages for 20 changes, at two 53 (50 of them new text).
 */
export const SPARES_PER_DOC = 2 * MAX_CHUNKS_PER_DOC;

export interface StoredVecRow {
  seq: number;
  vec: Buffer;
}

export interface DocText {
  title: string;
  summary: string;
  note: string;
}

/** The doc whose text the rows embed, as the writer sees it. */
export interface TextDoc { kind: string; title: string; summary?: string; note?: string }

/** A doc's passage texts in seq order, under the index's passage policy. */
export type PassagesOf = (doc: DocText & { kind: string }) => string[];

export function docTextChars(doc: DocText): number {
  return doc.title.length + doc.summary.length + doc.note.length;
}

export function passageKey(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}


/**
 * Stored vectors keyed by the text hash of the passage each one embeds, or
 * null when the rows cannot be trusted to describe `oldPassages`. Before writes
 * were hash-guarded, an embed that raced an upsert could leave one version's
 * vectors on the next version's text; when the passage count moved in between,
 * the rows say so (a seq past the old layout, or a "complete" doc whose seqs
 * are not exactly 0..n-1), and nothing of such a doc is reused.
 */
export function reusableVectors(
  oldPassages: string[],
  rows: StoredVecRow[],
): Map<string, Buffer> | null {
  return reusableVectorsByKey(oldPassages.map(passageKey), rows);
}

/** Whether rows at positions can be those of a doc of `n` passages (see reusableVectors). */
function fitsLayout(n: number, rows: ReadonlyArray<{ seq: number }>): boolean {
  return n > 0 && rows.length > 0 && !rows.some((r) => r.seq < 0 || r.seq >= n)
    && (rows.length === n || !rows.some((r) => r.seq === 0));
}

/** reusableVectors, from the old passages' keys. */
export function reusableVectorsByKey(
  oldKeys: string[],
  rows: StoredVecRow[],
): Map<string, Buffer> | null {
  if (!fitsLayout(oldKeys.length, rows)) return null;
  const out = new Map<string, Buffer>();
  for (const row of rows) {
    if (isZeroVector(row.vec)) continue;
    out.set(oldKeys[row.seq]!, row.vec);
  }
  return out.size > 0 ? out : null;
}

/** The vectors a doc about to change can give its new text, by passage key. */
export interface ReuseSet {
  /** Its stored vectors and its spares (a stored one wins a key both hold). */
  vectors: Map<string, Buffer>;
  /** When each one from vec_spare was spared; one from doc_vec has none. */
  sparedAt: Map<string, number>;
}

export interface RestorePlan {
  /** The doc's rows for its new text, each with its passage's key (the caller writes those that change). */
  rows: Array<{ seq: number; vec: Uint8Array; pkey: string }>;
  /** Vectors placed at the new text's seqs. */
  kept: number;
  /** Every new seq got one, seq 0 included: no inference needed. */
  complete: boolean;
  /** Keys of the vectors placed. */
  placed: Set<string>;
  /** Passages of the new text. */
  passages: number;
  /** Keys of the new text's passages. */
  keys: Set<string>;
  /** The same by position, the digest at 0. */
  order: string[];
}

export interface VectorReuse {
  /** Reusable vectors of a doc about to change, from its stored `rows`. Call
   *  BEFORE the doc row is updated: the stored seqs describe the old text.
   *  Null: none. */
  collect(docId: number, rows: ReadonlyArray<{ seq: number; vec: Uint8Array; pkey: string | null }>, anyLength?: boolean): ReuseSet | null;
  /** The doc's vector rows for its new text (vector-slots.ts planChangedRows: a
   *  row that still holds a passage stays where it is), for the caller to write
   *  (it leaves a row that stays as it is). `stored`: its rows before the change.
   *  `hash` is the doc's new content hash. Null when the new text is past
   *  REUSE_MAX_TEXT_CHARS (not split; the backfill places them). */
  restore(
    docId: number,
    doc: { kind: string; title: string; summary?: string; note?: string },
    hash: string,
    reuse: Map<string, Buffer>,
    stored: readonly VecRow[],
  ): RestorePlan | null;
  /** The passages of a doc's text at `hash`, split elsewhere (the backfill):
   *  kept so its next change does not split that text again. */
  remember(docId: number, kind: string, hash: string, passages: string[]): void;
  /** The keys of the passages of the doc's stored text, by position (the ones kept from its last
   *  split, else split now). Call BEFORE the doc row is updated. Null past REUSE_MAX_TEXT_CHARS. */
  storedKeys(docId: number): string[] | null;
  /** storedKeys, only when they are kept: it never splits. */
  keptKeys(docId: number, kind: string, hash: string): string[] | null;
  /** The doc's stored title, summary and note are `doc`'s: only its meta, names or identifiers
   *  change, and `rows` embed the text it keeps, whichever splitter laid it out, with a key or
   *  without, all of its passages or some, and however long it is. Its keys go on under `hash`. Call
   *  BEFORE the doc row is updated. */
  sameText(docId: number, doc: TextDoc, hash: { was: string; now: string }, rows: ReadonlyArray<{ seq: number; vec: Uint8Array; pkey: string | null }>): boolean;
}

/**
 * vec_spare, the vectors a doc holds that its current layout does not show.
 * `kept(kind, passages)`: whether a COMPLETE doc keeps its spares, which pays
 * only where a later change can show a chunk again (`spread` past the cap).
 */
export interface SpareStore {
  /** Whether a complete doc of `kind` with `passages` passages keeps its spares. */
  keeps(kind: string, passages: number): boolean;
  /** The doc's spares by key. */
  read(docId: number): Map<string, Buffer>;
  /** Add spares (zero vectors are never kept), then keep the newest SPARES_PER_DOC. */
  add(docId: number, entries: Iterable<[key: string, vec: Buffer, at: number]>): void;
  /** Drop these keys of the doc's spares (placed in doc_vec again). */
  drop(docId: number, keys: Iterable<string>): void;
  /** Drop all of the doc's spares. */
  dropAll(docId: number): void;
  /** The doc is complete: drop the spares it shows now, and all of them unless `keeps` says otherwise. */
  settle(docId: number, kind: string, passages: number): void;
}

export function createSpareStore(db: SearchDb, kept: (kind: string, passages: number) => boolean): SpareStore {
  const select = db.prepare(`SELECT pkey, vec FROM vec_spare WHERE doc_id = ?`);
  const insert = db.prepare(`INSERT OR REPLACE INTO vec_spare (doc_id, pkey, vec, at) VALUES (?, ?, ?, ?)`);
  const dropAll = db.prepare(`DELETE FROM vec_spare WHERE doc_id = ?`);
  const dropKey = db.prepare(`DELETE FROM vec_spare WHERE doc_id = ? AND pkey = ?`);
  const dropShown = db.prepare(
    `DELETE FROM vec_spare WHERE doc_id = ? AND pkey IN (SELECT pkey FROM doc_vec WHERE doc_id = ? AND pkey IS NOT NULL)`,
  );
  const trim = db.prepare(
    `DELETE FROM vec_spare WHERE doc_id = ? AND pkey NOT IN
       (SELECT pkey FROM vec_spare WHERE doc_id = ? ORDER BY at DESC, pkey LIMIT ${SPARES_PER_DOC})`,
  );
  const count = db.prepare(`SELECT COUNT(*) AS n FROM vec_spare WHERE doc_id = ?`);
  const add = (docId: number, entries: Iterable<[string, Buffer, number]>): void => {
    let added = 0;
    for (const [key, vec, at] of entries) {
      if (isZeroVector(vec)) continue;
      insert.run(docId, key, vec, at);
      added++;
    }
    if (added > 0 && (count.get(docId) as { n: number }).n > SPARES_PER_DOC) trim.run(docId, docId);
  };
  return {
    keeps: kept,
    read(docId) {
      return new Map((select.all(docId) as Array<{ pkey: string; vec: Buffer }>).map((r) => [r.pkey, r.vec]));
    },
    add,
    drop(docId, keys) {
      for (const key of keys) dropKey.run(docId, key);
    },
    dropAll(docId) {
      dropAll.run(docId);
    },
    settle(docId, kind, passages) {
      if (kept(kind, passages)) dropShown.run(docId, docId);
      else dropAll.run(docId);
    },
  };
}

/**
 * The writer's side of the reuse, inside its upsert transaction. `keylessPassagesOf`: the passages a
 * row without a key was embedded from (default: `passagesOf`, an index whose splitter never changed).
 */
export function createVectorReuse(db: SearchDb, passagesOf: PassagesOf, spares?: SpareStore, keylessPassagesOf?: PassagesOf): VectorReuse {
  const selectText = db.prepare(`SELECT kind, title, summary, note, hash FROM doc WHERE id = ?`);
  const selectSpares = db.prepare(`SELECT pkey, vec, at FROM vec_spare WHERE doc_id = ?`);
  // The lengths first (read from the row's header): most changes are of another length, and then no
  // text is read. The compare itself runs in SQLite.
  const selectSame = db.prepare(
    `SELECT 1 FROM doc WHERE id = ? AND octet_length(note) = ? AND octet_length(summary) = ? AND octet_length(title) = ?
       AND title = ? AND summary = ? AND note = ?`,
  );
  // Insertion order is recency: a hit or a write moves the doc to the end.
  const keyCache = new Map<number, { kind: string; hash: string; keys: string[] }>();
  const keep = (docId: number, kind: string, hash: string, keys: string[]): void => {
    keyCache.delete(docId);
    keyCache.set(docId, { kind, hash, keys });
    if (keyCache.size > KEY_CACHE_DOCS) keyCache.delete(keyCache.keys().next().value!);
  };
  /** The stored rows by key: from the keys they carry, and the rest from the old text's split. */
  const storedByKey = (docId: number, rows: Array<StoredVecRow & { pkey: string | null }>, anyLength: boolean): Map<string, Buffer> | null => {
    if (rows.length === 0) return null;
    const out = new Map<string, Buffer>();
    for (const row of rows) if (row.pkey && !isZeroVector(row.vec)) out.set(row.pkey, row.vec);
    if (rows.some((r) => !r.pkey)) {
      // Rows of an older build or a copy's import: keyed by the split of the text they embed, as
      // the build that wrote them split it.
      const old = selectText.get(docId) as (DocText & { kind: string; hash: string }) | undefined;
      if (old && (anyLength || docTextChars(old) <= REUSE_MAX_TEXT_CHARS)) {
        // The hash covers every text field, and the kind picks the policy: the
        // same pair is the same passages.
        const kept = keylessPassagesOf ? undefined : keyCache.get(docId);
        const oldKeys = kept && kept.hash === old.hash && kept.kind === old.kind
          ? kept.keys
          : (keylessPassagesOf ?? passagesOf)(old).map(passageKey);
        // The rows without a key only: a slot row beside them (seq past the old layout) would make
        // reusableVectorsByKey distrust them all.
        const keyless = rows.filter((r) => !r.pkey);
        for (const [key, vec] of reusableVectorsByKey(oldKeys, keyless) ?? []) if (!out.has(key)) out.set(key, vec);
      }
    }
    return out.size > 0 ? out : null;
  };
  return {
    collect(docId, rows, anyLength = false) {
      const stored = storedByKey(docId, rows as Array<StoredVecRow & { pkey: string | null }>, anyLength);
      const spared = spares ? selectSpares.all(docId) as Array<{ pkey: string; vec: Buffer; at: number }> : [];
      if (!stored && spared.length === 0) return null;
      const vectors = new Map<string, Buffer>();
      const sparedAt = new Map<string, number>();
      for (const row of spared) { vectors.set(row.pkey, row.vec); sparedAt.set(row.pkey, row.at); }
      for (const [key, vec] of stored ?? []) { vectors.set(key, vec); sparedAt.delete(key); }
      return { vectors, sparedAt };
    },
    restore(docId, doc, hash, reuse, stored) {
      const text = { kind: doc.kind, title: doc.title, summary: doc.summary ?? '', note: doc.note ?? '' };
      if (docTextChars(text) > REUSE_MAX_TEXT_CHARS) return null;
      const newKeys = passagesOf(text).map(passageKey);
      keep(docId, doc.kind, hash, newKeys);
      const plan = planChangedRows(stored, newKeys, reuse);
      return { rows: plan.rows, kept: plan.kept, complete: plan.complete, placed: plan.placed, passages: newKeys.length, keys: new Set(newKeys), order: newKeys };
    },
    remember(docId, kind, hash, passages) {
      keep(docId, kind, hash, passages.map(passageKey));
    },
    storedKeys(docId) {
      const old = selectText.get(docId) as (DocText & { kind: string; hash: string }) | undefined;
      if (!old || docTextChars(old) > REUSE_MAX_TEXT_CHARS) return null;
      const kept = keyCache.get(docId);
      return kept && kept.hash === old.hash && kept.kind === old.kind ? kept.keys : passagesOf(old).map(passageKey);
    },
    keptKeys(docId, kind, hash) {
      const kept = keyCache.get(docId);
      return kept && kept.hash === hash && kept.kind === kind ? kept.keys : null;
    },
    sameText(docId, doc, hash, rows) {
      // A zero marker (quarantine, no text) goes: the change is its retry.
      if (rows.length === 0 || rows.some((r) => isZeroVector(r.vec))) return false;
      const text = { title: doc.title, summary: doc.summary ?? '', note: doc.note ?? '' };
      const bytes = (s: string): number => Buffer.byteLength(s);
      if (!selectSame.get(docId, bytes(text.note), bytes(text.summary), bytes(text.title), text.title, text.summary, text.note)) return false;
      // Rows without a key are taken at their word only where their layout can be this text's.
      const keyless = rows.filter((r) => !r.pkey);
      if (keyless.length > 0 && !fitsLayout((keylessPassagesOf ?? passagesOf)({ kind: doc.kind, ...text }).length, keyless)) return false;
      const kept = keyCache.get(docId);
      if (kept && kept.hash === hash.was && kept.kind === doc.kind) keep(docId, doc.kind, hash.now, kept.keys);
      return true;
    },
  };
}

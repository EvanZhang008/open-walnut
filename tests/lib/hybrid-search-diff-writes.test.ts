/**
 * An upsert writes only the rows that change (src/lib/hybrid-search/writer.ts upsertTx, replica.ts
 * importTx): the ident rows and the vector rows a doc keeps are left as they are.
 *
 * Why (2026-12-15): each write of a session doc deleted all its ident rows and all its vector rows
 * and wrote them again. A session's identifiers are its commit SHAs, each on its own leaf page of
 * the ident key, and each vector row has an overflow page: on the Mac those deletes were 5.5 s of
 * the event loop's stalls over four days, up to 735 ms in one call after a wake.
 *
 * Two proofs:
 *   - the same histories leave exactly the rows the delete-all writer left (a golden file the
 *     writer of trunk 2c9dbe3842 wrote; see GOLDEN for how to write it again), every
 *     table and the full-text answers, over the shapes that go wrong: identifiers added, removed
 *     and kept, a token both a name and an identifier, more and fewer vector rows, a hole in the
 *     seqs, a zero marker, a doc whose vectors all go, rows with no key, a copy's import;
 *   - the class guard: on every upsert path, a write that changes no identifier, name or passage
 *     writes no row of any per-doc table, each table found in the schema (a table added later
 *     is in it without a change here); and the common write, a session that gained one commit SHA
 *     or one turn, writes a few rows however many the doc holds (the commit's 267 rows to 1).
 *     Its limits: it leaves out the meta table, where the per-session ledger rows live, and it
 *     drives writer.upsert and the copy's importDocs only, so a full rewrite added in wiring.ts
 *     (or any caller) is outside it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSearchDb, type SearchDb } from '../../src/lib/hybrid-search/db.js';
import { createWriter, identRowsAfter, syncIdentRows, type Doc, type Writer } from '../../src/lib/hybrid-search/writer.js';
import Database from '../../src/lib/sqlite.js';
import { createReplicaWriter, type ReplicaDoc } from '../../src/lib/hybrid-search/replica.js';
import { passagesFromStart, type PassagePolicy } from '../../src/lib/hybrid-search/chunk.js';
import { passageKey } from '../../src/lib/hybrid-search/vector-reuse.js';
import { TOKENIZER_VERSION } from '../../src/lib/hybrid-search/tokenizer.js';
import { paragraphs } from './text-embed-index.js';
import { rowsByPosition } from './vec-layout.js';

/**
 * What the delete-all writer (before 2026-12-15) left after each step. Only that writer may write it:
 * copy this file into a tree of trunk 2c9dbe3842 (or any tree before syncIdentRows) and run it there
 * with WALNUT_UPDATE_DIFF_WRITES_GOLDEN=1, then copy the fixture back. Written by the writer under
 * test, the comparison would be the new code against itself, so this file refuses to write it on a
 * tree that has syncIdentRows.
 */
const GOLDEN = path.join(__dirname, 'fixtures', 'hybrid-search-diff-writes-golden.json');
const POLICIES: Record<string, Partial<PassagePolicy>> = { session: { overflow: 'tail' } };
/** The splitter of the golden's day (chunk.ts): what is compared is what the writer writes, whatever cuts the text. */
const passagesOf = (doc: { kind: string; title: string; summary: string; note: string }): string[] =>
  passagesFromStart(doc, POLICIES[doc.kind]).passages;
/** The index's rule (index.ts): a spread doc past the cap keeps its spares. */
const sparesKept = (kind: string, passages: number): boolean => (POLICIES[kind]?.overflow ?? 'spread') === 'spread' && passages >= 40;

const sha = (b: Uint8Array | string): string => createHash('sha1').update(b).digest('hex').slice(0, 12);
/** A passage's vector in these tests: 8 bytes of its key, never all zero. */
const vecOf = (text: string): Int8Array => Int8Array.from(createHash('sha1').update(text).digest().subarray(0, 8), (x) => (x % 127) + 1);
const ZERO = new Int8Array(8);

const dirs: string[] = [];
const dbs: SearchDb[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of dbs.splice(0)) db.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** `kw`: a keyword-only writer on the same file (no passagesOf), as a build without the semantic lane writes. */
interface Handle { db: SearchDb; writer: Writer; kw: Writer; replica: ReturnType<typeof createReplicaWriter> }
function open(): Handle {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-diff-writes-'));
  dirs.push(dir);
  const { db } = openSearchDb({ dbPath: path.join(dir, 'search.sqlite'), tokenizerVersion: TOKENIZER_VERSION, embedModel: 'fixture-model' });
  dbs.push(db);
  return { db, writer: createWriter(db, { passagesOf, sparesKept, lostComesBack: (kind) => POLICIES[kind]?.overflow !== 'tail' }), kw: createWriter(db), replica: createReplicaWriter(db) };
}

/** A deterministic clock: the spares' `at` is Date.now(). */
function stepClock(): void {
  let t = 1_700_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => (t += 1000));
}

const idOf = (h: Handle, kind: string, ref: string): number =>
  (h.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(kind, ref) as { id: number }).id;
const hashOf = (h: Handle, id: number): string => (h.db.prepare('SELECT hash FROM doc WHERE id = ?').get(id) as { hash: string }).hash;
const textOf = (doc: Doc) => ({ kind: doc.kind, title: doc.title, summary: doc.summary ?? '', note: doc.note ?? '' });

/** Every vector of `doc`'s passages, keyed (the backfill's one-shot write). `salt`: other bytes under the same keys. */
function embedAll(h: Handle, doc: Doc, salt = ''): void {
  const id = idOf(h, doc.kind, doc.ref);
  const passages = passagesOf(textOf(doc));
  h.writer.writeVectors(id, passages.map((p) => vecOf(salt + p)), hashOf(h, id), passages.map(passageKey));
}
/** Some of `doc`'s seqs only (a resumable write cut short): a hole before and after them. */
function embedSome(h: Handle, doc: Doc, seqs: number[]): void {
  const id = idOf(h, doc.kind, doc.ref);
  const passages = passagesOf(textOf(doc));
  const m = new Map(seqs.filter((s) => s < passages.length).map((s) => [s, vecOf(passages[s]!)] as const));
  h.writer.writeVectorsResumable(id, m, passages.length, hashOf(h, id), passages.map(passageKey));
}
/** Vectors with no key (an older build's rows). */
function embedUnkeyed(h: Handle, doc: Doc): void {
  const id = idOf(h, doc.kind, doc.ref);
  h.writer.writeVectors(id, passagesOf(textOf(doc)).map(vecOf), hashOf(h, id));
}
function zeroMarker(h: Handle, doc: Doc): void {
  const id = idOf(h, doc.kind, doc.ref);
  h.writer.writeVectors(id, [ZERO], hashOf(h, id));
}

/** A doc's vector rows, as stored. */
const vecRows = (h: Handle, id: number): Array<{ seq: number; vec: Buffer; pkey: string | null }> =>
  h.db.prepare('SELECT seq, vec, pkey FROM doc_vec WHERE doc_id = ? ORDER BY seq').all(id) as Array<{ seq: number; vec: Buffer; pkey: string | null }>;

const shas = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, i) => createHash('sha1').update(`commit ${from + i}`).digest('hex'));
const files = (...n: number[]): string[] => n.map((i) => `file-${i}.ts`);

type Op = (h: Handle) => void;

/** The histories: each step is one write, and the state after it is compared. */
function histories(): Array<[name: string, ops: Op[]]> {
  const session = (k: number, ids: string[], names: string[], extra = ''): Doc => ({
    kind: 'session', ref: 'sess-1', title: 'Fix the marina lantern rota', summary: 'A session', note: paragraphs('turn', k) + extra,
    meta: `Project: harbour ${extra.length}`, updatedAt: 100 + k, identifiers: ['sess-1', ...ids], names,
  });
  const task = (k: number, label = 'step', ids: string[] = []): Doc => ({
    kind: 'task', ref: 'task-1', title: 'Paint the cedar dock', note: paragraphs(label, k), updatedAt: 200 + k, identifiers: ids,
  });
  const note = (k: number, edit: number): Doc => ({
    kind: 'note', ref: '/vault/long.md', title: 'Long note', note: paragraphs('sec', k).replace(`sec part ${edit}:`, `sec part ${edit} (edited):`), updatedAt: 300 + edit,
  });
  const copy = (title: string, idents: string[], names: string[], vecs: number, hash: string): ReplicaDoc & { tag: string } => ({
    kind: 'task', ref: 'copied-1', title, summary: '', note: `${title} body`, meta: '', updatedAt: 400 + vecs, hash, idents, names,
    vectors: Array.from({ length: vecs }, (_, s) => ({ seq: s, vec: Buffer.from(vecOf(`${title} ${s}`).buffer) })), tag: `t-${hash}`,
  });
  return [
    ['a session that grows, its identifiers and names changing', [
      (h) => { h.writer.upsert(session(3, shas(0, 5), files(1, 2))); },
      (h) => embedAll(h, session(3, shas(0, 5), files(1, 2))),
      // Grows; SHAs kept and added; names kept.
      (h) => { h.writer.upsert(session(5, shas(0, 8), files(1, 2))); },
      (h) => embedAll(h, session(5, shas(0, 8), files(1, 2))),
      // SHAs removed from the front and added at the end; a name dropped, one added.
      (h) => { h.writer.upsert(session(6, shas(3, 10), files(2, 3))); },
      // A token that is a name and an identifier at once, in both orders over time.
      (h) => { h.writer.upsert(session(6, [...shas(3, 10), 'file-3.ts'], files(2, 3), ' x')); },
      (h) => { h.writer.upsert(session(6, shas(3, 10), [...files(2, 3), shas(3, 4)[0]!], ' y')); },
      (h) => { h.writer.upsert(session(6, [...shas(3, 10), 'File-2.TS  '], files(3), ' z')); },
      // Only the meta changed: nothing but the doc row and its full text.
      (h) => { h.writer.upsert(session(6, [...shas(3, 10), 'File-2.TS  '], files(3), ' zz')); },
      // Past the cap: the tail window slides.
      (h) => { h.writer.upsert(session(60, shas(3, 12), files(3))); },
      (h) => embedAll(h, session(60, shas(3, 12), files(3))),
      (h) => { h.writer.upsert(session(62, shas(3, 12), files(3))); },
      // Every identifier and name gone, blank ones ignored.
      (h) => { h.writer.upsert(session(62, ['', '   '], [], ' w')); },
    ]],
    ['a task whose vector rows grow, shrink, have holes, a zero marker, and all go', [
      (h) => { h.writer.upsert(task(10, 'step', ['T-1', 'T-2'])); },
      (h) => embedAll(h, task(10, 'step', ['T-1', 'T-2'])),
      (h) => { h.writer.upsert(task(3, 'step', ['T-1'])); },
      (h) => { h.writer.upsert(task(15, 'step', ['T-1', 'T-3'])); },
      (h) => embedSome(h, task(15, 'step', ['T-1', 'T-3']), [2, 5, 6, 11]),
      (h) => { h.writer.upsert(task(16, 'step', ['T-1', 'T-3'])); },
      (h) => zeroMarker(h, task(16, 'step', ['T-1', 'T-3'])),
      (h) => { h.writer.upsert(task(16, 'step', ['T-1', 'T-4'])); },
      (h) => embedAll(h, task(16, 'step', ['T-1', 'T-4'])),
      // All new text: no vector can stay.
      (h) => { h.writer.upsert(task(4, 'other', ['T-4'])); },
      (h) => embedUnkeyed(h, task(4, 'other', ['T-4'])),
      // Rows with no key: kept through the old text's split.
      (h) => { h.writer.upsert(task(5, 'other', ['T-4'])); },
      (h) => { h.writer.upsert({ ...task(0, 'other', []), note: '' }); },
    ]],
    ['a long note past the passage cap, its spares kept', [
      (h) => { h.writer.upsert(note(50, 0)); },
      (h) => embedAll(h, note(50, 0)),
      (h) => { h.writer.upsert(note(50, 20)); },
      (h) => embedAll(h, note(50, 20)),
      (h) => { h.writer.upsert(note(52, 20)); },
      (h) => { h.writer.upsert(note(50, 0)); },
    ]],
    ['a copy\'s import', [
      (h) => { h.replica.importDocs([copy('Copied plan', ['c-1', 'c-2'], ['plan.md'], 3, 'h1')]); },
      (h) => { h.replica.importDocs([copy('Copied plan v2', ['c-2', 'c-3', 'plan.md'], ['plan.md', 'c-1'], 5, 'h2')]); },
      // The same text with fewer vectors: kept.
      (h) => { h.replica.importDocs([copy('Copied plan v2', ['c-2', 'c-3', 'plan.md'], ['plan.md', 'c-1'], 2, 'h2')]); },
      (h) => { h.replica.importDocs([copy('Copied plan v3', ['c-3'], [], 0, 'h3')]); },
      // A local write over the copy.
      (h) => { h.writer.upsert({ kind: 'task', ref: 'copied-1', title: 'Copied plan v3', note: 'Copied plan v3 body', updatedAt: 9, identifiers: ['c-3', 'c-4'] }); },
    ]],
    // The review's histories of step 1 (2026-12-15), run on both writers there and found the same.
    ...reviewHistories(),
  ];
}

function reviewHistories(): Array<[name: string, ops: Op[]]> {
  const t = (note: string, ids: string[] = [], names: string[] = [], ref = 'a', title = 'Alpha'): Doc => ({
    kind: 'task', ref, title, note, updatedAt: note.length + ids.length * 7 + names.length, identifiers: ids, names,
  });
  const secs = (order: number[]) => order.map((i) => paragraphs(`sec${i}`, 1)).join('\n\n');
  const sess = (k: number, ids: string[], names: string[]): Doc => ({ kind: 'session', ref: 's', title: 'Beta session', note: paragraphs('turn', k), updatedAt: k, identifiers: ids, names });
  const cp = (title: string, idents: string[], names: string[] | undefined, vecs: Array<[number, string]>, hash: string): ReplicaDoc & { tag: string } => ({
    kind: 'task', ref: 'cp', title, summary: '', note: `${title} gamma body`, meta: '', updatedAt: 7, hash, idents, ...(names ? { names } : {}),
    vectors: vecs.map(([seq, k]) => ({ seq, vec: Buffer.from(vecOf(k).buffer) })), tag: `t-${hash}`,
  });
  return [
    ['names and identifiers turning into each other, case, duplicates and blanks, remove and add again, a keyword-only writer', [
      (h) => { h.writer.upsert(t('n1', ['X', 'x ', 'Y', 'Y', '', '  '], ['x', 'Z', ' Z ', ''])); },
      (h) => { h.writer.upsert(t('n2', ['X', 'Z'], ['Q'])); },
      (h) => { h.writer.upsert(t('n3', ['X', 'Z'], ['Q'])); },
      (h) => { h.writer.upsert(t('n4', [], ['X'])); },
      (h) => { h.writer.upsert(t('n5', ['X'], ['X'])); },
      (h) => { h.writer.upsert(t('n6', ['X'], [])); },
      (h) => { h.writer.upsert(t('n7', ['X', 'q'], ['q', 'X'])); },
      (h) => { h.writer.upsert(t('n8', ['q'], ['x'])); },
      (h) => { h.writer.remove('task', 'a'); },
      (h) => { h.writer.upsert(t('n9', ['A', 'q'], ['B', 'x'])); },
      (h) => { h.kw.upsert(t('n10', ['A'], ['B'])); },
    ]],
    ['vectors: passages swapped, partial, a keyword-only writer over vectors, the same key with other bytes, shrunk to nothing, a rowid used again', [
      (h) => { h.writer.upsert(t(secs([0, 1, 2, 3, 4, 5]), ['T'])); },
      (h) => embedAll(h, t(secs([0, 1, 2, 3, 4, 5]), ['T'])),
      // Sections swapped: the vectors move seqs.
      (h) => { h.writer.upsert(t(secs([0, 2, 1, 3, 5, 4]), ['T'])); },
      (h) => embedSome(h, t(secs([0, 2, 1, 3, 5, 4]), ['T']), [1, 3]),
      // Only the identifiers change: the same passages and seqs, a new hash.
      (h) => { h.writer.upsert(t(secs([0, 2, 1, 3, 5, 4]), ['T', 'U'])); },
      (h) => embedAll(h, t(secs([0, 2, 1, 3, 5, 4]), ['T', 'U'])),
      (h) => { h.writer.upsert(t(secs([0, 2, 1, 3, 5, 4]), ['U'])); },
      // A keyword-only writer on the same file: every vector goes.
      (h) => { h.kw.upsert(t(secs([0, 2, 1, 3, 5, 4]), ['U', 'V'])); },
      (h) => embedUnkeyed(h, t(secs([0, 2, 1, 3, 5, 4]), ['U', 'V'])),
      // Unkeyed rows, then a text edit that keeps most passages.
      (h) => { h.writer.upsert(t(secs([0, 2, 1, 3, 5, 6]), ['U', 'V'])); },
      // Other bytes under the same keys (another model's), then an identifier edit.
      (h) => embedAll(h, t(secs([0, 2, 1, 3, 5, 6]), ['U', 'V']), 'salt'),
      (h) => { h.writer.upsert(t(secs([0, 2, 1, 3, 5, 6]), ['W'])); },
      // Shrunk to nothing.
      (h) => { h.writer.upsert(t('', [], [], 'a', '')); },
      (h) => { h.writer.upsert(t(secs([0, 1]), ['T'])); },
      (h) => embedAll(h, t(secs([0, 1]), ['T'])),
      (h) => { h.writer.remove('task', 'a'); },
      (h) => { h.writer.upsert(t(secs([0, 1]), ['T'])); },
      // A second doc beside it, removed, then a third doc (its rowid used again).
      (h) => { h.writer.upsert(t(secs([3]), ['T'], [], 'b')); },
      (h) => embedAll(h, t(secs([3]), ['T'], [], 'b')),
      (h) => { h.writer.remove('task', 'b'); },
      (h) => { h.writer.upsert(t(secs([3]), ['T'], [], 'c')); },
    ]],
    ['a session past the cap, its tail window embedded at every step, then shrunk and grown again', [
      ...Array.from({ length: 8 }, (_, i): Op[] => [
        (h) => { h.writer.upsert(sess(40 + i * 3, ['s', `sha${i}`, 'sha0'], ['f.ts', `g${i % 2}.ts`])); },
        (h) => embedAll(h, sess(40 + i * 3, ['s', `sha${i}`, 'sha0'], ['f.ts', `g${i % 2}.ts`])),
      ]).flat(),
      (h) => { h.writer.upsert(sess(5, [], [])); },
      (h) => { h.writer.upsert(sess(60, ['s'], ['f.ts'])); },
    ]],
    ['a copy: a seq twice, raw identifiers, a local write between, fewer, partial and more vectors, two docs in one import, no names', [
      (h) => { h.replica.importDocs([cp('Gamma', ['a', 'a', '', 'B', 'b'], ['N', ' n ', ''], [[0, 'z0'], [1, 'z1'], [1, 'z1b'], [2, 'z2']], 'h1')]); },
      (h) => { h.writer.upsert({ kind: 'task', ref: 'cp', title: 'Gamma', note: 'Gamma gamma body', updatedAt: 9, identifiers: ['a', 'N'], names: ['b'] }); },
      (h) => embedAll(h, { kind: 'task', ref: 'cp', title: 'Gamma', note: 'Gamma gamma body', updatedAt: 9 }),
      (h) => { h.replica.importDocs([cp('Gamma', ['a'], undefined, [[0, 'z0'], [1, 'z1b']], 'h2')]); },
      (h) => { h.replica.importDocs([cp('Gamma', ['a'], undefined, [[1, 'z1b']], 'h2')]); },
      (h) => { h.replica.importDocs([cp('Gamma', ['a'], undefined, [[0, 'z0'], [1, 'z1b'], [3, 'z3']], 'h2')]); },
      // One doc twice in one import, then two docs in one.
      (h) => { h.replica.importDocs([cp('Gamma2', ['c', 'N'], ['n'], [[0, 'z0']], 'h3'), cp('Gamma3', ['N'], ['c'], [[0, 'y0'], [1, 'y1']], 'h4')]); },
      (h) => { h.replica.importDocs([cp('Gamma5', ['c'], ['N'], [[0, 'y0']], 'h6'), { ...cp('Gamma6', ['N', 'c'], [], [[0, 'x0'], [1, 'x1']], 'h7'), ref: 'cp-2' }]); },
      (h) => { h.replica.importDocs([cp('Gamma4', [], [], [], 'h5')]); },
    ]],
  ];
}

const PROBES = ['marina', 'lantern', 'cedar', 'dock', 'sec', 'edited', 'copied', 'plan', 'turn', 'harbour', 'step', 'other', 'alpha', 'beta', 'gamma', 'retry', 'zeta'];

/**
 * Every row of the index, the full text's answers included, each row one line of its columns (no
 * column names: a hex value beside a name such as "token" reads to the leak scan as a credential).
 */
function stateOf(h: Handle): unknown {
  const rows = (sql: string) => h.db.prepare(sql).all() as Array<Record<string, unknown>>;
  const line = (cols: unknown[]) => cols.map((c) => (c === null ? '-' : String(c))).join(' | ');
  return {
    doc: rows('SELECT id, kind, ref, title, summary, note, meta, updated_at, hash FROM doc ORDER BY id')
      .map((r) => line([r.id, r.kind, r.ref, r.title, r.summary, sha(String(r.note)), r.meta, r.updated_at, r.hash])),
    ident: rows('SELECT doc_id, token, field FROM ident ORDER BY doc_id, token').map((r) => line([r.doc_id, r.token, r.field])),
    // By the position of the passage each row holds (vec-layout.ts): a kept vector stays at its seq.
    vec: (rows('SELECT id, kind, title, summary, note FROM doc ORDER BY id') as Array<{ id: number; kind: string; title: string; summary: string; note: string }>)
      .flatMap((d) => rowsByPosition(h.db.prepare('SELECT seq, vec, pkey FROM doc_vec WHERE doc_id = ? ORDER BY seq').all(d.id) as Array<{ seq: number; vec: Uint8Array; pkey: string | null }>, passagesOf(d).map(passageKey))
        .map((r) => line([d.id, r.seq, sha(r.vec), r.pkey]))),
    spare: rows('SELECT doc_id, pkey, vec, at FROM vec_spare ORDER BY doc_id, pkey')
      .map((r) => line([r.doc_id, r.pkey, sha(r.vec as Uint8Array), r.at])),
    tag: rows('SELECT doc_id, tag FROM replica_tag ORDER BY doc_id').map((r) => line([r.doc_id, r.tag])),
    fts: PROBES.map((w) => line([w, ...rows(`SELECT rowid FROM doc_fts WHERE doc_fts MATCH '${w}' ORDER BY rowid`).map((r) => r.rowid)])),
  };
}

/**
 * The ids of the docs whose spares are compared as a subset (`doc_id` set): since 2026-12-19 a
 * session (tail policy) does not spare the passages its window lost off the front (writer.ts
 * lostOffTheFront), which the delete-all writer spared and dropped unread once the doc was
 * complete. Its spares must be some of the golden's, never one more; every other doc's, all of them.
 */
function tailDocs(h: Handle): Set<string> {
  const out = new Set<string>();
  for (const d of h.db.prepare('SELECT id, kind FROM doc').all() as Array<{ id: number; kind: string }>) {
    if (POLICIES[d.kind]?.overflow === 'tail') out.add(String(d.id));
  }
  return out;
}

const docOf = (line: string): string => line.split(' | ')[0]!;

/** Spare lines with each time as its place among its doc's times: the clock of a history moves at each
 *  read, and since 2026-12-24 a change that leaves the text as it was reads none. */
function byAge(lines: string[]): string[] {
  const at = (l: string): string => l.split(' | ')[3]!;
  return lines.map((l) => {
    const times = [...new Set(lines.filter((x) => docOf(x) === docOf(l)).map(at))].sort();
    return [...l.split(' | ').slice(0, 3), times.indexOf(at(l))].join(' | ');
  });
}

function runHistories(): { states: Record<string, unknown[]>; tails: Record<string, Set<string>[]> } {
  const states: Record<string, unknown[]> = {};
  const tails: Record<string, Set<string>[]> = {};
  for (const [name, ops] of histories()) {
    vi.restoreAllMocks();
    stepClock();
    const h = open();
    tails[name] = [];
    states[name] = ops.map((op) => { op(h); tails[name]!.push(tailDocs(h)); return stateOf(h); });
  }
  return { states, tails };
}

describe('an upsert leaves the rows the delete-all writer left', () => {
  it('over every history, step by step: every table and the full-text answers', () => {
    const { states: got, tails } = runHistories();
    if (process.env.WALNUT_UPDATE_DIFF_WRITES_GOLDEN === '1') {
      if (typeof syncIdentRows === 'function') {
        throw new Error('the golden is the delete-all writer\'s rows: write it on a tree before syncIdentRows (trunk 2c9dbe3842), never on this writer (see GOLDEN)');
      }
      fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
      fs.writeFileSync(GOLDEN, JSON.stringify(got, null, 1) + '\n');
    }
    const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8')) as Record<string, unknown[]>;
    expect(Object.keys(got)).toEqual(Object.keys(want));
    for (const name of Object.keys(want)) {
      const steps = want[name]!;
      expect(got[name]!.length, name).toBe(steps.length);
      for (let i = 0; i < steps.length; i++) {
        const tail = tails[name]![i]!;
        const was = steps[i] as { spare: string[] };
        const is = got[name]![i] as { spare: string[] };
        const others = (lines: string[]) => byAge(lines.filter((l) => !tail.has(docOf(l))));
        expect({ ...is, spare: others(is.spare) }, `${name}, step ${i}`).toEqual({ ...was, spare: others(was.spare) });
        for (const l of is.spare.filter((x) => tail.has(docOf(x)))) expect(was.spare, `${name}, step ${i}: a spare the delete-all writer did not keep`).toContain(l);
      }
    }
  });
});

describe('two identifiers that differ as strings but are one token once stored', () => {
  // Test data: a lone surrogate each, which SQLite stores as U+FFFD, so both are the bytes 61 EF BF BD.
  const twins = ['a\ud83d', 'a\ud83e'];
  it('an upsert keeps one row, as the delete-all writer did (INSERT OR IGNORE), and does not fail on the key', () => {
    stepClock();
    const h = open();
    const doc: Doc = { kind: 'task', ref: 't', title: 'Twins', note: 'a body', updatedAt: 1, identifiers: ['t', ...twins] };
    expect(() => h.writer.upsert(doc)).not.toThrow();
    const rows = () => h.db.prepare(`SELECT token, field FROM ident WHERE doc_id = ? ORDER BY token`).all(idOf(h, 'task', 't'));
    expect(rows()).toEqual([{ token: 'a\ufffd', field: 'ident' }, { token: 't', field: 'ident' }]);
    expect(() => h.writer.upsert({ ...doc, note: 'another body', updatedAt: 2 })).not.toThrow();
    expect(rows()).toEqual([{ token: 'a\ufffd', field: 'ident' }, { token: 't', field: 'ident' }]);
    expect(() => h.writer.upsert({ ...doc, identifiers: ['t', twins[1]!], updatedAt: 3 })).not.toThrow();
    expect(rows()).toEqual([{ token: 'a\ufffd', field: 'ident' }, { token: 't', field: 'ident' }]);
  });
});

describe('the ident rows, on random shapes: the delete-all protocol\'s rows, written by their difference', () => {
  it('500 random histories: an identifier, a name, both, another field, case and spaces', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE ident (token TEXT NOT NULL, doc_id INTEGER NOT NULL, field TEXT NOT NULL, PRIMARY KEY (token, doc_id)) WITHOUT ROWID`);
      const oldDb = new Database(':memory:');
      oldDb.exec(`CREATE TABLE ident (token TEXT NOT NULL, doc_id INTEGER NOT NULL, field TEXT NOT NULL, PRIMARY KEY (token, doc_id)) WITHOUT ROWID`);
      // A fixed seed: the same shapes on every run.
      let seed = 42;
      const rand = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
      const pool = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'];
      const raw = (t: string): string => [t, t.toUpperCase(), ` ${t} `][rand(3)]!;
      const rows = (d: Database) => d.prepare('SELECT token, field FROM ident WHERE doc_id = 1 ORDER BY token').all();
      for (let i = 0; i < 500; i++) {
        const have = new Map<string, string>();
        for (const t of pool) { const f = ['', 'ident', 'name', 'legacy'][rand(4)]!; if (f) have.set(t, f); }
        const idents = pool.filter(() => rand(2) === 0).map(raw).map((x) => x.trim().toLowerCase());
        const names = [...pool.filter(() => rand(2) === 0).map(raw), '', '  '];
        for (const d of [db, oldDb]) {
          d.exec('DELETE FROM ident');
          for (const [t, f] of have) d.prepare('INSERT INTO ident VALUES (?, 1, ?)').run(t, f);
        }
        // The protocol before 2026-12-15, as writer.ts ran it.
        oldDb.prepare(`DELETE FROM ident WHERE doc_id = 1 AND field <> 'name'`).run();
        for (const t of idents) if (t) oldDb.prepare(`INSERT OR IGNORE INTO ident VALUES (?, 1, 'ident')`).run(t);
        const want = new Set(names.map((x) => x.trim().toLowerCase()).filter(Boolean));
        const had = new Set((oldDb.prepare(`SELECT token FROM ident WHERE doc_id = 1 AND field = 'name'`).all() as Array<{ token: string }>).map((r) => r.token));
        for (const t of had) if (!want.has(t)) oldDb.prepare(`DELETE FROM ident WHERE token = ? AND doc_id = 1 AND field = 'name'`).run(t);
        for (const t of want) if (!had.has(t)) oldDb.prepare(`INSERT OR IGNORE INTO ident VALUES (?, 1, 'name')`).run(t);

        syncIdentRows(db as unknown as SearchDb, 1, idents, names);
        const shape = JSON.stringify({ have: [...have], idents, names });
        expect(rows(db), shape).toEqual(rows(oldDb));
        expect([...identRowsAfter(have, idents, names)].sort(), shape)
          .toEqual((rows(oldDb) as Array<{ token: string; field: string }>).map((r) => [r.token, r.field]));
      }
      oldDb.close();
    } finally {
      db.close();
    }
  });
});

describe('the class guard: a write that changes no identifier, name or passage writes no per-doc row', () => {
  let h: Handle;
  beforeEach(() => { stepClock(); h = open(); });

  /** Counts every row each per-doc table gains, loses or changes, through a trigger on each table of
   *  the schema: the doc row and the full text change with any new text, the rest must not. */
  function rowWrites(): () => Record<string, number> {
    h.db.exec(`CREATE TEMP TABLE IF NOT EXISTS row_writes (tbl TEXT PRIMARY KEY, n INTEGER NOT NULL)`);
    const tables = (h.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>)
      .map((r) => r.name)
      .filter((t) => !t.startsWith('sqlite_') && t !== 'doc' && t !== 'doc_fts' && !t.startsWith('doc_fts_') && t !== 'meta');
    expect(tables).toEqual(expect.arrayContaining(['ident', 'doc_vec', 'vec_spare', 'replica_tag']));
    for (const t of tables) {
      for (const ev of ['INSERT', 'UPDATE', 'DELETE']) {
        h.db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS rw_${t}_${ev} AFTER ${ev} ON main."${t}" BEGIN
          INSERT INTO row_writes (tbl, n) VALUES ('${t}', 1) ON CONFLICT(tbl) DO UPDATE SET n = n + 1; END`);
      }
    }
    h.db.exec('DELETE FROM row_writes');
    return () => Object.fromEntries((h.db.prepare('SELECT tbl, n FROM row_writes').all() as Array<{ tbl: string; n: number }>).map((r) => [r.tbl, r.n]));
  }

  const SHAS = shas(0, 100);
  const kinds: Array<[label: string, doc: Doc]> = [
    ['a session', { kind: 'session', ref: 's', title: 'A long session', note: paragraphs('turn', 30), meta: 'Project: a', updatedAt: 1, identifiers: ['s', ...SHAS], names: files(1, 2, 3, 4) }],
    ['a task', { kind: 'task', ref: 't', title: 'A task', note: paragraphs('task', 8), meta: 'a', updatedAt: 1, identifiers: ['T-9', 'https://example.com/x'] }],
    ['a file', { kind: 'memory', ref: '/mem/a.md', title: 'A memory', note: paragraphs('mem', 6), meta: 'a', updatedAt: 1 }],
    ['a thread', { kind: 'thread', ref: 'th-1', title: 'A thread', note: paragraphs('thr', 4), meta: 'a', updatedAt: 1, identifiers: ['th-1'] }],
    ['a note past the cap', { kind: 'note', ref: '/vault/n.md', title: 'A note', note: paragraphs('sec', 50), meta: 'a', updatedAt: 1 }],
  ];
  for (const [label, doc] of kinds) {
    it(`${label}: a write of new meta only writes no ident, vector or spare row`, () => {
      h.writer.upsert(doc);
      embedAll(h, doc);
      const writes = rowWrites();
      const r = h.writer.upsert({ ...doc, meta: `${doc.meta} changed`, updatedAt: 2 });
      expect(r.changed).toBe(true);
      expect(writes()).toEqual({});
    });
  }

  // A session that gained one commit SHA, its text unchanged: one ident row, however many it holds.
  for (const n of [10, 100]) {
    it(`a session of ${n} commit SHAs that gains one writes exactly one ident row and no vector or spare row`, () => {
      const doc: Doc = { kind: 'session', ref: 's', title: 'A long session', note: paragraphs('turn', 30), meta: 'a', updatedAt: 1, identifiers: ['s', ...shas(0, n)], names: files(1, 2) };
      h.writer.upsert(doc);
      embedAll(h, doc);
      const writes = rowWrites();
      expect(h.writer.upsert({ ...doc, identifiers: [...doc.identifiers!, ...shas(n, n + 1)], updatedAt: 2 }).changed).toBe(true);
      expect(writes()).toEqual({ ident: 1 });
    });
  }

  // A session (or a task) that gained one turn: its passages before it keep their rows. The doc
  // keeps its seq 0 only while every passage has its vector (vector-reuse.ts restore), so seq 0 waits
  // in vec_spare for the backfill, which embeds the new passage only: two rows, however long the doc.
  for (const [kind, turns] of [['session', 30], ['session', 8], ['task', 8]] as const) {
    it(`a ${kind} of ${turns} turns that gains one keeps every other vector row: seq 0 goes to the spares, nothing else is written`, () => {
      const doc: Doc = { kind, ref: 'x', title: 'A doc', note: paragraphs('turn', turns), meta: 'a', updatedAt: 1, identifiers: ['x', ...shas(0, 100)] };
      h.writer.upsert(doc);
      embedAll(h, doc);
      const id = idOf(h, kind, 'x');
      const before = vecRows(h, id);
      const grown = { ...doc, note: paragraphs('turn', turns + 1), updatedAt: 2 };
      expect(passagesOf(textOf(grown)).slice(0, before.length)).toEqual(passagesOf(textOf(doc)));
      const writes = rowWrites();
      h.writer.upsert(grown);
      expect(writes()).toEqual({ doc_vec: 1, vec_spare: 1 });
      expect(vecRows(h, id)).toEqual(before.filter((r) => r.seq !== 0));
    });
  }

  it('a copy\'s import of new text with the same identifiers, names and vectors writes no ident or vector row', () => {
    const base: ReplicaDoc & { tag: string } = {
      kind: 'session', ref: 'copied', title: 'Copied', summary: '', note: 'copied body', meta: 'a', updatedAt: 1, hash: 'h1',
      idents: ['copied', ...SHAS], names: files(1, 2), vectors: [0, 1, 2].map((s) => ({ seq: s, vec: Buffer.from(vecOf(`c${s}`).buffer) })), tag: 'x',
    };
    h.replica.importDocs([base]);
    const writes = rowWrites();
    h.replica.importDocs([{ ...base, meta: 'b', hash: 'h2' }]);
    // The copy's stamp is written again with each import: its tag is the point of it.
    expect(writes()).toEqual({ replica_tag: 1 });
  });
});

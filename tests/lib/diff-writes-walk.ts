/**
 * A seeded random walk of the writes a search index takes in real use, run on two indexes side by
 * side (tests/lib/hybrid-search-diff-writes-walk*.test.ts):
 *   - the index under test, written as the server writes it: an upsert writes only the ident and
 *     vector rows that change (src/lib/hybrid-search/writer.ts syncIdentRows, writeVecRows), a
 *     move re-points the doc row in place (src/core/artifacts/unify/refs.ts rewriteSearch);
 *   - a reference whose every write of a doc deletes all of it and writes it again (remove, then a
 *     fresh upsert, then the doc's vectors when it has them all).
 * After each step the touched docs are compared row by row (doc, ident and name rows, vector rows,
 * full-text rows), and every `fullEvery` steps and at the end every doc of both indexes, with the
 * keyword search's answers and the vector search's cosines.
 *
 * Its limits, on purpose:
 *   - identifiers (commit SHAs, ticket ids) and names (file paths) never share a token, as in real
 *     use. A token both a name and an identifier keeps the delete-all protocol's quirks
 *     (writer.ts identRowsAfter), which a fresh rewrite does not have; the 500 random ident shapes of
 *     hybrid-search-diff-writes.test.ts cover those against the old SQL.
 *   - the spares (vec_spare) are not compared: a fresh doc has none.
 *   - a doc whose text changed and was not embedded since holds only the vectors reuse kept. Those
 *     are checked against the passages (each row's key is its passage's, its bytes the ones last
 *     written under that key), not against the reference, which has none.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSearchDb, type SearchDb } from '../../src/lib/hybrid-search/db.js';
import { createWriter, type Doc, type Writer } from '../../src/lib/hybrid-search/writer.js';
import { MAX_CHUNKS_PER_DOC, passagesForDoc, type PassagePolicy } from '../../src/lib/hybrid-search/chunk.js';
import { passageKey } from '../../src/lib/hybrid-search/vector-reuse.js';
import { rowsByPosition } from './vec-layout.js';
import { TOKENIZER_VERSION } from '../../src/lib/hybrid-search/tokenizer.js';
import { keywordHits } from '../../src/lib/hybrid-search/query.js';
import { readMaxCosines } from '../../src/lib/hybrid-search/doc-vec-cosine.js';

export interface WalkSize {
  seed: number;
  /** Docs in the pool (a few hundred: sessions, notes and tasks). */
  docs: number;
  /** Random steps after the first load. */
  steps: number;
  /** Every this many steps: every doc of both indexes, and the searches. */
  fullEvery: number;
}

export interface WalkReport { steps: number; ops: Record<string, number>; fullCompares: number; rowsCompared: number }

/** The index's passage rules (index.ts): a session keeps its tail, a spread doc past the cap its spares. */
const POLICIES: Record<string, Partial<PassagePolicy>> = { session: { overflow: 'tail' } };
const passagesOf = (doc: { kind: string; title: string; summary: string; note: string }): string[] =>
  passagesForDoc(doc, POLICIES[doc.kind]).passages;
const sparesKept = (kind: string, passages: number): boolean => (POLICIES[kind]?.overflow ?? 'spread') === 'spread' && passages >= 40;

/** A passage's vector here: 8 bytes of its text and the embed's salt, never all zero. */
const vecOf = (text: string): Int8Array => Int8Array.from(createHash('sha1').update(text).digest().subarray(0, 8), (x) => (x % 127) + 1);
const sha = (b: Uint8Array | string): string => createHash('sha1').update(b).digest('hex').slice(0, 12);

/** mulberry32: the same walk for the same seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number): number => Math.floor(next() * n);
  return { next, int, pick: <T>(xs: readonly T[]): T => xs[int(xs.length)]!, chance: (p: number): boolean => next() < p };
}
type Rng = ReturnType<typeof rng>;

const WORDS = (
  'marina lantern cedar dock harbour retry window worker budget passage vector index rota ferry tide ' +
  'beacon quay anchor mooring buoy keel rudder sail mast hull deck cabin galley bilge pump winch cleat ' +
  'shackle halyard sheet boom jib spinnaker tiller compass chart pilot berth slip crane forklift pallet ' +
  'invoice ledger audit payroll schedule roster shift overtime holiday leave sick training safety ' +
  'inspection permit license insurance claim repair paint varnish rust weld bolt rivet gasket seal ' +
  'engine diesel filter oil coolant battery charger inverter solar panel cable fuse breaker meter ' +
  'radio antenna radar sonar sounder plotter autopilot gyro sensor alarm siren light flare vest raft'
).split(' ');

interface ModelDoc {
  kind: 'session' | 'note' | 'task';
  ref: string;
  title: string;
  summary: string;
  paras: string[];
  meta: string;
  ids: string[];
  names: string[];
  updatedAt: number;
  present: boolean;
  /** Every passage of the doc's text now has its vector (an embed after the last change of its passages). */
  embedded: boolean;
  /** The bytes last written under each passage key, by this doc's embeds. */
  keyBytes: Map<string, Uint8Array>;
  salt: string;
  /** The passages the doc held when last written. */
  passages: string[];
}

interface Side { db: SearchDb; writer: Writer }

function openSide(dir: string, name: string): Side {
  const { db } = openSearchDb({ dbPath: path.join(dir, `${name}.sqlite`), tokenizerVersion: TOKENIZER_VERSION, embedModel: 'fixture-model' });
  return { db, writer: createWriter(db, { passagesOf, sparesKept }) };
}

const docOf = (m: ModelDoc): Doc => ({
  kind: m.kind, ref: m.ref, title: m.title, summary: m.summary, note: m.paras.join('\n\n'), meta: m.meta,
  updatedAt: m.updatedAt, identifiers: m.ids, names: m.names,
});
const textOf = (m: ModelDoc) => ({ kind: m.kind, title: m.title, summary: m.summary, note: m.paras.join('\n\n') });

function paragraph(r: Rng, label: string): string {
  let p = `${label}:`;
  const len = 200 + r.int(700);
  while (p.length < len) p += ' ' + r.pick(WORDS);
  return p;
}
const shaToken = (r: Rng): string => Array.from({ length: 40 }, () => '0123456789abcdef'[r.int(16)]).join('');
const nameToken = (r: Rng): string => `src/mod-${r.int(40)}/file-${r.int(400)}.ts`;
const ticket = (r: Rng): string => `tk-${1000 + r.int(9000)}`;

function newDoc(r: Rng, i: number): ModelDoc {
  const kind = i % 10 < 5 ? 'session' : i % 10 < 8 ? 'note' : 'task';
  const paras = Array.from({ length: kind === 'session' ? 10 + r.int(60) : kind === 'note' ? 3 + r.int(50) : 1 + r.int(8) }, (_, k) => paragraph(r, `${kind} ${i} part ${k}`));
  const ids = kind === 'session'
    ? [`sess-${i}`, ...Array.from({ length: 10 + r.int(50) }, () => shaToken(r))]
    : kind === 'task' ? [`task-${i}`, ...Array.from({ length: 2 + r.int(12) }, () => ticket(r))] : [];
  const names = kind === 'session' ? Array.from({ length: r.int(30) }, () => nameToken(r)) : [];
  return {
    kind, ref: kind === 'note' ? `/vault/n${i}.md` : `${kind}-${i}`, title: `${r.pick(WORDS)} ${r.pick(WORDS)} ${i}`,
    summary: kind === 'note' ? '' : `${r.pick(WORDS)} ${r.pick(WORDS)}`, paras, meta: `Project: ${r.pick(WORDS)}`,
    ids, names, updatedAt: 1_000 + i, present: false, embedded: false, keyBytes: new Map(), salt: '', passages: [],
  };
}

const idOf = (s: Side, kind: string, ref: string): number | null =>
  (s.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(kind, ref) as { id: number } | undefined)?.id ?? null;
const hashOf = (s: Side, id: number): string => (s.db.prepare('SELECT hash FROM doc WHERE id = ?').get(id) as { hash: string }).hash;

/** One doc's rows, as compared: no row id, the doc's own id only where it names the doc. */
function rowsOf(s: Side, kind: string, ref: string) {
  const id = idOf(s, kind, ref);
  if (id === null) return null;
  const doc = s.db.prepare('SELECT title, summary, note, meta, updated_at, hash FROM doc WHERE id = ?').get(id) as Record<string, unknown>;
  const ident = (s.db.prepare('SELECT token, field FROM ident WHERE doc_id = ? ORDER BY token').all(id) as Array<{ token: string; field: string }>)
    .map((r) => `${r.token} ${r.field}`);
  // By the position of the passage each row holds (vec-layout.ts): a kept vector stays at its seq.
  // Only a doc with a slot row is split for it: the walk compares every doc often.
  const stored = s.db.prepare('SELECT seq, vec, pkey FROM doc_vec WHERE doc_id = ? ORDER BY seq').all(id) as Array<{ seq: number; vec: Uint8Array; pkey: string | null }>;
  const text = () => s.db.prepare('SELECT kind, title, summary, note FROM doc WHERE id = ?').get(id) as { kind: string; title: string; summary: string; note: string };
  const vec = stored.some((r) => r.seq >= MAX_CHUNKS_PER_DOC) ? rowsByPosition(stored, passagesOf(text()).map(passageKey)) : stored;
  const fts = (s.db.prepare('SELECT rowid FROM doc_fts WHERE rowid = ?').all(id) as unknown[]).length;
  return { id, doc: { ...doc, note: sha(String(doc.note)) }, ident, vec, fts };
}

class WalkMismatch extends Error {}

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export async function runDiffWritesWalk(size: WalkSize): Promise<WalkReport> {
  const r = rng(size.seed);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-diff-walk-'));
  const test = openSide(dir, 'under-test');
  const ref = openSide(dir, 'reference');
  const report: WalkReport = { steps: 0, ops: {}, fullCompares: 0, rowsCompared: 0 };
  const model = Array.from({ length: size.docs }, (_, i) => newDoc(r, i));
  let clock = 10_000;
  let step = -1;
  let op = 'load';
  const fail = (what: string, detail: unknown): never => {
    throw new WalkMismatch(`seed ${size.seed}, step ${step} (${op}): ${what}\n${JSON.stringify(detail, null, 1).slice(0, 4000)}`);
  };

  /** The reference's write of a doc: all of it deleted, then written again (and its vectors, when it has them all). */
  const rewriteRef = (m: ModelDoc, oldRef?: string): void => {
    ref.writer.remove(m.kind, oldRef ?? m.ref);
    if (oldRef) ref.writer.remove(m.kind, m.ref);
    ref.writer.upsert(docOf(m));
    if (m.embedded) {
      const id = idOf(ref, m.kind, m.ref)!;
      ref.writer.writeVectors(id, m.passages.map((p) => Int8Array.from(m.keyBytes.get(passageKey(p))!)), hashOf(ref, id), m.passages.map(passageKey));
    }
  };

  const upsert = (m: ModelDoc): void => {
    m.updatedAt = clock++;
    const before = m.passages;
    const passages = passagesOf(textOf(m));
    test.writer.upsert(docOf(m));
    // Passages kept in the same order keep every vector (reuse); any other change waits for an embed.
    const same = before.length === passages.length && before.every((p, k) => p === passages[k]);
    m.embedded = m.present && m.embedded && same;
    m.passages = passages;
    m.present = true;
    rewriteRef(m);
  };

  const embed = (m: ModelDoc, newSalt: boolean): void => {
    if (newSalt) m.salt = `s${clock++}:`;
    const keys = m.passages.map(passageKey);
    const vecs = m.passages.map((p) => vecOf(m.salt + p));
    m.passages.forEach((p, k) => m.keyBytes.set(keys[k]!, Uint8Array.from(vecs[k]!)));
    for (const side of [test, ref]) {
      const id = idOf(side, m.kind, m.ref)!;
      if (!side.writer.writeVectors(id, vecs, hashOf(side, id), keys)) fail('writeVectors refused', { side: side === test ? 'test' : 'ref', ref: m.ref });
    }
    m.embedded = true;
  };

  const remove = (m: ModelDoc): void => {
    test.writer.remove(m.kind, m.ref);
    ref.writer.remove(m.kind, m.ref);
    m.present = false;
    m.embedded = false;
    m.passages = [];
  };

  /** A notes move: the doc row re-pointed in place, as rewriteSearch does it. */
  const move = (m: ModelDoc): void => {
    const from = m.ref;
    const to = `/vault/moved-${clock++}/${path.basename(from)}`;
    const id = idOf(test, m.kind, from)!;
    test.db.prepare('UPDATE OR IGNORE doc SET ref = ? WHERE id = ?').run(to, id);
    m.ref = to;
    rewriteRef(m, from);
  };

  /** One doc, both sides, row by row. */
  const compareDoc = (m: ModelDoc): void => {
    const a = rowsOf(test, m.kind, m.ref);
    const b = rowsOf(ref, m.kind, m.ref);
    if (!m.present) {
      if (a || b) fail('a removed doc is still there', { ref: m.ref, test: !!a, reference: !!b });
      return;
    }
    if (!a || !b) return fail('a doc is missing', { ref: m.ref, test: !!a, reference: !!b });
    report.rowsCompared += 1 + a.ident.length + a.vec.length;
    if (JSON.stringify(a.doc) !== JSON.stringify(b.doc)) fail('the doc row differs', { ref: m.ref, test: a.doc, reference: b.doc });
    if (a.ident.join('\n') !== b.ident.join('\n')) {
      fail('the ident and name rows differ', { ref: m.ref, onlyTest: a.ident.filter((x) => !b.ident.includes(x)), onlyReference: b.ident.filter((x) => !a.ident.includes(x)) });
    }
    if (a.fts !== 1 || b.fts !== 1) fail('the full-text row is not there once', { ref: m.ref, test: a.fts, reference: b.fts });
    const line = (v: { seq: number; vec: Uint8Array; pkey: string | null }) => `${v.seq} ${sha(v.vec)} ${v.pkey}`;
    if (m.embedded) {
      const x = a.vec.map(line).join('\n');
      const y = b.vec.map(line).join('\n');
      if (x !== y) fail('the vector rows differ', { ref: m.ref, test: a.vec.map(line), reference: b.vec.map(line) });
    } else {
      // Only what reuse kept: each row its passage's key, with the bytes last written under it.
      for (const v of a.vec) {
        const p = m.passages[v.seq];
        const want = p === undefined ? undefined : m.keyBytes.get(passageKey(p));
        if (p === undefined || v.pkey !== passageKey(p) || !want || Buffer.compare(Buffer.from(want), Buffer.from(v.vec)) !== 0) {
          fail('a kept vector row is not its passage\'s', { ref: m.ref, row: line(v), passages: m.passages.length });
        }
      }
    }
  };

  const keyOfId = (s: Side): Map<number, string> =>
    new Map((s.db.prepare('SELECT id, kind, ref FROM doc').all() as Array<{ id: number; kind: string; ref: string }>).map((d) => [d.id, `${d.kind}:${d.ref}`]));

  /** Every doc of both sides, the tables' row counts, and the searches. */
  const compareAll = (): void => {
    report.fullCompares++;
    for (const m of model) compareDoc(m);
    const count = (s: Side, t: string) => (s.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
    const present = model.filter((m) => m.present).length;
    for (const t of ['doc', 'ident', 'doc_fts']) {
      const x = count(test, t);
      const y = count(ref, t);
      if (x !== y || (t === 'doc' && x !== present)) fail(`the ${t} rows differ in number`, { test: x, reference: y, present });
    }
    const orphans = (s: Side) => count(s, 'ident WHERE doc_id NOT IN (SELECT id FROM doc)') + count(s, 'doc_vec WHERE doc_id NOT IN (SELECT id FROM doc)');
    if (orphans(test) + orphans(ref) > 0) fail('rows of a doc that is gone', { test: orphans(test), reference: orphans(ref) });
    const keysT = keyOfId(test);
    const keysR = keyOfId(ref);
    // The keyword search: words of the text, a commit SHA's prefix, a ticket, a file name.
    const live = model.filter((m) => m.present);
    const queries = [r.pick(WORDS), `${r.pick(WORDS)} ${r.pick(WORDS)}`, r.pick(WORDS)];
    const withIds = live.filter((m) => m.ids.length > 1);
    if (withIds.length) { const m = r.pick(withIds); queries.push(r.pick(m.ids.slice(1)).slice(0, 12)); }
    const withNames = live.filter((m) => m.names.length);
    if (withNames.length) queries.push(path.basename(r.pick(r.pick(withNames).names)));
    // The keyword search: the same docs, each with the same components but the two bm25 ones. FTS5's
    // statistics are the table's write history's, not its rows' (on a contentless_delete table a
    // delete leaves the averages record's row count: 344 and 352 for the same 300 rows, measured on
    // this walk), and the reference deletes and inserts a full-text row on each of its writes, so the
    // bm25 normalization differs between the two by history alone.
    for (const q of queries) {
      const hits = (s: Side, keys: Map<number, string>) => new Map(keywordHits(s.db, q, { limit: 10_000, candidateLimit: 10_000 }).map((h) => [keys.get(h.docId)!, h] as const));
      const x = hits(test, keysT);
      const y = hits(ref, keysR);
      const parts = (h: { components: Record<string, number> } | undefined) => {
        if (!h) return '-';
        const { bm25Strict: _s, bm25Relaxed: _r, ...rest } = h.components;
        return JSON.stringify(rest);
      };
      const off = [...new Set([...x.keys(), ...y.keys()])].filter((k) => parts(x.get(k)) !== parts(y.get(k)));
      if (off.length) {
        fail(`the keyword search for "${q}" differs`, { docs: off.length, test: off.slice(0, 10).map((k) => `${k} ${parts(x.get(k))}`), reference: off.slice(0, 10).map((k) => `${k} ${parts(y.get(k))}`) });
      }
    }
    // The vector search over the docs whose vectors are all there (the others hold only what reuse kept).
    const full = live.filter((m) => m.embedded && m.passages.length);
    if (full.length) {
      const probe = r.pick(full);
      const query = Int8Array.from(probe.keyBytes.get(passageKey(r.pick(probe.passages)))!);
      const cos = (s: Side, keys: Map<number, string>) => {
        const ids = full.map((m) => idOf(s, m.kind, m.ref)!);
        return [...readMaxCosines(s.db, query, ids)].map(([id, c]) => `${keys.get(id)} ${c.toFixed(6)}`).sort();
      };
      const x = cos(test, keysT);
      const y = cos(ref, keysR);
      if (x.join('\n') !== y.join('\n')) fail('the vector search differs', { test: x.slice(0, 20), reference: y.slice(0, 20) });
    }
  };

  const edits: Array<[string, number, (m: ModelDoc) => boolean]> = [
    ['title', 3, (m) => { m.title = `${r.pick(WORDS)} ${r.pick(WORDS)} ${clock}`; return true; }],
    ['note: one paragraph rewritten', 4, (m) => { m.paras[r.int(m.paras.length)] = paragraph(r, `edit ${clock}`); return true; }],
    ['note: turns added', 4, (m) => { const n = 1 + r.int(3); for (let k = 0; k < n; k++) m.paras.push(paragraph(r, `turn ${clock} ${k}`)); return true; }],
    ['note: a paragraph dropped', 2, (m) => { if (m.paras.length < 2) return false; m.paras.splice(r.int(m.paras.length), 1); return true; }],
    ['note: two paragraphs swapped', 1, (m) => {
      if (m.paras.length < 2) return false;
      const i = r.int(m.paras.length); const j = r.int(m.paras.length);
      [m.paras[i], m.paras[j]] = [m.paras[j]!, m.paras[i]!]; return true;
    }],
    ['identifiers', 4, (m) => {
      if (m.kind === 'note') return false;
      const keep = m.ids.filter((_, k) => k === 0 || !r.chance(0.15));
      const add = Array.from({ length: r.int(4) }, () => (m.kind === 'session' ? shaToken(r) : ticket(r)));
      m.ids = [...keep, ...add]; return true;
    }],
    ['names', 3, (m) => {
      if (m.kind !== 'session') return false;
      m.names = [...m.names.filter(() => !r.chance(0.2)), ...Array.from({ length: r.int(3) }, () => nameToken(r))]; return true;
    }],
    ['written again unchanged', 3, () => true],
    ['meta', 1, (m) => { m.meta = `Project: ${r.pick(WORDS)}`; return true; }],
  ];
  const weight = edits.reduce((s, e) => s + e[1], 0);
  const pickEdit = (): [string, (m: ModelDoc) => boolean] => {
    let x = r.int(weight);
    for (const [name, w, fn] of edits) { if (x < w) return [name, fn]; x -= w; }
    return [edits[0]![0], edits[0]![2]];
  };
  const tally = (name: string) => { report.ops[name] = (report.ops[name] ?? 0) + 1; };

  try {
    // The first load: every doc written and embedded.
    for (const [k, m] of model.entries()) { upsert(m); embed(m, true); if (k % 50 === 49) await turn(); }
    compareAll();
    for (step = 0; step < size.steps; step++) {
      const m = r.pick(model);
      const touched = [m];
      const roll = r.next();
      if (!m.present) {
        op = 'written back after its remove'; tally(op);
        m.paras.push(paragraph(r, `back ${clock}`));
        upsert(m);
        if (r.chance(0.7)) embed(m, false);
      } else if (roll < 0.06) {
        op = 'removed'; tally(op);
        remove(m);
      } else if (roll < 0.11 && m.kind === 'note') {
        op = 'moved'; tally(op);
        move(m);
        // A move then an edit at its new place: the rows it kept are its own.
        if (r.chance(0.5)) { m.paras.push(paragraph(r, `after the move ${clock}`)); upsert(m); }
      } else if (roll < 0.2) {
        op = 'embedded again with other bytes'; tally(op);
        embed(m, true);
      } else {
        // One edit, or a burst of writes of the same doc (a session's turns), each embedded or not.
        const writes = r.chance(0.2) ? 2 + r.int(4) : 1;
        const names: string[] = [];
        for (let w = 0; w < writes; w++) {
          const [name, fn] = pickEdit();
          if (!fn(m)) continue;
          names.push(name); tally(name);
          op = names.join(', ');
          upsert(m);
          if (r.chance(0.6)) embed(m, false);
          compareDoc(m);
        }
        op = names.join(', ') || 'nothing';
      }
      for (const t of touched) compareDoc(t);
      report.steps++;
      if ((step + 1) % size.fullEvery === 0) compareAll();
      // A turn of this worker's loop now and then: a walk run in one synchronous piece held it past
      // vitest's 60 s RPC timeout ("Timeout calling onTaskUpdate") on the long walk.
      if (step % 10 === 9) await turn();
    }
    op = 'end';
    compareAll();
    return report;
  } finally {
    test.db.close();
    ref.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

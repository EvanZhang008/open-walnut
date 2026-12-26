/**
 * A notes index built from empty writes a small multiple of what it ends up holding.
 *
 * 2026-12-10 on the maintainer's Mac: a server started on a copy of the data (the copy leaves the
 * indexes out, so the server builds its own) wrote a 327 MB WAL to index 7,443 notes holding 26 MB
 * of text. The rebuild committed each note on its own: 7,443 transactions, each one a full-text
 * segment of its own that the next few merged and wrote again. The rebuild now writes the notes in
 * batches, one transaction each.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('notes-index-rebuild-writes'));
const search = vi.hoisted(() => ({ on: false, sweeps: 0 }));
vi.mock('../../src/core/search/wiring.js', () => ({
  isSearchV2Enabled: () => search.on,
  searchV2Lane: vi.fn(async () => []),
  upsertSearchV2File: vi.fn(async () => {}),
  sweepSearchV2Files: vi.fn(async () => { search.sweeps++; return { changed: 0, removed: 0 }; }),
}));

import { WALNUT_HOME } from '../../src/constants.js';
import { NOTES_INDEX_PATH, closeNotesIndexDb, getNotesIndexDb } from '../../src/core/notes-index.js';
import { rebuildIndex, reconcileNoteNow, resetNotesIndexer, stopNotesIndexer } from '../../src/core/notes-indexer.js';
import { noteAbs } from '../../src/core/notes/note-paths.js';
import { setSearchFirstPassPending } from '../../src/core/search/first-pass.js';

const NOTES_DIR = path.join(WALNUT_HOME, 'notes');
const db = () => getNotesIndexDb()!;
const NOTES = 1_500;
const WORDS_PER_NOTE = 450;

/** A small deterministic generator: the same notes on every run. */
function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x1_0000_0000; };
}

const next = generator(20261210);
const VOCABULARY = Array.from({ length: 6_000 }, (_, i) => {
  let word = '';
  for (let n = 3 + (i % 6); n > 0; n--) word += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(next() * 26)];
  return word;
});
/** Common words come up far more often than rare ones, as in real text. */
const word = () => VOCABULARY[Math.floor(next() ** 3 * VOCABULARY.length)];
const noteId = (i: number) => `n${String(i).padStart(7, '0')}`;
const noteName = (i: number) => `note-${String(i).padStart(4, '0')}`;

function noteText(i: number): string {
  const words: string[] = [];
  for (let n = 0; n < WORDS_PER_NOTE; n++) words.push(word());
  // A link to the note after it (indexed later in the walk) and one to the note before it.
  const links = `[[${noteName((i + 1) % NOTES)}]] and [[${noteName((i + NOTES - 1) % NOTES)}]]`;
  return `---\nid: ${noteId(i)}\ntitle: ${noteName(i)}\ntags: [t${i % 40}, shared]\n---\n# ${noteName(i)}\n\n## Part one\n\n${words.join(' ')}\n\nSee ${links}. #inline${i % 25}\n`;
}

async function writeNotes(): Promise<number> {
  let bytes = 0;
  for (let i = 0; i < NOTES; i++) {
    const dir = path.join(NOTES_DIR, `folder-${i % 30}`);
    if (i < 30) await fs.mkdir(dir, { recursive: true });
    const text = noteText(i);
    bytes += Buffer.byteLength(text);
    await fs.writeFile(path.join(dir, `${noteName(i)}.md`), text);
  }
  return bytes;
}

const fileSize = async (file: string) => (await fs.stat(file).catch(() => null))?.size ?? 0;

/** Every table's rows, in a fixed order: what the index holds, whatever wrote it. */
function contents(): string {
  const d = db();
  return JSON.stringify({
    notes: d.prepare(`SELECT id, path, title, content_hash, body, frontmatter, created, size, headings FROM notes ORDER BY id`).all(),
    links: d.prepare(`SELECT src_id, dst_id, dst_name, status, context, candidates FROM links ORDER BY src_id, dst_name`).all(),
    tags: d.prepare(`SELECT note_id, tag FROM tags ORDER BY note_id, tag`).all(),
  });
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(NOTES_DIR, { recursive: true });
  resetNotesIndexer();
});

afterEach(async () => {
  vi.restoreAllMocks();
  search.on = false;
  search.sweeps = 0;
  setSearchFirstPassPending(false);
  resetNotesIndexer();
  closeNotesIndexDb();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('a notes index built from empty', () => {
  it('writes a small multiple of the index it ends with, and holds what a note-by-note build holds', async () => {
    const textBytes = await writeNotes();
    // No checkpoint moves the WAL's start back: its length is every byte the build wrote to it.
    db().pragma('wal_autocheckpoint = 0');
    db().pragma('wal_checkpoint(TRUNCATE)');
    await rebuildIndex();
    const walBytes = await fileSize(`${NOTES_INDEX_PATH}-wal`);
    db().pragma('wal_checkpoint(TRUNCATE)');
    const indexBytes = await fileSize(NOTES_INDEX_PATH);
    const count = (db().prepare(`SELECT COUNT(*) n FROM notes`).get() as { n: number }).n;
    // eslint-disable-next-line no-console
    console.log(`notes index build: ${count} notes, ${(textBytes / 1e6).toFixed(1)} MB of text, index ${(indexBytes / 1e6).toFixed(1)} MB, WAL written ${(walBytes / 1e6).toFixed(1)} MB (${(walBytes / indexBytes).toFixed(1)}x)`);
    expect(count).toBe(NOTES);
    // One transaction a note wrote 18.9 times the index's size here; the batches write 4.0 times.
    expect(walBytes).toBeLessThan(7 * indexBytes);

    // The same rows as the build that reconciles every note on its own.
    const batched = contents();
    const resolved = (db().prepare(`SELECT COUNT(*) n FROM links WHERE status='resolved'`).get() as { n: number }).n;
    expect(resolved).toBe(2 * NOTES);
    expect((db().prepare(`SELECT COUNT(*) n FROM notes_fts WHERE notes_fts MATCH ?`).get(VOCABULARY[0]) as { n: number }).n).toBeGreaterThan(0);
    db().exec(`DELETE FROM links; DELETE FROM tags; DELETE FROM notes`);
    for (let i = 0; i < NOTES; i++) await reconcileNoteNow(`folder-${i % 30}/${noteName(i)}.md`);
    const { reresolveAllEdges } = await import('../../src/core/notes-index.js');
    await reresolveAllEdges();
    expect(contents() === batched).toBe(true);
  }, 240_000);
});

describe('a rebuild writes its notes a batch at a time', () => {
  const small = async (count: number) => {
    for (let i = 0; i < count; i++) {
      await fs.writeFile(path.join(NOTES_DIR, `plot-${String(i).padStart(2, '0')}.md`), `---\nid: p${String(i).padStart(7, '0')}\n---\n# Plot ${i}\n\nThe rhubarb in plot ${i} is ready.\n`);
    }
  };
  /** Runs `then` once, right after the rebuild's first stat of `rel` (its read of the note is done by then). */
  const afterFirstStatOf = (rel: string, then: () => void) => {
    const real = fs.stat.bind(fs);
    let done = false;
    vi.spyOn(fs, 'stat').mockImplementation((async (file: Parameters<typeof fs.stat>[0], ...rest: unknown[]) => {
      const stat = await (real as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
      if (!done && String(file) === noteAbs(rel)) { done = true; then(); }
      return stat;
    }) as typeof fs.stat);
  };

  it('a note saved after the rebuild read it is indexed as saved, never from the older read', async () => {
    await small(6);
    const rel = 'plot-02.md';
    afterFirstStatOf(rel, () => writeFileSync(noteAbs(rel), '---\nid: p0000002\n---\n# Plot 2\n\nThe gooseberries took over this plot, every corner of it.\n'));
    await rebuildIndex();
    const found = (word: string) => (db().prepare(`SELECT COUNT(*) n FROM notes_fts WHERE notes_fts MATCH ?`).get(word) as { n: number }).n;
    expect((db().prepare(`SELECT COUNT(*) n FROM notes`).get() as { n: number }).n).toBe(6);
    expect(found('gooseberries')).toBe(1);
    // Five notes still say rhubarb: the saved one no longer does.
    expect(found('rhubarb')).toBe(5);
    const row = db().prepare(`SELECT size FROM notes WHERE path = ?`).get(rel) as { size: number };
    expect(row.size).toBe((await fs.stat(noteAbs(rel))).size);
  });

  it('a note the index refuses does not take its batch with it: the others are indexed', async () => {
    await small(6);
    db().exec(`CREATE TRIGGER refuse_one BEFORE INSERT ON notes WHEN NEW.id = 'p0000003' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    await rebuildIndex();
    const ids = (db().prepare(`SELECT id FROM notes ORDER BY id`).all() as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toEqual(['p0000000', 'p0000001', 'p0000002', 'p0000004', 'p0000005']);
  });

  it('its sweep of the files into the search index is left to that index\'s own first pass while it has not run', async () => {
    await small(3);
    search.on = true;
    setSearchFirstPassPending(true);
    await rebuildIndex();
    expect(search.sweeps).toBe(0);
    // Once the first pass ran, a rebuild sweeps the files itself, as before.
    setSearchFirstPassPending(false);
    await rebuildIndex();
    expect(search.sweeps).toBe(1);
  });

  it('a stop in the middle of a batch writes nothing more: the notes read and not yet written are dropped', async () => {
    await small(20);
    afterFirstStatOf('plot-09.md', () => stopNotesIndexer());
    await rebuildIndex();
    expect((db().prepare(`SELECT COUNT(*) n FROM notes`).get() as { n: number }).n).toBe(0);
  });
});

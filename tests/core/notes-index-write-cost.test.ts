/**
 * What an edit of a note costs the disk: its row is written where it changed, and the full-text index
 * merges its segments less often than FTS5 does by itself.
 *
 * 2026-12-22 on the maintainer's Mac: the notes index was 1.3 GB of writes a day, most of it Walnut
 * appending a few lines to its own files of 50 to 230 KB. In its WAL the full-text rows were the most
 * pages, and the path and title indexes had been written in every commit though no path or title moved.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('notes-index-write-cost'));
vi.mock('../../src/core/search/wiring.js', () => ({
  isSearchV2Enabled: () => false,
  searchV2Lane: vi.fn(async () => []),
  upsertSearchV2File: vi.fn(async () => {}),
  sweepSearchV2Files: vi.fn(async () => ({ changed: 0, removed: 0 })),
}));

import { WALNUT_HOME } from '../../src/constants.js';
import { NOTES_FTS_AUTOMERGE, NOTES_LATE_INDEXES, closeNotesIndexDb, getNoteByPath, getNotesIndexDb, stringSearch } from '../../src/core/notes-index.js';
import { rebuildIndex, reconcileNoteNow, resetNotesIndexer } from '../../src/core/notes-indexer.js';
import { noteAbs } from '../../src/core/notes/note-paths.js';
import { walCost, walReset } from '../helpers/wal-cost.js';

const db = () => getNotesIndexDb()!;
const write = async (rel: string, text: string) => { await fs.mkdir(path.dirname(noteAbs(rel)), { recursive: true }); await fs.writeFile(noteAbs(rel), text); };
const changes = () => (db().prepare('SELECT total_changes() n').get() as { n: number }).n;
const automerge = () => (db().prepare(`SELECT v FROM notes_fts_config WHERE k='automerge'`).get() as { v: number } | undefined)?.v;
/** Made-up text, the same on every run. */
let seed = 0;
const words = (n: number) => Array.from({ length: n }, () => `w${((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 8_000).toString(36)}`).join(' ');

beforeEach(async () => {
  seed = 20261222;
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  resetNotesIndexer();
});
afterEach(async () => {
  resetNotesIndexer();
  closeNotesIndexDb();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('a note\'s row is written where it changed', () => {
  beforeEach(async () => {
    for (let i = 0; i < 60; i++) await write(`notes/f${i % 20}/bed-${i}.md`, `---\nid: n_${i}\ntitle: Bed ${i}\n---\n${words(80)}\n`);
    for (const ix of NOTES_LATE_INDEXES) db().exec(ix.sql);
    await rebuildIndex();
  });

  it('an edit of the text writes no page of an index on the path or the title', async () => {
    const kept = ['idx_notes_path', 'idx_notes_title', 'idx_notes_list', 'sqlite_autoindex_notes_2'];
    walReset(db());
    // The same note's entry leaves every index of a column an UPDATE names: the old write named them all.
    const all = db().prepare('UPDATE notes SET path=path, title=title, frontmatter=frontmatter, modified=modified, size=size WHERE id=?');
    all.run('n_3');
    const named = walCost(db()).frames;
    db().prepare('UPDATE notes SET modified=modified, size=size WHERE id=?').run('n_3');
    const stat = walCost(db()).frames;
    expect(named - stat).toBeGreaterThanOrEqual(kept.length);

    await fs.appendFile(noteAbs('notes/f3/bed-3.md'), 'one more\n');
    const seen: string[] = [];
    const prepare = db().prepare.bind(db());
    const spy = vi.spyOn(db(), 'prepare').mockImplementation(((sql: string) => { seen.push(sql); return prepare(sql); }) as never);
    try { await reconcileNoteNow('notes/f3/bed-3.md'); } finally { spy.mockRestore(); }
    const update = seen.find((q) => q.startsWith('UPDATE notes SET'))!;
    expect(update).toMatch(/\bbody=@body\b/);
    expect(update).not.toMatch(/\b(path|title|frontmatter|created|headings)=/);
    expect(getNoteByPath('notes/f3/bed-3.md')?.body).toContain('one more');
  });

  it('an edit of the frontmatter alone leaves the full-text index alone, and every changed column is written', async () => {
    const rel = 'notes/f4/bed-4.md';
    const was = getNoteByPath(rel)!;
    const before = changes();
    await write(rel, `---\nid: n_4\ntitle: Bed 4\ncolor: green\n---\n${was.body}`);
    await reconcileNoteNow(rel);
    // The note's row alone: the update trigger would add the body's removal and its return.
    expect(changes() - before).toBe(1);
    const now = getNoteByPath(rel)!;
    expect(now.frontmatter).toContain('green');
    expect(now.content_hash).not.toBe(was.content_hash);

    await write(rel, `---\nid: n_4\ntitle: Marrow\ncreated: 2026-01-02\n---\n## Shade\n\nmedlar\n`);
    await reconcileNoteNow(rel);
    expect(getNoteByPath(rel)).toMatchObject({ id: 'n_4', title: 'Marrow', headings: 'Shade', path: rel });
    expect(getNoteByPath(rel)?.created).toContain('2026-01-02');
    expect((await stringSearch('medlar', 5)).map((h) => h.path)).toEqual([rel]);
    expect((await stringSearch('Marrow', 5)).map((h) => h.path)).toEqual([rel]);
  });
});

describe('the full-text index\'s merges', () => {
  it('a new index and one made before the setting merge less often than FTS5 does by itself, and answer as before', async () => {
    expect(NOTES_FTS_AUTOMERGE).toBeGreaterThan(4);
    await write('notes/orchard.md', '# Orchard\n\nquince\n');
    await rebuildIndex();
    expect(automerge()).toBe(NOTES_FTS_AUTOMERGE);
    // As FTS5 has it by itself.
    db().prepare(`INSERT INTO notes_fts(notes_fts, rank) VALUES('automerge', 4)`).run();
    closeNotesIndexDb();
    expect(automerge()).toBe(NOTES_FTS_AUTOMERGE);
    await write('notes/orchard.md', '# Orchard\n\nquince and medlar\n');
    await reconcileNoteNow('notes/orchard.md');
    for (const word of ['quince', 'medlar']) expect((await stringSearch(word, 5)).map((h) => h.path)).toEqual(['notes/orchard.md']);
  });
});

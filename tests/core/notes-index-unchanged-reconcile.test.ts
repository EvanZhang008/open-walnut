/**
 * A reconcile of a note nobody changed writes nothing to the notes index, and one whose file was
 * only touched writes its stat and leaves the full-text index alone.
 *
 * 2026-12-10 on the maintainer's Mac (read from the index's WAL frames): 7,400 notes holding 26 MB
 * of text were reconciled unchanged three times in 25 minutes, and each pass wrote about 350 MB to
 * notes-index.sqlite. The hash-skip ran `UPDATE notes SET modified=?, size=?` with the values the
 * row already held, and the update trigger (`AFTER UPDATE ON notes`, any column) took the note's
 * body out of the full-text index and put it back.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('notes-index-unchanged'));
vi.mock('../../src/core/search/wiring.js', () => ({
  isSearchV2Enabled: () => false,
  searchV2Lane: vi.fn(async () => []),
  upsertSearchV2File: vi.fn(async () => {}),
  sweepSearchV2Files: vi.fn(async () => ({ changed: 0, removed: 0 })),
}));

import Database from '../../src/lib/sqlite.js';
import { WALNUT_HOME } from '../../src/constants.js';
import { NOTES_INDEX_PATH, closeNotesIndexDb, getNotesIndexDb, setAttachmentStat, upsertAttachmentText } from '../../src/core/notes-index.js';
import { collectIndexableNotePaths, rebuildIndex, reconcileNoteNow, resetNotesIndexer } from '../../src/core/notes-indexer.js';
import { noteAbs } from '../../src/core/notes/note-paths.js';

const NOTES_DIR = path.join(WALNUT_HOME, 'notes');
const db = () => getNotesIndexDb()!;
/** Every row change this connection made, the triggers' included. */
const changes = () => (db().prepare('SELECT total_changes() n').get() as { n: number }).n;
const found = (word: string) => (db().prepare(`SELECT COUNT(*) n FROM notes_fts WHERE notes_fts MATCH ?`).get(word) as { n: number }).n;
const trigger = (name: string) => (db().prepare(`SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?`).get(name) as { sql: string }).sql;

let notes: string[] = [];

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(NOTES_DIR, { recursive: true });
  await fs.writeFile(path.join(NOTES_DIR, 'orchard.md'), '# Orchard\n\nThe quince tree needs pruning.\n');
  await fs.writeFile(path.join(NOTES_DIR, 'cellar.md'), '# Cellar\n\nThe cider barrels are full.\n');
  resetNotesIndexer();
  await rebuildIndex();
  notes = await collectIndexableNotePaths();
  expect(notes.length).toBe(2);
});

afterEach(async () => {
  resetNotesIndexer();
  closeNotesIndexDb();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('a reconcile of a note nobody changed', () => {
  it('changes no row of the index, however often it runs', async () => {
    const before = changes();
    for (let pass = 0; pass < 3; pass++) for (const rel of notes) await reconcileNoteNow(rel);
    expect(changes()).toBe(before);
    expect(found('quince')).toBe(1);
  });

  it('a file only touched: its row takes the new stat, and the full-text index is left alone', async () => {
    const rel = notes.find((n) => n.endsWith('orchard.md'))!;
    const later = new Date(Date.now() + 60_000);
    await fs.utimes(noteAbs(rel), later, later);
    const before = changes();
    await reconcileNoteNow(rel);
    // One row: the note's. The update trigger would add the body's removal and its return.
    expect(changes() - before).toBe(1);
    expect((db().prepare('SELECT modified FROM notes WHERE path=?').get(rel) as { modified: string }).modified).toBe(later.toISOString());
    expect(found('quince')).toBe(1);
    // And the pass after it finds the stat it wrote.
    await reconcileNoteNow(rel);
    expect(changes() - before).toBe(1);
  });

  it('a changed body is still indexed: the old words go and the new ones are found', async () => {
    const rel = notes.find((n) => n.endsWith('orchard.md'))!;
    await fs.writeFile(noteAbs(rel), '# Orchard\n\nThe medlar tree needs pruning.\n');
    await reconcileNoteNow(rel);
    expect(found('medlar')).toBe(1);
    expect(found('quince')).toBe(0);
  });
});

describe('an attachment whose text did not change', () => {
  const inAttachments = (word: string) => (db().prepare(`SELECT COUNT(*) n FROM attachment_fts WHERE attachment_fts MATCH ?`).get(word) as { n: number }).n;
  const row = { path: 'scan.pdf', content_hash: 'h1', text: 'the walnut harvest ledger', method: 'pdf', status: 'ok', mtime: '2026-12-01T00:00:00.000Z', size: 10 } as const;

  it('a new stat is one row and leaves its full-text index alone; new text is indexed', () => {
    upsertAttachmentText(row);
    expect(inAttachments('ledger')).toBe(1);
    const before = changes();
    setAttachmentStat('scan.pdf', '2026-12-02T00:00:00.000Z', 10);
    expect(changes() - before).toBe(1);
    expect(inAttachments('ledger')).toBe(1);
    upsertAttachmentText({ ...row, content_hash: 'h2', text: 'the hazelnut harvest tally' });
    expect(inAttachments('tally')).toBe(1);
    expect(inAttachments('ledger')).toBe(0);
  });
});

describe('an index made before the update triggers named their columns', () => {
  it('gets them narrowed when it is opened, and keeps indexing a changed body', async () => {
    closeNotesIndexDb();
    const raw = new Database(NOTES_INDEX_PATH);
    raw.exec(`DROP TRIGGER notes_au; DROP TRIGGER attach_au;
      CREATE TRIGGER notes_au AFTER UPDATE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, title, body) VALUES('delete', old.rowid, old.title, old.body);
        INSERT INTO notes_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
      END;
      CREATE TRIGGER attach_au AFTER UPDATE ON attachment_text BEGIN
        INSERT INTO attachment_fts(attachment_fts, rowid, text) VALUES('delete', old.rowid, old.text);
        INSERT INTO attachment_fts(rowid, text) VALUES (new.rowid, new.text);
      END;`);
    raw.close();

    expect(trigger('notes_au')).toMatch(/AFTER UPDATE OF title, body ON notes/);
    expect(trigger('attach_au')).toMatch(/AFTER UPDATE OF text ON attachment_text/);
    const rel = notes.find((n) => n.endsWith('cellar.md'))!;
    await fs.writeFile(noteAbs(rel), '# Cellar\n\nThe perry barrels are full.\n');
    await reconcileNoteNow(rel);
    expect(found('perry')).toBe(1);
    expect(found('cider')).toBe(0);
  });
});

/**
 * The notes index never writes an id into the global notes file, nor into a Walnut-owned note: it
 * ids them by their path (src/core/notes/vault-files.ts noteIdFromPath).
 *
 * 2026-12-16, notes-editor-stress.spec.ts:398: the fixture cleared the global notes to no bytes,
 * the Scratchpad read them, and while the test typed the first index rebuild stamped
 * `---\nid: n_...\n---\n` into the file and announced the new hash. The Scratchpad, holding unsaved
 * typing, kept the hash it had read; its next save answered 409 ("Content was modified
 * externally") and it reloaded from disk. A person typing in the Scratchpad when the file has no
 * id (a first save, or a tool that wrote it without one) met the same.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('notes-index-id-from-path'));
vi.mock('../../src/core/search/wiring.js', () => ({
  isSearchV2Enabled: () => false,
  searchV2Lane: vi.fn(async () => []),
  upsertSearchV2File: vi.fn(async () => {}),
  sweepSearchV2Files: vi.fn(async () => ({ changed: 0, removed: 0 })),
}));

import { WALNUT_HOME } from '../../src/constants.js';
import { closeNotesIndexDb, getNotesIndexDb } from '../../src/core/notes-index.js';
import { rebuildIndex, reconcileNoteNow, resetNotesIndexer } from '../../src/core/notes-indexer.js';
import { stampAllIds } from '../../src/core/notes-identity.js';
import { noteAbs } from '../../src/core/notes/note-paths.js';
import { GLOBAL_NOTES_KEY, noteIdFromPath, pathNoteId } from '../../src/core/notes/vault-files.js';
import { bus, EventNames } from '../../src/core/event-bus.js';

const NOTES_DIR = path.join(WALNUT_HOME, 'notes');
/** Notes the index ids by their path, each with no id of its own: no bytes, and a body. */
const BY_PATH: Record<string, string> = {
  [GLOBAL_NOTES_KEY]: '',
  'memory/t1/working.md': '# Working\n\nThe pear graft took.\n',
  'skills/prune/SKILL.md': '# Prune\n\nCut above the bud.\n',
};
const OWN = 'orchard.md';
const rowId = (rel: string) => (getNotesIndexDb()!.prepare('SELECT id FROM notes WHERE path=?').get(rel) as { id: string } | undefined)?.id;

let emitted: Array<{ source: string }> = [];

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  for (const [rel, body] of Object.entries({ ...BY_PATH, [OWN]: '# Orchard\n\nThe quince needs pruning.\n' })) {
    await fsp.mkdir(path.dirname(path.join(NOTES_DIR, rel)), { recursive: true });
    await fsp.writeFile(path.join(NOTES_DIR, rel), body);
  }
  emitted = [];
  const emit = bus.emit.bind(bus);
  vi.spyOn(bus, 'emit').mockImplementation(((name: string, data: unknown, ...rest: unknown[]) => {
    if (name === EventNames.NOTES_UPDATED) emitted.push(data as { source: string });
    return (emit as (...a: unknown[]) => unknown)(name, data, ...rest);
  }) as typeof bus.emit);
  resetNotesIndexer();
});

afterEach(async () => {
  vi.restoreAllMocks();
  resetNotesIndexer();
  closeNotesIndexDb();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
});

const bytes = (rel: string) => fs.readFileSync(noteAbs(rel), 'utf8');

describe('notes the index ids by their path', () => {
  it('a rebuild and a reconcile leave their bytes as they are, id them by path and announce nothing', async () => {
    await rebuildIndex();
    for (const rel of Object.keys(BY_PATH)) await reconcileNoteNow(rel);
    for (const [rel, body] of Object.entries(BY_PATH)) {
      expect(bytes(rel), rel).toBe(body);
      expect(rowId(rel), rel).toBe(pathNoteId(rel));
    }
    expect(emitted.map((e) => e.source).filter((s) => s !== `notes/${OWN.replace(/\.md$/, '')}`)).toEqual([]);
    // A note of the user's own still takes a stamped id, as before.
    expect(bytes(OWN)).toMatch(/^---\nid: n_[0-9a-z]+\n---\n# Orchard/);
  });

  it('"stamp all ids now" leaves them as they are too', async () => {
    await stampAllIds();
    for (const [rel, body] of Object.entries(BY_PATH)) expect(bytes(rel), rel).toBe(body);
    expect(bytes(OWN)).toMatch(/^---\nid: n_/);
  });

  it('an id the global notes already carry is kept, not replaced by the path one', async () => {
    const kept = '---\nid: n_kept123\n---\nPlum jam.\n';
    await fsp.writeFile(noteAbs(GLOBAL_NOTES_KEY), kept);
    await rebuildIndex();
    expect(bytes(GLOBAL_NOTES_KEY)).toBe(kept);
    expect(rowId(GLOBAL_NOTES_KEY)).toBe('n_kept123');
  });

  it('names the global notes file in any letter case, and no other note at the root or below', () => {
    for (const rel of [GLOBAL_NOTES_KEY, 'Global-Notes.md', 'memory/x.md', 'projects/acme/skills/s/SKILL.md']) expect(noteIdFromPath(rel), rel).toBe(true);
    for (const rel of ['orchard.md', 'archive/global-notes.md', 'Walnut/Triage/Notes.md']) expect(noteIdFromPath(rel), rel).toBe(false);
  });
});

describe('every background id back-write asks noteIdFromPath', () => {
  // A note's own writer may give it an id as it writes (a route, the triage runs note); a pass
  // that writes ids into notes it did not write must skip those noteIdFromPath names.
  const SRC = path.resolve(import.meta.dirname, '..', '..', 'src');
  const BACKGROUND = ['core/notes-indexer.ts', 'core/notes-identity.ts'];
  const WRITERS = ['core/parse-frontmatter.ts', 'core/triage/runs.ts'];
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });

  it('the files that splice an id into a note are the known ones, and the background ones ask it', () => {
    const stampers = walk(SRC).filter((f) => /\bstampId\(/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(SRC, f).replace(/\\/g, '/')).sort();
    expect(stampers).toEqual([...BACKGROUND, ...WRITERS].sort());
    for (const rel of BACKGROUND) expect(fs.readFileSync(path.join(SRC, rel), 'utf8'), rel).toMatch(/\bnoteIdFromPath\(relPath\)/);
  });
});

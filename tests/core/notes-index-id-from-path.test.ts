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
import { triageRunsNotePath } from '../../src/core/triage/runs.js';
import ts from 'typescript';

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

describe('every write of an id into a note asks noteIdFromPath', () => {
  // A pass that splices an id into a note (stampId) asks noteIdFromPath first, in the same
  // function and before it, unless it is listed below with why it may not. withNoteId asks it
  // itself, so each call passes the note's path. Read with TypeScript's parser, call by call:
  // one checked site does not cover a second in the same file.
  const SRC = path.resolve(import.meta.dirname, '..', '..', 'src');
  const UNCHECKED: Record<string, string> = {
    // Admin tooling and the cross-machine id merge: it rewrites the id line a note already has
    // to the winner's, so a note without an id never reaches it.
    'core/notes-identity.ts#mergeNoteIds': 'rewrites an id the note already has',
    // Inbox Triage's monthly Runs note, written by its own writer; noteIdFromPath never names it
    // (asserted below).
    'core/triage/runs.ts#appendToRunsNote': 'the triage runs note, never ided by its path',
  };
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
  const calleeName = (n: ts.CallExpression): string | null => {
    const e = n.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return null;
  };
  const fnName = (fn: ts.Node): string => {
    if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return fn.name.getText();
    const parent = fn.parent;
    if (parent && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && parent.name) return parent.name.getText();
    return '<anonymous>';
  };
  const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
    ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);

  /** Each stampId / withNoteId call: where it is, and what it lacks (null when it is fine). */
  function sites(rel: string, text: string): Array<{ at: string; lacks: string | null }> {
    const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const out: Array<{ at: string; lacks: string | null }> = [];
    const visit = (n: ts.Node, fn: ts.FunctionLikeDeclaration | null): void => {
      // An unnamed callback (a lock's body) is part of the named function around it.
      const inner = isFn(n) && fnName(n) !== '<anonymous>' ? n : fn;
      if (ts.isCallExpression(n)) {
        const name = calleeName(n);
        if (name === 'stampId' || name === 'withNoteId') {
          const where = `${rel}#${inner ? fnName(inner) : '<top>'}`;
          const at = `${where}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${name}`;
          if (name === 'withNoteId') {
            out.push({ at, lacks: n.arguments.length === 3 ? null : 'the note path withNoteId asks noteIdFromPath with' });
          } else {
            let asked = false;
            const look = (m: ts.Node): void => {
              if (ts.isCallExpression(m) && calleeName(m) === 'noteIdFromPath' && m.getStart(sf) < n.getStart(sf)) asked = true;
              ts.forEachChild(m, look);
            };
            if (inner) look(inner);
            out.push({ at, lacks: asked || UNCHECKED[where] ? null : 'a noteIdFromPath check before it in its function' });
          }
        }
      }
      ts.forEachChild(n, (c) => visit(c, inner));
    };
    visit(sf, null);
    return out;
  }

  // Only a file whose text names one of the two calls is parsed (parsing every file under src took
  // this case 18 s on a loaded host, past its 15 s). A file with a \u escape is parsed too: an
  // identifier may be spelled with one, so its text does not show its names.
  const mayCall = (text: string): boolean => text.includes('stampId') || text.includes('withNoteId') || text.includes('\\u');
  const all = () => walk(SRC).flatMap((f) => {
    const text = fs.readFileSync(f, 'utf8');
    return mayCall(text) ? sites(path.relative(SRC, f).replace(/\\/g, '/'), text) : [];
  });

  it('each call site asks it, or is listed with why it may not', () => {
    const found = all();
    expect(found.length).toBeGreaterThan(5);
    expect(found.filter((s) => s.lacks).map((s) => `${s.at}: needs ${s.lacks}`)).toEqual([]);
    // Every listed site still exists (a stale entry would let a new one in under its name).
    for (const where of Object.keys(UNCHECKED)) expect(found.some((s) => s.at.startsWith(`${where}:`)), where).toBe(true);
  });

  it('the triage runs note it lists is one noteIdFromPath never names', () => {
    expect(noteIdFromPath(triageRunsNotePath(Date.UTC(2026, 11, 16)))).toBe(false);
  });

  it('names a second unchecked stamp in a file whose other one is checked, and a withNoteId without its path', () => {
    const src = [
      "function a(rel) { if (noteIdFromPath(rel)) return; return stampId(b, id) }",
      "function b(rel) { return stampId(b, id) }",
      "function c(rel) { const x = stampId(b, id); noteIdFromPath(rel); return x }",
      "const d = (rel) => withNoteId(t, cur)",
      "const e = (rel) => frontmatter.withNoteId(t, cur, rel)",
    ].join('\n');
    expect(sites('x.ts', src).filter((s) => s.lacks).map((s) => s.at)).toEqual([
      'x.ts#b:2 stampId', 'x.ts#c:3 stampId', 'x.ts#d:4 withNoteId',
    ]);
    // No file that holds such a call is skipped unparsed, however the call is spelled.
    for (const text of [src, 'function f(rel) { return stamp\\u0049d(b, id) }', 'const g = (rel) => o.withNoteId(t, cur)']) {
      expect(sites('y.ts', text).length, text).toBeGreaterThan(0);
      expect(mayCall(text), text).toBe(true);
    }
  });
});

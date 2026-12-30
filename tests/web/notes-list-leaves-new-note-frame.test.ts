/**
 * What the notes list does in the frame of a New note press: nothing. The note has no row in it yet, so the
 * list draws again only once the note is on the page.
 *
 * Why (2026-12-30): with some thousands of notes one press compared the name of every file of the vault and
 * drew every row of the list three times (the picked row, the reveal, folders "opened" that were open), all
 * before the frame that shows the new note.
 *
 * Real React over a DOM; the test counts draws and names compared, never time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseHTML } from 'linkedom';
import { createElement, act, Profiler } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { flushSync } from '../../web/node_modules/react-dom/index.js';
import { likeUntitled, pickUntitledPath } from '../../web/src/components/notes/note-auto-name';
import { treeFilePaths, type NoteTreeNode } from '../../web/src/api/notes-v2';

vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }));

const file = (path: string): NoteTreeNode => ({ name: path.split('/').pop()!, path, type: 'file', kind: 'note' } as NoteTreeNode);
const TREE = [
  { name: 'Garden', path: 'Garden', type: 'folder', children: [file('Garden/Roses.md'), file('Garden/Ivy.md')] } as NoteTreeNode,
  file('Start.md'),
];

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;
let draws = 0;
/** Asked for the next frame, and not drawn yet. */
let frames: Array<() => void> = [];
let NotesTreePanel: typeof import('../../web/src/components/notes/NotesTreePanel').NotesTreePanel;
type Props = Parameters<typeof NotesTreePanel>[0];
const noop = async () => {};
const base = {
  tree: TREE, filePaths: treeFilePaths(TREE), onSelect: () => {}, onPreviewAttachment: () => {}, onNewNote: () => {}, onCreateFolder: noop,
  onDeleteNote: noop, onDeleteFolder: noop, onDeleteAttachment: noop, onRenameNote: noop, favoriteNotes: [] as string[], onToggleFavorite: () => {},
} as unknown as Props;
const panel = (props: Partial<Props>) => createElement(Profiler, { id: 'list', onRender: () => { draws++; } }, createElement(NotesTreePanel, { ...base, ...props }));
const picked = () => [...host.querySelectorAll('.notes-tree-body .selected')].map((el) => el.getAttribute('data-node-path'));

beforeEach(async () => {
  const dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>');
  Object.assign(dom.window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), setTimeout, clearTimeout });
  Object.assign(dom.Element.prototype, { scrollIntoView: () => {} });
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run)); vi.stubGlobal('cancelAnimationFrame', () => {});
  const kept = new Map<string, string>();
  vi.stubGlobal('window', dom.window); vi.stubGlobal('document', dom.document); vi.stubGlobal('HTMLElement', dom.HTMLElement);
  vi.stubGlobal('Element', dom.Element); vi.stubGlobal('Node', dom.Node); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
  ({ NotesTreePanel } = await import('../../web/src/components/notes/NotesTreePanel'));
  host = dom.document.getElementById('host') as unknown as HTMLElement;
  root = createRoot(host);
  draws = 0;
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; vi.unstubAllGlobals(); });

describe('the notes list and a New note press', () => {
  it('takes the pick off its row after the draw that shows the new note, not in it', async () => {
    await act(async () => { root!.render(panel({ selectedPath: 'Start.md' })); });
    expect(picked()).toEqual(['Start.md']);
    await act(async () => { flushSync(() => { root!.render(panel({ selectedPath: 'Untitled.md' })); }); });
    expect(picked()).toEqual(['Start.md']); // no frame was drawn yet, and every row is as it was
    await act(async () => { frames.splice(0).forEach((run) => run()); });
    await vi.waitFor(async () => { await act(async () => {}); expect(picked()).toEqual([]); });
  });

  it('shows the pick of a note it has a row for in the same draw', async () => {
    await act(async () => { root!.render(panel({ selectedPath: 'Start.md', revealPath: 'Garden/Ivy.md', revealNonce: 1 })); });
    await act(async () => {
      flushSync(() => { root!.render(panel({ selectedPath: 'Garden/Ivy.md', revealPath: 'Garden/Ivy.md', revealNonce: 1 })); });
      expect(picked()).toEqual(['Garden/Ivy.md']);
    });
  });

  it('a reveal opens the folders above a note, and draws nothing more when they are open', async () => {
    await act(async () => { root!.render(panel({ selectedPath: 'Start.md', revealPath: 'Garden/Ivy.md', revealNonce: 1 })); });
    expect(host.querySelector('[data-node-path="Garden/Ivy.md"]')).not.toBeNull();
    draws = 0;
    await act(async () => { root!.render(panel({ selectedPath: 'Start.md', revealPath: 'Garden/Ivy.md', revealNonce: 2 })); });
    expect(draws).toBe(1); // the new props' own draw
  });

  it('is handed the same functions whatever note is open (a new one draws every row again)', () => {
    const page = readFileSync(new URL('../../web/src/pages/NotesPage.tsx', import.meta.url), 'utf8');
    const depsOf = (name: string): string[] => {
      const from = page.indexOf(`const ${name} = use`);
      if (from < 0) return []; // from a hook or a module
      const end = /\n {2}\}, \[([^\]]*)\]\);|\n {4}\[([^\]]*)\],\n {2}\);|^[^\n]*\}, \[([^\]]*)\]\);/.exec(page.slice(from))!;
      return (end[1] ?? end[2] ?? end[3] ?? '').split(',').map((d) => d.trim()).filter(Boolean);
    };
    const reach = (name: string, seen = new Set<string>()): Set<string> => {
      for (const d of depsOf(name)) if (!seen.has(d)) { seen.add(d); reach(d, seen); }
      return seen;
    };
    const drawn = page.slice(page.indexOf('<NotesTreePanel\n'), page.indexOf('/>', page.indexOf('<NotesTreePanel\n')));
    const handed = [...drawn.matchAll(/\bon\w+=\{(\w+)\}/g)].map((m) => m[1]!);
    expect(handed).toContain('handleSelect');
    expect(reach('handleSelect')).toContain('openInTab');
    for (const name of handed) for (const d of ['activePath', 'activeTab', 'activeNotePath', 'tabs', 'protection', 'noteConvs']) expect([...reach(name)], name).not.toContain(d);
  });

  it('the free name is found from the files that can hold it, sorted out before the click', () => {
    const vault = [...Array.from({ length: 500 }, (_, i) => `Folder ${i % 20}/Made up ${i}.md`), 'untitled.md', 'Folder 1/Untitled.md', 'Untitled things/Plan.md', 'UNTITLED 1.PNG'];
    expect(likeUntitled(vault)).toEqual(['untitled.md', 'Folder 1/Untitled.md', 'UNTITLED 1.PNG']);
    for (const folder of ['', 'Folder 1', 'Folder 2']) expect(pickUntitledPath(folder, likeUntitled(vault))).toBe(pickUntitledPath(folder, vault));
    // The click asks these, and the few the list may not have: notes just made, notes open here, words still held.
    expect(readFileSync(new URL('../../web/src/pages/NotesPage.tsx', import.meta.url), 'utf8')).toMatch(/pickUntitledPath\(folder, \[\.\.\.untitledRef\.current, \.\.\.newNotesRef\.current, \.\.\.leavingNamesRef\.current, \.\.\.tabs\.map\(\(t\) => t\.path\), \.\.\.unsavedNotesUnder\(''\)\]\)/);
  });
});

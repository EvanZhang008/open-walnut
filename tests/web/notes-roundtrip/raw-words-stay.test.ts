/**
 * What is typed in the raw view is in the note from then on, byte for byte: a comment, a link definition, a tag, a
 * second mark for a list, a blank line more. The rendered view shows none of these, so nothing but the text put in
 * the editor has them, and each save, each merge and each way out of the note must take them from there.
 *
 * The note hook, the panel and the editor are the real ones; the server keeps files and gives ids as the real one does.
 */
import './dom-setup';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from '../../../web/node_modules/react/index.js';
import { createRoot, type Root } from '../../../web/node_modules/react-dom/client.js';
import { flushSync } from '../../../web/node_modules/react-dom/index.js';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { breathe, random, type Random } from './random-notes';
import { normalizeForEditor } from '@/components/notes/notes-content-preprocess';
import { generateNoteId, stampId, withNoteId } from '../../../src/core/parse-frontmatter';
import { pathNoteId } from '../../../src/core/notes/vault-files';
import { isPathNoteId, noteIdOf, stampNoteId } from '@/components/notes/frontmatter';
import { ApiError } from '@/api/api-error';

const server = vi.hoisted(() => ({ files: new Map<string, string>(), slow: 0, away: false }));
const hashOf = (s: string) => `h${s.length}:${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
vi.mock('@/api/notes-v2', () => ({
  fetchNoteContent: async (p: string) => {
    if (server.away) throw new TypeError('Failed to fetch');
    const content = server.files.get(p);
    if (content === undefined) throw new ApiError(404, 'no such note');
    return { content, updatedAt: '', contentHash: hashOf(content) };
  },
  saveNoteContent: async (path: string, text: string, expected?: string) => {
    if (server.away) throw new TypeError('Failed to fetch');
    const now = server.files.get(path) ?? null;
    if (expected && (now === null || hashOf(now) !== expected)) throw new ApiError(409, 'changed', now === null ? {} : { currentHash: hashOf(now) });
    const wrote = withNoteId(text, now, path);
    server.files.set(path, wrote.content);
    if (server.slow) await new Promise((done) => { setTimeout(done, server.slow); });
    return { updatedAt: '', contentHash: hashOf(wrote.content), id: wrote.id };
  },
  fetchNotesList: async () => ({ notes: [], unfinished: null }), noteSaveLanded: async () => null,
  createNote: async (path: string, text = '') => {
    if (server.away) throw new TypeError('Failed to fetch');
    if (server.files.has(path)) throw new ApiError(409, 'there is one');
    const wrote = withNoteId(text, null, path);
    server.files.set(path, wrote.content);
    return { path, updatedAt: '', contentHash: hashOf(wrote.content) };
  },
}));
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }));
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {} } }));
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
const raw = vi.hoisted(() => ({ value: '', type: (_: string): void => {} }));
vi.mock('@/components/notes/RawMarkdownView', () => ({ RawMarkdownView: (p: { value: string; onChange: (s: string) => void }) => { raw.value = p.value; raw.type = p.onChange; return null; } }));
let editor: Editor;
vi.mock('@/components/notes/NotesEditor', async () => {
  const { useEffect, useRef } = await import('../../../web/node_modules/react/index.js');
  const { loadsAs, sameSource, setSource } = await import('@/components/notes/editor-keep-source');
  const { replaceDocument } = await import('@/components/notes/editor-merge');
  return {
    NOTES_PLACEHOLDER: '',
    NotesEditor: (p: { content: string; onDirty: (ed: Editor) => void; onEditorReady?: (ed: Editor | null) => void; ahead?: boolean }) => {
      const own = useRef<{ editor: Editor | null; typed: boolean }>({ editor: null, typed: false });
      useEffect(() => {
        if (p.ahead) return;
        const mine = editor = new Editor({ element: null as never, extensions: buildNotesExtensions(), content: normalizeForEditor(p.content), onBeforeCreate: ({ editor: ed }: { editor: Editor }) => setSource(ed, p.content), onUpdate: ({ editor: ed }: { editor: Editor }) => { own.current.typed = true; p.onDirty(ed); } } as never);
        own.current = { editor: mine, typed: false };
        let gone = false;
        Object.defineProperty(mine, 'isDestroyed', { get: () => gone });
        p.onEditorReady?.(mine);
        return () => { mine.emit('destroy' as never); gone = true; };
      }, []);
      // The content sync of the real one: not after an edit of its own, and the document only when it is another.
      useEffect(() => {
        const ed = own.current.editor;
        if (!ed || ed.isDestroyed) return;
        if (own.current.typed) { own.current.typed = false; return; }
        if (loadsAs(ed, p.content, ed.storage.markdown.getMarkdown() as string)) sameSource(ed, p.content); else replaceDocument(ed, p.content);
      }, [p.content]);
      return null;
    },
  };
});
vi.mock('@/components/notes/NotesFormatToolbar', () => ({ NotesFormatToolbar: () => null }));
vi.mock('@/components/notes/BacklinksPanel', () => ({ BacklinksPanel: () => null }));
vi.mock('@/stores/notes-corpus-store', () => ({ notesListCorpus: { recheck: () => {} }, renewListAfterScan: () => {}, useNotesListCorpus: () => [], useNoteTagsCorpus: () => [] }));
const { MarkdownEditorPanel } = await import('@/components/notes/MarkdownEditorPanel');
const { useNoteContent } = await import('@/hooks/useNoteContent');
const { clearNoteContentCache } = await import('@/stores/note-content-cache');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, host: HTMLElement;
function Page({ path }: { path: string }) {
  const n = useNoteContent(path);
  return n.content === null ? null : createElement(MarkdownEditorPanel as never, { content: n.content, onEditorUpdate: n.onEditorUpdate, saveStatus: n.saveStatus, docId: path, remountKey: n.remountKey, showRawToggle: true, showFormatToolbar: true, key: 'panel' } as never);
}
const show = (path: string) => act(async () => { root!.render(createElement(Page as never, { path } as never)); await vi.advanceTimersByTimeAsync(0); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const inRaw = () => host.querySelector('.notes-raw-toggle-btn')?.getAttribute('aria-pressed') === 'true';
const view = async (which: 'raw' | 'rendered') => { if (inRaw() !== (which === 'raw')) await act(async () => { host.querySelector('.notes-raw-toggle-btn')!.dispatchEvent(new window.Event('click', { bubbles: true })); }); };
const typeRaw = async (change: (s: string) => string) => { await view('raw'); await act(async () => { raw.type(change(raw.value)); }); };
/** `more` typed right after `after`, in the rendered view. */
const typeRendered = async (after: string, more: string) => {
  await view('rendered');
  await act(async () => {
    let at = -1;
    editor.state.doc.descendants((n, pos) => { const i = at < 0 && n.isText ? n.text!.indexOf(after) : -1; if (i >= 0) at = pos + i + after.length; });
    if (at < 0) throw new Error(`no ${after} in the note`);
    editor.view.dispatch(editor.state.tr.insertText(more, at));
  });
};
const ID = '---\nid: n1\n---\n';
const open = async (content: string) => { server.files.set('c.md', content); await show('c.md'); };
const file = () => server.files.get('c.md')!;
const aboveEnd = (line: string) => (s: string) => s.replace(/end(?=\n*$)/, () => `${line}\n\nend`);
beforeEach(() => {
  vi.useFakeTimers();
  server.files.clear(); server.slow = 0; server.away = false;
  clearNoteContentCache();
  server.files.set('b.md', `${ID}another note\n`);
  host = document.createElement('div'); document.body.replaceChildren(host);
  root = createRoot(host as never);
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; vi.useRealTimers(); await breathe(); });

const LINES = {
  'a comment': '<!-- remember the milk -->',
  'a link definition': '[site]: https://example.com',
  'a tag': 'see <span>this</span> now',
  'a list with stars': '* milk\n* eggs',
  'blank lines': 'p\n\n\n\nq',
};
describe.each(Object.entries(LINES))('%s typed in the raw view stays', (_what, line) => {
  it.each(['rendered', 'raw'] as const)('when the note is left with the server away, opened again and typed in, in the %s view', async (back) => {
    await open(`${ID}one\n\nend\n`);
    await typeRaw(aboveEnd(line));
    await pass(200);
    server.away = true;
    await show('b.md'); await pass(400);
    await show('c.md'); await pass(50);
    if (back === 'rendered') await typeRendered('one', ' R'); else await typeRaw((s) => s.replace('one', 'one R'));
    await pass(700);
    server.away = false;
    await pass(40_000);
    expect(file()).toBe(`${ID}one R\n\n${line}\n\nend\n`);
  });

  it.each([[1_200, false], [1_200, true], [2_000, false], [2_000, true]] as const)('when it is typed while a save takes %d ms, left then: %s', async (slow, left) => {
    await open(`${ID}one\n\nend\n`);
    server.slow = slow;
    await typeRaw((s) => s.replace('one', 'one A'));
    await pass(1_500);
    expect(file(), 'the save is out').toBe(`${ID}one A\n\nend\n`);
    await typeRaw(aboveEnd(line));
    await pass(900);
    if (left) await show('b.md');
    await pass(8_000);
    expect(file()).toBe(`${ID}one A\n\n${line}\n\nend\n`);
  });

  it('when another writer changed another line, and the note is typed in after the merge', async () => {
    await open(`${ID}one\n\n* star\n\n\n\nend\n`);
    await typeRaw(aboveEnd(line));
    server.files.set('c.md', `${ID}one, theirs\n\n* star\n\n\n\nend\n`);
    await pass(6_000);
    expect(file(), 'merged').toBe(`${ID}one, theirs\n\n* star\n\n\n\n${line}\n\nend\n`);
    await typeRendered('theirs', ' R');
    await pass(4_000);
    expect(file()).toBe(`${ID}one, theirs R\n\n* star\n\n\n\n${line}\n\nend\n`);
  });

  it('when its saves fail for a while and the note is typed in meanwhile', async () => {
    await open(`${ID}one\n\nend\n`);
    await typeRaw(aboveEnd(line));
    server.away = true;
    await pass(3_000);
    await typeRendered('one', ' R'); await pass(2_000);
    server.away = false;
    await pass(40_000);
    await typeRendered('one R', ' S'); await pass(10_000);
    expect(file()).toBe(`${ID}one R S\n\n${line}\n\nend\n`);
  });
});

it('the raw view has the text from the moment it can be typed in', async () => {
  await open(`${ID}one\n\nend\n`);
  // No act: what the page does later, on a timer of its own, has not been done yet when a key comes.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  try {
    raw.value = '';
    flushSync(() => { host.querySelector('.notes-raw-toggle-btn')!.dispatchEvent(new window.Event('click', { bubbles: true })); });
    expect(raw.value).toBe('one\n\nend\n');
    raw.type('one X\n\nend\n');
  } finally { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; }
  await pass(4_000);
  expect(file()).toBe(`${ID}one X\n\nend\n`);
});

describe('words in the note already are in it once', () => {
  it.each(['raw', 'rendered'] as const)('left while their save is out, which lands before the note, open again with the server away, is typed in: %s view', async (second) => {
    await open(`${ID}one\n\nend\n`);
    server.slow = 2_500;
    await typeRaw(aboveEnd('a line')); await pass(1_600);
    expect(file(), 'the save is out').toBe(`${ID}one\n\na line\n\nend\n`);
    server.away = true;
    await show('b.md'); await pass(300); await show('c.md'); await pass(3_000); // it lands in here
    if (second === 'raw') await typeRaw((s) => s.replace('end', 'end E')); else await typeRendered('end', ' E');
    await pass(700);
    server.away = false;
    await pass(40_000);
    expect(file()).toBe(`${ID}one\n\na line\n\nend E\n`);
  });
});

const PLAN = '---\ntitle: My plan\ntags: [a]\n---\n';
/** PLAN as it is in the file, with the id the server gave the note. */
const planIn = (bytes: string) => PLAN.replace('---\n', () => `---\nid: ${noteIdOf(bytes)}\n`);
describe('frontmatter typed in the raw view of a note that shows none is its frontmatter from then on', () => {
  it.each([
    ['a note with no id', 'Hello\n'],
    ['a note with nothing in it', ''],
    ['a note just made, with only an id', ID],
    ['a note the server gave an id', `${ID}Hello\n`],
  ])('%s', async (_what, start) => {
    for (const [slow, second] of [[0, 'raw'], [0, 'rendered'], [1_200, 'raw'], [1_200, 'rendered']] as const) {
      server.slow = slow;
      const path = `${slow}-${second}.md`;
      server.files.set(path, start); await show(path);
      await typeRaw(() => `${PLAN}Hello\n`); await pass(4_000);
      const id = noteIdOf(server.files.get(path)!);
      expect(id).toBeTruthy();
      expect(server.files.get(path), 'the first save').toBe(`${planIn(server.files.get(path)!)}Hello\n`);
      const more = (at: string, words: string) => (second === 'raw' ? typeRaw((s) => s.replace(at, () => at + words)) : typeRendered(at, words));
      await more('Hello', ' there'); await pass(600); await more('Hello there', ', you'); await pass(6_000);
      expect(server.files.get(path), `a save takes ${slow} ms, typed on in the ${second} view`).toBe(`${planIn(server.files.get(path)!)}Hello there, you\n`);
      expect(noteIdOf(server.files.get(path)!), 'the same id').toBe(id);
      await show('b.md'); await pass(100); await show(path); await pass(100);
      await typeRendered('Hello there, you', '!'); await pass(6_000);
      expect(server.files.get(path), 'opened again').toBe(`${planIn(server.files.get(path)!)}Hello there, you!\n`);
      await show('b.md'); await pass(100);
    }
  });

  it('when another writer changed the note meanwhile', async () => {
    for (const second of ['raw', 'rendered'] as const) {
      const path = `${second}.md`;
      server.files.set(path, `${ID}Hello\n\none\n\nend\n`); await show(path);
      await typeRaw((s) => PLAN + s);
      server.files.set(path, `${ID}Hello\n\none\n\nend, theirs\n`);
      await pass(6_000);
      expect(server.files.get(path), 'merged').toBe(`${planIn(ID)}Hello\n\none\n\nend, theirs\n`);
      if (second === 'raw') await typeRaw((s) => s.replace('[a]', '[a, b]').replace('Hello', 'Hello there')); else await typeRendered('Hello', ' there');
      await pass(6_000);
      expect(server.files.get(path), second).toBe(`${second === 'raw' ? planIn(ID).replace('[a]', '[a, b]') : planIn(ID)}Hello there\n\none\n\nend, theirs\n`);
    }
  });

  it('typed after the note was saved without it', async () => {
    await open('Hello\n');
    await typeRaw((s) => s.replace('Hello', 'Hello there')); await pass(4_000);
    await typeRaw((s) => PLAN + s); await pass(4_000);
    await typeRendered('there', ', you'); await pass(4_000);
    expect(file()).toBe(`${planIn(file())}Hello there, you\n`);
  });

  it('a rule with words under it at the top stays text, and so does a block the note already had as text', async () => {
    await open(`${ID}Hello\n`);
    await typeRaw((s) => `---\n\nNote: call Bob\n\n---\n\n${s}`); await pass(4_000);
    await typeRendered('Hello', ' there'); await pass(4_000);
    expect(file()).toBe(`${ID}---\n\nNote: call Bob\n\n---\n\nHello there\n`);
    server.files.set('d.md', `${ID}${PLAN}Hello\n`); await show('d.md');
    await typeRendered('Hello', ' there'); await pass(4_000);
    expect(server.files.get('d.md')).toBe(`${ID}${PLAN}Hello there\n`);
  });

  it('a note whose id is made from its path has no id put in it', async () => {
    server.files.set('skills/a.md', 'Hello\n'); await show('skills/a.md');
    await typeRaw((s) => PLAN + s); await pass(4_000);
    await typeRendered('Hello', ' there'); await pass(4_000);
    expect(server.files.get('skills/a.md')).toBe(`${PLAN}Hello there\n`);
  });

  it('the page puts the id where the server puts it', () => {
    const r = random(7);
    for (let i = 0; i < 2_000; i++) {
      const eol = r.pick(['\n', '\r\n']);
      const bytes = Array.from({ length: r.upTo(7) }, () => r.pick(['---', '---', '--- ', '', 'title: a', 'x', '# c', '- b'])).join(eol) + r.pick(['', eol]);
      expect(stampNoteId(bytes, 'n_1'), JSON.stringify(bytes)).toBe(stampId(bytes, 'n_1'));
    }
    expect(isPathNoteId(pathNoteId('skills/a.md'))).toBe(true);
    for (let i = 0; i < 2_000; i++) expect(isPathNoteId(generateNoteId())).toBe(false);
  });
});

const ANY: Array<(r: Random, k: number) => string> = [
  (_r, k) => `<!-- remark ${k} -->`,
  (r, k) => `<!-- remark ${k}\n${r.pick(['over two lines', '* not a list', '---'])} -->`,
  (_r, k) => `[ref${k}]: https://example.com/${k}`,
  (_r, k) => `[ref${k}]: <https://example.com/${k}> "the title"`,
  (_r, k) => `<div class="n${k}">\n\n</div>`,
  (_r, k) => `word${k} <span>in a tag</span>`,
  (_r, k) => `* star${k}\n* another`,
  (_r, k) => `+ plus${k}`,
  (_r, k) => `para${k}\n\n\n\nq${k}`,
  (_r, k) => `a  b${k}`,
  (_r, k) => `head${k}\n===`,
  (_r, k) => `__bold${k}__ and _slanted_`,
  (_r, k) => `|a|b|\n|---|---|\n|${k}|2|`,
];
const SEEDS = Number(process.env.KEEP_SOURCE_SEEDS ?? 60), FROM = Number(process.env.KEEP_SOURCE_FROM ?? 0);

/**
 * Lines typed in the raw view at any of three places, letters typed in the rendered view, at any moment of a save,
 * with a server that answers at once, late, or not at all for a while, another writer, and the note left and opened
 * again. The file at the end is the text that is made by doing the same to a plain string.
 */
describe('any line typed in the raw view is in the note byte for byte', () => {
  const batch = 20;
  for (let from = FROM; from < FROM + SEEDS; from += batch) it(`seeds ${from} to ${Math.min(from + batch, FROM + SEEDS) - 1}`, async () => {
    for (let seed = from; seed < Math.min(from + batch, FROM + SEEDS); seed++) {
      const r = random(seed), path = `n${seed}.md`, did: string[] = [];
      server.away = false; server.slow = r.pick([0, 0, 700, 1_200, 2_500]);
      // Each place has its own line, so that two writers never change the same one or the one next to it.
      const bare = r.upTo(4) === 0; // no id yet
      let want = `top\n\n* keep\n\n\n\nmiddle\n\n<!-- here before -->\n\nbottom\n\n[old]: https://example.com/old\n\ntheirs\n\nend\n`;
      server.files.set(path, bare ? want : ID + want);
      await show(path);
      let others = 0, plan = '';
      for (let k = 0, steps = 3 + r.upTo(6); k < steps; k++) {
        const place = r.pick(['top', 'middle', 'bottom']);
        const step = !plan && r.upTo(8) === 0 ? 'frontmatter' : r.pick(['raw', 'raw', 'raw', 'rendered', 'rendered', 'leave', 'away', 'theirs']);
        did.push(`${step} ${place}`);
        if (step === 'frontmatter') {
          plan = r.pick([PLAN, '---\n# a remark\ntitle: x\n---\n', '---\ntags:\n  - a\n---\n']);
          await typeRaw((s) => plan + s); want = plan + want;
        } else if (step === 'raw') {
          const line = r.pick(ANY)(r, k), put = (s: string) => s.replace(new RegExp(`^(?=${place})`, 'm'), () => `${line}\n\n`);
          await typeRaw(put); want = put(want);
        } else if (step === 'rendered') {
          const put = (s: string) => s.replace(new RegExp(`^${place}`, 'm'), (m) => `${m}${k}`);
          await typeRendered(place, String(k)); want = put(want);
        } else if (step === 'leave') {
          await show('b.md'); await pass(r.pick([0, 300, 900])); await show(path); await pass(0);
        } else if (step === 'away') server.away = !server.away;
        else if (!server.away) {
          await pass(12_000); // one writer at a time: who wrote first is not what this asks
          const put = (s: string) => s.replace(/^theirs.*$/m, `theirs ${others}`);
          others++;
          server.files.set(path, put(server.files.get(path)!)); want = put(want);
          if (r.upTo(2)) { await show('b.md'); await show(path); await pass(50); }
        }
        await pass(r.pick([0, 120, 600, 900, 1_600]));
      }
      server.away = false;
      await pass(60_000);
      const id = noteIdOf(server.files.get(path)!);
      if (id !== null) want = stampId(want, id);
      expect(server.files.get(path), `seed ${seed}, a save takes ${server.slow} ms: ${did.join(', ')}`).toBe(want);
      await show('b.md'); await pass(5_000);
    }
  }, 120_000);
});

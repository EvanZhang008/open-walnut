/**
 * Whatever a note looks like and wherever it is edited: what is saved is what the person has, no word more
 * and none less, and every line they did not touch keeps its bytes. In the rendered view, in the raw view
 * (the real panel with the real editor in it), and in the copy of a page that crashed. As a note is left:
 * leave-long-note.test.ts.
 *
 * Until 2026-12-31 a line diff paired the note's own spelling with the editor's, and took one blank line for
 * another where two follow each other: a paragraph that was typed in was then saved twice, and one that was
 * deleted came back.
 */
import './dom-setup';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from '../../../web/node_modules/react/index.js';
import { createRoot, type Root } from '../../../web/node_modules/react-dom/client.js';
import { Editor } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';
import { buildNotesExtensions } from './editor-harness';
import { loadDocument, markdownKeepingSource, quickMarkdown, serializeUntouched, untouchedMarkdown } from '@/components/notes/editor-keep-source';
import { joinFrontmatter, splitFrontmatter } from '@/components/notes/frontmatter';
import { normalizeForEditor } from '@/components/notes/notes-content-preprocess';
import { shownDifference } from '@/components/notes/shown-difference';
import { typedOverSource } from '@/utils/markdown-copy-source';
import { sameNote } from '@/utils/markdown-same-note';
import { breathe, edit, isMixedList, noteOf as oddNoteOf, random, type Random } from './random-notes';

const open = (md: string, onUpdate?: (ed: Editor) => void) => new Editor({
  element: null as never, extensions: buildNotesExtensions(), content: normalizeForEditor(md), onUpdate: ({ editor }: { editor: Editor }) => onUpdate?.(editor),
} as never);

/** The raw view as the panel draws it: the text it shows, and typing in it. */
const raw = vi.hoisted(() => ({ value: '', type: (_: string): void => {} }));
vi.mock('@/components/notes/RawMarkdownView', () => ({
  RawMarkdownView: (p: { value: string; onChange: (s: string) => void }) => { raw.value = p.value; raw.type = p.onChange; return null; },
}));
let editor: Editor;
vi.mock('@/components/notes/NotesEditor', async () => {
  const { useEffect } = await import('../../../web/node_modules/react/index.js');
  return {
    NOTES_PLACEHOLDER: '',
    NotesEditor: (p: { content: string; onDirty: (ed: Editor) => void; onEditorReady?: (ed: Editor | null) => void; ahead?: boolean }) => {
      useEffect(() => { if (p.ahead) return; editor = open(p.content, (ed) => p.onDirty(ed));
        Object.defineProperty(editor, 'isDestroyed', { value: false }); // with no page to draw on it says it is
        p.onEditorReady?.(editor); }, []);
      return null;
    },
  };
});
vi.mock('@/components/notes/NotesFormatToolbar', () => ({ NotesFormatToolbar: () => null }));
vi.mock('@/components/notes/BacklinksPanel', () => ({ BacklinksPanel: () => null }));
vi.mock('@/stores/notes-corpus-store', () => ({ notesListCorpus: { recheck: () => {} }, renewListAfterScan: () => {}, useNotesListCorpus: () => [], useNoteTagsCorpus: () => [] }));
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
const { MarkdownEditorPanel } = await import('@/components/notes/MarkdownEditorPanel');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => { root?.unmount(); }); root = null; vi.useRealTimers(); });
afterEach(breathe);

/** The note open in the raw view: `edit` gets the text shown there and says what it is after the typing; the answer is what a save then writes. */
function typedInRaw(source: string, edit: (shown: string) => string): { typed: string; saved: string } {
  vi.useFakeTimers();
  act(() => { root?.unmount(); });
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  root = createRoot(host as never);
  act(() => { root!.render(createElement(MarkdownEditorPanel as never, { content: source, onEditorUpdate: () => {}, saveStatus: 'idle', docId: 'a.md', showRawToggle: true, showFormatToolbar: true } as never)); });
  act(() => { host.querySelector('.notes-raw-toggle-btn')!.dispatchEvent(new window.Event('click', { bubbles: true })); });
  const typed = edit(raw.value);
  act(() => { raw.type(typed); });
  act(() => { vi.advanceTimersByTime(5_000); });
  return { typed, saved: markdownKeepingSource(editor, source) };
}

/** As recover-unsaved.ts wordsOf puts it together: nothing is loaded, so the two are compared line by line. */
const afterCrash = (source: string, untouched: string, now: string): string => { const kept = typedOverSource(source, untouched, now); return sameNote(kept, now) ? kept : now; };

const words = (s: string) => s.replace(/<!--[^]*?-->/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const NOTES: Record<string, string> = {
  'one short note': 'one\n\n\nfour\nfive\n\nend\n',
  'paragraphs wrapped by hand, two blank lines between': '# Plan\n\nA first paragraph that is\nwrapped by hand.\n\n\nA second one, also\nwrapped by hand.\n\n\nA third with a * in it.\n\n* star\n* list\n\n\nThe end.\n',
  'more blank lines, and lists': 'one\n\n\ntwo\n\nthree\n\n\n\nfour\nfive\n\n- a\n- b\n\n\n- c\n',
  'one blank line everywhere': '# Plan\n\nA first paragraph that is\nwrapped by hand.\n\nA second one, also\nwrapped by hand.\n\nA third with a * in it.\n\n* star\n* list\n\nThe end.\n',
};
/** Every line with words in it: a word added, the line taken out, and taken out with the blank line under it. */
const editsOf = (text: string): Array<[string, string]> => text.split('\n').flatMap((line, i, all): Array<[string, string]> => (line.trim() === '' ? [] : [
  [`a word added to ${JSON.stringify(line)}`, [...all.slice(0, i), `${line} NEW`, ...all.slice(i + 1)].join('\n')],
  [`${JSON.stringify(line)} taken out`, [...all.slice(0, i), ...all.slice(i + 1)].join('\n')],
  [`${JSON.stringify(line)} and the blank line under it taken out`, [...all.slice(0, i), ...all.slice(i + 2)].join('\n')],
]));

describe('every small edit of a note with more than one blank line in a row', () => {
  for (const [name, source] of Object.entries(NOTES)) {
    it(`in the raw view: ${name}`, () => {
      let shown = '';
      typedInRaw(source, (s) => { shown = s; return s; });
      const edits = editsOf(shown);
      const wrong = edits.flatMap(([what, text]) => { const { typed, saved } = typedInRaw(source, () => text); return words(saved) === words(typed) ? [] : [`${what}: ${JSON.stringify(saved)}`]; });
      expect(wrong, `${wrong.length} of ${edits.length} saved other words than were typed`).toEqual([]);
      for (const [what, text] of edits) expect(typedInRaw(source, () => text).saved, what).toBe(text);
    });

    it(`in the copy of a page that crashed: ${name}`, () => {
      const untouched = untouchedMarkdown(open(source), source)!;
      const edits = editsOf(untouched);
      const wrong = edits.flatMap(([what, text]) => { const back = afterCrash(source, untouched, text); return words(back) === words(text) ? [] : [`${what}: ${JSON.stringify(back)}`]; });
      expect(wrong, `${wrong.length} of ${edits.length} came back with other words than were typed`).toEqual([]);
    });
  }
});

describe('an edit of thousands of lines between two saves', () => {
  const part = (i: number) => `Text ${i} has a word here,\nwrapped by hand.\n\n\n* star ${i}\n\n<!-- kept ${i} -->\n\n|a|b|\n|---|---|\n|${i}|\\~ x|\n`;
  const parts = (n: number) => Array.from({ length: n }, (_, i) => part(i)).join('\n\n');
  const ways = [
    ['in the rendered view', (ed: Editor, source: string) => markdownKeepingSource(ed, source)],
    ['in the copy of a page that crashed', (ed: Editor, source: string) => afterCrash(source, untouchedMarkdown(ed, source)!, quickMarkdown(ed))],
  ] as const;
  for (const [where, saveOf] of ways) {
    it(`${where}: a word replaced in every paragraph changes the paragraphs, and not a byte of what is between them`, () => {
      const source = parts(1_100);
      const ed = open(source);
      const at: number[] = [];
      ed.state.doc.descendants((node, pos) => { const i = node.isText ? node.text!.indexOf('a word here') : -1; if (i >= 0) at.push(pos + i + 2); });
      expect(at).toHaveLength(1_100);
      const tr = ed.state.tr;
      for (const pos of at.reverse()) tr.insertText('phrase', pos, pos + 'word'.length);
      ed.view.dispatch(tr);
      const saved = saveOf(ed, source);
      const between = (s: string) => s.split(/^Text \d+ [^]*?by hand\.$/m);
      expect(between(saved)).toEqual(between(source));
      expect(words(saved)).toBe(words(source.replaceAll('a word', 'a phrase')));
    });

    it(`${where}: a long text put in the middle leaves every line above and below it as it is`, () => {
      const [above, below] = [parts(20), `Below it.\n\n${parts(20)}`];
      const source = `${above}\n\n\n${below}`;
      const ed = open(source);
      let pos = 0;
      ed.state.doc.descendants((node, p) => { if (node.isTextblock && node.textContent === 'Below it.') pos = p; });
      const line = ed.schema.nodes.paragraph;
      ed.view.dispatch(ed.state.tr.insert(pos, Array.from({ length: 1_500 }, (_, i) => line.create(null, ed.schema.text(i % 2 ? 'the same line' : `new line ${i}`)))));
      const saved = saveOf(ed, source);
      expect(saved.slice(0, above.length)).toBe(above);
      expect(saved.slice(-below.length)).toBe(below);
      expect(saved.match(/^the same line$/gm)).toHaveLength(750);
    });
  }
});

/** One block of a note, in one of the spellings people and tools write. `w` gives a word no other place has. */
const BLOCKS: Record<string, (r: Random, w: () => string) => string> = {
  paragraph: (_r, w) => `${w()} ${w()} ${w()}.`,
  wrapped: (_r, w) => `${w()} ${w()} is\nwrapped ${w()} by\nhand ${w()}.`,
  'two spaces at a line end': (_r, w) => `${w()} ends here  \nand ${w()} goes on.`,
  marks: (_r, w) => `A * and a # in ${w()}, __${w()}__ and _${w()}_, a_b_c ~ ${w()}.`,
  heading: (r, w) => `${r.pick(['#', '##', '###'])} ${w()} ${w()}`,
  'underlined heading': (r, w) => `${w()} ${w()}\n${r.pick(['===', '---'])}`,
  list: (r, w) => { const m = r.pick(['-', '*', '+']); return `${m} ${w()} ${w()}\n${m} ${w()}\n${r.pick(['  ', '    '])}${m} ${w()}\n${m} ${w()}`; },
  numbers: (r, w) => { const m = r.pick(['.', ')']); return `1${m} ${w()}\n2${m} ${w()} ${w()}\n3${m} ${w()}`; },
  boxes: (r, w) => { const m = r.pick(['-', '*']); return `${m} [ ] ${w()}\n${m} [x] ${w()}\n${m} [ ] ${w()}`; },
  table: (r, w) => `| ${w()} |${w()}|\n${r.pick(['|---|---|', '| :-- | --: |', '|:-:|----|'])}\n|${w()} | ${w()} |\n| ${w()}|*${w()}* |`,
  code: (r, w) => `${r.pick(['```', '```ts', '~~~'])}`.replace(/^(.*)$/, (m) => `${m}\nconst ${w()} = 1\n\n\n  return  ${w()} // * #\n${m.slice(0, 3)}`),
  quote: (_r, w) => `> ${w()} ${w()}\n> ${w()}`,
  rule: (r) => r.pick(['---', '***', '___']),
  html: (_r, w) => `Some <span>${w()}</span> and <b>${w()}</b> here.`,
  comment: (_r, w) => `<!-- ${w()} for later -->`,
  'long comment': (_r, w) => `<!--\n${w()}\n\n${w()}\n-->`,
  links: (_r, w) => `See [${w()}](https://example.com/a_b) and https://example.com/${w()} and [[${w()}]].`,
};

/** `front`: the note's frontmatter, which no editor sees; `source`: all below it. */
interface Note { front: string; source: string; blocks: Array<{ kind: string; from: number; to: number; text: string }>; eol: string }
function noteOf(r: Random): Note {
  let n = 0;
  const w = () => `w${++n}${r.pick(['ab', 'cd', 'ef'])}`;
  const kinds = Object.keys(BLOCKS);
  const eol = r.upTo(6) === 0 ? '\r\n' : '\n';
  const blocks: Note['blocks'] = [];
  const front = r.pick(['', '---\nid: n1\ntags: [a,  b]\n---\n', '---\ntitle: "A: b"\n\n# a remark\n---\n']).replaceAll('\n', eol);
  let source = front && r.pick(['', eol]);
  for (let i = 0, count = 3 + r.upTo(7); i < count; i++) {
    const kind = r.pick(kinds);
    const text = BLOCKS[kind](r, w).replaceAll('\n', eol);
    if (i) source += eol.repeat(2 + r.pick([0, 0, 0, 1, 1, 2, 3]));
    blocks.push({ kind, from: source.length, to: source.length + text.length, text });
    source += text;
  }
  source += eol.repeat(r.pick([0, 1, 1, 1, 2]));
  return { front, source, blocks, eol };
}
/** The file a save of `body` writes, taken apart and put together as every editor of a note does. */
function fileOf({ front, source }: Note, save: (body: string) => string): string {
  if (!front) return save(source);
  const { frontmatter, body } = splitFrontmatter(front + source);
  expect(body, 'the editor gets all below the frontmatter').toBe(source);
  return joinFrontmatter(frontmatter, save(body));
}
/** A word of `noteOf`. */
const WORD = /w\d+(?:ab|cd|ef)/;
const showing = (o: object) => JSON.stringify(o, null, 1);
const SEEDS = Number(process.env.KEEP_SOURCE_SEEDS ?? 600);
const FROM = Number(process.env.KEEP_SOURCE_FROM ?? 1);
const LIMIT_MS = 30_000 + SEEDS * 20; // for more seeds than the usual

describe('any edit of any note', () => {
  it('in the raw view: what is saved is the text typed, byte for byte', async () => {
    for (let seed = FROM; seed < FROM + SEEDS / 3; seed++) {
      if (seed % 20 === 0) await breathe();
      const r = random(seed);
      const note = noteOf(r);
      const { front, source, eol } = note;
      let typed = '';
      const saved = fileOf(note, (body) => typedInRaw(body, (shown) => {
        const lines = shown.split('\n');
        for (let k = 1 + r.upTo(3); k > 0; k--) {
          const at = r.upTo(lines.length);
          r.pick([
            () => lines.splice(at, 1),
            () => lines.splice(at, 0, r.pick(['', 'NEW', '* NEW', '- [ ] ', '# NEW'])),
            () => { lines[at] = `${lines[at]} NEW `; },
            () => { const [l] = lines.splice(at, 1); lines.splice(r.upTo(lines.length + 1), 0, l ?? ''); },
          ])();
        }
        return typed = lines.join('\n');
      }).saved);
      expect(saved, `seed ${seed}: ${showing({ front, source })}`).toBe(front + typed.replaceAll('\n', eol));
    }
  }, LIMIT_MS);

  for (const [where, saveOf] of [
    ['in the rendered view', (ed: Editor, source: string) => markdownKeepingSource(ed, source)],
    ['in the copy of a page that crashed', (ed: Editor, source: string) => afterCrash(source, untouchedMarkdown(ed, source)!, quickMarkdown(ed))],
  ] as const) {
    it(`${where}: what is saved is the document, and every other line has its bytes`, async () => {
      for (let seed = FROM; seed < FROM + SEEDS; seed++) {
        if (seed % 20 === 0) await breathe();
        const r = random(seed);
        const note = noteOf(r);
        const { front, source, blocks } = note;
        if (where === 'in the rendered view' && note.eol === '\r\n') continue;
        const ed = open(source);
        // Somewhere in the text of the note: one text block, and the source block and line it is from.
        const blockOf = (word: string) => blocks.findIndex((b) => b.text.match(new RegExp(WORD, 'g'))?.includes(word));
        const spots: Array<{ pos: number; node: Doc; block: number; word: string }> = [];
        ed.state.doc.descendants((node, pos) => {
          const word = node.isTextblock ? WORD.exec(node.textContent)?.[0] : undefined;
          if (word) spots.push({ pos, node, word, block: blockOf(word) });
        });
        if (!spots.length) continue;
        // A list and a checklist with one mark and nothing but blank lines between are one list to the parser. The
        // editor then draws an empty box more, or lets go of the blank lines in it: its document is not the note.
        const [kinds, marks] = [blocks.map((b) => b.kind), blocks.map((b) => b.text[0])];
        if (kinds.some((k, i) => marks[i] === marks[i + 1] && [k, kinds[i + 1]].sort().join() === 'boxes,list')) continue;
        const { pos, node, block, word } = r.pick(spots);
        const how = r.pick(['typed in', 'typed at its end', 'some letters taken out', 'a paragraph below its block', 'its block taken out', 'a line of its own below']);
        const top = ed.state.doc.resolve(pos + 1);
        const tr = ed.state.tr;
        const [over, under] = [-1, 1].map((d) => ed.state.doc.maybeChild(top.index(0) + d)?.type.name);
        const meet = how === 'its block taken out' && over !== undefined && over === under && over.endsWith('List');
        const p = () => ed.schema.nodes.paragraph.create(null, ed.schema.text('NEW words'));
        if (how === 'typed in') tr.insertText('NEW', pos + 1 + r.upTo(node.content.size));
        else if (how === 'typed at its end') tr.insertText(' NEW', pos + 1 + node.content.size);
        else if (how === 'some letters taken out') { const at = 1 + r.upTo(node.content.size - 1); tr.delete(pos + 1 + at, pos + 1 + Math.min(node.content.size, at + 1 + r.upTo(4))); } // never all: an empty line in a list has no spelling that loads as one
        else if (how === 'a paragraph below its block') tr.insert(top.after(1), p());
        else if (how === 'its block taken out') tr.delete(top.before(1), top.after(1));
        else if (/^(list|task)Item$/.test(top.node(-1)?.type.name ?? '')) tr.insert(top.after(-1), top.node(-1).type.create(null, p()));
        else if (node.type.name === 'paragraph' && top.depth === 1) tr.split(pos + 1 + node.content.size).insertText('NEW words', pos + 3 + node.content.size);
        else continue;
        ed.view.dispatch(tr);
        const file = fileOf(note, (body) => saveOf(ed, body));
        expect(file.slice(0, front.length), `seed ${seed}: the frontmatter`).toBe(front);
        const saved = file.slice(front.length);
        const now = quickMarkdown(ed);
        const about = `seed ${seed}, ${how} at ${word} (${blocks[block].kind}): ${showing({ source, was: untouchedMarkdown(ed, source), now, saved })}`;
        // Numbers aside: the editor counts them.
        const said = (s: string) => words(s.replace(/^[\s>]*\d+[.)] /gm, '').replace(/<\/?b>/g, () => '**').replace(/<\/?span>/g, ''));
        expect(said(saved), about).toBe(said(now));
        // Two lists of one kind that meet once what stood between them is gone need another mark to stay two, so
        // here the bytes of the lower one may go.
        if (meet) continue;
        const loaded = serializeUntouched(ed, saved);
        const spaced = (s: string) => s.replace(/ +$/gm, '').replace(/(\S) {2,}/g, '$1 ').replace(/^ (?=\S)/gm, ''); // what loading does to spaces
        if (spaced(loaded) !== spaced(now)) expect(loaded, about).toBe(serializeUntouched(ed, now));
        // A comment is not on screen: one beside the edit may end up on either side of it, but it is there.
        const isComment = (i: number) => blocks[i]?.kind.includes('comment');
        // Two lists of one kind right below each other are one to the editor, and to a hand that takes it out.
        const all = how.includes('block') || how === 'a line of its own below' ? top.node(1).textContent.match(new RegExp(WORD, 'g'))!.map(blockOf) : [block];
        let up = Math.min(...all) - 1, down = Math.max(...all) + 1;
        // Not so for a save: the merge by lines can lose one right beside the lines it takes as the editor spells them.
        const comments: string[] = [];
        while (isComment(up)) comments.push(blocks[up--].text);
        while (isComment(down)) comments.push(blocks[down++].text);
        if (where !== 'in the rendered view') for (const c of comments) expect(saved, `a comment beside the edit, ${about}`).toContain(c);
        const before = up >= 0 ? source.slice(0, blocks[up].to) : '';
        const after = down < blocks.length ? source.slice(blocks[down].from) : '';
        expect(saved.slice(0, before.length), `above the edit, ${about}`).toBe(before);
        expect(after && saved.slice(-after.length), `below the edit, ${about}`).toBe(after);
        // In a list or a table every line is one of its own. The merge by lines, where the editor spells two lines anew, takes both with an edit of one.
        if (where !== 'in the rendered view' && ['list', 'numbers', 'boxes', 'table'].includes(blocks[block].kind) && !how.includes('block')) {
          const linesOf = (s: string) => s.split(/\r?\n/).map((l) => (how === 'a line of its own below' ? l.replace(/^\d+/, '') : l)); // the numbers below a new line go on from it
          for (const line of linesOf(blocks[block].text)) if (!line.includes(word)) expect(linesOf(saved), `a line beside the edit, ${about}`).toContain(line);
        }
      }
    }, LIMIT_MS);
  }
});

describe('any edit of a note with lines a comparison by words does not see', () => {
  const spaced = (s: string) => s.replace(/[ \t]+$/gm, '').replace(/(\S)[ \t]{2,}/g, '$1 ').replace(/^ (?=\S)/gm, '');
  for (const [where, saveOf, showsTheSame] of [
    // One list may be two in the file, and an item of it in either: the save's own word is that they show the same.
    ['in the rendered view', (ed: Editor, source: string) => markdownKeepingSource(ed, source), (ed: Editor, saved: string) => shownDifference(loadDocument(ed, saved), ed.state.doc) === null],
    ['in the copy of a page that crashed', (ed: Editor, source: string) => afterCrash(source, untouchedMarkdown(ed, source)!, quickMarkdown(ed)), () => false],
  ] as const) it(`${where}: what is saved is the document, line by line, and seldom the editor's spelling of it all`, async () => {
    let all = 0, whole = 0;
    for (let seed = FROM; seed < FROM + SEEDS / 2; seed++) {
      if (seed % 20 === 0) await breathe();
      const r = random(seed), source = oddNoteOf(r), ed = open(source);
      if (isMixedList(untouchedMarkdown(ed, source)!)) continue;
      const how = edit(ed, r);
      if (!how.length) continue;
      const now = quickMarkdown(ed), saved = saveOf(ed, source), about = `seed ${seed}, ${how.join(', ')}: ${JSON.stringify({ source, now, saved }, null, 1)}`;
      const [loaded, plain] = [serializeUntouched(ed, saved), serializeUntouched(ed, now)];
      if (isMixedList(plain)) continue; // made so by the edit
      // Some documents have no spelling that loads as them (letters of a code block drawn up into a heading): then line by line.
      const lines = (s: string) => spaced(s.replace(/\u200b/g, '')).replace(/\s*\n\s*/g, '\n');
      if (spaced(loaded) !== spaced(now) && loaded !== plain && !showsTheSame(ed, saved)) expect(plain === now ? loaded : lines(loaded), about).toBe(plain === now ? now : lines(now));
      all++;
      if (saved === now && now.trim() !== source.trim()) whole++;
    }
    expect(whole, `of ${all}`).toBeLessThan(all / 8);
  }, LIMIT_MS);
});

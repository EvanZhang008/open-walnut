/**
 * A save reads and writes a note piece by piece and takes the pieces it knows as they were
 * (web/src/components/notes/note-pieces.ts). Held here: the result is the one of reading or writing the
 * whole at once, for every way of writing Markdown. How much a save works: save-work.test.ts.
 */
import './dom-setup';
import { afterEach, describe, expect, it } from 'vitest';
import { createDocument, Editor } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';
import { buildNotesExtensions } from './editor-harness';
import { layOut, makeNote, rng } from './keep-source-notes';
import { EmptyAwareTaskItem } from '@/components/notes/extensions/empty-task-item';
import { ListAutoJoin } from '@/components/notes/extensions/list-auto-join';
import { normalizeForEditor } from '@/components/notes/notes-content-preprocess';
import { markdownKeepingSource } from '@/components/notes/editor-keep-source';
import { piecesOf } from '@/components/notes/note-pieces';

const editors: Editor[] = [];
function open(content = ''): Editor {
  const extensions = [...buildNotesExtensions().map((e) => (e.name === 'taskItem' ? EmptyAwareTaskItem.configure({ nested: true }) : e)), ListAutoJoin];
  const ed: Editor = new Editor({ element: null as never, extensions, content } as never);
  editors.push(ed);
  return ed;
}
// A long run of sums would keep the worker from answering its runner.
afterEach(async () => {
  for (const ed of editors.splice(0)) ed.destroy();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setTimeout(r, 0));
});

interface MdToken { type: string; tag: string; content: string; map: [number, number] | null; level: number; attrs: unknown; children: MdToken[] | null }
const facts = (tokens: unknown): unknown => (tokens as MdToken[] | null)?.map((t) => [t.type, t.tag, t.content, t.map, t.level, t.attrs, facts(t.children)]);

/** The whole's tokens as they are once their HTML was made, which fills in a picture's words. */
function rendered(ed: Editor, text: string): unknown {
  const md = ed.storage.markdown.parser.md as unknown as { parse(text: string, env: object): unknown; options: object; renderer: { render(tokens: unknown, options: object, env: object): string } };
  const tokens = md.parse(text, {});
  md.renderer.render(tokens, md.options, {});
  return tokens;
}

/** `text` read and written by pieces and as a whole. */
function sameAsWhole(ed: Editor, text: string, name: string): void {
  const { parser, serializer } = ed.storage.markdown;
  const whole: Doc = createDocument(parser.parse(text), ed.schema, ed.options.parseOptions);
  const pieces = piecesOf(ed), doc = pieces.doc(text);
  expect(doc.toJSON(), `the document of ${name}\n${text}`).toEqual(whole.toJSON());
  expect(facts(pieces.tokens(text)), `the blocks and lines of ${name}\n${text}`).toEqual(facts(rendered(ed, text)));
  const spelled = serializer.serialize(whole);
  expect(pieces.spell(doc), `the spelling of ${name}\n${text}`).toBe(spelled);
  expect(pieces.spell(whole), `the spelling of ${name}, no block known\n${text}`).toBe(spelled);
}

/** Paragraphs enough that pieces start among them. */
const words = (from: number, count = 24): string => Array.from({ length: count }, (_, i) => `Word ${from + i} and __more__.`).join('\n\n');

describe('a note read and written by pieces is the note read and written at once', () => {
  for (let part = 0; part < 4; part++) it(`any note, part ${part + 1} of 4`, () => {
    const ed = open();
    for (let i = 0; i < 60; i++) {
      const seed = part * 1_000 + i, r = rng(seed);
      const text = Array.from({ length: 1 + (i % 5) }, (_, k) => layOut({ ...makeNote(rng(seed * 10 + k)), eol: i % 3 ? '\n' : '\r\n', front: '' }).body).join(i % 3 ? '\n\n' : '\r\n\r\n');
      sameAsWhole(ed, normalizeForEditor(text), `seed ${seed}`);
      // The same note with a line gone or come: the other pieces are known by now.
      const lines = text.split('\n'), at = Math.floor(r() * lines.length);
      lines.splice(at, Math.floor(r() * 3), ...(r() < 0.5 ? [] : ['Typed w1', '']));
      sameAsWhole(ed, normalizeForEditor(lines.join('\n')), `seed ${seed}, edited`);
    }
  });

  const OPEN: Array<[string, string, string]> = [
    ['a fence that never ends', '```js\ncode', ''],
    ['a fence that ends far below', '````\ncode\n```', '````'],
    ['a fence in a list item, never ended', '- item\n  ```\n  code', ''],
    ['a comment over blank lines', '<!-- a\n\ncomment', 'to here -->'],
    ['a second comment on the line, never ended', '<!-- one --> <!-- two', ''],
    ['a tag around the blocks below', '<div align="center">', '</div>'],
    ['a tag that is never closed', '<div>', ''],
    ['a bold tag left open in a paragraph', 'Some <b>bold and on', 'and </b> off'],
    ['a details block', '<details>\n<summary>More</summary>', '</details>'],
    ['a table in HTML left open', '<table>\n<tr>\n<td>cell', ''],
    ['an end tag with no start', '</details>', '</div>'],
    ['a script left open', '<script>\nlet a = 1;', '</script>'],
    ['a picture on its own and one in a paragraph', 'Word <img src="a.png" width="20"> word', '<img src="b.png">'],
    ['a list with loose items', '- a\n\n- b\n\n  below b', '1. one\n\n2. two'],
    ['lists of three kinds in a row', '* star\n- [ ] box\n- dash\n1. one', '1) one'],
    ['a quote and a callout', '> quote\nlazy', '> [!note]- Title\n> body'],
    ['an empty checkbox and an empty item', '- [ ]', '-'],
    ['a mark at the start of a block', '** bold**', '**bold **'],
    ['a line end in a block', 'one  \ntwo\\\nthree', '# \n\n#tag'],
    ['a rule and a heading underlined', '***', 'Title\n==='],
    ['code by its indent', '    code\n\n    more', '\tcode'],
  ];
  for (const [name, above, below] of OPEN) it(name, () => {
    const ed = open();
    for (const eol of ['\n', '\r\n']) for (const text of [`${words(1)}\n\n${above}\n\n${words(30)}\n\n${below}\n\n${words(60)}\n`, `${above}\n\n${words(30)}\n\n${below}`, `${words(1)}\n\n${below}\n\n${above}`]) {
      sameAsWhole(ed, normalizeForEditor(text.replace(/\n/g, eol)), `${name}${eol === '\n' ? '' : ', CRLF'}`);
    }
  });

  it('what only typing leaves in a document: spaces at the ends of a mark, empty paragraphs, a line end last', () => {
    const ed = open(), { serializer } = ed.storage.markdown, n = ed.schema.nodes, bold = [ed.schema.marks.bold!.create()];
    const p = (...inside: Doc[]): Doc => n.paragraph!.create(null, inside), text = (t: string, marks = [] as typeof bold): Doc => ed.schema.text(t, marks);
    const list = (...items: Doc[]): Doc => n.bulletList!.create(null, items.map((i) => n.listItem!.create(null, i)));
    const kinds = [(): Doc => p(text(' bold ', bold)), (): Doc => p(text('a'), text(' b', bold)), (): Doc => p(), (): Doc => p(text('a'), n.hardBreak!.create()), (): Doc => p(text(' ')),
      (): Doc => list(p(text('x')), p()), (): Doc => list(p(text(' y ', bold))), (): Doc => n.orderedList!.create(null, n.listItem!.create(null, p(text('z')))), (): Doc => n.horizontalRule!.create(), (): Doc => n.blockquote!.create(null, p()),
      (): Doc => n.codeBlock!.create(null, text('code\n')), (): Doc => n.codeBlock!.create(), (): Doc => n.heading!.create({ level: 2 })];
    for (let seed = 1; seed <= 1_500; seed++) {
      const r = rng(seed), doc = n.doc!.create(null, Array.from({ length: 1 + Math.floor(r() * 6) }, () => kinds[Math.floor(r() * kinds.length)]!()));
      for (const again of [false, true]) expect(piecesOf(ed).spell(doc), `seed ${seed}${again ? ', written before' : ''}: ${doc.toString()}`).toBe(serializer.serialize(doc));
      const other = n.doc!.create(null, [...doc.content.content.slice(1), kinds[0]!()]);
      expect(piecesOf(ed).spell(other), `seed ${seed}, its blocks in another place: ${other.toString()}`).toBe(serializer.serialize(other));
    }
  });

  // Nothing else holds this: where a save merges by lines, both sides it compares are written by pieces.
  for (let part = 0; part < 4; part++) it(`marked texts that touch each other, part ${part + 1} of 4`, () => {
    const ed = open(), { serializer } = ed.storage.markdown, n = ed.schema.nodes, m = ed.schema.marks;
    const TEXTS = ['(see)', 'i', 'b.', '“x”', 'c ', ' b', '你好。', ' ', 'word', '*', '_a', '!', '[y]', 'two words', '.', '7)'];
    const MARKS = [m.bold!.create(), m.italic!.create(), m.strike!.create(), m.code!.create(), m.link!.create({ href: 'https://e.x' })];
    for (let seed = part * 5_000; seed < (part + 1) * 5_000; seed++) {
      const r = rng(seed), some = <T,>(from: readonly T[]): T => from[Math.floor(r() * from.length)]!;
      const inside = (): Doc[] => Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => (i && r() < 0.05 ? n.hardBreak!.create() : ed.schema.text(some(TEXTS), MARKS.slice(0, 3).concat(r() < 0.2 ? MARKS.slice(3) : []).filter(() => r() < 0.4).reduce((set, mark) => mark.addToSet(set), [] as readonly (typeof MARKS)[number][]))));
      const p = (): Doc => n.paragraph!.create(null, inside());
      const cells = (type: string): Doc => n.tableRow!.create(null, [n[type]!.create(null, inside()), n[type]!.create(null, inside())]);
      const block = (): Doc => {
        const kind = r();
        if (kind < 0.35) return p();
        if (kind < 0.7) return n.paragraph!.create(null, ed.schema.text(`Plain ${Math.floor(r() * 400)}`));
        if (kind < 0.76) return n.heading!.create({ level: 2 }, inside());
        if (kind < 0.84) return n.bulletList!.create(null, [n.listItem!.create(null, p()), n.listItem!.create(null, [p(), p()])]);
        if (kind < 0.9) return n.blockquote!.create(null, [p(), p()]);
        if (kind < 0.95) return n.table!.create(null, [cells('tableHeader'), cells('tableCell')]);
        return n.paragraph!.create();
      };
      const blocks = Array.from({ length: 2 + Math.floor(r() * 7) }, block), at = Math.floor(r() * blocks.length);
      const other = [...blocks.slice(0, at), ...(r() < 0.5 ? [block()] : []), ...blocks.slice(at + 1)];
      // The second note has the first one's blocks in it, written already, with another one or none at one place.
      for (const [name, made] of [['first', blocks], ['written before', blocks], ['one block changed', other], ['and back', blocks]] as const) {
        if (!made.length) continue;
        const doc = n.doc!.create(null, made);
        expect(piecesOf(ed).spell(doc), `seed ${seed}, ${name}: ${doc.toString()}`).toBe(serializer.serialize(doc));
      }
    }
  });

  it.each([['**(see)**_i_'], ['__b.__*it*'], ['**“x”**_i_'], ['_i___b.__*“x”*__b.__']])('typing below `%s` leaves that line as it is', (line) => {
    const note = (typed: string): string => `Top line.\n\n${line}\n\nPear 74${typed}\n\nLast line.\n`, ed = open(note(''));
    let seed = note('');
    for (const typed of [...'abcdefghijklmnopqrstuvwxyz'].map((_, i, all) => all.slice(0, i + 1).join(''))) {
      let at = 0;
      ed.state.doc.descendants((node, pos) => { if (node.isTextblock && node.textContent.startsWith('Pear')) at = pos + node.nodeSize - 1; });
      ed.view.dispatch(ed.state.tr.insertText(typed.at(-1)!, at));
      seed = markdownKeepingSource(ed, seed);
      expect(seed, `after ${typed}`).toBe(note(typed));
    }
  });

  it('link definitions count for every piece, above and below them, the first of a name only', () => {
    const ed = open();
    const uses = (from: number): string => Array.from({ length: 24 }, (_, i) => `Word ${from + i} has [a link][here] and [there], [ ] and [nothing].`).join('\n\n');
    const text = `${uses(1)}\n\n[here]: https://e.x/1 "one"\n\n${uses(30)}\n\n> [there]: https://e.x/2\n\n${uses(60)}\n\n[here]: https://e.x/3\n`;
    sameAsWhole(ed, text, 'with definitions');
    sameAsWhole(ed, text.replace('e.x/1', 'e.x/4'), 'with another address');
    sameAsWhole(ed, text.replace('[here]: https://e.x/1 "one"', 'No definition'), 'with the first gone');
    sameAsWhole(ed, words(1), 'without any');
  });
});

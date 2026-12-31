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

/** `text` read and written by pieces and as a whole. */
function sameAsWhole(ed: Editor, text: string, name: string): void {
  const { parser, serializer } = ed.storage.markdown;
  const whole: Doc = createDocument(parser.parse(text), ed.schema, ed.options.parseOptions);
  const pieces = piecesOf(ed), doc = pieces.doc(text);
  expect(doc.toJSON(), `the document of ${name}\n${text}`).toEqual(whole.toJSON());
  expect(facts(pieces.tokens(text)), `the blocks and lines of ${name}\n${text}`).toEqual(facts(parser.md.parse(text, {})));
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

/**
 * A note read piece by piece (web/src/components/notes/note-pieces.ts) is the document and the tokens the editor's own
 * read of the whole gives, for made-up notes and for texts they are changed into line by line: a fence or a tag that
 * is opened or closed, a definition, a comment, a line that makes a heading of the one above.
 */
import './dom-setup';
import { afterEach, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { breathe, noteOf, random, type Random } from './random-notes';
import { loadDocument, markdownKeepingSource, readable } from '@/components/notes/editor-keep-source';
import { piecesOf } from '@/components/notes/note-pieces';

afterEach(breathe);

const open = (md: string) => new Editor({ element: null as never, extensions: buildNotesExtensions(), content: readable(md) } as never);
/** Lines that change what those around them are. */
const LINES = ['', '', 'NEW', '- NEW', '  - in', '1. one', '```', '~~~', '> q', '---', '===', '|a|b|', '|---|---|', '|1|2|', '    four spaces', '# h', '<!-- c -->', '<!--', '-->', '<div>', '</div>', '<b>open', 'shut</b>', '[a]: https://example.com', 'see [a] and [b][a]', '`<b>`', '<details><summary>s</summary>', '</details>', '<span>s</span>', 'a <i>b</i> c', '- [ ]', '- [x] box', '![[a.png]] and more', '<br>', '<http://example.com>', 'a \\', '&nbsp;', '> [!note] t', '1)', '*', 'x <!-- c --> y', '<!-- c --> y'];
function changed(text: string, r: Random): string {
  const lines = text.split('\n');
  for (let k = 1 + r.upTo(3); k > 0; k--) {
    const at = r.upTo(lines.length + 1);
    const what = r.upTo(5);
    if (what === 0) lines.splice(at, 1 + r.upTo(3));
    else if (what === 1) lines[Math.min(at, lines.length - 1)] += ' NEW';
    else if (what === 2) lines.splice(at, 0, ...lines.slice(at, at + 3));
    else lines.splice(at, 0, r.pick(LINES));
  }
  return lines.join(r.upTo(20) === 0 ? '\r\n' : '\n');
}
/** What a token says, but for a picture's words, which making its HTML fills in. */
const said = (tokens: unknown): unknown => (tokens as Array<Record<string, unknown>> | null)?.map((t) => [t.type, t.tag, t.content, t.map, t.level, said(t.type === 'image' ? null : t.children)]);
const SEEDS = Number(process.env.KEEP_SOURCE_SEEDS ?? 200), FROM = Number(process.env.KEEP_SOURCE_FROM ?? 1);

it('any note, and any text it is changed into line by line, loads as the same document', async () => {
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    if (seed % 20 === 0) await breathe();
    const r = random(seed);
    let text = Array.from({ length: 1 + r.upTo(4) }, () => noteOf(r)).join('\n\n');
    const ed = open(text), read = piecesOf(ed), some = r.upTo(3);
    const work = read.ahead(readable(text), ed.state.doc);
    for (let k = 0; k < some * 5 && !work.next().done; k++); // read ahead of it in part
    for (let k = 0; k < 6; k++) {
      const quick = read.doc(readable(text)), own = loadDocument(ed, text);
      expect(quick.eq(own), `seed ${seed}, text ${k}: ${JSON.stringify(text)}\n${quick}\n${own}`).toBe(true);
      expect(said(read.tokens(readable(text))), `the tokens, seed ${seed}, text ${k}: ${JSON.stringify(text)}`).toEqual(said(ed.storage.markdown.parser.md.parse(readable(text), {})));
      text = changed(text, r);
    }
  }
}, 30_000 + SEEDS * 100);

it('a long note that was read ahead is read and written again in one block only', () => {
  const text = Array.from({ length: 600 }, (_, i) => `## Part ${i}\n\nWords of ${i} <b>here</b>.\n\n- [ ] box ${i}\n\n<!-- c -->`).join('\n\n');
  const ed = open(text), { md } = ed.storage.markdown.parser as unknown as { md: { parse: (s: string, env: object) => unknown } };
  for (const _ of piecesOf(ed).ahead(readable(text), ed.state.doc));
  let read = 0;
  const { parse } = md;
  md.parse = function (s, env) { read += s.length; return parse.call(this, s, env); };
  let at = 0;
  ed.state.doc.descendants((n, pos) => { if (n.isText && n.text!.startsWith('Words of 300 ')) at = pos; });
  ed.view.dispatch(ed.state.tr.insertText('More ', at));
  expect(markdownKeepingSource(ed, text)).toBe(text.replace('Words of 300 ', 'More Words of 300 '));
  expect(read, 'letters read by the first save').toBeLessThan(text.length / 5);
});

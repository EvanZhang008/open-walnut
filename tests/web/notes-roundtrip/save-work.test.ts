/**
 * How much of a long note one save reads and writes, counted in letters and never in time. A note that
 * fails the check of the merge by lines is built block by block and checked at every save: that work has
 * to follow the edited part, not the whole note, and no save may leave the parser slower than it was.
 */
import './dom-setup';
import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { EmptyAwareTaskItem } from '@/components/notes/extensions/empty-task-item';
import { ListAutoJoin } from '@/components/notes/extensions/list-auto-join';
import { markdownKeepingSource, saves } from '@/components/notes/editor-keep-source';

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

/** A note of `size` letters that fails the check of the merge by lines, as two spaces are typed in it. */
function longNote(size: number): string {
  let text = '# Long\n\nType in here.\n\n';
  for (let i = 0; text.length < size; i++) text += i % 9 === 4 ? `* star ${i}\n* star again ${i}\n- [ ] box ${i}\n\n` : i % 9 === 7 ? `| a ${i} | b |\n|:--|--:|\n| 1   |  2 |\n\n` : i % 9 === 8 ? `<!-- comment ${i} -->\n\n` : `Paragraph ${i} of a long note about gardens, sheds and rivers, and __bold__ here.\n\n`;
  return `${text}The end.\n`;
}

/** Runs `run` and counts what the editor read and wrote meanwhile. */
function work(ed: Editor, run: () => void): { read: number; written: number } {
  const { parser, serializer } = ed.storage.markdown, done = { read: 0, written: 0 };
  const [parse, serialize] = [parser.md.parse, serializer.serialize];
  parser.md.parse = function (this: unknown, text: string, env: object) { done.read += text.length; return parse.call(this, text, env); };
  serializer.serialize = function (this: unknown, content: Parameters<typeof serialize>[0]) { const out = serialize.call(this, content); done.written += out.length; return out; };
  try { run(); } finally { parser.md.parse = parse; serializer.serialize = serialize; }
  return done;
}

describe('a save of a long note', () => {
  const type = (ed: Editor, words: string): void => { ed.view.dispatch(ed.state.tr.insertText(words, ed.state.doc.child(0).nodeSize + 'Type in here.'.length + 1)); };

  it('reads and writes the edited part of a note that is built block by block, not the whole four times', () => {
    const body = longNote(50_000), ed = open(body), before = saves.byBlocks;
    type(ed, '  ');
    let seed = markdownKeepingSource(ed, body);
    for (const words of ['x', 'y', '  z']) {
      type(ed, words);
      const done = work(ed, () => { seed = markdownKeepingSource(ed, seed); });
      expect(done.read, 'letters read in one save').toBeLessThan(body.length / 2);
      expect(done.written, 'letters written in one save').toBeLessThan(body.length / 2);
    }
    expect(saves.byBlocks - before, 'each save was built block by block').toBe(4);
    expect(seed).toBe(body.replace('Type in here.', 'Type in here.  zyx  '));
  });

  // No piece can end in these. Read as a whole, the note is read for its seed, for the merge, for the editor's
  // spelling and for what is written: once each, where a save before there were pieces read it eight times at
  // first and seven times after. Trying parts of it first is paid once.
  const text = (size: number, line = (i: number): string => `Paragraph ${i} about gardens, sheds and __rivers__.\n\n`): string => { let all = ''; for (let i = 0; all.length < size; i++) all += line(i); return all; };
  const WHOLE: Array<[string, string]> = [
    ['in a details block', `<details>\n<summary>More</summary>\n\nType in here.\n\n${text(50_000)}</details>\n\n* star\n- [ ] box\n`],
    ['below a tag that is never closed', `<div>\n\nType in here.\n\n${text(50_000)}* star\n- [ ] box\n`],
    ['that is one long list', `Type in here.\n\n${text(50_000, (i) => `* item ${i} with __words__\n`)}- [ ] box\n`],
  ];
  for (const [name, body] of WHOLE) it(`reads and writes a note ${name} no more often than the checks need it`, () => {
    const ed = open(body), DOM = window.DOMParser.prototype, { parseFromString } = DOM;
    const rest = (words: string): void => { let at = 0; ed.state.doc.descendants((n, pos) => { if (n.isTextblock && n.textContent.startsWith('Type in here.')) at = pos + 1 + 'Type in here.'.length; }); ed.view.dispatch(ed.state.tr.insertText(words, at)); };
    let seed = body, html = 0;
    DOM.parseFromString = function (this: DOMParser, source: string, type: DOMParserSupportedType) { html += source.length; return parseFromString.call(this, source, type); };
    try {
      for (const [i, words] of ['  ', 'x', 'y'].entries()) {
        rest(words);
        html = 0;
        const done = work(ed, () => { seed = markdownKeepingSource(ed, seed); });
        expect(done.read / body.length, `times it was read in save ${i + 1}`).toBeLessThan(i ? 4.1 : 5);
        expect(done.written / body.length, `times it was written in save ${i + 1}`).toBeLessThan(4.5);
        expect(html / body.length, `times its HTML was read in save ${i + 1}`).toBeLessThan(11);
      }
    } finally { DOM.parseFromString = parseFromString; }
    expect(seed.replace(/Type in here\.[ xy]+/, 'Type in here.')).toBe(body);
  });

  it('leaves the parser with the rules it had', () => {
    const body = longNote(3_000), ed = open(body);
    const rules = (): number[] => (['core', 'block', 'inline'] as const).map((part) => (ed.storage.markdown.parser.md as unknown as Record<string, { ruler: { __rules__: unknown[] } }>)[part]!.ruler.__rules__.length);
    let seed = body;
    type(ed, '  '); seed = markdownKeepingSource(ed, seed);
    const first = rules();
    for (let i = 0; i < 5; i++) { type(ed, 'x'); seed = markdownKeepingSource(ed, seed); }
    expect(rules()).toEqual(first);
  });
});

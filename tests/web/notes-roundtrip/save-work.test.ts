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

/**
 * The copy of unsaved words holds the editor's spelling of the note (quickMarkdown), and what the editor makes of the
 * note untouched. With the two the page that brings it back puts the note's own bytes on every line nobody typed in
 * (web/src/utils/markdown-copy-source.ts), where no editor is at hand.
 */
import './dom-setup';
import { expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { markdownKeepingSource, quickMarkdown, untouchedMarkdown } from '@/components/notes/editor-keep-source';
import { typedOverSource } from '@/utils/markdown-copy-source';

const open = (md: string) => new Editor({ element: null as never, extensions: buildNotesExtensions(), content: md } as never);

const SOURCE = '# T\n\n| # | P |\n|---|---|\n| 1 | x |\n\n\n<!-- for later -->\n\n* star\n* list\n\nWords with ~ in them.\n\n\n\nend\n';
it('with what the editor makes of the note untouched, it gives back the note\'s own bytes and what was typed', () => {
  const ed = open(SOURCE);
  ed.commands.insertContentAt(ed.state.doc.content.size - 1, ', typed');
  expect(quickMarkdown(ed), 'on its own it is another spelling of the note').not.toContain('|---|---|');
  expect(typedOverSource(SOURCE, untouchedMarkdown(ed, SOURCE)!, quickMarkdown(ed))).toBe(SOURCE.replace('end\n', 'end, typed\n'));
});

/** A note with every spelling people and tools write and the editor writes another way. */
const RICH = [
  'Start of it.', '', '| Name | Count|  Note |', '|---|:-:|---:|', '| Kettle|2 | on the *stove* |', '| Lamp | 14|a \\| pipe |', '',
  '```python', 'def f(x):', '    return  x * 2   # two  spaces', '', '```', '', '![A dot](pics/dot.png)', '', '![[Rich embed]]', '',
  '* star one', '* star two', '    * deeper', '- [ ] open box', '- [x] done box', '', '1) first', '2) second', '', 'Setext heading', '===', '',
  'A line with two spaces at its end  ', 'and the next, __bold__ and _slanted_, <span>html</span>, https://example.com/a_b_c.', '', '***', '',
  '> quoted', '> twice', '', '[[Rich embed|a name]] #tag  end   here.', '', '', '', '#lone', '', '', '', '# ', 'A # in it, a * and a_b_c.', '', '', 'The end.  ', '',
].join('\n');
it('a rich note, typed in at its start and at its end: every other line keeps its bytes, in the copy of a crash and in the text a save sends', () => {
  for (const [at, was, now] of [['start', 'Start of it.', 'Start of it, typed.'], ['end', 'The end.  \n', 'The end, typed.  \n']] as const) {
    const ed = open(RICH);
    let pos = -1;
    ed.state.doc.descendants((n, p) => { if (n.isText && n.text!.startsWith(at === 'start' ? 'Start of it' : 'The end')) pos = p + n.text!.indexOf('.'); });
    ed.commands.insertContentAt(pos, ', typed');
    const want = RICH.replace(was, now);
    // No editor sees what comes of a copy: the line that was typed in is the editor's, which ends it with no spaces.
    expect(typedOverSource(RICH, untouchedMarkdown(ed, RICH)!, quickMarkdown(ed)), at).toBe(want.replace('typed.  \n', 'typed.\n'));
    expect(markdownKeepingSource(ed, RICH), at).toBe(want);
  }
});

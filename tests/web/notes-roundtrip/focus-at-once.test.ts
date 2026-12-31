/**
 * The notes editor takes the focus in the call that asks for it, whatever block the note ends in.
 *
 * The focus event dispatches a transaction of its own, and the first one of an editor adds the empty line
 * after a last block that is not a paragraph. While the focus was given inside the command, that changed the
 * document under the command's own transaction: "Applying a mismatched transaction", and the page was gone at
 * the opening of a note that ends in a list, a table or a code block (2026-12-31).
 *
 * The blocks come from the editor's own schema, so a new kind of block is covered the day it is added.
 * The editor here has a real ProseMirror view on the headless page of dom-setup.ts, which knows no focus and
 * no selection: both are given below, the focus event sent inside `focus()` as a browser does.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import type { Node as PMNode, NodeType } from '@tiptap/pm/model';
import { FocusAtOnce } from '@/components/notes/extensions/focus-at-once';
import { ListAutoJoin } from '@/components/notes/extensions/list-auto-join';
import { MathRender } from '@/components/notes/extensions/math-render';
import { buildNotesExtensions, createNotesMarkdownHarness } from './editor-harness';

const { schema, mdToDoc } = createNotesMarkdownHarness();
const paragraph = schema.nodes.paragraph;

let active: unknown = null;
let opened: Editor | null = null;
const undo: Array<() => void> = [];

function give(on: object, name: string, value: PropertyDescriptor): void {
  const was = Object.getOwnPropertyDescriptor(on, name);
  Object.defineProperty(on, name, { configurable: true, ...value });
  undo.push(() => { if (was) Object.defineProperty(on, name, was); else delete (on as Record<string, unknown>)[name]; });
}

beforeAll(() => {
  const selection = {
    rangeCount: 0, isCollapsed: true, anchorNode: null as unknown, anchorOffset: 0, focusNode: null as unknown, focusOffset: 0,
    collapse(node: unknown, offset: number) { Object.assign(this, { anchorNode: node, anchorOffset: offset, focusNode: node, focusOffset: offset }); },
    extend(node: unknown, offset: number) { Object.assign(this, { focusNode: node, focusOffset: offset }); },
    removeAllRanges() { this.collapse(null, 0); },
    addRange() {},
    getRangeAt() { throw new Error('no range'); },
  };
  give(globalThis, 'innerHeight', { value: 0 });
  give(document, 'getSelection', { value: () => selection });
  give(document, 'activeElement', { get: () => active });
  give(Object.getPrototypeOf(Object.getPrototypeOf(document.createElement('div'))), 'focus', {
    value(this: HTMLElement) {
      if (active === this) return;
      active = this;
      // The page's own Event: the runtime's cannot be sent through a headless element.
      const event = document.createEvent('Event');
      event.initEvent('focus', false, false);
      this.dispatchEvent(event);
    },
  });
});
// ProseMirror looks at the selection once more 20 ms after a focus, unless the editor is gone.
afterEach(() => { opened?.destroy(); opened = null; });
afterAll(() => { while (undo.length) undo.pop()!(); });

function open(doc: PMNode): Editor {
  active = null;
  const element = document.createElement('div');
  document.body.appendChild(element);
  opened = new Editor({
    element,
    extensions: [...buildNotesExtensions(), ListAutoJoin, FocusAtOnce, MathRender],
    content: doc.toJSON(),
    // The page is not laid out here, so there is no place to scroll to.
    editorProps: { handleScrollToSelection: () => true },
  });
  return opened;
}

/** The note and, after a last block that is no paragraph, the empty line the editor keeps there. */
const settled = (doc: PMNode) => (doc.lastChild!.type === paragraph ? doc : doc.copy(doc.content.addToEnd(paragraph.create()))).toJSON();

const first = paragraph.create(null, schema.text('First line'));
const noteOf = (last: PMNode) => schema.topNodeType.create(null, [first, last]);
const filled = (type: NodeType) => type.createAndFill()!;
const types = Object.values(schema.nodes);
const blocks = types.filter((type) => schema.topNodeType.contentMatch.matchType(type));
const inline = types.filter((type) => !type.isText && paragraph.contentMatch.matchType(type));

const notes: Array<[string, PMNode]> = [
  ['nothing', filled(schema.topNodeType)],
  ...blocks.map((type): [string, PMNode] => [`the block ${type.name}`, noteOf(filled(type))]),
  ...inline.map((type): [string, PMNode] => [`${type.name} in a line`, noteOf(paragraph.create(null, filled(type)))]),
  ...([
    ['a written list', '- one\n- two'], ['a written numbered list', '1. one\n2. two'], ['a written task list', '- [ ] one\n- [x] two'],
    ['a written table', '| a | b |\n| --- | --- |\n| 1 | 2 |'], ['written code', '```js\nlet a\n```'], ['a written quote', '> said'],
  ] as const).map(([name, md]): [string, PMNode] => [name, mdToDoc(`First line\n\n${md}`)]),
];

describe('the focus command of the notes editor', () => {
  it('is tried with every kind of block and inline the editor has', () => {
    expect(blocks.map((t) => t.name)).toEqual(expect.arrayContaining([
      'paragraph', 'bulletList', 'orderedList', 'taskList', 'table', 'codeBlock', 'blockquote', 'heading', 'horizontalRule', 'callout',
    ]));
    expect(inline.map((t) => t.name)).toEqual(expect.arrayContaining(['image', 'hardBreak']));
  });

  describe.each(notes)('in a note that ends in %s', (_name, doc) => {
    it.each(['start', 'end', null] as const)('focus(%s) has the focus when it returns and leaves the note as it was', (place) => {
      const editor = open(doc);
      expect(editor.view.hasFocus()).toBe(false);
      expect(editor.commands.focus(place)).toBe(true);
      expect(editor.view.hasFocus()).toBe(true);
      expect(editor.isFocused).toBe(true);
      expect(editor.getJSON()).toEqual(settled(doc));
    });

    it('a pick writes in the same step as it takes the focus', () => {
      const editor = open(doc);
      editor.chain().focus('start').insertContent('X').run();
      expect(editor.view.hasFocus()).toBe(true);
      expect(editor.state.doc.lastChild!.type.name).toBe('paragraph');
      expect(editor.state.doc.textContent).toBe(`X${doc.textContent}`);
    });
  });

  it('asking whether it could takes no focus', () => {
    const editor = open(noteOf(filled(schema.nodes.bulletList)));
    expect(editor.can().chain().focus('end').run()).toBe(true);
    expect(editor.view.hasFocus()).toBe(false);
  });
});

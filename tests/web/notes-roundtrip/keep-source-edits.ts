/**
 * Every sort of edit a person makes in a note, for the random save tests: each takes the word `w12` it
 * is made at. False when that edit cannot be made there.
 */
import { Editor } from '@tiptap/core';
import { Fragment, type Node as Doc } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { buildNotesExtensions } from './editor-harness';
import { pick, type Rng } from './keep-source-notes';
import { EmptyAwareTaskItem } from '@/components/notes/extensions/empty-task-item';
import { ListAutoJoin } from '@/components/notes/extensions/list-auto-join';
import { loadDocument } from '@/components/notes/editor-keep-source';
import { normalizeForEditor } from '@/components/notes/notes-content-preprocess';
import { entityRefsToMarkdownLinks } from '@/utils/markdown';

const extensions = [...buildNotesExtensions().map((e) => (e.name === 'taskItem' ? EmptyAwareTaskItem.configure({ nested: true }) : e)), ListAutoJoin];
/** An editor with its plugins on (undo, the joining of lists): tiptap leaves them out when there is no element. */
export function openWithPlugins(body: string): Editor {
  const ed = new Editor({ element: null as never, extensions, content: normalizeForEditor(entityRefsToMarkdownLinks(body)) } as never);
  const plugins = ed.extensionManager.plugins.filter((p) => !/trailingNode|link/i.test((p as unknown as { key: string }).key));
  (ed as unknown as { editorState: typeof ed.state }).editorState = ed.state.reconfigure({ plugins });
  return ed;
}

export interface Leaf { node: Doc; pos: number; text: string; sign: string }
/** The smallest blocks with words in them, and what each is: where it stands, its marks and its text. */
export function leavesOf(doc: Doc): Leaf[] {
  const out: Leaf[] = [];
  const walk = (parent: Doc, at: number, path: string): void => {
    parent.forEach((node, offset) => {
      const pos = at + offset;
      const { tight: _t, start: _s, ...attrs } = node.attrs;
      // The first paragraph of an item or a quote stands at its mark, any other one below it.
      const own = `${path}/${node.type.name}${JSON.stringify(attrs)}${/Item$|callout|blockquote/.test(parent.type.name) && !offset ? '^' : ''}`;
      if (!node.isTextblock && !/^(?:tableRow|horizontalRule)$/.test(node.type.name)) { walk(node, pos + 1, own); return; }
      if (node.type.name !== 'horizontalRule' && !/w\d|TYPED|PASTED/.test(node.textContent)) return;
      out.push({ node, pos, text: node.textContent, sign: own + JSON.stringify(node.toJSON()) });
    });
  };
  walk(doc, 0, '');
  return out;
}

/** Where an edit is made: the word, and the text block it is in. */
interface Spot { from: number; to: number; pos: number; node: Doc }
export function spotOf(ed: Editor, word: string): Spot | null {
  let at: Spot | null = null;
  const re = new RegExp(`${word}(?!\\d)`);
  ed.state.doc.descendants((node, pos) => {
    if (at || !node.isTextblock) return !at;
    node.forEach((c, off) => { const m = !at && c.isText ? re.exec(c.text!) : null; if (m) at = { from: pos + 1 + off + m.index, to: pos + 1 + off + m.index + m[0].length, pos, node }; });
    return false;
  });
  return at;
}

const select = (ed: Editor, from: number, to = from): void => { ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, from, to))); };
const type = (ed: Editor, at: number, text: string): boolean => { ed.view.dispatch(ed.state.tr.insertText(text, at)); return true; };
const end = (s: Spot): number => s.pos + 1 + s.node.content.size;
const around = (ed: Editor, s: Spot, kind: RegExp): { pos: number; node: Doc } | null => { const $p = ed.state.doc.resolve(s.pos + 1); for (let d = $p.depth; d > 0; d--) if (kind.test($p.node(d).type.name)) return { pos: $p.before(d), node: $p.node(d) }; return null; };
const inTable = (ed: Editor, s: Spot): boolean => !!around(ed, s, /^table$/);
const onWord = (ed: Editor, s: Spot, run: () => boolean): boolean => { select(ed, s.from, s.to); return run(); };
const enter = (ed: Editor, s: Spot, at: number): boolean => {
  if (s.node.type.spec.code) return type(ed, at, '\n');
  if (inTable(ed, s)) return false;
  select(ed, at);
  return ed.commands.splitListItem('taskItem') || ed.commands.splitListItem('listItem') || ed.commands.splitBlock();
};
const removeTop = (ed: Editor, s: Spot): boolean => { const $p = ed.state.doc.resolve(s.pos + 1); ed.view.dispatch(ed.state.tr.delete($p.before(1), $p.after(1))); return true; };

export const EDITS: Record<string, (ed: Editor, s: Spot, r: Rng) => boolean> = {
  'a word after': (ed, s) => type(ed, s.to, ' TYPED'),
  'a word before': (ed, s) => type(ed, s.from, 'TYPED '),
  'letters in a word': (ed, s) => type(ed, s.to, 'TYPED'),
  'a word at the end': (ed, s) => type(ed, end(s), ' TYPED'),
  'two spaces': (ed, s) => type(ed, s.to, '  '),
  'two spaces and a word': (ed, s) => type(ed, s.to, '  TYPED'),
  'a space last': (ed, s) => type(ed, end(s), ' TYPED '),
  'marks typed as text': (ed, s) => type(ed, s.to, ' *TYPED* _x_ [y] # 1. '),
  'an entity typed as text': (ed, s) => type(ed, s.to, ' TYPED &amp; '),
  'a word deleted': (ed, s) => { ed.view.dispatch(ed.state.tr.delete(s.from, s.to)); return true; },
  'the rest of the block deleted': (ed, s) => { ed.view.dispatch(ed.state.tr.delete(s.from, end(s))); return true; },
  'a block deleted': (ed, s) => { if (inTable(ed, s)) return false; const $p = ed.state.doc.resolve(s.pos + 1); let d = $p.depth; while (d > 1 && $p.node(d - 1).childCount === 1) d--; ed.view.dispatch(ed.state.tr.delete($p.before(d), $p.after(d))); return true; },
  'Enter in a block': (ed, s) => enter(ed, s, s.to),
  'Enter and a word': (ed, s) => enter(ed, s, end(s)) && (s.node.type.spec.code ? true : type(ed, ed.state.selection.from, 'TYPED')),
  'joined with the block above': (ed, s) => { select(ed, s.pos + 1); return ed.commands.joinBackward(); },
  bold: (ed, s) => onWord(ed, s, () => ed.commands.toggleBold()),
  code: (ed, s) => onWord(ed, s, () => ed.commands.toggleCode()),
  'a link': (ed, s) => onWord(ed, s, () => ed.commands.setLink({ href: 'https://example.com/new' })),
  "a link's address": (ed, s) => { let href = '', at = -1; s.node.forEach((c, off) => { const m = c.marks.find((k) => k.type.name === 'link'); if (m && at < 0) { href = m.attrs.href as string; at = s.pos + 1 + off; } }); if (at < 0) return false; select(ed, at); return ed.chain().extendMarkRange('link').setLink({ href: `${href}?changed` }).run(); },
  'a box ticked': (ed, s) => { const i = around(ed, s, /^taskItem$/); if (!i) return false; ed.view.dispatch(ed.state.tr.setNodeMarkup(i.pos, undefined, { ...i.node.attrs, checked: !i.node.attrs.checked })); return true; },
  indent: (ed, s) => { const i = around(ed, s, /Item$/); select(ed, s.from); return !!i && ed.commands.sinkListItem(i.node.type.name); },
  outdent: (ed, s) => { const i = around(ed, s, /Item$/); select(ed, s.from); return !!i && ed.commands.liftListItem(i.node.type.name); },
  'a bulleted list': (ed, s) => onWord(ed, s, () => ed.commands.toggleBulletList()),
  'a numbered list': (ed, s) => onWord(ed, s, () => ed.commands.toggleOrderedList()),
  'a checklist': (ed, s) => onWord(ed, s, () => ed.commands.toggleTaskList()),
  'a heading': (ed, s, r) => onWord(ed, s, () => ed.commands.toggleHeading({ level: pick(r, [1, 2, 3] as const) })),
  'plain text': (ed, s) => s.node.type.name !== 'paragraph' && onWord(ed, s, () => ed.commands.setParagraph()),
  'a quote': (ed, s) => onWord(ed, s, () => ed.commands.toggleBlockquote()),
  'a language': (ed, s) => !!s.node.type.spec.code && onWord(ed, s, () => ed.commands.updateAttributes('codeBlock', { language: 'rust' })),
  'a row': (ed, s) => inTable(ed, s) && onWord(ed, s, () => ed.commands.addRowAfter()),
  'a row deleted': (ed, s) => inTable(ed, s) && !around(ed, s, /^tableHeader$/) && onWord(ed, s, () => ed.commands.deleteRow()),
  'a column': (ed, s) => inTable(ed, s) && onWord(ed, s, () => ed.commands.addColumnAfter()),
  'a column deleted': (ed, s) => inTable(ed, s) && onWord(ed, s, () => ed.commands.deleteColumn()),
  'a picture deleted': (ed, _s, r) => { const at: number[] = []; ed.state.doc.descendants((n, pos) => { if (n.isLeaf && !n.isText) at.push(pos); }); if (!at.length) return false; const pos = pick(r, at); ed.view.dispatch(ed.state.tr.delete(pos, pos + ed.state.doc.nodeAt(pos)!.nodeSize)); return true; },
  'a block moved': (ed, s, r) => { const $p = ed.state.doc.resolve(s.pos + 1), node = $p.node(1), tr = ed.state.tr.delete($p.before(1), $p.after(1)), at = [0]; tr.doc.forEach((c, off) => { at.push(off + c.nodeSize); }); ed.view.dispatch(tr.insert(pick(r, at), node)); return true; },
  'an item moved up': (ed, s) => { const i = around(ed, s, /Item$/); if (!i) return false; const $i = ed.state.doc.resolve(i.pos); if (!$i.index()) return false; ed.view.dispatch(ed.state.tr.delete(i.pos, i.pos + i.node.nodeSize).insert(i.pos - $i.nodeBefore!.nodeSize, i.node)); return true; },
  'a passage pasted': (ed, s) => { const d = loadDocument(ed, '# PASTED1\n\nPASTED2 **b**\n\n- PASTED3\n- PASTED4\n\n```js\nPASTED5  x\n```\n'); ed.view.dispatch(ed.state.tr.insert(ed.state.doc.resolve(s.pos + 1).after(1), d.content)); return true; },
  'two lines pasted': (ed, s) => { const p = (t: string): Doc => ed.schema.nodes.paragraph!.create(null, ed.schema.text(t)); ed.view.dispatch(ed.state.tr.insert(ed.state.doc.resolve(s.pos + 1).before(1), Fragment.from([p('PASTED1'), p('PASTED2')]))); return true; },
  'two places in a block': (ed, s, r) => {
    const others = [...s.node.textContent.matchAll(/w\d+/g)].map((m) => m[0]).filter((w) => spotOf(ed, w)?.pos === s.pos);
    if (others.length < 2) return false;
    for (let i = 0; i < 2; i++) { const at = spotOf(ed, pick(r, others)); if (!at) return false; pick(r, [() => type(ed, at.to, ' TYPED'), () => type(ed, at.from, 'TYPED '), () => type(ed, at.to, '  '), () => { ed.view.dispatch(ed.state.tr.delete(at.from, at.to)); return true; }])(); }
    return true;
  },
  'a paragraph joined with the one above': (ed, s) => { select(ed, s.pos + 1); return ed.state.doc.resolve(s.pos).nodeBefore?.type.name === 'paragraph' && ed.commands.joinTextblockBackward(); },
  'a block moved up over two': (ed, s) => { const $p = ed.state.doc.resolve(s.pos + 1), i = $p.index(0); if (i < 2) return false; const node = $p.node(1), to = $p.before(1) - ed.state.doc.child(i - 1).nodeSize - ed.state.doc.child(i - 2).nodeSize; ed.view.dispatch(ed.state.tr.delete($p.before(1), $p.after(1)).insert(to, node)); return true; },
  'a block deleted and brought back': (ed, s) => removeTop(ed, s) && ed.commands.undo(),
};

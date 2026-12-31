/**
 * Whether two documents show the same thing, and where they first do not: the check a saved text has to
 * pass before it is written in place of the editor's own spelling (editor-keep-source.ts).
 *
 * Compared node by node: kind, place, attributes, marks and text, spaces between words included. Only
 * what no Markdown the editor writes can carry is left out:
 *   - how many spaces stand in a row, and spaces and line ends at the ends of a block;
 *   - the marks of a space;
 *   - a paragraph with nothing in it (and the filler character of an empty checkbox);
 *   - where one list ends and the next begins, when both are of one kind (the editor joins them), and so
 *     whether blank lines stand between items, which is said once for a whole list. Each numbered item is
 *     compared by the number it shows;
 *   - an attribute that is null in one and an empty text in the other.
 * A difference is named by kinds only (`bulletList/listItem/paragraph: text`), never by the words, so it
 * can go in a log.
 */
import type { Node as Doc } from '@tiptap/pm/model';
import { ZWSP } from './notes-content-preprocess';

interface Kid { node: Doc; kind: string; /** The number a list shows at its item. */ of: string }

const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);
const SPACE = /[ \t\r\n\f]+/;

const attrsOf = (attrs: Record<string, unknown>): string => JSON.stringify(Object.entries(attrs).filter(([, v]) => v !== null && v !== undefined && v !== '').sort(([a], [b]) => (a < b ? -1 : 1)));
const isEmpty = (n: Doc): boolean => n.type.name === 'paragraph' && n.textContent.split(ZWSP).join('').trim() === '' && !hasLeaf(n);
const hasLeaf = (n: Doc): boolean => { let has = false; n.forEach((c) => { if (!c.isText && c.type.name !== 'hardBreak') has = true; }); return has; };

function kidsOf(parent: Doc): Kid[] {
  const out: Kid[] = [];
  parent.forEach((node) => {
    if (!LISTS.has(node.type.name)) { if (!isEmpty(node)) out.push({ node, kind: node.type.name, of: '' }); return; }
    const { tight: _tight, start, ...attrs } = node.attrs;
    node.forEach((item, _at, i) => { out.push({ node: item, kind: `${node.type.name}/${item.type.name}`, of: `${node.type.name === 'orderedList' ? Number(start ?? 1) + i : ''}${attrsOf(attrs)}` }); });
  });
  return out;
}

/** A block's text as `[words, words with their marks]`. */
function textOf(block: Doc): [string, string] {
  if (block.type.spec.code) { const code = block.textContent.replace(/\s+$/, ''); return [code, code]; }
  let words = '', marked = '', space = false, started = false;
  const put = (text: string, marks: string): void => {
    if (space && started) { words += ' '; marked += ' '; }
    space = false; started = true;
    words += text; marked += marks ? `\u0001${marks}\u0002${text}\u0003` : text;
  };
  block.forEach((c) => {
    const marks = c.marks.map((m) => m.type.name + attrsOf(m.attrs)).join();
    if (c.type.name === 'hardBreak') { words += '\n'; marked += '\n'; space = false; started = false; return; }
    if (!c.isText) { put(`\u0001${c.type.name}${attrsOf(c.attrs)}\u0003`, marks); return; }
    c.text!.split(ZWSP).join('').split(SPACE).forEach((run, i) => { if (i) space = true; if (run) put(run, marks); });
  });
  return [words.trim(), marked.trim()];
}

/** Null when `a` and `b` show the same, else where they first differ and in what. */
export function shownDifference(a: Doc, b: Doc): string | null {
  if (a === b || a.eq(b)) return null;
  if (a.type !== b.type) return `${a.type.name} for ${b.type.name}`;
  if (attrsOf(a.attrs) !== attrsOf(b.attrs)) return `${a.type.name}: attributes`;
  if (a.inlineContent) {
    const [x, y] = [textOf(a), textOf(b)];
    return x[0] !== y[0] ? `${a.type.name}: text` : x[1] !== y[1] ? `${a.type.name}: marks` : null;
  }
  const [x, y] = [kidsOf(a), kidsOf(b)];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const [p, q] = [x[i]!, y[i]!];
    if (p.kind !== q.kind) return `${a.type.name}/ ${p.kind} for ${q.kind}`;
    if (p.of !== q.of) return `${a.type.name}/${p.kind}: number`;
    const inside = shownDifference(p.node, q.node);
    if (inside) return `${a.type.name}/${p.kind.includes('/') ? `${p.kind.split('/')[0]!}/` : ''}${inside}`;
  }
  return x.length === y.length ? null : `${a.type.name}: ${x.length > y.length ? 'more' : 'fewer'} blocks`;
}

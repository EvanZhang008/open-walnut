/**
 * Made-up notes with the shapes that a comparison by words does not see: lines with no letters (an emoji, "...", a
 * space that is kept), the same line again and again, a last line that looks blank, a note of nothing but a comment
 * or a blank line, a list with one blank line in it. And edits of them in the rendered view.
 */
import type { Editor } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';

/** The same numbers for the same seed, on every machine. */
export function random(seed: number) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const upTo = (n: number) => Math.floor(next() * n);
  return { upTo, pick: <T,>(from: readonly T[]): T => from[upTo(from.length)] };
}
export type Random = ReturnType<typeof random>;

const [now, soon] = [setImmediate, setTimeout]; // the real ones, where a test has a clock of its own
/**
 * To wait for after each long test, and now and then in a long loop: a test computes and never waits, so the worker
 * would not hear the runner, and a reply that waits a minute there is an error of the run.
 */
export const breathe = (): Promise<void> => new Promise((done) => { now(() => { soon(done, 0); }); });

/** A check mark and a party popper: emoji, which are neither letters nor digits. */
export const CHECK = '\u2705', PARTY = '\u{1F389}';
const WORDS = ['todo', 'yes', 'milk', 'call Bob', 'done', 'x', 'next week'];
const SIGNS = [CHECK, PARTY, '...', '???', '\u2014', '!', `${CHECK} ${PARTY}`];
const many = (r: Random, line: (i: number) => string): string => Array.from({ length: 1 + r.upTo(4) }, (_, i) => line(i)).join('\n');
const BLOCKS: Array<(r: Random) => string> = [
  (r) => `${r.pick(WORDS)} ${r.pick(WORDS)}`,
  (r) => `${r.pick([...WORDS, ...SIGNS])}\n${r.pick([...WORDS, ...SIGNS])}`,
  (r) => r.pick(SIGNS),
  (r) => `${r.pick(['#', '##'])} ${r.pick([...WORDS, ...SIGNS])}`,
  (r) => `${r.pick(WORDS)}\n---`,
  (r) => { const m = r.pick(['-', '*']); return many(r, () => `${m} ${r.pick([...WORDS, ...SIGNS])}`); },
  (r) => { const m = r.pick(['-', '*']); return `${many(r, () => `${m} ${r.pick([...WORDS, ...SIGNS])}`)}\n\n${many(r, () => `${m} ${r.pick([...WORDS, ...SIGNS])}`)}`; },
  (r) => { const m = r.pick(['-', '*']); return many(r, () => `${m} [${r.pick([' ', 'x'])}] ${r.pick(WORDS)}`); },
  (r) => many(r, (i) => `${i + 1}. ${r.pick([...WORDS, ...SIGNS])}`),
  (r) => `- ${r.pick(WORDS)}\n  - ${r.pick([...WORDS, ...SIGNS])}\n    - ${r.pick(WORDS)}\n- ${r.pick(WORDS)}`,
  (r) => `|a|b|\n|---|---|\n|${r.pick(WORDS)}|${r.pick(['', CHECK, ...WORDS])}|\n|${r.pick(WORDS)}||`,
  (r) => `\`\`\`\n${r.pick(WORDS)}\n\n${r.pick(['}', '---', ...WORDS])}\n\`\`\``,
  (r) => `> ${r.pick(WORDS)}\n> ${r.pick([...WORDS, ...SIGNS])}`,
  (r) => r.pick(['---', '***']),
  () => '<!-- x -->',
  () => '\\*',
  (r) => `![[${r.pick(['a', 'b'])}.png]]`,
  (r) => r.pick(['&nbsp;', '\u00a0']),
  (r) => `a <b>${r.pick(WORDS)}</b> and <span>${r.pick(WORDS)}</span>`,
];
/** A note that is hardly one, or one that ends in what cannot be seen. */
const ENDS = ['<!-- x -->\n', '\n', '&nbsp;\n', 'Plan\n\n&nbsp;\n', 'Plan\n\n\u00a0\n', 'Plan\n\n&nbsp;', '- a\n- &nbsp;\n', '<!-- x -->\n\n&nbsp;\n'];

export function noteOf(r: Random): string {
  if (r.upTo(12) === 0) return r.pick(ENDS);
  let source = '';
  for (let i = 0, count = 1 + r.upTo(8); i < count; i++) source += (i ? '\n'.repeat(2 + r.pick([0, 0, 0, 1, 2])) : '') + r.pick(BLOCKS)(r);
  return source + r.pick(['', '\n', '\n', '\n', '\n\n', '\n\n&nbsp;\n', '\n\n\u00a0\n']);
}
/** A list and a checklist with one mark and nothing but blank lines between are one list to the parser. The editor then draws an empty box more: its document is not the note. */
export const isMixedList = (untouched: string): boolean => /^\s*- \[ \] *$/m.test(untouched);

const texts = (ed: Editor, r: Random): number[] => { const at: number[] = []; ed.state.doc.descendants((n, p) => { if (n.isTextblock) at.push(p + 1 + r.upTo(n.content.size + 1)); }); return at; };
const topAt = (doc: Doc, i: number): number => { let p = 0; for (let k = 0; k < i; k++) p += doc.child(k).nodeSize; return p; };
export const EDITS: Record<string, (ed: Editor, r: Random) => boolean> = {
  'typed in a line': (ed, r) => { const at = texts(ed, r); if (!at.length) return false; ed.view.dispatch(ed.state.tr.insertText(r.pick(['N', ' NEW', CHECK, '*']), r.pick(at))); return true; },
  'a paragraph put in': (ed, r) => { ed.view.dispatch(ed.state.tr.insert(topAt(ed.state.doc, r.upTo(ed.state.doc.childCount + 1)), ed.schema.nodes.paragraph.create(null, ed.schema.text(r.pick(['NEW', 'yes', 'todo', CHECK]))))); return true; },
  'a paragraph typed at the end': (ed, r) => { ed.view.dispatch(ed.state.tr.insert(ed.state.doc.content.size, ed.schema.nodes.paragraph.create(null, ed.schema.text(r.pick(['NEW', 'yes', CHECK, '\u00a0']))))); return true; },
  'a block taken out': (ed, r) => { const d = ed.state.doc; if (d.childCount < 2) return false; const i = r.upTo(d.childCount), p = topAt(d, i); ed.view.dispatch(ed.state.tr.delete(p, p + d.child(i).nodeSize)); return true; },
  'a block moved': (ed, r) => { const d = ed.state.doc; if (d.childCount < 3) return false; const i = r.upTo(d.childCount), p = topAt(d, i); const tr = ed.state.tr.delete(p, p + d.child(i).nodeSize); tr.insert(topAt(tr.doc, r.upTo(tr.doc.childCount + 1)), d.child(i)); ed.view.dispatch(tr); return true; },
  'a stretch taken out': (ed, r) => { const at = texts(ed, r); if (at.length < 2) return false; const i = r.upTo(at.length - 1); return ed.commands.deleteRange({ from: at[i], to: at[Math.min(at.length - 1, i + 1 + r.upTo(2))] }); },
  'a box ticked': (ed, r) => { const at: number[] = []; ed.state.doc.descendants((n, p) => { if (n.type.name === 'taskItem') at.push(p); }); if (!at.length) return false; const p = r.pick(at), n = ed.state.doc.nodeAt(p)!; ed.view.dispatch(ed.state.tr.setNodeMarkup(p, null, { ...n.attrs, checked: !n.attrs.checked })); return true; },
  'made a heading': (ed, r) => { const at: number[] = []; ed.state.doc.forEach((n, p) => { if (n.type.name === 'paragraph' && n.content.size) at.push(p); }); if (!at.length) return false; ed.view.dispatch(ed.state.tr.setNodeMarkup(r.pick(at), ed.schema.nodes.heading, { level: 2 })); return true; },
  'a list line taken out': (ed, r) => { const at: Array<[number, Doc]> = []; ed.state.doc.descendants((n, p, parent) => { if (/Item$/.test(n.type.name) && parent!.childCount > 1) at.push([p, n]); }); if (!at.length) return false; const [p, n] = r.pick(at); ed.view.dispatch(ed.state.tr.delete(p, p + n.nodeSize)); return true; },
};
/** One to three edits; what they were, so that the same can be made in another editor with the same seed. */
export function edit(ed: Editor, r: Random): string[] {
  const how: string[] = [], steps = 1 + r.upTo(3);
  for (let k = 0; k < steps * 3 && how.length < steps; k++) { const e = r.pick(Object.keys(EDITS)); if (EDITS[e](ed, r)) how.push(e); }
  return how;
}

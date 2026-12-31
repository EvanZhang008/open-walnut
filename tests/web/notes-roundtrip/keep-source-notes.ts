/**
 * Random notes and random edits for the save tests: every way of writing Markdown the editor spells
 * differently, each word in it named once (`w12` shown, `h12` in something the editor has no node for),
 * and which lines of the source each block stands on.
 */
export type Rng = () => number;
export function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const pick = <T,>(r: Rng, from: readonly T[]): T => from[Math.floor(r() * from.length)]!;

/** Lines of one top-level block; `leaves` are the ranges `[from, to)` of its own smallest blocks. */
export interface Block { kind: string; lines: string[]; leaves: Array<[number, number]>; gap: number }
export interface Note { blocks: Block[]; eol: string; tail: string; front: string }

class Writer {
  lines: string[] = []; leaves: Array<[number, number]> = [];
  constructor(readonly r: Rng, readonly id: { n: number }) {}
  w(): string { return `w${++this.id.n}`; }
  h(): string { return `h${++this.id.n}`; }
  leaf(lines: string[], first = '', rest = ''): void {
    const at = this.lines.length;
    this.lines.push(...lines.map((l, i) => (i ? (l ? rest : rest.trimEnd()) : first) + l));
    this.leaves.push([at, this.lines.length]);
  }
  words(n = 2): string { return Array.from({ length: n }, () => this.w()).join(' '); }
  /** One line of text with something in it the editor spells its own way, or loses. */
  inline(): string {
    const { r } = this;
    return pick(r, [
      () => this.words(3),
      () => `${this.w()} \`${this.w()}  ${this.w()}\` ${this.w()}`,
      () => `${this.w()} __${this.w()}__ and _${this.w()}_ ${this.w()}`,
      () => `${this.w()} <span style="color:red">${this.w()}</span> ${this.w()}`,
      () => `${this.w()} <kbd>${this.w()}</kbd>`,
      () => `${this.w()} [${this.w()}](https://example.com/a_b "T") ${this.w()}`,
      () => `${this.w()} <https://example.com/x> ${this.w()}`,
      () => `![${this.h()}](pics/dot.png) ${this.w()}`,
      () => `${this.w()} \\*${this.w()}\\* a_b_c # * ${this.w()}`,
      () => `${this.w()} &amp; ${this.w()} &lt;b&gt; ~2 ${this.w()}`,
      () => `${this.w()}  ${this.w()}   ${this.w()}`,
      () => `${this.w()} <!-- ${this.h()} --> ${this.w()}`,
      () => `${this.w()} #tag ${this.w()} [[Other note|name]] ${this.w()}`,
      () => `${this.w()} **${this.w()}** ~~${this.w()}~~`,
      () => `${this.w()} -> ${this.w()} 1 < 2 ${this.w()}`,
      () => `${this.w()} \u4e2d\u6587\u3002${this.w()}`,
      () => `${this.w()} &amp;amp; ${this.w()} and ${this.w()}[^1]`,
      () => `${this.w()}<br>${this.w()} $x_1$ ${this.w()}`,
    ])();
  }
}

const list = (w: Writer, mark: (i: number) => string, unit: string, depth: number, loose: boolean, pre = '', rich = true): void => {
  const n = 1 + Math.floor(w.r() * 3);
  for (let i = 0; i < n; i++) {
    if (i && loose) w.lines.push('');
    const m = mark(i), in2 = unit === '\t' ? `${pre}\t` : pre + ' '.repeat(Math.max(unit.length, m.replace(/\[.\] $/, '').length));
    w.leaf([w.inline()], pre + m);
    const more = w.r();
    if (rich && more < 0.12) { w.lines.push(''); w.leaf(['```js', `let  ${w.w()} = 1`, '', `  ${w.w()}`, '```'], in2, in2); }
    else if (rich && more < 0.2) { w.lines.push(''); w.leaf([w.words(2)], in2, in2); }
    else if (rich && more < 0.26) { w.lines.push('', `${in2}<!-- ${w.h()} -->`, ''); w.leaf([w.words(2)], in2, in2); }
    else if (depth > 0 && more < 0.6) list(w, pick(w.r, [bullet('-'), bullet('*'), bullet('+'), numbered('.'), task('-')]), unit, depth - 1, false, in2, rich);
  }
};
const bullet = (c: string) => () => `${c} `;
const numbered = (d: string, from = 1, step = 1) => (i: number) => `${from + i * step}${d} `;
const task = (c: string) => (i: number) => `${c} [${i % 3 === 1 ? 'x' : i % 3 === 2 ? 'X' : ' '}] `;

const KINDS: Record<string, (w: Writer) => void> = {
  paragraph: (w) => w.leaf([w.inline()]),
  wrapped: (w) => w.leaf([w.inline(), w.words(3), w.inline()]),
  breaks: (w) => w.leaf([`${w.words(2)}  `, `${w.words(2)}\\`, w.words(2)]),
  // No Markdown says a line break in a heading, so none is put in one.
  heading: (w) => w.leaf([pick(w.r, [() => `## ${w.inline().replace('<br>', ' ')}`, () => `# ${w.words(2)} ##`, () => `#   ${w.words(2)}`])()]),
  setext: (w) => w.leaf([w.words(2), pick(w.r, ['===', '---'])]),
  star: (w) => list(w, bullet('*'), '  ', 2, w.r() < 0.3),
  plus: (w) => list(w, bullet('+'), '    ', 2, false),
  dash: (w) => list(w, bullet('-'), pick(w.r, ['  ', '    ', '\t']), 2, w.r() < 0.3),
  padded: (w) => list(w, () => '-   ', '    ', 1, false),
  dot: (w) => list(w, numbered('.'), '   ', 1, w.r() < 0.2),
  paren: (w) => list(w, numbered(')'), '   ', 1, false),
  allOne: (w) => list(w, numbered('.', 1, 0), '   ', 0, false),
  fromFive: (w) => list(w, numbered('.', 5), '   ', 0, false),
  tasks: (w) => list(w, task(pick(w.r, ['-', '*'])), '    ', 2, false),
  mixedMarks: (w) => { list(w, bullet('*'), '  ', 0, false); list(w, bullet('-'), '  ', 0, false); list(w, bullet('+'), '  ', 0, false); },
  listThenTasks: (w) => { const c = pick(w.r, ['-', '*']); list(w, bullet(c), '  ', 0, false, '', false); list(w, task(pick(w.r, [c, '-'])), '  ', 0, false, '', false); },
  tasksThenList: (w) => { list(w, task('-'), '  ', 0, false, '', false); list(w, bullet('-'), '  ', 0, false, '', false); },
  tableTight: (w) => { w.leaf([`|${w.w()}|${w.w()}|`]); w.lines.push('|---|:-:|'); for (let i = 0; i < 3; i++) w.leaf([`|${w.w()}|\`${w.w()}  ${w.w()}\`|`]); },
  tableAligned: (w) => { w.leaf([`| ${w.w()}   | ${w.words(1)} |`]); w.lines.push('|:-------|------:|'); for (let i = 0; i < 3; i++) w.leaf([`| ${w.words(1)}    |    ${w.w()} \\| ${w.w()} |`]); },
  fence: (w) => w.leaf(['```js', `let  ${w.w()} = 1`, `\t${w.w()}   `, '', '', w.w(), '```']),
  tilde: (w) => w.leaf(['~~~', w.w(), `  ${w.w()}`, '~~~']),
  indented: (w) => w.leaf([`    ${w.w()}`, `      ${w.w()}  ${w.w()}`]),
  quote: (w) => { w.leaf([w.inline(), w.words(2)], '> ', w.r() < 0.3 ? '' : '> '); w.lines.push('>'); w.leaf([w.inline()], '> '); },
  quoteList: (w) => { w.leaf([w.words(2)], '> '); w.lines.push('>'); list(w, bullet('*'), '  ', 1, false, '> ', false); },
  callout: (w) => w.leaf([`[!note] ${w.words(2)}`, w.words(2)], '> ', '> '),
  // Written as they are, and no words of their own: what stands beside them must not be taken for them.
  htmlImage: (w) => { w.lines.push(`<img src="pics/${w.h()}.png" width="200" alt="A">`); },
  image: (w) => { w.lines.push(`![${w.h()}](pics/dot.png "Title")`); },
  embed: (w) => { w.lines.push('![[Rich embed]]'); },
  longFence: (w) => w.leaf(['````md', '```js', w.w(), '```', '````']),
  math: (w) => w.leaf(['$$', w.w(), '$$']),
  rule: (w) => w.leaf([pick(w.r, ['***', '---', '___', '* * *'])]),
  comment: (w) => { w.lines.push(`<!-- ${w.h()}  a comment -->`); },
  longComment: (w) => { w.lines.push('<!--', `  ${w.h()}`, '-->'); },
  details: (w) => { w.leaf(['<details>', `<summary>${w.w()}</summary>`]); w.lines.push(''); w.leaf([w.inline()]); w.lines.push('', '</details>'); },
  div: (w) => w.leaf(['<div align="center">', `  <b>${w.w()}</b> ${w.w()}`, '</div>']),
  reference: (w) => { w.leaf([`${w.w()} [${w.w()}][r${w.id.n}] ${w.w()}`]); w.lines.push('', `[r${w.id.n - 1}]: https://example.com/${w.h()} "Ref"`); },
};

/** What the kinds above leave out: definitions, blocks with several blocks in them, tables without outer bars, pictures written as HTML. */
const MORE: Record<string, (w: Writer) => void> = {
  footnote: (w) => w.leaf([`[^1]: ${w.words(2)}`]),
  calloutFull: (w) => { w.leaf([`[!note] ${w.words(2)}`, w.inline()], '> ', '> '); w.lines.push('>'); w.leaf([w.inline()], '> '); w.lines.push('>'); w.leaf([w.words(1)], '> * '); w.leaf([w.inline()], '> * '); },
  tableBare: (w) => { w.leaf([`${w.w()} | ${w.w()}`]); w.lines.push('---|---'); for (let i = 0; i < 2; i++) w.leaf([`${w.w()} | ${w.w()} <!-- ${w.h()} -->`]); },
  twoImages: (w) => { w.lines.push(`<img src="pics/${w.h()}.png" width="200">`, '', `<img src="pics/${w.h()}.png" width="300">`); },
  imageInText: (w) => w.leaf([`${w.w()} <img src="pics/${w.h()}.png" width="50"> ${w.w()}`]),
  tagged: (w) => w.leaf([`${w.w()} <kbd>${w.w()}</kbd> ${w.w()} <!-- ${w.h()} --> \`${w.w()}   ${w.w()}\``]),
  taggedList: (w) => { const c = pick(w.r, ['- ', '* ', '1. ', '- [ ] ']), deep = c === '1. ' ? '   ' : pick(w.r, ['  ', '    ']); w.leaf([w.inline()], c); w.leaf([`${w.w()} <kbd>${w.w()}</kbd>`], deep + c); w.leaf([w.inline()], deep + c); w.leaf([w.inline()], c.replace('1', '2')); },
  // Two short paragraphs with something hidden between them, and a longer list below: what a move of the list passes over.
  hiddenBetween: (w) => { w.leaf([w.w()]); w.lines.push('', pick(w.r, [`<!-- ${w.h()} -->`, `<div align="center" title="${w.h()}">`, '</details>', `[${w.h()}]: https://example.com/y`]), ''); w.leaf([w.w()]); w.lines.push(''); w.leaf([w.words(3)], '- [ ] '); w.leaf([w.words(3)], '- [ ] '); },
  taggedTwo: (w) => { w.leaf([w.words(2)]); w.lines.push(''); w.leaf([`<kbd>${w.w()}</kbd> ${w.words(3)} <span title="${w.h()}">${w.words(2)}</span> ${w.w()}`]); },
  commentInList: (w) => { w.leaf([w.words(2)], '- '); w.lines.push(`<!-- ${w.h()} -->`); w.leaf([w.words(2)], '- '); },
};
export const ALL_KINDS = [...Object.keys(KINDS), ...Object.keys(MORE)];

/** One kind for each sort of block there is, for tests that take every two of them. */
export const SORTS = ['paragraph', 'wrapped', 'heading', 'star', 'dash', 'dot', 'tasks', 'tableTight', 'fence', 'tilde', 'indented', 'longFence', 'quote', 'quoteList', 'callout', 'math', 'details', 'div', 'htmlImage', 'comment'];
/** A note with one block of each of `kinds`, in order. */
export function noteOf(r: Rng, kinds: string[]): Note {
  const id = { n: 0 };
  const blocks = kinds.map((kind) => { const w = new Writer(r, id); KINDS[kind]!(w); return { kind, lines: w.lines, leaves: w.leaves, gap: 1 }; });
  return { blocks, eol: '\n', tail: '\n', front: '' };
}

export function makeNote(r: Rng, kinds = Object.keys(KINDS)): Note {
  const id = { n: 0 }, blocks: Block[] = [];
  const n = 3 + Math.floor(r() * 7);
  for (let i = 0; i < n; i++) {
    const kind = i === n - 1 && !blocks.some((b) => b.leaves.length) ? 'paragraph' : pick(r, kinds);
    const w = new Writer(r, id);
    (KINDS[kind] ?? MORE[kind])!(w);
    blocks.push({ kind, lines: w.lines, leaves: w.leaves, gap: pick(r, [1, 1, 1, 1, 2, 3]) });
  }
  // A heading right above its text, with no blank line between.
  blocks.forEach((b, i) => { if (b.kind === 'heading' && blocks[i + 1]?.kind === 'paragraph' && r() < 0.5) b.gap = 0; });
  return { blocks, eol: r() < 0.2 ? '\r\n' : '\n', tail: pick(r, ['\n', '\n', '\n', '', '\n\n']), front: r() < 0.3 ? '---\ntitle:   "A note"\ntags: [a,  b]\n---\n' : '' };
}

/** The note's body as lines, and the line range of every smallest block, in order. */
export function layOut(note: Note): { lines: string[]; leaves: Array<[number, number]>; body: string } {
  const lines: string[] = [], leaves: Array<[number, number]> = [];
  note.blocks.forEach((b, i) => {
    for (const [from, to] of b.leaves) leaves.push([lines.length + from, lines.length + to]);
    lines.push(...b.lines);
    if (i < note.blocks.length - 1) for (let k = 0; k < b.gap; k++) lines.push('');
  });
  return { lines, leaves, body: lines.join(note.eol) + note.tail.replace(/\n/g, note.eol) };
}

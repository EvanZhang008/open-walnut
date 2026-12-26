/**
 * Every word of a table's source is drawn (web/src/utils/markdown-table-words.ts).
 *
 * GFM leaves out what a row holds beyond the header's columns. A person who quotes a table and types on at
 * the end of its last line had those words stored and drawn nowhere (2026-12-26). The class test at the end
 * puts words at every place of random tables and reads every word back, whole and while the text streams.
 */
import { describe, it, expect } from 'vitest';
import { marked } from 'marked';
import { markdownToRichHtml, renderMarkdownWithRefs, renderNoteMarkdown } from '@/utils/markdown';

const HEAD = '| alfa | bravo |';
const SEP = '| --- | --- |';
const ROW = '| carl | delta |';
/** Words with no space between them, as Chinese is written. */
const CJK = '\u6211\u7684\u8bdd\u5728\u8fd9\u91cc';

const SURFACES = [['a message', renderMarkdownWithRefs], ['a note', renderNoteMarkdown], ['copied as rich text', markdownToRichHtml]] as const;
const text = (html: string) => html.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]*>/g, ' ').replace(/&#124;/g, '|');
const flat = (html: string) => html.replace(/\n/g, '');
/** The rows' cells, and what is drawn after the table. */
function read(html: string): { rows: string[][]; after: string } {
  const [table = '', after = ''] = flat(html).split('</table>');
  const rows = [...table.matchAll(/<tr>(.*?)<\/tr>/g)].map((r) => [...r[1]!.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((c) => text(c[1]!).trim()));
  return { rows, after: text(after.replace(/<br\s*\/?>/g, ' / ')).trim() };
}

describe.each(SURFACES)('words outside a table\'s bars, in %s', (_, render) => {
  it.each([
    ['on the separator line', `${HEAD}\n${SEP}my answer here`, [['alfa', 'bravo']], 'my answer here'],
    ['on the separator line, with a space', `${HEAD}\n${SEP} my answer`, [['alfa', 'bravo']], 'my answer'],
    ['on the separator line, with rows under it', `${HEAD}\n${SEP}my answer\n${ROW}`, [['alfa', 'bravo'], ['carl', 'delta']], 'my answer'],
    ['on the separator line, with a bar in them', `${HEAD}\n${SEP}this | that\n${ROW}`, [['alfa', 'bravo'], ['carl', 'delta']], 'this | that'],
    ['on the separator line, Chinese', `${HEAD}\n${SEP}${CJK}\n${ROW}`, [['alfa', 'bravo'], ['carl', 'delta']], CJK],
    ['before the separator', `${HEAD}\nmy answer ${SEP}\n${ROW}`, [['alfa', 'bravo'], ['carl', 'delta']], 'my answer'],
    ['on the separator of a second quoted table', `${HEAD}\n${SEP}\n${ROW}\n${SEP}my answer`, [['alfa', 'bravo'], ['carl', 'delta'], ['---', '---']], 'my answer'],
    ['after the last row', `${HEAD}\n${SEP}\n${ROW}my answer`, [['alfa', 'bravo'], ['carl', 'delta']], 'my answer'],
    ['after the last row, with a bar in them', `${HEAD}\n${SEP}\n${ROW}this | that`, [['alfa', 'bravo'], ['carl', 'delta']], 'this | that'],
    ['before a row', `${HEAD}\n${SEP}\nmy answer ${ROW}`, [['alfa', 'bravo'], ['carl', 'delta']], 'my answer'],
    ['at both ends of a row', `${HEAD}\n${SEP}\nfirst ${ROW} last`, [['alfa', 'bravo'], ['carl', 'delta']], 'first / last'],
  ])('%s', (_name, source, rows, after) => {
    expect(read(render(source))).toEqual({ rows, after });
  });

  it('more cells than the header stand in the last cell, bars and all', () => {
    expect(read(render(`${HEAD}\n${SEP}\n| one | two | three | four |`)).rows[1]).toEqual(['one', 'two | three | four']);
    expect(read(render('alfa | bravo\n--- | ---\none | two | three')).rows[1]).toEqual(['one', 'two | three']);
  });

  it('a table after a line of text, in a quote and in a list', () => {
    const intro = render(`intro\n${HEAD}\n${SEP}my answer\n${ROW}`);
    expect(flat(intro)).toMatch(/<p>intro<\/p>\s*<table>/);
    expect(read(intro).after).toBe('my answer');
    expect(read(render(`> ${HEAD}\n> ${SEP}my answer`)).after).toBe('my answer');
    expect(read(render(`- item\n  ${HEAD}\n  ${SEP}my answer`)).after).toBe('my answer');
  });

  it('the line after the words goes on with them, not with the table', () => {
    const { rows, after } = read(render(`${HEAD}\n${SEP}my answer\nand more of it`));
    expect(rows).toEqual([['alfa', 'bravo']]);
    expect(after).toMatch(/^my answer\s+and more of it$/);
  });
});

describe('what marked reads whole stays as marked draws it', () => {
  it.each([
    ['a plain table', `${HEAD}\n| :-- | --: |\n${ROW}\n\nnext`],
    ['a short row', `${HEAD}\n${SEP}\n| carl |`],
    ['empty cells past the last column', `${HEAD}\n${SEP}\n| carl | delta | | |`],
    ['an escaped bar', `${HEAD}\n${SEP}\n| carl \\| cora | delta |`],
    ['a line of words under a table', `${HEAD}\n${SEP}\n${ROW}\nwords`],
    ['a separator of another width', `${HEAD}\n| --- | --- | --- |\n${ROW}`],
    ['a separator with one more dash cell', `${HEAD}\n${SEP} ---\n${ROW}`],
    ['a table in code', `\`\`\`\n${HEAD}\n${SEP}my answer\n\`\`\``],
    ['a table in indented code', `    ${HEAD}\n    ${SEP}my answer`],
    ['a list line under bars', `a | b\n- | --- | --- | c`],
  ])('%s', (_name, source) => {
    // The token's own type: a table with words under it is never made of these.
    expect(marked.lexer(source).map((t) => t.type)).not.toContain('tableWords');
    expect(marked.lexer(source).map((t) => t.raw).join('')).toBe(source);
  });
});

/** Small seeded generator, so a failure names the text that shows it again. */
function random(seed: number): (n: number) => number {
  let s = seed;
  return (n) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
}

function randomTable(seed: number): { source: string; words: string[] } {
  const pick = random(seed);
  const words: string[] = [];
  const word = () => { const w = `${pick(4) ? 'w' : CJK}${seed}x${words.length}z`; words.push(w); return w; };
  const columns = 1 + pick(4);
  const open = pick(4) > 0;
  const close = open || columns === 1 || pick(2) > 0;
  const line = (cells: string[]) => `${open || columns === 1 ? '| ' : ''}${cells.join(' | ')}${close ? ' |' : ''}`;
  const outside = () => (pick(3) ? word() : `${word()} | ${word()}`);
  const loosen = (l: string) => { const at = pick(6); return at === 0 ? `${l}${outside()}` : at === 1 ? `${l} ${outside()}` : at === 2 ? `${word()} ${l}` : at === 3 ? `${word()}${l}${word()}` : l; };
  const lines = [line(Array.from({ length: columns }, word)), line(Array.from({ length: columns }, () => ['---', ':--', '--:', '-'][pick(4)]!))];
  for (let i = pick(4); i > 0; i--) {
    lines.push(pick(5) ? line(Array.from({ length: Math.max(1, columns + pick(4) - 1) }, word)) : line(Array.from({ length: columns }, () => '---')));
  }
  const all = lines.map(loosen);
  if (!pick(3)) all.unshift(word());
  if (!pick(3)) all.push(word());
  if (!pick(4)) all.push('', word());
  const lead = ['', '', '> ', '  '][pick(4)]!;
  return { source: all.map((l) => lead + l).join('\n'), words };
}

describe('no word of a table is dropped', () => {
  it.each(SURFACES)('words at every place of 1500 random tables, in %s', (_, render) => {
    const lost: string[] = [];
    for (let seed = 1; seed <= 1500; seed++) {
      const { source, words } = randomTable(seed);
      const drawn = text(render(source));
      const gone = words.filter((w) => !drawn.includes(w));
      if (gone.length) lost.push(`${gone.join(', ')} of:\n${source}`);
    }
    expect(lost.slice(0, 3)).toEqual([]);
  });

  it('nor while the text streams, one character at a time', () => {
    const lost: string[] = [];
    for (let seed = 1; seed <= 60; seed++) {
      const { source, words } = randomTable(seed);
      for (let n = 1; n <= source.length; n++) {
        const soFar = source.slice(0, n);
        const drawn = text(renderMarkdownWithRefs(soFar));
        const gone = words.filter((w) => soFar.includes(w) && !drawn.includes(w));
        if (gone.length) lost.push(`${gone.join(', ')} of:\n${soFar}`);
      }
    }
    expect(lost.slice(0, 3)).toEqual([]);
  });

  it('a block\'s raw is the source it was read from, end to end', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { source } = randomTable(seed);
      expect(marked.lexer(source).map((t) => t.raw).join('')).toBe(source);
    }
  });
});

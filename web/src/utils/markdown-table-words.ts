/**
 * Every word of a table is drawn, also the ones written outside its bars.
 *
 * A row holds as many cells as the header; GFM leaves the rest of the line out, and marked does as GFM
 * says. A person who quotes a table and types on at the end of its last line (`| 1 | 2 |my answer`, or
 * `| --- | --- |my answer` when a second quoted table follows the first) wrote words that were stored and
 * on no page (2026-12-26). So, on both marked instances (utils/markdown.ts):
 *
 *   words after a line's last bar, or before its first   text under the table, in the order written
 *   the same on the separator line                       the table draws, where it was raw bars before
 *   more cells than the header has                       the rest stands in the last cell, bars and all
 *                                                        (an unescaped bar inside code makes one too many)
 *
 * Added on marked's own rules, not in place of them: the source is written again as a table that GFM reads
 * whole, and marked's tokenizer reads that. A table with nothing left over goes to marked untouched.
 */
import { Tokenizer, type MarkedExtension, type Token, type Tokens } from 'marked';

const DASH_CELL = /^ *:?-+:? *$/;
/** A separator's own cells, with what stands before the first bar and after the last. */
const SEPARATOR = /^([^|]*)((?:\| *:?-+:? *)+\|)(.*)$/;
/** A line that starts another block is no row, and its first characters are no words before a bar. */
const OTHER_BLOCK = /^ {0,3}(?:>|#{1,6}(?:\s|$)|[*+-]\s|\d{1,9}[.)]\s|`{3}|~{3})|^(?: {4}| {0,3}\t)/;

/** Where a line's bars are; an escaped one is a character of its cell, as marked counts it. */
function barsOf(line: string): number[] {
  const at: number[] = [];
  let slashes = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && slashes % 2 === 0) at.push(i);
    slashes = line[i] === '\\' ? slashes + 1 : 0;
  }
  return at;
}

const opensWithBar = (line: string) => line.trimStart().startsWith('|');

/** How many cells marked reads in a line: a blank one at either end is the bar's own side. */
function cellCount(line: string): number {
  const bars = barsOf(line);
  if (!bars.length) return 1;
  const first = line.slice(0, bars[0]).trim() ? 1 : 0;
  const last = line.slice(bars[bars.length - 1]! + 1).trim() ? 1 : 0;
  return bars.length - 1 + first + last;
}

/** One row as marked reads it whole, and the words of it that stand outside the table. */
function wholeRow(line: string, columns: number, barred: boolean): { row: string; words: string[] } {
  if (cellCount(line) <= columns) return { row: line, words: [] };
  const bars = barsOf(line);
  const words: string[] = [];
  const opens = barred || opensWithBar(line);
  // The bar that closes the last column.
  const close = bars[opens ? columns : columns - 1];
  if (opens) words.push(line.slice(0, bars[0]));
  let row = opens ? line.slice(bars[0]) : line;
  const rest = close === undefined ? '' : line.slice(close + 1);
  if (rest.trim()) {
    const kept = line.slice(opens ? bars[0] : 0, close);
    if (opens && line.slice(bars[bars.length - 1]! + 1).trim()) {
      words.push(rest);
      row = `${kept}|`;
    } else {
      const more = rest.replace(/[\s|]+$/, '');
      // Escaped, each bar is a character of the last cell. Nothing but bars: no words to keep.
      if (more) row = `${kept}\\|${barsOf(more).reduceRight((s, i) => `${s.slice(0, i)}\\${s.slice(i)}`, more)} |`;
    }
  }
  return { row, words: words.filter((w) => w.trim()) };
}

interface TableRead { raw: string; source: string; words: string[] }

/** A header over a separator with words outside its bars: a table to the writer, no table to GFM. */
function looseTable(src: string): TableRead | null {
  const head = /^ {0,3}(?! )([^\n]*\|[^\n]*)\n {0,3}([^\n]*)(?:\n|$)/.exec(src);
  if (!head) return null;
  const parts = SEPARATOR.exec(head[2]!);
  if (!parts || OTHER_BLOCK.test(head[2]!)) return null;
  let [, before, cells, after] = parts as unknown as [string, string, string, string];
  if (DASH_CELL.test(before)) [before, cells] = ['', before + cells];
  if (DASH_CELL.test(after)) return null;
  const words = [before, after].filter((w) => w.trim());
  const columns = cellCount(cells);
  if (!words.length || cellCount(head[1]!) !== columns) return null;
  const barred = opensWithBar(head[1]!);
  const rows: string[] = [];
  let raw = head[0];
  while (raw.length < src.length) {
    const end = src.indexOf('\n', raw.length);
    const line = src.slice(raw.length, end < 0 ? src.length : end);
    // Only a line written as a row: the writer's next line goes on with the words, not with the table.
    if (OTHER_BLOCK.test(line) || !(barred ? opensWithBar(line) : barsOf(line).length)) break;
    const read = wholeRow(line, columns, barred);
    rows.push(read.row);
    words.push(...read.words);
    raw += end < 0 ? line : `${line}\n`;
  }
  return { raw, source: [head[1]!, cells, ...rows].join('\n'), words };
}

/** A table of marked's whose rows hold more than its columns, or null when nothing is left over. */
function overfullTable(raw: string): TableRead | null {
  const [head, separator, ...body] = raw.replace(/\n+$/, '').split('\n') as [string, string, ...string[]];
  const columns = cellCount(head);
  if (cellCount(separator) !== columns) return null;
  const words: string[] = [];
  const rows = body.map((line) => {
    const read = wholeRow(line, columns, opensWithBar(head));
    words.push(...read.words);
    return read.row;
  });
  if (rows.every((row, i) => row === body[i])) return null;
  return { raw, source: [head, separator, ...rows].join('\n'), words };
}

/** Where a table that marked does not see starts inside a paragraph, or -1. Reads that paragraph only. */
function looseTableIn(src: string): number {
  const blank = src.search(/\n[ \t]*(?:\n|$)/);
  const end = blank < 0 ? src.length : blank;
  for (let at = src.indexOf('\n') + 1; at > 0 && at < end; at = src.indexOf('\n', at) + 1) {
    if (looseTable(src.slice(at))) return at;
  }
  return -1;
}

const TABLE_WORDS = 'tableWords';

export const tableWordsExtension: MarkedExtension = {
  // `false` hands the text to marked's own rule, which is right for every table with nothing left over.
  tokenizer: {
    table(src) {
      const cap = this.rules.block.table.exec(src);
      const read = cap ? overfullTable(cap[0]) : looseTable(src);
      if (!read) return false;
      const table = Tokenizer.prototype.table.call(this, read.source) as Tokens.Table | undefined;
      if (!table) return false;
      table.raw = read.raw;
      if (!read.words.length) return table;
      const text = read.words.map((w) => w.trim()).join('\n');
      const under: Tokens.Paragraph = { type: 'paragraph', raw: text, text, tokens: this.lexer.inline(text) };
      return { type: TABLE_WORDS, raw: read.raw, tokens: [table, under] } as unknown as Tokens.Table;
    },
    // marked ends a paragraph only at a table it knows.
    paragraph(src) {
      const at = looseTableIn(src);
      return at > 0 ? Tokenizer.prototype.paragraph.call(this, src.slice(0, at)) as Tokens.Paragraph | undefined : false;
    },
  },
  extensions: [{
    name: TABLE_WORDS,
    childTokens: ['tokens'],
    renderer(token) { return this.parser.parse(token.tokens as Token[]); },
  }],
};

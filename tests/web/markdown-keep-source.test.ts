/**
 * Saving from the WYSIWYG editor keeps the file's own bytes on every line the user
 * did not edit. The 2026-11-07 review: one typed sentence in a 153-line note
 * changed 24 other lines (`|---|` became `| --- |`, `#` became `\#`, `~` became
 * `\~`, a blank line went, the final newline went). `normalized` below is what the
 * serializer makes of `original`; `current` is that plus the user's edit.
 */
import { describe, it, expect } from 'vitest';
import { typedOverSource, withLineEnds } from '../../web/src/utils/markdown-copy-source';
import { keepUntouchedSource } from '../../web/src/utils/markdown-keep-source';

const original = [
  '# Ledger', '', '| # | Problem |', '|---|---|', '| 1 | `~/.codex/config` drift |', '',
  'Rule: a row is Proven only with a test.', '', '', '- one', '- two', '',
].join('\n');
const normalized = [
  '# Ledger', '', '| \\# | Problem |', '| --- | --- |', '| 1 | `~/.codex/config` drift |', '',
  'Rule: a row is Proven only with a test.', '', '- one', '- two',
].join('\n');

describe('keepUntouchedSource', () => {
  it('an untouched document is the original bytes', () => {
    expect(keepUntouchedSource(original, normalized, normalized)).toBe(original);
  });

  it('one typed sentence changes that line only', () => {
    const current = normalized.replace('only with a test.', 'only with a test. Checked by hand.');
    const kept = keepUntouchedSource(original, normalized, current);
    expect(kept).toBe(original.replace('only with a test.', 'only with a test. Checked by hand.'));
  });

  it('an edit inside a line the serializer also rewrote keeps the edit and the rest of the line', () => {
    const current = normalized.replace('| \\# | Problem |', '| \\# | Problems |');
    const kept = keepUntouchedSource(original, normalized, current);
    expect(kept.split('\n')[2]).toBe('| # | Problems |');
    expect(kept.split('\n')[3]).toBe('|---|---|');
  });

  it('a new block and a deleted block both land, the rest stays byte for byte', () => {
    const current = normalized.replace('- one\n- two', '- one\n- two\n- three').replace('# Ledger\n\n', '# Ledger\n\nIntro.\n\n');
    const kept = keepUntouchedSource(original, normalized, current);
    expect(kept).toContain('Intro.');
    expect(kept).toContain('- three');
    expect(kept).toContain('|---|---|');
    expect(kept.endsWith('\n')).toBe(true);
  });

  it('a file with CRLF line ends keeps them, and one with both kinds keeps each where it was', () => {
    const current = normalized.replace('only with a test.', 'only with a test. Checked by hand.').replace('- two', '- two\n- three');
    const typed = (source: string): string => source.replace('only with a test.', 'only with a test. Checked by hand.').replace(/- two(\r?\n)/, (line, end: string) => `${line}- three${end}`);
    for (const source of [original.replaceAll('\n', '\r\n'), original.replaceAll('\n', '\r\n').replace('# Ledger\r\n', '# Ledger\n')]) {
      expect(keepUntouchedSource(source, normalized, current)).toBe(typed(source));
    }
  });

  it('the source view changes no line end of a line nobody typed in: of two or three kinds, a CR alone, blank lines last', () => {
    expect(withLineEnds('a\r\n\r\nb\r\nc\n\n', 'aZ\n\nb\nc\n\n')).toBe('aZ\r\n\r\nb\r\nc\n\n');
    expect(withLineEnds('a\rb\nc\n\nend\n', 'a\nb\nc\n\nendX\n')).toBe('a\rb\nc\n\nendX\n');
    let s = 11;
    const upTo = (n: number): number => { s = (s * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((s / 2_147_483_648) * n); };
    for (let i = 0; i < 5_000; i++) {
      // A line each of its own, so that it is plain which one is which; a blank one only last, where the two were mixed up.
      const lines = Array.from({ length: 1 + upTo(6) }, (_, k) => ({ text: `line ${k}`, end: ['\n', '\r\n', '\r'][upTo(3)] }));
      for (let blank = upTo(3); blank > 0; blank--) lines.push({ text: '', end: ['\n', '\r\n'][upTo(2)] });
      const source = lines.map((l) => l.text + l.end).join('');
      const view = source.replace(/\r\n?/g, '\n'), at = upTo(6);
      const got = withLineEnds(source, view.replace(`line ${at}\n`, `line ${at} typed\n`));
      const ends = (text: string): string[] => text.match(/\r\n|\r|\n/g) ?? [];
      const untouched = (_: string, k: number): boolean => k !== at;
      expect(ends(got).filter(untouched), JSON.stringify(source)).toEqual(ends(source).filter(untouched));
      expect(got.replace(/\r\n?/g, '\n')).toBe(view.replace(`line ${at}\n`, `line ${at} typed\n`));
    }
  });

  it('a file the serializer leaves alone is written as the editor has it', () => {
    expect(keepUntouchedSource('a\n', 'a\n', 'a b\n')).toBe('a b\n');
  });
});

describe('typedOverSource, for the copy of a page that is gone', () => {
  it('a tenth item, which moves the numbers above it in, is no change to them', () => {
    const items = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i + 1));
    const source = `${items(9, (i) => `${i}) item ${i}`).join('\n')}\n`;
    const spelled = items(9, (i) => `${i}. item ${i}`).join('\n');
    const current = items(10, (i) => `${i < 10 ? ' ' : ''}${i}. item ${i}`).join('\n');
    expect(typedOverSource(source, spelled, current)).toBe(`${source}10) item 10\n`);
  });
});

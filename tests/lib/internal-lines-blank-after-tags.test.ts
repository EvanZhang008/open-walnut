import { describe, expect, it } from 'vitest';
import { stripInternalLines } from '../../src/lib/internal-lines.js';

// A reply that is nothing but version tags and blank lines once the tags are cut used to throw
// (every scan of the report walked down to the first line with words, -1 when there is none).
// The guard covers the whole class: every mix of version tags, spaces, blank lines and a card line,
// streamed or not, and the same with a thread's line or a field name that makes the scan run.
// A version tag never shows, also when a card line taken off first left it at a line's end.
const PIECES = ['[v16908844] ', '[v16908844]', ' ', '', '\r', '\t', '[va1b2c3d4] '];
const CARD = '<walnut-card thread="th-1a2b3c4d5e6f" state="answered" latest="beds dug"/>';
const TAILS = ['', `\n${CARD}`, ` ${CARD}`, '\nth-0a1b2c3d4e5f', '\nFOR_USER_', '\n- th-0a1b2c3d4e5f: working'];
const TAG = /\[v[0-9a-f]{8}\]/u;
// A tag on a tab-indented line is in an indented code block: code is shown as written.
const IN_CODE = /(^|\n)\t[^\n]*\[v[0-9a-f]{8}\]/u;

function mixes(): string[] {
  const out: string[] = [];
  for (const a of PIECES) for (const b of PIECES) for (const sep of ['', '\n', '\n\n']) for (const tail of TAILS) {
    out.push(a + sep + b + tail);
    out.push(`${CARD}\n${a}${sep}${b}`);
  }
  return out;
}

describe('stripInternalLines on a reply that is blank once its version tags are cut', () => {
  it('never throws and never shows a version tag, streamed or not, for any mix of tags, spaces, blank lines and card lines', () => {
    for (const text of mixes()) {
      for (const streaming of [false, true]) {
        const label = JSON.stringify({ text, streaming });
        let shown = '';
        expect(() => { shown = stripInternalLines(text, streaming); }, label).not.toThrow();
        if (!IN_CODE.test(text)) expect(shown, label).not.toMatch(TAG);
      }
    }
  });

  it('a reply of version tags and blank lines reads as empty, as on the phone', () => {
    expect(stripInternalLines('[v16908844] ')).toBe('');
    expect(stripInternalLines('[v16908844] \n')).toBe('');
    expect(stripInternalLines('[v16908844] \n\n[v16908844] ', true)).toBe('');
  });

  it('a version tag before a card line alone reads as empty', () => {
    expect(stripInternalLines(`[v16908844] \n${CARD}`)).toBe('');
    expect(stripInternalLines(`${CARD}\n[v16908844] `)).toBe('');
  });

  it('words after the tag are kept as before', () => {
    expect(stripInternalLines('[v16908844] The beds are dug.')).toBe('The beds are dug.');
  });
});

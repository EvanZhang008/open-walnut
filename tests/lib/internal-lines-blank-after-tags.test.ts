import { describe, expect, it } from 'vitest';
import { stripInternalLines } from '../../src/lib/internal-lines.js';

// A reply that is nothing but version tags and blank lines once the tags are cut used to throw
// (every scan of the report walked down to the first line with words, -1 when there is none).
// The guard covers the whole class: every mix of version tags, spaces and blank lines, streamed or not,
// and the same with a thread's line or a field name that makes the scan run.
const PIECES = ['[v16908844] ', '[v16908844]', ' ', '', '\r', '\t', '[va1b2c3d4] '];
const TAILS = ['', '\nth-0a1b2c3d4e5f', '\nFOR_USER_', '\n- th-0a1b2c3d4e5f: working'];

function mixes(): string[] {
  const out: string[] = [];
  for (const a of PIECES) for (const b of PIECES) for (const sep of ['', '\n', '\n\n']) for (const tail of TAILS) out.push(a + sep + b + tail);
  return out;
}

describe('stripInternalLines on a reply that is blank once its version tags are cut', () => {
  it('never throws, streamed or not, for any mix of tags, spaces and blank lines', () => {
    for (const text of mixes()) {
      for (const streaming of [false, true]) {
        expect(() => stripInternalLines(text, streaming), JSON.stringify({ text, streaming })).not.toThrow();
      }
    }
  });

  it('a reply of one version tag and a space reads as blank', () => {
    expect(stripInternalLines('[v16908844] ').trim()).toBe('');
    expect(stripInternalLines('[v16908844] \n\n[v16908844] ', true).trim()).toBe('');
  });

  it('words after the tag are kept as before', () => {
    expect(stripInternalLines('[v16908844] The beds are dug.')).toBe('The beds are dug.');
  });
});

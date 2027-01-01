/** The line diff a save's merge runs on (web/src/utils/line-diff.ts) gives the parts the diff library gives. */
import { describe, expect, it, vi } from 'vitest';
import * as library from 'diff';
import { diffArrays } from 'diff';
import { diffLineArrays } from '../../web/src/utils/line-diff';
import { keepUntouchedSource } from '../../web/src/utils/markdown-keep-source';

vi.mock('diff', async (original) => { const all = await original<typeof library>(); return { ...all, diffArrays: vi.fn(all.diffArrays) }; });

const random = (seed: number) => (): number => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff; return seed / 0x80000000; };
const plain = (parts: ReturnType<typeof diffArrays<string>> | ReturnType<typeof diffLineArrays>) => parts?.map((p) => [p.added ? '+' : p.removed ? '-' : '=', p.count, p.value]);

describe('a diff by lines', () => {
  it('has the parts of the library for any two texts, whichever of the equally short ones it could take', () => {
    for (let seed = 1; seed <= 4_000; seed++) {
      const r = random(seed), kinds = 1 + Math.floor(r() * 6), text = (most: number): string[] => Array.from({ length: Math.floor(r() * most) }, () => `line ${Math.floor(r() * kinds)}`);
      const before = text(24);
      // Half of the pairs are one text edited, the others have nothing to do with each other.
      const after = seed % 2 ? text(24) : before.flatMap((l) => (r() < 0.2 ? [] : r() < 0.2 ? [l, `line ${Math.floor(r() * kinds)}`] : [l]));
      expect(plain(diffLineArrays(before, after)), `seed ${seed}: ${JSON.stringify([before, after])}`).toEqual(plain(diffArrays(before, after)));
    }
  });

  it('has them for a long note whose every paragraph is spelled another way', () => {
    const lines = (spelled: (i: number) => string): string[] => Array.from({ length: 900 }, (_, i) => (i % 2 ? '' : spelled(i)));
    const before = lines((i) => `Paragraph ${i} is **bold**.`), after = lines((i) => (i % 14 ? `Paragraph ${i} is __bold__.` : `Paragraph ${i} is **bold**.`));
    after.splice(300, 3, '', '', 'one more');
    expect(plain(diffLineArrays(before, after))).toEqual(plain(diffArrays(before, after)));
  });

  it('compares a note in which thousands of lines are spelled another way, and asks the library nothing', () => {
    const lines = (mark: string): string[] => Array.from({ length: 6_000 }, (_, i) => (i % 4 === 3 ? '' : `${mark} item ${i}`));
    const [before, after] = [lines('*'), lines('-')];
    vi.mocked(diffArrays).mockClear();
    const parts = diffLineArrays(before, after)!;
    expect(vi.mocked(diffArrays)).not.toHaveBeenCalled();
    expect(parts.filter((p) => !p.added).flatMap((p) => p.value)).toEqual(before);
    expect(parts.filter((p) => !p.removed).flatMap((p) => p.value)).toEqual(after);
    expect(parts.filter((p) => p.added || p.removed).reduce((n, p) => n + p.count, 0), 'every line with words goes and comes, the blank ones stay').toBe(9_000);
  });

  it('gives up where the library does', () => {
    const before = ['a', 'b', 'c', 'd'], after = ['e', 'f', 'c', 'g'];
    for (let most = 0; most <= 8; most++) expect(plain(diffLineArrays(before, after, { maxEditLength: most })), `${most} edits`).toEqual(plain(diffArrays(before, after, { maxEditLength: most })));
  });

  it('is what the merge of a save runs on', () => {
    const note = (mark: string, typed = ''): string => Array.from({ length: 900 }, (_, i) => `Paragraph ${i} is ${mark}bold${mark}.${i === 5 ? typed : ''}`).join('\n\n');
    vi.mocked(diffArrays).mockClear();
    expect(keepUntouchedSource(note('__'), note('**'), note('**', ' Typed.'))).toBe(note('__', ' Typed.'));
    expect(vi.mocked(diffArrays), 'the library compares no lines').not.toHaveBeenCalled();
  });
});

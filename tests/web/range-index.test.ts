import { describe, expect, it } from 'vitest';
import { rangeIndex } from '@/utils/range-index';

/** The linear checks rangeIndex replaced in filePathsToHtml, the reference it must agree with. */
const holds = (ranges: [number, number][], at: number) => ranges.some(([s, e]) => at >= s && at < e);
const overlaps = (ranges: [number, number][], start: number, end: number) => ranges.some(([s, e]) => start < e && end > s);

describe('rangeIndex answers as the linear checks did', () => {
  it('on nested, overlapping, touching and empty ranges, in any order', () => {
    const ranges: [number, number][] = [[40, 45], [0, 30], [5, 10], [30, 31], [12, 12], [50, 80], [60, 61]];
    const index = rangeIndex(ranges);
    for (let at = -2; at < 90; at++) expect(index.holds(at), `holds ${at}`).toBe(holds(ranges, at));
    for (let start = -2; start < 90; start++) {
      for (let end = start; end < start + 12; end++) {
        expect(index.overlaps(start, end), `overlaps ${start}..${end}`).toBe(overlaps(ranges, start, end));
      }
    }
  });

  it('on random ranges', () => {
    let seed = 7;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    for (let round = 0; round < 50; round++) {
      const ranges = Array.from({ length: rand(20) }, (): [number, number] => { const s = rand(100); return [s, s + rand(15)]; });
      const index = rangeIndex(ranges);
      for (let i = 0; i < 100; i++) {
        const start = rand(120) - 5;
        const end = start + rand(10);
        expect(index.overlaps(start, end)).toBe(overlaps(ranges, start, end));
        expect(index.holds(start)).toBe(holds(ranges, start));
      }
    }
  });

  it('with no ranges', () => {
    expect(rangeIndex([]).holds(0)).toBe(false);
    expect(rangeIndex([]).overlaps(0, 10)).toBe(false);
  });
});

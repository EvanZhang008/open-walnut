/**
 * `diffArrays` of the diff library for arrays of strings: the same parts, in a fraction of the time. The
 * library makes two objects for each step it tries, some half a million for a long note whose every
 * paragraph is spelled another way than the editor spells it. Here each text is a number, and a step
 * leaves one bit: whether it came by an added line or a removed one.
 *
 * Among equally short differences the library's choice is kept (its order of trying, and which way it goes
 * when both are open), since what a save writes depends on it: tests/web/line-diff.test.ts holds the two equal.
 */
import { diffArrays } from 'diff';

export interface Part { value: string[]; count: number; added: boolean; removed: boolean }

/**
 * The bits grow with the square of the edits: at this many they are 25 MB, past it the library does it. A note of
 * 51,000 characters in tables and `*` lists differs from the editor's spelling of it in some 12,000 lines.
 */
const MOST_EDITS = 20_000;

export function diffLineArrays(before: string[], after: string[], options: { maxEditLength?: number } = {}): Part[] | undefined {
  const ids = new Map<string, number>();
  const numbered = (lines: string[]): Int32Array => Int32Array.from(lines, (l) => { let id = ids.get(l); if (id === undefined) ids.set(l, id = ids.size); return id; });
  const a = numbered(before), b = numbered(after), n = a.length, m = b.length;
  const most = Math.min(n + m, options.maxEditLength ?? Infinity);

  // reach[k + zero]: how many lines of `before` the best path on diagonal k has passed; -1: no path.
  // Whole numbers only below (no Infinity for "no bound yet"): the loop runs a million times for a long note.
  const zero = Math.min(most, MOST_EDITS) + 2;
  const reach = new Int32Array(2 * zero + 1).fill(-1);
  const cameByAdding: Uint8Array[] = [];
  const along = (old: number, k: number): number => { while (old < n && old - k < m && a[old] === b[old - k]) old++; return old; };

  let end = 0; // the diagonal the shortest path ends on
  let edits = 0;
  reach[zero] = along(0, 0);
  if (reach[zero]! < n || reach[zero]! < m) {
    let low = -n - m - 1, high = n + m + 1, found = false;
    while (!found) {
      if (++edits > most) return undefined;
      if (edits > MOST_EDITS) return diffArrays(before, after, { maxEditLength: most }) as Part[] | undefined;
      const adding = new Uint8Array((edits >> 3) + 1); // every second diagonal, a bit each
      cameByAdding.push(adding);
      for (let k = low > -edits ? low : -edits; k <= high && k <= edits; k += 2) {
        const at = k + zero, removed = reach[at - 1]!, added = reach[at + 1]!;
        reach[at - 1] = -1;
        const canAdd = added > k && added - k <= m && added >= 0;
        const canRemove = removed >= 0 && removed < n;
        if (!canAdd && !canRemove) { reach[at] = -1; continue; }
        let old = removed + 1;
        if (!canRemove || (canAdd && removed < added)) { old = added; const bit = (k + edits) >> 1; adding[bit >> 3]! |= 1 << (bit & 7); }
        let now = old - k;
        while (old < n && now < m && a[old] === b[now]) { old++; now++; }
        if (old >= n) {
          if (now >= m) { end = k; found = true; break; }
          if (k <= high) high = k - 1;
        }
        reach[at] = old;
        if (now >= m && k >= low) low = k + 1;
      }
    }
  }

  // The way back gives the steps, the way forth how far the lines were the same after each.
  const steps: boolean[] = [];
  for (let e = edits, k = end; e > 0; e--) { const bit = (k + e) >> 1, add = (cameByAdding[e - 1]![bit >> 3]! >> (bit & 7) & 1) === 1; steps.push(add); k += add ? 1 : -1; }
  const parts: Part[] = [];
  let x = 0, y = 0;
  const put = (count: number, added: boolean, removed: boolean): void => {
    if (!count) return;
    const last = parts[parts.length - 1];
    if (last && last.added === added && last.removed === removed) last.count += count; else parts.push({ value: [], count, added, removed });
  };
  const same = (): void => { const to = along(x, x - y); put(to - x, false, false); y += to - x; x = to; };
  same();
  for (const add of steps.reverse()) { if (add) y++; else x++; put(1, add, !add); same(); }
  x = 0; y = 0;
  for (const p of parts) {
    p.value = p.removed ? before.slice(x, x + p.count) : after.slice(y, y + p.count);
    if (!p.added) x += p.count;
    if (!p.removed) y += p.count;
  }
  return parts;
}

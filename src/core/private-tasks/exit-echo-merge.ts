/**
 * A text a service sent back, merged with the local text it was a masked copy of (sync-exit-mask.ts).
 *
 *   local     what Walnut keeps (his words)
 *   sent      exitMaskedText(local): what went out
 *   incoming  what came back: `sent`, maybe edited on the service
 *
 * The lines of `incoming` are diffed against `sent`. A line the service kept is given back as the local
 * line(s) it was masked from; a line the service added or changed is taken as it came; a line the service
 * removed is removed. `sent` is aligned with `local` the same way: a mask never adds a line, so a run of
 * sent lines between two lines both texts share stands for the local run between them, one line for one
 * when the counts agree, else as one block (a key masked lines and all).
 *
 * Null when that cannot be done safely: a block the service kept only in part or broke with a new line, a
 * masked line the service added or changed that is not the mask of exactly one local line, or texts too
 * long to diff here. The caller then keeps the local text and tells the user.
 */
import { CREDENTIAL_MASK } from '../credential-text.js';

/** The most cells a diff may fill (rows times columns of the part that differs). */
const MAX_DIFF_CELLS = 250_000;

/**
 * The pairs of equal lines of `a` and `b`, in order (a longest common subsequence); null past the bound. Of two
 * equally long answers, `laterInB` takes the later line of `b` for a line of `a` that `b` holds twice.
 */
function commonLines(a: readonly string[], b: readonly string[], laterInB = false): Array<[number, number]> | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  if (n * m > MAX_DIFF_CELLS) return null;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  if (n && m) {
    // lengths[i][j]: the longest common run of a[start+i..] and b[start+j..].
    const w = m + 1;
    const lengths = new Int32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lengths[i * w + j] = a[start + i] === b[start + j] ? lengths[(i + 1) * w + j + 1] + 1 : Math.max(lengths[(i + 1) * w + j], lengths[i * w + j + 1]);
      }
    }
    const at = (i: number, j: number): number => lengths[i * w + j];
    for (let i = 0, j = 0; i < n && j < m;) {
      // Later in b: a line of b no longest answer needs is passed over first, so a line of a pairs with its last match.
      if (laterInB && at(i, j + 1) === at(i, j)) j++;
      else if (a[start + i] === b[start + j]) { pairs.push([start + i, start + j]); i++; j++; }
      else if (at(i + 1, j) >= at(i, j + 1)) i++;
      else j++;
    }
  }
  for (let k = 0; k < a.length - endA; k++) pairs.push([endA + k, endB + k]);
  return pairs;
}

/** Each sent line's block: the local lines it stands for, and the sent lines of that block. */
interface Block { local: string[]; first: number; last: number }

/**
 * Each sent line's block, from an alignment of `sent` with `local`. The same count means no mask took a line, so each
 * sent line is the mask of the local line at its place. Otherwise the shared lines are the anchors, and each block is
 * checked: its local lines masked alone give its sent lines. Of the two ways to pair a line both texts hold twice
 * (one inside a masked key, one outside it), the one whose every block checks is taken; null when neither does.
 */
function blocksOf(sent: readonly string[], local: readonly string[], mask: (text: string) => string): Block[] | null {
  const single = (s: number, line: string): Block => ({ local: [line], first: s, last: s });
  if (sent.length === local.length) return local.map((line, i) => single(i, line));
  for (const laterInB of [false, true]) {
    const pairs = commonLines(sent, local, laterInB);
    if (!pairs) return null;
    const owner: Block[] = new Array(sent.length);
    let ok = true;
    let si = 0, li = 0;
    for (const [s, l] of [...pairs, [sent.length, local.length] as [number, number]]) {
      // The sent lines si..s stand for the local lines li..l.
      if (s === si && l > li) { ok = false; break; } // local lines no sent line stands for: never a mask's doing
      if (s > si) {
        const block: Block = { local: local.slice(li, l), first: si, last: s - 1 };
        if (mask(block.local.join('\n')) !== sent.slice(si, s).join('\n')) { ok = false; break; }
        if (s - si === l - li) for (let k = 0; k < s - si; k++) owner[si + k] = single(si + k, local[li + k]);
        else for (let k = si; k < s; k++) owner[k] = block;
      }
      if (s < sent.length) owner[s] = single(s, local[l]);
      si = s + 1;
      li = l + 1;
    }
    if (ok) return owner;
  }
  return null;
}

/** `incoming` merged with `local` (see the file header); null when it cannot be done safely. */
export function mergeExitEcho(incoming: string, local: string, sent: string, mask: (text: string) => string): string | null {
  const inLines = incoming.split('\n');
  const sentLines = sent.split('\n');
  const localLines = local.split('\n');
  const owner = blocksOf(sentLines, localLines, mask);
  const kept = owner && commonLines(sentLines, inLines);
  if (!owner || !kept) return null;
  // A masked line sent more than once for different local words: when the service changed how many there are, the
  // diff cannot tell which one it removed or added (it would keep the first and drop another's words).
  const sources = new Map<string, Set<string>>();
  const sentCount = new Map<string, number>();
  owner.forEach((b, s) => {
    const m = sentLines[s];
    if (b.local.length === 1 && b.local[0] === m) return;
    sentCount.set(m, (sentCount.get(m) ?? 0) + 1);
    const set = sources.get(m) ?? new Set<string>();
    set.add(b.local.join('\n'));
    sources.set(m, set);
  });
  for (const [m, set] of sources) {
    if (set.size > 1 && inLines.filter((l) => l === m).length !== sentCount.get(m)) return null;
  }
  // A masked line the service added: the local line it is the mask of, when exactly one gives it.
  const traced = new Map<string, string | null>();
  for (const b of new Set(owner)) {
    if (b.first !== b.last) continue;
    const m = sentLines[b.first];
    if (m === b.local[0] || !m.includes(CREDENTIAL_MASK)) continue;
    const seen = traced.get(m);
    traced.set(m, seen === undefined || seen === b.local[0] ? b.local[0] : null);
  }
  const keptAt = new Map(kept.map(([s, i]) => [i, s]));
  const out: string[] = [];
  let open: Block | null = null;
  let expect = -1;
  for (let i = 0; i < inLines.length; i++) {
    const s = keptAt.get(i);
    if (s === undefined) {
      // A line the service added or changed.
      if (open) return null;
      const line = inLines[i];
      if (!line.includes(CREDENTIAL_MASK) || localLines.includes(line)) { out.push(line); continue; }
      const back = traced.get(line);
      if (back === undefined || back === null) return null;
      out.push(back);
      continue;
    }
    const b = owner[s];
    if (open) {
      if (b !== open || s !== expect) return null;
    } else {
      if (s !== b.first) return null;
      out.push(...b.local);
    }
    open = s === b.last ? null : b;
    expect = s + 1;
  }
  return open ? null : out.join('\n');
}

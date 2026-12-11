/**
 * A reworded rule line told as the parts that changed in it, each as `"old" → "new"` (pure).
 *
 * Every line of the default instructions a session holds (a charter rule, a line of the user's
 * profile, the Threads rules, a lead's instructions) is told this way when it is reworded, whatever
 * its length, whenever that is shorter than the line: only the clauses around the words that
 * changed, never the line again. 2026-12-11: the Threads rules, one 2 KB line, and the user's profile
 * went under "Reworded" whole or sentence by sentence (its old sentence printed in full beside the
 * new one), 38 notices and about 187 K characters in twelve hours; most changed one clause.
 *
 * How: a word diff (Myers) between the two wordings; each run of changed words is widened to the
 * clause it sits in (from the last `.;:!?,` before it to the next), so the old part reads as a piece
 * of the line the session holds and can be found there; a part whose old words occur twice in the
 * line is widened by a clause until it is unique.
 */

/** A shorter line is told whole: naming where a change sits would cost about as much. */
export const EDIT_MIN_CHARS = 160;
/** An old part longer than this is named by its start and its end. */
const OLD_NAME_MAX = 100;
/** A line's start, as the edit names it ("In your line that starts ..."). */
const START_CHARS = 64;
/** Past this many changed words the line is rewritten, not edited: told whole. */
const MAX_EDIT_DISTANCE = 600;

const TOKEN_RE = /\s+|\p{Script=Han}|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
/** Words, spaces and single marks, so the parts join back to the very text. */
const tokensOf = (s: string): string[] => s.match(TOKEN_RE) ?? [];
const DELIM = /^[.;:!?,\u3002\uff1b\uff1a\uff0c\uff01\uff1f]$/;
const SPACE = /^\s+$/;

/** A sentence ends at . ! ? (or their Chinese forms) before a space and what starts the next one. */
const SENTENCE_END = /(?<=[.!?\u3002\uff01\uff1f])\s+(?=[\p{Lu}\p{N}"'(\[<*`]|\p{Script=Han})/u;
export const sentencesOf = (line: string): string[] => line.split(SENTENCE_END).map((x) => x.trim()).filter(Boolean);

/** A run of changed tokens: `a0..a1` of the old line in place of `b0..b1` of the new one (half-open). */
interface Hunk { a0: number; a1: number; b0: number; b1: number }

/** The changed runs between two token lists, or null when they differ in more than `maxD` tokens. */
function diffTokens(a: string[], b: string[], maxD: number): Hunk[] | null {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const A = a.slice(p, a.length - s);
  const B = b.slice(p, b.length - s);
  const n = A.length;
  const m = B.length;
  if (!n && !m) return [];
  if (!n || !m) return [{ a0: p, a1: p + n, b0: p, b1: p + m }];
  const max = Math.min(n + m, maxD);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[k - 1 + off] < v[k + 1 + off]) ? v[k + 1 + off] : v[k - 1 + off] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      v[k + off] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  if (found < 0) return null;
  const del = new Uint8Array(n);
  const ins = new Uint8Array(m);
  let x = n;
  let y = m;
  // Back from the end: each step d came from diagonal pk by one insertion (down) or deletion (right),
  // then ran equal tokens to where step d ended.
  for (let d = found; d > 0; d--) {
    const t = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && t[k - 1 + off] < t[k + 1 + off]);
    const pk = down ? k + 1 : k - 1;
    const px = t[pk + off];
    const py = px - pk;
    if (down) ins[py] = 1; else del[px] = 1;
    x = px;
    y = py;
  }
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && !del[i] && !ins[j]) { i++; j++; continue; }
    const a0 = i;
    const b0 = j;
    while ((i < n && del[i]) || (j < m && ins[j])) { if (i < n && del[i]) i++; else j++; }
    out.push({ a0: a0 + p, a1: i + p, b0: b0 + p, b1: j + p });
  }
  return out;
}

/** Words kept between two changes that are fewer than this join them: a stray shared "the" is no anchor. */
const MIN_KEPT_WORDS = 3;
const WORD = /[\p{L}\p{N}]/u;
/** Changed runs with only a word or two kept between them, as one run. */
function joinNear(a: string[], hunks: Hunk[]): Hunk[] {
  const out: Hunk[] = [];
  for (const h of hunks) {
    const prev = out[out.length - 1];
    if (prev && a.slice(prev.a1, h.a0).filter((t) => WORD.test(t)).length < MIN_KEPT_WORDS) out[out.length - 1] = { ...prev, a1: h.a1, b1: h.b1 };
    else out.push(h);
  }
  return out;
}

/** Where the clause holding token `i` starts: after a mark and its space, or the line's start. */
function clauseStart(a: string[], i: number, floor: number): number {
  let t = Math.min(i, a.length);
  while (t > floor && !(t >= 2 && SPACE.test(a[t - 1]) && DELIM.test(a[t - 2]))) t--;
  return Math.max(t, floor);
}
/** Where the clause holding the token before `j` ends: right after its mark, or the line's end. */
function clauseEnd(a: string[], j: number, ceil: number): number {
  let t = Math.max(j, 0);
  while (t < ceil && !(t > 0 && DELIM.test(a[t - 1]) && (t === a.length || SPACE.test(a[t])))) t++;
  return Math.min(t, ceil);
}

/** Words added on each side, at most, to make a part name one place in its line. */
const UNIQUE_STEPS = 16;
/** Words of context kept on each side of a change inside a long clause. */
const CONTEXT_WORDS = 4;
/** Back from token `i` past `n` words (not below `floor`), to the start of a word. */
function wordsBack(a: string[], i: number, n: number, floor: number): number {
  let t = i;
  let seen = 0;
  while (t > floor && seen < n) { t--; if (WORD.test(a[t])) seen++; }
  return t;
}
/** On from token `j` past `n` words (not past `ceil`), to the end of a word and a mark right after it. */
function wordsOn(a: string[], j: number, n: number, ceil: number): number {
  let t = j;
  let seen = 0;
  while (t < ceil && seen < n) { if (WORD.test(a[t])) seen++; t++; }
  while (t < ceil && !SPACE.test(a[t]) && !WORD.test(a[t])) t++;
  return t;
}

/** A part and the changed run inside it (`c0..c1` of the old line, `d0` of the new one where it starts). */
type Part = Hunk & { c0: number; c1: number; d0: number; d1: number };

/**
 * The changed runs, each widened to the clause it sits in; runs that meet in a clause are one part.
 * A clause longer than OLD_NAME_MAX is cut down to the change and CONTEXT_WORDS words on each side,
 * so neither side of an edit is longer than it must be.
 */
function clauseParts(a: string[], b: string[], hunks: Hunk[]): Hunk[] {
  const out: Part[] = [];
  let k = 0;
  while (k < hunks.length) {
    const h = hunks[k];
    const floor = out.length ? out[out.length - 1].a1 : 0;
    const start = clauseStart(a, h.a0, floor);
    let cur: Part = { a0: start, a1: h.a1, b0: h.b0 - (h.a0 - start), b1: h.b1, c0: h.a0, c1: h.a1, d0: h.b0, d1: h.b1 };
    k++;
    for (;;) {
      const next = hunks[k];
      const end = clauseEnd(a, cur.a1, next ? next.a0 : a.length);
      // The clause runs into the next change: one part.
      if (next && end >= clauseStart(a, next.a0, cur.a1)) { cur = { ...cur, a1: next.a1, b1: next.b1, c1: next.a1, d1: next.b1 }; k++; continue; }
      cur = { ...cur, b1: cur.b1 + (end - cur.a1), a1: end };
      break;
    }
    out.push(cur);
  }
  const text = a.join('');
  const len = (p: Hunk) => Math.max(a.slice(p.a0, p.a1).join('').length, b.slice(p.b0, p.b1).join('').length);
  for (const p of out) {
    if (len(p) <= OLD_NAME_MAX) continue;
    const a0 = wordsBack(a, p.c0, CONTEXT_WORDS, p.a0);
    const a1 = wordsOn(a, p.c1, CONTEXT_WORDS, p.a1);
    p.b0 = p.d0 - (p.c0 - a0);
    p.b1 = p.d1 + (a1 - p.c1);
    p.a0 = a0;
    p.a1 = a1;
  }
  // A part whose old words the line holds twice is widened (by words, or by a clause), so it names one place.
  const count = (x: string) => { let n = 0; for (let at = text.indexOf(x); at >= 0; at = text.indexOf(x, at + 1)) n++; return n; };
  for (let i = 0; i < out.length; i++) {
    const p = out[i];
    const floor = i ? out[i - 1].a1 : 0;
    const ceil = i + 1 < out.length ? out[i + 1].a0 : a.length;
    // A word each side in turn, at most UNIQUE_STEPS times: a line that repeats itself that much is told whole
    // (review: 600 repeats of one clause took 2.3 s one side first, counting the whole line at every word).
    for (let step = 0; !(p.a1 > p.a0 && count(a.slice(p.a0, p.a1).join('')) === 1); step++) {
      if (step >= UNIQUE_STEPS) return [];
      const left = p.a0 > floor ? wordsBack(a, p.a0, 1, floor) : p.a0;
      const right = p.a1 < ceil ? wordsOn(a, p.a1, 1, ceil) : p.a1;
      if (left === p.a0 && right === p.a1) return [];
      p.b0 -= p.a0 - left;
      p.a0 = left;
      p.b1 += right - p.a1;
      p.a1 = right;
    }
  }
  return out;
}

const shortStart = (line: string) => (line.length > START_CHARS ? `${line.slice(0, START_CHARS - 3)}...` : line);
/**
 * An old part as quoted: whole, or its start and end when long and its start names one place in the
 * line (else whole: "start ... end" could be read as a wider span). Cut by code points, never inside one.
 */
function oldName(old: string, was: string): string {
  const cps = Array.from(old);
  if (cps.length <= OLD_NAME_MAX) return old;
  const start = cps.slice(0, 50).join('').trimEnd();
  return was.indexOf(start) === was.lastIndexOf(start) ? `${start} ... ${cps.slice(-40).join('').trimStart()}` : old;
}

type Edit = Array<{ old: string; now: string }>;
/**
 * The last edits made, by their two wordings: one change of the instructions is asked for by every live
 * session at each push, and twice per render (review: up to 18 ms a line on a 6 KB rewrite). Bounded
 * (MEMO_MAX pairs of instruction lines, a few KB each), so it stays off the memory ledger.
 */
const MEMO_MAX = 64;
const memo = new Map<string, Edit | null>();

/** The parts of `was` that `now` changes, each with its new words, or null when they cannot be told apart. */
export function lineEdit(was: string, now: string): Edit | null {
  if (was === now || now.length < EDIT_MIN_CHARS) return null;
  const key = `${was}\u0000${now}`;
  if (memo.has(key)) {
    const hit = memo.get(key)!;
    memo.delete(key);
    memo.set(key, hit);
    return hit;
  }
  const out = editOf(was, now);
  memo.set(key, out);
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
  return out;
}

function editOf(was: string, now: string): Edit | null {
  const a = tokensOf(was);
  const b = tokensOf(now);
  const hunks = diffTokens(a, b, MAX_EDIT_DISTANCE);
  if (!hunks?.length) return null;
  const parts = clauseParts(a, b, joinNear(a, hunks));
  if (!parts.length) return null;
  return parts.map((p) => ({ old: a.slice(p.a0, p.a1).join(''), now: b.slice(p.b0, p.b1).join('') }));
}

/** The opening of an edit: which line it changes (instruction-notice-budget.test.ts reads it as framing). */
export const EDIT_LEAD = 'In your line that starts ';

/**
 * A reworded line as its changed parts, `"old" → "new"` one per line under the line naming it, or
 * null to tell it whole (no clear edit, or one about as long as the line).
 */
export function lineEditText(was: string, now: string): string | null {
  const parts = lineEdit(was, now);
  if (!parts) return null;
  const text = [`${EDIT_LEAD}"${shortStart(was)}", these parts changed (old → new):`,
    ...parts.map((p) => `"${oldName(p.old, was)}" → ${p.now.trim() ? `"${p.now}"` : '(taken out)'}`)].join('\n');
  return text.length < now.length ? text : null;
}

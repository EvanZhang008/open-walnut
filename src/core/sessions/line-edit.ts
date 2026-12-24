/**
 * A changed rule line told as the sentences that now hold in it (pure).
 *
 * Every line of the default instructions a session holds (a charter rule, a line of the user's
 * profile, the Threads rules, a lead's instructions) is told this way when a sentence of it changed,
 * whenever that is shorter than the line: `In your line that starts "...", each sentence below replaces
 * its older wording:` or `..., this was added:`, each new sentence whole, and its author's reason under
 * it (instruction-changes.ts). The two leads differ, so the session knows whether an older sentence still
 * holds beside the new one. The wording it replaces is never told: until 2026-12-24 every change went as
 * `"old" -> "new"` clauses, which cost both and, read alone, said neither (12 hours: 156 notices, about
 * 480,000 characters). The one old text told is the start of a sentence that is gone with nothing close
 * to it in its place: unsaid, it would stay in force.
 *
 * How: both wordings as sentences, compared by what they ask (instruction-wording.ts), so a sentence
 * only reworded is no change; each run of changed sentences pairs what it lost with what it gained.
 */
import { overlap, tokens } from './line-words.js';
import type { Wording } from './instruction-wording.js';

/** A shorter line is told whole: naming where a change sits would cost about as much. */
export const EDIT_MIN_CHARS = 160;
/** A line's start, as the edit names it ("In your line that starts ..."). */
const START_CHARS = 64;
/** A sentence that is gone is named by its start. */
const GONE_NAME_CHARS = 80;
/**
 * A new sentence takes the place of an older one when they share at least this much of their content
 * words (as instruction-diff.ts REWORD_MIN_OVERLAP for lines). Below it the older one is named as gone:
 * said once too often is fine, and a sentence never named stays in force ("Ask the user before a deploy
 * to prod." beside "Deploy to prod when the tests pass.").
 */
const REPLACED_MIN_OVERLAP = 0.65;

/** A line's indent and list mark: no part of what its first sentence says. */
export const LIST_MARK_RE = /^\s*(?:[-*]\s+)?/;

/** A sentence ends at . ! ? (or their Chinese forms) before a space and what starts the next one. */
const SENTENCE_END = /(?<=[.!?\u3002\uff01\uff1f])\s+(?=[\p{Lu}\p{N}"'(\[<*`]|\p{Script=Han})/u;
export const sentencesOf = (line: string): string[] => line.split(SENTENCE_END).map((x) => x.trim()).filter(Boolean);

/** A run of changed tokens: `a0..a1` of the old line in place of `b0..b1` of the new one (half-open). */
interface Hunk { a0: number; a1: number; b0: number; b1: number }

/** The changed runs between two token lists. */
function diffTokens(a: string[], b: string[]): Hunk[] {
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
  const max = n + m;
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

/**
 * What changed in a line: the sentences that now hold (`now`), which of them take the place of an older
 * wording (`replaces`), the ones gone with nothing in their place (`gone`), the ones that left this line and
 * stand in another one (`moved`: never told as gone, that would end a rule in force), and every one it
 * lost (`lost`).
 */
export interface SentenceEdit { now: string[]; replaces: string[]; gone: string[]; moved: string[]; lost: string[] }

/** Each run of changed sentences between two wordings: what it lost and what it gained (one side may be empty). */
export function sentenceHunks(was: string, now: string, wording: Wording): Array<{ lost: string[]; gained: string[] }> {
  const [a, b] = [sentencesOf(was), sentencesOf(now)];
  const [ua, ub] = [wording.units(a), wording.units(b)];
  const hunks = diffTokens(ua.map((u) => u.key), ub.map((u) => u.key));
  const from = (all: string[], units: typeof ua) => [...new Set(units.flatMap((u) => u.src))].sort((x, y) => x - y).map((i) => all[i]!);
  return hunks.map((h) => ({ lost: from(a, ua.slice(h.a0, h.a1)), gained: from(b, ub.slice(h.b0, h.b1)) }));
}

/** Which sentences of `gained` take the place of one of `lost`, one each, the closest first, and the ones of `lost` left over. */
function replacing(lost: string[], gained: string[]): { gone: string[]; replaces: string[] } {
  const pairs = lost.flatMap((l, i) => gained.map((g, j) => ({ i, j, score: overlap(tokens(l), tokens(g)) })))
    .filter((p) => p.score >= REPLACED_MIN_OVERLAP).sort((x, y) => y.score - x.score);
  const taken = new Set<number>();
  const replaced = new Set<number>();
  for (const p of pairs) if (!replaced.has(p.i) && !taken.has(p.j)) { replaced.add(p.i); taken.add(p.j); }
  return { gone: lost.filter((_, i) => !replaced.has(i)), replaces: gained.filter((_, j) => taken.has(j)) };
}

/**
 * The change from `was` to `now`, or null when no sentence of it changed what it asks. `inForce`: whether
 * a sentence stands anywhere in the instructions now.
 */
export function sentenceEdit(was: string, now: string, wording: Wording, inForce: (sentence: string) => boolean = () => false): SentenceEdit | null {
  const hunks = sentenceHunks(was, now, wording);
  if (!hunks.length) return null;
  // A sentence only moved within the line is told again where it stands, never as gone.
  const stands = new Set(wording.units(sentencesOf(now)).map((u) => u.key));
  const isGone = (s: string) => wording.units([s]).some((u) => !stands.has(u.key));
  const stood = new Set(wording.units(sentencesOf(was)).map((u) => u.key));
  const kept = (s: string) => wording.units([s]).every((u) => stood.has(u.key));
  const paired = hunks.map((h) => replacing(h.lost.filter(isGone), h.gained));
  const replaces = new Set([...paired.flatMap((p) => p.replaces), ...hunks.flatMap((h) => h.gained.filter(kept))]);
  const holds = [...new Set(hunks.flatMap((h) => h.gained))];
  const left = paired.flatMap((p) => p.gone);
  return {
    now: holds,
    replaces: holds.filter((s) => replaces.has(s)),
    gone: left.filter((s) => !inForce(s)),
    moved: left.filter(inForce),
    lost: hunks.flatMap((h) => h.lost),
  };
}

/**
 * `now` as a session holds it that was told only its changed sentences: one that only reads otherwise
 * stays in the words of `was`, since the session was never given the new ones.
 */
export function heldAfterEdit(was: string, now: string, wording: Wording): string {
  const [a, b] = [sentencesOf(was), sentencesOf(now)];
  const [ua, ub] = [wording.units(a), wording.units(b)];
  const hunks = diffTokens(ua.map((u) => u.key), ub.map((u) => u.key));
  const out: string[] = [];
  const add = (all: string[], units: typeof ua) => out.push(...[...new Set(units.flatMap((u) => u.src))].map((i) => all[i]!.trim()));
  let i = 0;
  for (const h of [...hunks, { a0: ua.length, a1: ua.length, b0: ub.length, b1: ub.length }]) {
    add(a, ua.slice(i, h.a0));
    add(b, ub.slice(h.b0, h.b1));
    i = h.a1;
  }
  const held = LIST_MARK_RE.exec(now)![0] + out.join(' ').replace(LIST_MARK_RE, '');
  return wording.canon(held) === wording.canon(now) ? held : now;
}

const shortStart = (line: string) => (line.length > START_CHARS ? `${line.slice(0, START_CHARS - 3)}...` : line);

/** The opening of an edit: which line it changes (instruction-notice-budget.test.ts reads it as framing). */
export const EDIT_LEAD = 'In your line that starts ';
/** In front of an author's reason, under the sentence it is for. */
export const WHY_LEAD = 'Why: ';
/** In front of a sentence that is gone from its line. */
export const GONE_LEAD = 'No longer applies: ';
/** In front of a sentence that left its line and stands in another one. */
export const MOVED_LEAD = 'Now in another line only: ';
/** Whether a line of an edit's text belongs to the edit above it (a cut repeats its lead: instruction-hook-parts.ts). */
export const inEdit = (line: string) => line.startsWith('"') || [WHY_LEAD, GONE_LEAD, MOVED_LEAD].some((lead) => line.startsWith(lead));

/** A sentence as quoted: without the list mark of the line it opens. */
const unlisted = (s: string) => s.replace(LIST_MARK_RE, '');

/** A gone sentence by its start, or whole when a sentence still in the line starts the same way. */
function goneName(gone: string, now: string): string {
  if (gone.length <= GONE_NAME_CHARS) return `"${gone}"`;
  const start = gone.slice(0, GONE_NAME_CHARS).trimEnd();
  return now.includes(start) ? `"${gone}"` : `"${start}..."`;
}

/**
 * A changed line as told: the line it changes by its start, each sentence that now holds, with its
 * reason, and each that is gone. Null to tell the line whole (a short line, or an edit as long as it).
 */
export function sentenceEditText(was: string, now: string, edit: SentenceEdit, wording: Wording): string | null {
  if (now.length < EDIT_MIN_CHARS) return null;
  // One of two equal sentences taken out: nothing to name.
  if (!edit.now.length && !edit.gone.length && !edit.moved.length) return null;
  const lead = (what: string) => `${EDIT_LEAD}"${shortStart(was.trim())}", ${what}:`;
  const part = (what: string, sentences: readonly string[]) => (sentences.length
    ? [lead(what), ...sentences.flatMap((s) => [`"${unlisted(s)}"`, ...whyLines([s], wording)])] : []);
  const replaces = new Set(edit.replaces);
  const text = [
    ...part('each sentence below replaces its older wording', edit.now.filter((s) => replaces.has(s))),
    ...part('this was added', edit.now.filter((s) => !replaces.has(s))),
    ...(edit.now.length ? [] : [lead('a sentence was taken out')]),
    ...goneLines(edit, now),
  ].join('\n');
  return text.length < now.length ? text : null;
}

/** The sentences that left a line that now reads `now`, one line each. */
export const goneLines = (edit: Pick<SentenceEdit, 'gone' | 'moved'>, now: string): string[] => [
  ...edit.gone.map((s) => `${GONE_LEAD}${goneName(unlisted(s), now)}`),
  ...edit.moved.map((s) => `${MOVED_LEAD}${goneName(unlisted(s), now)}`),
];

/** The reasons given for `sentences`, one line each. */
export const whyLines = (sentences: readonly string[], wording: Wording): string[] =>
  [...new Set(sentences.flatMap((s) => wording.why(s)))].map((w) => `${WHY_LEAD}${w}`);

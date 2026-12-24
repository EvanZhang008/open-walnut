/**
 * Two wordings of one instruction line, compared by what they ask (pure): each sentence is a hash, and
 * the marks its authors left (instruction-changes.ts for Walnut's own text, saved-wording.ts for the
 * user's) turn an older wording's hash into the newer one's. Both sides of a comparison go through the
 * same marks in the same order, so a sentence reworded twice still reads as the same one from any of its
 * wordings, and a sentence nobody marked always reads as changed.
 *
 * A mark says one way only: `from` became `to` and asked the same. When `from` stands in the current text
 * again, somebody put it back, and that is a change nobody marked: the mark is left out, so a session on
 * the newer wording is told (a shortened rule that lost a clause, then restored in full). Putting it back
 * in other words only is a mark of its own, from `to` to `from`.
 */
import { INSTRUCTION_CHANGES, type WordingMark } from './instruction-changes.js';
import { textHash } from './instruction-text-cache.js';
import { LIST_MARK_RE, sentencesOf } from './line-edit.js';

const HASH_CHARS = 12;
/** The hash a mark names a sentence by. */
export const sentenceHash = (sentence: string): string => textHash(sentence.replace(LIST_MARK_RE, '').trim()).slice(0, HASH_CHARS);
/** The hash a mark names a block's head by, from its form (instruction-diff.ts formOf). */
export const formMarkHash = (form: string): string => form.slice(0, HASH_CHARS);

const SIDE = `[0-9a-f]{${HASH_CHARS}}(?:\\+[0-9a-f]{${HASH_CHARS}})*`;
const MARK_RE = new RegExp(`^(${SIDE})>(${SIDE})$`);
/** A mark as text ("from>to"), the way saved text keeps it, and back (null: not a mark). */
export const markText = ([from, to]: WordingMark): string => `${from}>${to}`;
export function readMark(text: unknown): WordingMark | null {
  const m = typeof text === 'string' ? MARK_RE.exec(text) : null;
  return m && m[1] !== m[2] ? [m[1]!, m[2]!] : null;
}

/** One sentence as compared: its key, and which sentences of the line it stands for (a marked run stands for all of its). */
export interface Unit { key: string; src: readonly number[] }

export interface Wording {
  /** A line's sentences, each under the key of its newest marked wording. */
  units(sentences: readonly string[]): Unit[];
  /** The same for two lines exactly when they ask the same: equal texts, or wordings marked as one. */
  canon(line: string): string;
  /** The same for a block's head, by its form. */
  canonForm(form: string): string;
  /** Why a sentence now says what it says, when its author gave a reason: its own, or the ones of the wordings it was marked from. */
  why(sentence: string): readonly string[];
}

/** What stands in the current text, by the hashes marks use. */
export interface Standing {
  /** Whether one side of a mark stands there whole: the sentence, or the run in one line, or a block's head by its form. */
  has(side: string): boolean;
}

/** The lines of a text and the forms of its blocks' heads, as marks are checked against them. */
export function standingOf(lines: readonly string[], forms: readonly string[] = []): Standing {
  const single = new Set(forms.map(formMarkHash));
  const runs: string[] = [];
  for (const line of lines) {
    const hashes = hashesOf(line);
    for (const h of hashes) single.add(h);
    if (hashes.length > 1) runs.push(`+${hashes.join('+')}+`);
  }
  return { has: (side) => (side.includes('+') ? runs.some((r) => r.includes(`+${side}+`)) : single.has(side)) };
}

function withMark(units: Unit[], [from, to]: WordingMark): Unit[] {
  const run = from.split('+');
  const out: Unit[] = [];
  for (let i = 0; i < units.length;) {
    if (run.every((h, k) => units[i + k]?.key === h)) {
      const src = [...new Set(units.slice(i, i + run.length).flatMap((u) => u.src))];
      out.push(...to.split('+').map((key) => ({ key, src })));
      i += run.length;
    } else out.push(units[i++]!);
  }
  return out;
}

/**
 * A line's sentence hashes, kept for the lines in use: every live session's prompt is compared after each
 * change, and most of their lines are the same ones. Full, it starts over (as line-words.ts tokens).
 */
const HASHES_KEPT = 4_000;
const hashesKept = new Map<string, readonly string[]>();
function hashesOf(line: string): readonly string[] {
  let kept = hashesKept.get(line);
  if (kept) return kept;
  if (hashesKept.size >= HASHES_KEPT) hashesKept.clear();
  hashesKept.set(line, kept = sentencesOf(line).map(sentenceHash));
  return kept;
}

/** Walnut's own marks as they hold today, and the reasons given for its sentences. */
function codeMarks(): { marks: WordingMark[]; whys: Map<string, string[]> } {
  let marks: WordingMark[] = [];
  const whys = new Map<string, string[]>();
  for (const c of INSTRUCTION_CHANGES) {
    if ('meaning' in c) {
      // Said to ask something else now: no mark from before says it asks what an older wording asked.
      marks = marks.filter((m) => !m.some((side) => side.split('+').includes(c.meaning)));
      if (c.why.trim()) whys.set(c.meaning, [c.why.trim()]);
      continue;
    }
    marks.push(c.wording);
    // A sentence reworded after its rule changed still says why to a session that holds the older rule.
    const [from, to] = c.wording.map((side) => side.split('+'));
    const why = [...new Set(from!.flatMap((h) => whys.get(h) ?? []))];
    if (why.length) for (const h of to!) if (!whys.has(h)) whys.set(h, why);
  }
  return { marks, whys };
}

/**
 * Walnut's own marks, then `saved` (the marks kept with the user's text), without those whose older
 * wording stands in the `current` text.
 */
export function wordingOf(saved: readonly WordingMark[] = [], current?: Standing): Wording {
  const code = codeMarks();
  const { whys } = code;
  const marks = [...code.marks, ...saved]
    // An empty side would make a rule added or dropped pass for a rewording.
    .filter(([from, to]) => from && to && !current?.has(from));
  // Every mark in its order, but only those that open with a sentence at hand: a line is compared at every
  // diff, and the list of marks only grows.
  const byFirst = new Map<string, number[]>();
  marks.forEach(([from], i) => { const h = from.slice(0, HASH_CHARS); byFirst.set(h, [...(byFirst.get(h) ?? []), i]); });
  const settle = (start: Unit[]) => {
    let units = start;
    if (!start.some((u) => byFirst.has(u.key))) return start;
    for (let at = -1; ;) {
      const next = Math.min(...units.flatMap((u) => byFirst.get(u.key) ?? []).filter((i) => i > at));
      if (next === Infinity) return units;
      units = withMark(units, marks[next]!);
      at = next;
    }
  };
  const unitsOf = (hashes: readonly string[]) => settle(hashes.map((key, i) => ({ key, src: [i] })));
  const kept = new Map<string, string>();
  return {
    units: (sentences) => unitsOf(sentences.map(sentenceHash)),
    canon: (line) => {
      let out = kept.get(line);
      if (out === undefined) kept.set(line, out = `${LIST_MARK_RE.exec(line)![0]}${unitsOf(hashesOf(line)).map((u) => u.key).join(' ')}`);
      return out;
    },
    canonForm: (form) => settle([{ key: formMarkHash(form), src: [0] }]).map((u) => u.key).join(' '),
    why: (sentence) => whys.get(sentenceHash(sentence)) ?? [],
  };
}

/**
 * Where dictated words land in a text box, and what happens to the caret of someone typing in it.
 *
 * 2026-12-18: a word typed while a take's words landed was split. Three ways, read in the source:
 *
 *   1. The caret was worked out at the write and placed a frame later. A letter typed in that
 *      frame went in at the end of the box, then the frame put the caret back in front of it, and
 *      the rest of the word was typed in front of its own first letter ("...so much1222x9 w").
 *   2. A take with no live draft lands at the caret, and the caret was inside a word half typed:
 *      the words went into the middle of it.
 *   3. A take with a live draft replaces the draft's words and put the caret at their end: with
 *      the person typing behind the draft, the caret went back in front of what they had typed.
 *
 * The rules, for every box that takes dictation as plain text:
 *
 *   R1  The caret is placed in the same task as the write (or, where React writes the box, in
 *       the commit that shows the text). Nothing typed can fall between the two.
 *   R2  A person who typed in the box during the take keeps their caret: a draft, the final
 *       words and a refined final carry it through the write and never move it. Only a caret
 *       sitting on the dictation's own point (where the words go in, or the end of the draft's
 *       words) rides along to the end of the words, as it does for someone who is not typing.
 *   R3  Words that go in at the caret never go into the word the person is typing there: they
 *       go in right behind it, and the caret stays in the word. Nothing typed changes place.
 *
 * Pure: no DOM, no React. The composer (ChatInput's writeDictation and refineDictation) and
 * useBoxDictation call it; tests/web/dictation-landing.test.ts holds the tables.
 */

export interface DictationSpan { start: number; length: number }

/** Put `words` into `value`: over `span` when a dictation already owns one, else
 *  at `caret`, with a space on a side that touches other text. */
export function spliceDictation(value: string, caret: number, span: DictationSpan | null, words: string): { next: string; start: number } {
  if (span) return { next: value.slice(0, span.start) + words + value.slice(span.start + span.length), start: span.start };
  const pos = Math.max(0, Math.min(caret, value.length));
  const before = value.slice(0, pos);
  const after = value.slice(pos);
  const pre = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const post = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  return { next: before + pre + words + post + after, start: pos + pre.length };
}

/** Where a caret at `pos` belongs after the `oldLen` characters at `start` became `newLen` characters:
 *  after them it moves with them, inside them it stays inside. */
export function shiftCaret(pos: number, start: number, oldLen: number, newLen: number): number {
  if (pos >= start + oldLen) return pos + newLen - oldLen;
  return Math.min(pos, start + newLen);
}

/** One edit of a box's text: the `removed` characters at `start` became `added` characters. */
export interface TextEdit { start: number; removed: number; added: number }

/**
 * The edit that turned `prev` into `next`, or null when they are the same text. `caretAfter` is
 * the box's caret after the edit: it settles which of two equal neighbours was typed ("a" typed
 * in front of an "a" reads the same from both ends, and the caret is behind the one typed).
 */
export function editBetween(prev: string, next: string, caretAfter?: number | null): TextEdit | null {
  if (prev === next) return null;
  const grown = next.length - prev.length;
  if (caretAfter != null && caretAfter >= 0 && caretAfter <= next.length) {
    // Text put in at the caret (a key, a paste): it ends where the caret is.
    if (grown > 0 && caretAfter >= grown) {
      const start = caretAfter - grown;
      if (prev.slice(0, start) === next.slice(0, start) && prev.slice(start) === next.slice(caretAfter)) return { start, removed: 0, added: grown };
    }
    // Text taken out (Backspace, Delete, a cut): the caret is where it was.
    if (grown < 0 && prev.slice(0, caretAfter) === next.slice(0, caretAfter) && prev.slice(caretAfter - grown) === next.slice(caretAfter)) {
      return { start: caretAfter, removed: -grown, added: 0 };
    }
  }
  const shorter = Math.min(prev.length, next.length);
  let start = 0;
  while (start < shorter && prev[start] === next[start]) start++;
  let tail = 0;
  while (tail < shorter - start && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  return { start, removed: prev.length - start - tail, added: next.length - start - tail };
}

/**
 * A word, for these rules, is a stretch of text with no white space in it. Only white space ends
 * one: a space, a tab, a line break, a no-break space, the ideographic space (everything `\s`
 * matches).
 *
 *   punctuation  belongs to the word it touches ("go." is one word), so the words land behind
 *                the full stop, not between the word and it;
 *   no spaces    text written without them (Chinese, Japanese) is one word up to the next white
 *                space or the end of the box: the words land behind the sentence being typed,
 *                never inside it;
 *   characters   a character of two code units (an emoji, a rare ideograph), one built from
 *                several (a joined emoji, a letter with a combining mark) is never cut: none of
 *                their units is white space, so a word's end is never inside one.
 */

/** The start of the word that ends at `pos` or holds it: `pos` itself with white space, or nothing, on its left. */
export function wordStart(text: string, pos: number): number {
  let at = Math.max(0, Math.min(pos, text.length));
  while (at > 0 && !/\s/.test(text[at - 1]!)) at--;
  return at;
}

/** The end of the word that begins at `pos` or holds it: `pos` itself with white space, or nothing, on its right. */
export function wordEnd(text: string, pos: number): number {
  let at = Math.max(0, Math.min(pos, text.length));
  while (at < text.length && !/\s/.test(text[at]!)) at++;
  return at;
}

/**
 * What the person typed into a box while a take was in flight: `from` is the start of the word
 * their latest edit touched, carried through every write since. null: no edit of theirs during
 * this take.
 */
export type TypedInTake = { from: number } | null;

/**
 * THE one place that says whether the person typed in a box during a take. Called with every
 * edit of the box that is the person's own (an input event: a key, a paste, a cut, Backspace or
 * Delete, text from an input method, a control of the box that puts text in for them) and with
 * whether a take is in flight then: recording, or its words still on their way.
 *
 *   counts      any such edit while a take is in flight, a paste and a delete as much as a key
 *   does not    an edit while no take is in flight (it also ends an older record)
 *   does not    a caret moved with no edit (a click, an arrow key): `edit` is null, the record
 *               stays as it was
 */
export function noteTyped(typed: TypedInTake, edit: TextEdit | null, next: string, inFlight: boolean): TypedInTake {
  if (!edit) return typed;
  if (!inFlight) return null;
  return { from: wordStart(next, edit.start) };
}

/**
 * Whether the caret is the person's own at a landing (R2): they typed in the box during this
 * take, and their selection is not a bare caret on the dictation's own `point`.
 */
export function caretIsTheirs(typed: TypedInTake, from: number, to: number, point: number): boolean {
  return !!typed && !(from === to && from === point);
}

/**
 * A dictation's span after the person's edit: an edit that ends at or in front of its start
 * moves it with the text. Any other edit leaves it as it was: one behind it does not touch it,
 * and one inside its words is not followed (as before 2026-12-18).
 */
export function spanAfterEdit<S extends { start: number }>(span: S, length: number, edit: TextEdit): S {
  const inFront = edit.start + edit.removed <= span.start && (edit.start < span.start || length > 0);
  return inFront ? { ...span, start: span.start + edit.added - edit.removed } : span;
}

/** A box as the words find it: its text and its selection. */
export interface BoxNow { text: string; from: number; to: number }

export interface Landed {
  /** The box's text with the words in it. */
  text: string;
  /** Where the words begin. */
  start: number;
  /** The person's own selection, carried through the write (R2). null: the caret is not theirs,
   *  so the final words put it at their end and a draft leaves it alone. */
  theirs: { from: number; to: number } | null;
  /** The typed record, carried through the write. */
  typed: TypedInTake;
}

/** A draft's or a final's words into the box: over `span` when a live draft owns one, else at the caret (R3). */
export function landDictation(box: BoxNow, span: DictationSpan | null, words: string, typed: TypedInTake): Landed {
  const caret = Math.max(0, Math.min(box.from, box.text.length));
  let at = caret;
  // R3: the caret is in a word the person typed during this take, so the words go in behind
  // that word and the caret stays where it is.
  let behindTheirWord = false;
  if (!span && typed) {
    const word = wordStart(box.text, caret);
    if (word < caret && word >= typed.from) { at = wordEnd(box.text, caret); behindTheirWord = true; }
  }
  const { next, start } = spliceDictation(box.text, at, span, words);
  // What the write replaced: `oldLen` characters at `from` became `newLen`. The dictation's own
  // point before it is the end of that stretch.
  const from = span ? span.start : at;
  const oldLen = span ? span.length : 0;
  const newLen = next.length - box.text.length + oldLen;
  const carry = (pos: number) => (behindTheirWord && pos <= at ? pos : shiftCaret(pos, from, oldLen, newLen));
  const theirs = behindTheirWord || caretIsTheirs(typed, box.from, box.to, from + oldLen);
  return {
    text: next,
    start,
    theirs: theirs ? { from: carry(box.from), to: carry(box.to) } : null,
    typed: typed ? { from: carry(typed.from) } : null,
  };
}

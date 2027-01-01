/**
 * Where dictated words land in a text box, and what happens to the caret of someone typing in it.
 *
 * 2026-12-18: a word typed while a take's words landed was split. Three ways, read in the source:
 *
 *   1. The caret was worked out at the write and placed a frame later. A letter typed in that
 *      frame went in at the end of the box, then the frame put the caret back in front of it, and
 *      the rest of the word was typed in front of its own first letter ("...so much1222x2 w").
 *   2. A take with no live draft lands at the caret, and the caret was inside a word half typed:
 *      the words went into the middle of it.
 *   3. A take with a live draft replaces the draft's words and put the caret at their end: with
 *      the person typing behind the draft, the caret went back in front of what they had typed.
 *
 * The rules, for every box that takes dictation as plain text:
 *
 *   R1  The caret is placed in the same task as the write (or, where React writes the box, in
 *       the commit that shows the text). Nothing typed can fall between the two.
 *   R2  A write never leaves the caret where the engine puts it (the end of the box). A live
 *       draft carries the selection through the write; the final words carry it for a person who
 *       typed in the box during the take, and a refined final for a person who is in the box.
 *       Only a bare caret sitting on the dictation's own point (where the words go in, or the
 *       end of the draft's words) rides along to the end of the words, as does the caret of
 *       someone who did not type when the final words land. Someone who keeps typing on that
 *       point types behind the draft's last word, with no space between: their letters stay in
 *       the order they typed them, and the caret has no better place.
 *   R3  Words that go in at the caret never go into the word the person is typing there: they
 *       go in right behind it, and the caret stays in the word. Nothing typed changes place.
 *       A caret a landing left in front of its words is where the person types, not a place
 *       they chose for more words: while it is still there, the next take's words go in behind
 *       the last take's, so takes stand in the order they were spoken.
 *   R4 Nothing is written into the box while an input method is composing in it: a live
 *       draft that arrives then is dropped (the next one carries all of it), the final words
 *       and a refined final wait for the end of the composition and land then, by the text and
 *       the caret of that moment. Words that wait belong to the message they were spoken
 *       for: when the box's words leave it (a send, a save) they land first and go with it,
 *       and since they cannot land under a composition, the leaving waits for its end too.
 *       With no words waiting the box's words leave as they are, as they always did.
 *       The composition is over at its compositionend, and also when the engine says so in
 *       another way, so that one end that was never heard cannot hold the words for good: a
 *       key or an input event that is not composing, the box losing the focus, the whole box
 *       replaced.
 *
 * Pure: no DOM, no React. The composer (ChatInput) holds one ComposerDictation and calls
 * followEdit, arrive, landWords, landRefined, wordsLeave, takeSettled, boxReplaced,
 * compositionStarted, composingSaid and compositionEnded. Every other plain box goes through
 * useBoxDictation, which holds one too and calls the same functions (all but wordsLeave and
 * boxReplaced: a box's words leave through its send gate, which waits for the words that wait
 * and lets them go when it is pressed a second time, and its owner resets it).
 * tests/web/dictation-landing.test.ts holds the tables;
 * tests/web/helpers/dictation-run.ts runs these same functions over seeded sequences, for the
 * composer's lines and for the hook's; tests/web/composer-dictation.test.ts and
 * tests/web/box-dictation-typing.test.ts run each one's own lines around them.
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

/**
 * The text around a take that leaves the box before its words are ready. `shown`: the preview of it
 * the box holds, and where; its words replace that. None: they go in at the caret. `landed`: the
 * take was stopped and its preview was put in the box as text; when the person changed that since,
 * their text is the message and the words add nothing to it (null), as for a take that ends in the box.
 */
export function aroundTake(text: string, caret: number, shown: { start: number; words: string } | null, landed: boolean): { before: string; after: string } | null {
  if (shown && shown.words && text.slice(shown.start, shown.start + shown.words.length) === shown.words) {
    return { before: text.slice(0, shown.start), after: text.slice(shown.start + shown.words.length) };
  }
  if (landed) return null;
  const pos = Math.max(0, Math.min(caret, text.length));
  return { before: text.slice(0, pos), after: text.slice(pos) };
}

/** The message a take that left its box makes: its words where `aroundTake` found their place. */
export function wordsBetween(around: { before: string; after: string }, words: string): string {
  return spliceDictation(around.before + around.after, around.before.length, null, words).next.trim();
}

/** Where a caret at `pos` belongs after the `oldLen` characters at `start` became `newLen` characters:
 *  after them it moves with them, inside them it stays inside. */
export function shiftCaret(pos: number, start: number, oldLen: number, newLen: number): number {
  if (pos >= start + oldLen) return pos + newLen - oldLen;
  return Math.min(pos, start + newLen);
}

/** A letter of a script that puts spaces between its words: two of them side by side are in one word. */
const LETTER = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]/u;
/**
 * The words of a take whose box went before they were ready (voice/left-takes.ts): `text` with them over their preview, else at its
 * end, and the place of a caret at `pos` in it. The preview is the whole words nearest to where it stood: the same words written by
 * the person elsewhere in the text stay. One they changed stays too, with the words behind it: said twice is seen, lost is not.
 */
export function withLeftWords(text: string, words: string, shown: { words: string; start: number } | null): { text: string; caret: (pos: number) => number } {
  let at = -1;
  const len = shown?.words.length ?? 0;
  for (let i = len ? text.indexOf(shown!.words) : -1; i >= 0; i = text.indexOf(shown!.words, i + 1)) {
    const inWord = (k: number) => k > 0 && k < text.length && LETTER.test(text[k - 1]!) && LETTER.test(text[k]!);
    if (!inWord(i) && !inWord(i + len) && (at < 0 || Math.abs(i - shown!.start) < Math.abs(at - shown!.start))) at = i;
  }
  if (at < 0) return { text: spliceDictation(text, text.length, null, words).next, caret: (pos) => pos };
  return { text: text.slice(0, at) + words + text.slice(at + len), caret: (pos) => (pos <= at ? pos : shiftCaret(pos, at, len, words.length)) };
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
 * A word, for these rules.
 *
 *   white space   always ends a word: a space, a tab, a line break, a no-break space, the
 *                 ideographic space (everything `\s` matches).
 *   with spaces   in text written with spaces between words, a stretch with no white space is
 *                 one word, whatever is in it: "go." with its full stop, "don't", "foo-bar",
 *                 "src/foo.ts", "@name", "/review". Words land behind the full stop, never
 *                 between a word and it, and never inside a path or a command.
 *   no spaces     in a stretch that holds text of a script written without spaces (Chinese,
 *                 Japanese, Thai, Lao, Khmer, Burmese) the words are the ones the engine's own
 *                 word segmenter finds (Intl.Segmenter): a Chinese sentence is several words, a
 *                 Latin word inside it is one more. Punctuation and symbols belong to the word
 *                 in front of them, an opening bracket or quote to the word behind it.
 *                 Without Intl.Segmenter the whole stretch is one word, as with spaces.
 *   characters    a character of two code units (an emoji, a rare ideograph) or one built from
 *                 several (a joined emoji, a letter with a combining mark) is never cut: a word
 *                 starts and ends only at white space or where the segmenter cuts, and it cuts
 *                 inside neither.
 *   far away      a word is looked for no farther than REACH characters from the place asked
 *                 about: a longer run with no white space counts as starting, or ending, there.
 *                 The person's every key asks during a take, and a key must not cost a pass
 *                 over a paragraph of Chinese ten thousand characters long.
 */

/** How far from a place its word is looked for, in characters, to each side. */
export const REACH = 256;

/** The part of Intl.Segmenter these rules use. */
export interface WordSegmenter {
  segment(text: string): Iterable<{ segment: string; index: number; isWordLike?: boolean }>;
}

const SPACELESS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const OPENING = /^[\p{Ps}\p{Pi}]+$/u;

let runtimeSegmenter: WordSegmenter | null | undefined;
/** The engine's word segmenter, or null where it has none. */
export function wordSegmenter(): WordSegmenter | null {
  if (runtimeSegmenter === undefined) {
    try {
      const make = (globalThis as { Intl?: { Segmenter?: new (locale?: string, options?: { granularity: 'word' }) => WordSegmenter } }).Intl?.Segmenter;
      runtimeSegmenter = make ? new make(undefined, { granularity: 'word' }) : null;
    } catch {
      runtimeSegmenter = null;
    }
  }
  return runtimeSegmenter;
}

/** Where words start inside one stretch with no white space, besides at its own start. */
export function wordCuts(stretch: string, words: WordSegmenter | null = wordSegmenter()): number[] {
  if (!words || !SPACELESS.test(stretch)) return [];
  const cuts: number[] = [];
  // Whether the word before is of a script written without spaces; null: no word yet.
  let before: boolean | null = null;
  // Where the opening brackets in front of the next word begin; -1: none.
  let openAt = -1;
  for (const part of words.segment(stretch)) {
    if (!part.isWordLike) {
      if (OPENING.test(part.segment)) { if (openAt < 0) openAt = part.index; } else openAt = -1;
      continue;
    }
    const spaceless = SPACELESS.test(part.segment);
    if (before !== null && (spaceless || before)) cuts.push(openAt >= 0 ? openAt : part.index);
    before = spaceless;
    openAt = -1;
  }
  return cuts;
}

/** The stretch with no white space that holds `pos` or touches it, no farther than REACH from it: [from, to). */
function stretchAt(text: string, pos: number): [number, number] {
  const least = Math.max(0, pos - REACH);
  const most = Math.min(text.length, pos + REACH);
  let from = pos;
  while (from > least && !/\s/.test(text[from - 1]!)) from--;
  let to = pos;
  while (to < most && !/\s/.test(text[to]!)) to++;
  // Never between the two halves of one character.
  if (from > 0 && from < pos && /[\udc00-\udfff]/.test(text[from]!) && /[\ud800-\udbff]/.test(text[from - 1]!)) from++;
  if (to < text.length && to > pos && /[\udc00-\udfff]/.test(text[to]!) && /[\ud800-\udbff]/.test(text[to - 1]!)) to--;
  return [from, to];
}

/** The start of the word that ends at `pos` or holds it: `pos` itself with white space, or nothing, on its left. */
export function wordStart(text: string, pos: number, words: WordSegmenter | null = wordSegmenter()): number {
  const at = Math.max(0, Math.min(pos, text.length));
  const [from, to] = stretchAt(text, at);
  let start = from;
  if (from < at) for (const cut of wordCuts(text.slice(from, to), words)) { if (from + cut < at) start = from + cut; else break; }
  return start;
}

/** The end of the word that holds `pos`: `pos` itself at a word's edge (white space, nothing or another word next to it). */
export function wordEnd(text: string, pos: number, words: WordSegmenter | null = wordSegmenter()): number {
  const at = Math.max(0, Math.min(pos, text.length));
  const [from, to] = stretchAt(text, at);
  if (at === 0 || at === text.length || /\s/.test(text[at - 1]!) || /\s/.test(text[at]!)) return at;
  for (const cut of wordCuts(text.slice(from, to), words)) if (from + cut >= at) return from + cut;
  return to;
}

/**
 * What the person typed into a box while a take was in flight: `from` is the start of the word
 * their latest edit touched, carried through every write since. null: no edit of theirs during
 * this take.
 */
export type TypedInTake = { from: number } | null;

/**
 * THE one place that says whether the person typed in a box during a take. Called with every
 * change of the box's text that no dictation wrote (a key, a paste, a cut, Backspace or Delete,
 * text from an input method, a control of the box that puts text in for them) and with whether
 * a take is in flight then: recording, or its words still on their way or waiting to land.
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
 * Whether the caret is the person's own when the final words land (R2): they typed in the box
 * during this take, and their selection is not a bare caret on the dictation's own `point`.
 */
export function caretIsTheirs(typed: TypedInTake, from: number, to: number, point: number): boolean {
  return !!typed && !(from === to && from === point);
}

/**
 * A dictation's span after an edit of the box that was not its own: an edit that ends at or in
 * front of its start moves it with the text. Any other edit leaves it as it was: one behind it
 * does not touch it, and one inside its words is not followed (as before 2026-12-18).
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
  /** The selection the box has after the write (R2): the one it had, carried through the write,
   *  or a caret at the end of the words. Never the end of the box, where the engine leaves it. */
  caret: { from: number; to: number };
  /** The typed record, carried through the write. */
  typed: TypedInTake;
}

/**
 * The last take's final words in the box. `caret`: where their landing left the person's caret,
 * when that is in front of them (the words went in behind the word being typed, or the person
 * typed in front of the take's live draft), carried through every edit since.
 */
export interface LastWords { start: number; text: string; caret?: number }

/**
 * Whether the caret is still where the last take's landing left it, in front of that take's
 * words, which stand in the box untouched (R3). It is where the person types, so words that
 * would go in at it go in behind the last take's words: at it they would stand in front of the
 * take spoken before them (2026-12-18 review: "hello w12" typed while two takes were spoken
 * read "hello w12 T2 T1"). A caret the person put anywhere else is theirs to dictate at.
 */
function caretLeftInFront(box: BoxNow, last: LastWords | null): last is LastWords {
  return !!last && last.caret !== undefined && box.from === box.to && box.from === last.caret && box.text.startsWith(last.text, last.start);
}

/**
 * A draft's or a final's words into the box: over `span` when a live draft owns one, else at
 * the caret, behind the word being typed there, and behind the `last` take's words when the
 * caret is still where their landing left it (R3).
 */
export function landDictation(box: BoxNow, span: DictationSpan | null, words: string, typed: TypedInTake, isDraft = false, last: LastWords | null = null): Landed {
  const caret = Math.max(0, Math.min(box.from, box.text.length));
  let at = caret;
  // R3: the caret is in a word the person typed during this take, so the words go in behind
  // that word and the caret stays where it is.
  let behindTheirWord = false;
  if (!span && typed) {
    const word = wordStart(box.text, caret);
    if (word < caret && word >= typed.from) { at = wordEnd(box.text, caret); behindTheirWord = true; }
  }
  // R3, the takes in order: behind the last take's words. The caret is handled as for any
  // landing: it stays in a word typed during this take and through a draft, and rides to the
  // end of the final words of a take nobody typed during.
  if (!span && caretLeftInFront(box, last)) at = last.start + last.text.length;
  const { next, start } = spliceDictation(box.text, at, span, words);
  // What the write replaced: `oldLen` characters at `from` became `newLen`. The dictation's own
  // point before it is the end of that stretch.
  const from = span ? span.start : at;
  const oldLen = span ? span.length : 0;
  const newLen = next.length - box.text.length + oldLen;
  const carry = (pos: number) => (behindTheirWord && pos <= at ? pos : shiftCaret(pos, from, oldLen, newLen));
  const onPoint = box.from === box.to && box.from === from + oldLen;
  // A draft moves no one's caret but the one on its point. The final words take the caret to
  // their end, as they take the focus, unless the person typed in the box during the take.
  const kept = behindTheirWord || (isDraft ? !onPoint : caretIsTheirs(typed, box.from, box.to, from + oldLen));
  const end = start + words.length;
  return {
    text: next,
    start,
    caret: kept ? { from: carry(box.from), to: carry(box.to) } : { from: end, to: end },
    typed: typed ? { from: carry(typed.from) } : null,
  };
}

/** Words on their way into the box. */
export type Arrival =
  | { kind: 'draft' | 'final'; words: string }
  | { kind: 'refine'; words: string; provisional: string };

/** A way the box's words leave it: sent, sent over a running turn, or put aside for later. */
export type Leaving = 'send' | 'interrupt' | 'save';

/** What the composer holds about dictation between two events. */
export interface ComposerDictation {
  /** The words of the live draft in the box. */
  span: DictationSpan | null;
  /** The last final words, which a refined final may still replace, and behind which the next take's words go while the caret is where they left it. */
  last: LastWords | null;
  typed: TypedInTake;
  /** An input method is composing in the box (R4). */
  composing: boolean;
  /** Final words and refined finals that arrived during a composition, in the order they came. */
  held: Arrival[];
  /** The box's words were asked to leave during a composition, and go at its end (R4). */
  leaving: Leaving | null;
}

export const noDictation = (): ComposerDictation => ({ span: null, last: null, typed: null, composing: false, held: [], leaving: null });

/** A box as a landing finds it, and whether the person is in it. */
export interface BoxFocus extends BoxNow { focused: boolean }

/** What a landing does to the box, in this order: the text, then the selection (null: none is
 *  placed, the box is not the person's), then the focus. */
export interface BoxWrite { text: string; caret: { from: number; to: number } | null; focus: boolean }

/**
 * The box's text changed and no dictation wrote it: the person's edit, or the page's for them
 * (a shortcut put in, a prompt in front, a completion). THE one place the dictation's spans and
 * the typed record follow the text: a caller that also moved them by hand moved them twice
 * (2026-12-18, the Schedule prompt during a live draft: the next draft landed past the end of
 * the box and read "hellohello world"). `inFlight`: a take is recording or its words are on
 * their way; words held for a composition count too.
 */
export function followEdit(d: ComposerDictation, prev: string, next: string, caretAfter: number | null, inFlight: boolean): ComposerDictation {
  const edit = editBetween(prev, next, caretAfter);
  if (!edit) return d;
  const last = d.last ? spanAfterEdit(d.last, d.last.text.length, edit) : null;
  return {
    ...d,
    typed: noteTyped(d.typed, edit, next, inFlight || d.held.length > 0),
    span: d.span ? spanAfterEdit(d.span, d.span.length, edit) : null,
    // The caret a landing left goes where the person's typing at it takes it.
    last: last && last.caret !== undefined ? { ...last, caret: shiftCaret(last.caret, edit.start, edit.removed, edit.added) } : last,
  };
}

/**
 * The whole box was replaced by another text (another draft, a prefill, a box emptied): no
 * dictation owns any of it, and no input method is composing in a text a script wrote (if one
 * goes on, its next input event says so: composingSaid). A leaving that waited was for the
 * words that are gone, and goes with them.
 *
 * The words that wait are KEPT, on purpose: they land in the box once the caller's next task
 * comes (waitsForComposition), in the text it holds then. A take's words belong to the box its
 * mic is in, and before R4 they landed at once in whatever it showed; dropped here they would
 * be speech lost without a sign.
 */
export function boxReplaced(d: ComposerDictation): ComposerDictation {
  return { ...d, span: null, last: null, typed: null, composing: false, leaving: null };
}

/** An input method began composing in the box (R4). */
export function compositionStarted(d: ComposerDictation): ComposerDictation {
  return { ...d, composing: true };
}

/** Something waits for the end of a composition: the composer still thinks one is on, or words or a leaving wait. */
export function waitsForComposition(d: ComposerDictation): boolean {
  return d.composing || d.held.length > 0 || d.leaving !== null;
}

/**
 * What a key or an input event of the box says about the input method (R4): its `isComposing`,
 * or undefined for an event that says nothing (one the page made itself).
 *
 *   composing   one is, though the composer did not hear it start (or the box was replaced
 *               under it): it is composing again.
 *   not         none is. `over`: the composer still waited for one to end, so what waits lands
 *               in a task after this event, as after a compositionend. A compositionend that
 *               never came (2026-12-18 review) ends here, at the person's next key.
 */
export function composingSaid(d: ComposerDictation, composing: boolean | undefined): { d: ComposerDictation; over: boolean } {
  if (composing === undefined) return { d, over: false };
  if (composing) return { d: d.composing ? d : { ...d, composing: true }, over: false };
  return { d, over: waitsForComposition(d) };
}

/**
 * The take is over for the mic, with words or without: nothing typed from here on is typed
 * during it. Unless its words still wait for a composition: they land later, and what the person
 * types until then is typed during the take (the record is ended once they have landed).
 */
export function takeSettled(d: ComposerDictation): ComposerDictation {
  return d.held.length > 0 || !d.typed ? d : { ...d, typed: null };
}

/** Whether a refined final can replace `provisional`: the words sit in the box untouched, and no later dictation owns it. */
export function canRefine(d: ComposerDictation, text: string, provisional: string): boolean {
  const at = d.last;
  return !!at && at.text === provisional && !d.span && text.slice(at.start, at.start + provisional.length) === provisional;
}

/**
 * Words arrived (R4). `now`: they land at once. Otherwise an input method is composing, or
 * words that came before still wait for it: these wait too, so all land in the order they came.
 * `taken`: they are in the box or will be. A caller told so pairs the take with the box and
 * inserts nothing more; told not, a Retry inserts its complete words. So `taken` is said only
 * of words that will land:
 *
 *   a live draft that would wait is dropped (the next one carries all of it);
 *   a refined final whose provisional words still wait takes their place there;
 *   one whose provisional words are the box's last words, untouched, waits;
 *   any other is not taken, as when it lands. That includes one that arrives while another
 *   take's final words wait: those land first and are the box's last words then, so this one
 *   could not replace its own any more (2026-12-18 review: it was held, answered as taken, and
 *   dropped at the landing).
 */
export function arrive(d: ComposerDictation, arrival: Arrival, text: string): { d: ComposerDictation; now: boolean; taken: boolean } {
  if (!d.composing && d.held.length === 0) return { d, now: true, taken: true };
  if (arrival.kind === 'draft') return { d, now: false, taken: false };
  if (arrival.kind === 'refine') {
    const waiting = d.held.findIndex((h) => h.words === arrival.provisional);
    if (waiting >= 0) {
      const held = d.held.map((h, i) => (i === waiting ? { ...h, words: arrival.words } : h));
      return { d: { ...d, held }, now: false, taken: true };
    }
    if (d.held.some((h) => h.kind === 'final') || !canRefine(d, text, arrival.provisional)) return { d, now: false, taken: false };
  }
  return { d: { ...d, held: [...d.held, arrival] }, now: false, taken: true };
}

/**
 * The composition is over: the words that waited for it, in the order they came, and the
 * leaving that waited, which goes once they are in the box.
 */
export function compositionEnded(d: ComposerDictation): { d: ComposerDictation; due: Arrival[]; leaving: Leaving | null } {
  return { d: { ...d, composing: false, held: [], leaving: null }, due: d.held, leaving: d.leaving };
}

/**
 * The box's words are asked to leave it (R4): Send, Interrupt & send, Save for later. Every such
 * way out asks here first.
 *
 *   `now`       they may go, once the `due` words are in the box: words that waited for a
 *               composition belong to the message that was spoken with them.
 *   not `now`   words wait and an input method is composing. They cannot be written under
 *               it and must not stay behind, so the leaving waits for the end of the
 *               composition (compositionEnded hands it back).
 *
 * With no words waiting the box's words go at once, composition or not, as before this rule:
 * a send that did nothing until the person picked a character would be a new fault, and
 * whether a press on Send ends the composition first is the engine's (not known for every one).
 *
 * A leaving that waits never waits for good, and the words that wait are never left behind:
 *
 *   the composition is over (its end, a key or an input event that is not composing, the box
 *   losing the focus): the waiting words land and the leaving goes with them;
 *   asked again while it waits (the person presses the way out a second time, and nothing
 *   ended the composition): it waits only once. The words go `now`, the waiting ones with
 *   them. They land at the caret, under the composition if one is really still open: its
 *   letters go as the person sees them in the box, which is emptied with the message;
 *   the whole box replaced by another text: the leaving is dropped with the words it was to
 *   take (boxReplaced), and the waiting words land in the text the box holds then.
 */
export function wordsLeave(d: ComposerDictation, how: Leaving): { d: ComposerDictation; now: boolean; due: Arrival[] } {
  if (d.composing && d.held.length > 0 && d.leaving === null) return { d: { ...d, leaving: how }, now: false, due: [] };
  return { d: { ...d, held: [], leaving: null }, now: true, due: d.held };
}

/** A draft's or a final's words land. */
export function landWords(d: ComposerDictation, box: BoxFocus, words: string, isDraft: boolean): { d: ComposerDictation; write: BoxWrite; start: number } {
  const landed = landDictation(box, d.span, words, d.typed, isDraft, d.last);
  if (isDraft) {
    return {
      d: { ...d, span: { start: landed.start, length: words.length }, typed: landed.typed },
      // A draft changes the text and nothing else: a box the person is not in gets no caret.
      write: { text: landed.text, caret: box.focused ? landed.caret : null, focus: false },
      start: landed.start,
    };
  }
  // A caret left in front of the words is remembered: the next take's words go behind these (R3).
  const inFront = landed.caret.from === landed.caret.to && landed.caret.to <= landed.start;
  return {
    d: { ...d, span: null, last: inFront ? { start: landed.start, text: words, caret: landed.caret.from } : { start: landed.start, text: words }, typed: null },
    write: { text: landed.text, caret: landed.caret, focus: true },
    start: landed.start,
  };
}

/**
 * A refined final replaces the provisional words. null: it cannot (canRefine). In the box the
 * person is in, their selection is carried through the swap: a caret at the end of the
 * provisional words goes to the end of the refined ones, any other stays where they have it.
 * A box they are not in gets a caret only when it sat at the end of the provisional words.
 */
export function landRefined(d: ComposerDictation, box: BoxFocus, finalText: string, provisional: string): { d: ComposerDictation; write: BoxWrite | null } | null {
  if (!canRefine(d, box.text, provisional)) return null;
  if (finalText === provisional) return { d, write: null };
  const at = d.last!;
  const carry = (pos: number) => shiftCaret(pos, at.start, provisional.length, finalText.length);
  const onPoint = box.from === at.start + provisional.length;
  return {
    d: { ...d, last: { ...at, text: finalText }, typed: d.typed ? { from: carry(d.typed.from) } : null },
    write: {
      text: box.text.slice(0, at.start) + finalText + box.text.slice(at.start + provisional.length),
      caret: box.focused ? { from: carry(box.from), to: carry(box.to) } : onPoint ? { from: carry(box.from), to: carry(box.from) } : null,
      focus: false,
    },
  };
}

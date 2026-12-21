/**
 * The one line under a card's title that says what the thread is about (experiment
 * threads_conversation_status, amendment 1 of 2026-12-15; the user: "I don't even know what thread
 * this belongs to ... the thread name needs to be carefully maintained, also the description or
 * TLDR"). Since 2026-12-18 (the user: a title and the line under it on every card, always) the line
 * is the thread's own maintained `latest`, else a fallback chain of its ask, its decision and its
 * summary, never a sentence cut out of a message (headTldrOf); with none of them, no line. The card draws it whole in body text, the
 * one line under the title (org-threads.css .org-thread-tldr). Pure.
 *
 * It never says the title again, and a decision box never says the title again as its question
 * (questionSaysTitle). A line some box also starts with stays on the head, which sums the card up; that
 * box draws from its next sentence on (bodyWithoutHead), and a box that is only the line keeps it while
 * the head gives way (tests/web/card-head-tldr-repeat.test.ts, card-headline-guard.test.ts,
 * head-line-box-echo-guard.test.ts).
 */
import { nothingLeft, withoutCredentials } from '../../../../src/core/credential-text';
import { firstSentence } from '../../../../src/core/org/ask-card-context';
import { descriptionOf, summaryIsMessage, type Described } from '../../../../src/core/org/thread-reply-view';
import { questionSaidByTitle } from './thread-decision-words';
import { freshLatest } from './thread-reply-card-model';
import { ownDescriptionOf } from './thread-description';
import type { WentWords } from '../../../../src/core/org/thread-went-words';

/** The words of the line: one line, Markdown's leading marks off, its emphasis marks off. */
const plain = (s: string): string => firstSentence(s).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();

/** An ask's line: its first line, Markdown's leading marks and emphasis marks off. */
const askLine = (s: string): string => (s.split('\n').find((l) => l.trim()) ?? '').replace(/^[#>*\-\s]+/, '').replace(/\*\*|__|`/g, '').trim();

/** Words with letters or digits once a code or a password is out of them (src/core/credential-text.ts), else null. */
const said = (s: string): string | null => (s && !nothingLeft(s) ? s : null);

/**
 * A thread's TLDR: its open ask (its first line), else its summary's first sentence; null with neither.
 * A code or a password never reaches the line (the credential rule, before the cut): an ask that held
 * nothing else gives way to the summary.
 */
export function tldrOf(t: Described & { ask?: string; state?: string }, ask?: string): string | null {
  const own = withoutCredentials((ask ?? (t.state === 'needs' ? t.ask : undefined)) ?? '').trim();
  const words = own ? said(askLine(own)) : null;
  if (words) return words;
  const summary = withoutCredentials(descriptionOf(t) ?? '').trim();
  return summary ? said(plain(summary)) : null;
}

/** Words a card draws whole (none: it draws nothing there). */
export type Drawn = string | null | undefined;

/**
 * The list a card kind's own helper made (drawnOnNodeCard, drawnOnPoppedCard, drawnOnChatCard): a
 * card head takes only this, so a card never hands it a list of its own making (`[]` says it draws
 * nothing, which a card with words never does).
 */
export type CardDrawn = readonly Drawn[] & { readonly __cardDrawn: true; readonly decisionWords?: Drawn; readonly descriptionWords?: Drawn; readonly replyWords?: readonly Drawn[]; readonly questionWords?: Drawn; readonly boxWords?: readonly Drawn[] };
/**
 * `decisionWords`: the decision box's own words (its description), a candidate for the line after the ask.
 * `descriptionWords`: the card's Description row's words (thread-description.ts cardDescriptionOf, the one
 * the card hands its boxes too): none of its sentences is the line (review r1 of 2026-12-18, P3).
 * `replyWords`: the replies, answers and summary it draws now, each under the head line through
 * bodyWithoutHead (never a question row, a held ask, his own words, or a box behind a closed fold): a
 * latest that is one of them whole is not the line (2026-12-19).
 * `questionWords`: the question its decision box draws whole: a line the head takes after its latest
 * gave way is never it (review r1 of 2026-12-19, P3).
 * `boxWords`: each box's own words, the open ones' and those behind Load earlier alike (one press shows
 * them): a sentence of the summary one of them draws whole is no line (review r1 of 2026-12-20, B3).
 */
interface DrawnParts { decisionWords?: Drawn; descriptionWords?: Drawn; replyWords?: readonly Drawn[]; questionWords?: Drawn; boxWords?: readonly Drawn[] }
const cardDrawn = (x: Drawn[], { decisionWords, descriptionWords, replyWords = [], questionWords, boxWords = [] }: DrawnParts = {}): CardDrawn => Object.assign(x, {
  __cardDrawn: true as const, ...(decisionWords ? { decisionWords } : {}), ...(descriptionWords ? { descriptionWords } : {}), replyWords: replyWords.filter(Boolean), ...(questionWords ? { questionWords } : {}), boxWords: boxWords.filter(Boolean),
});

/**
 * Words as a repeat is read: a credential masked as on the TLDR, a link's target, Markdown's leading
 * and emphasis marks off, case aside; newlines kept (a line ends a sentence).
 */
const cleaned = (s: string): string => withoutCredentials(s).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[ \t]*[#>*-]+[ \t]*/gm, '').replace(/\*\*|__|`/g, '').toLowerCase();

/** Han, kana: a script written without spaces, where each character is read as a word of its own. */
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
/** One word: a CJK character, or a run of letters and digits (an apostrophe inside it kept: "don't"). */
const WORD = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}])+(?:['\u2019](?:(?![${CJK}])[\\p{L}\\p{N}])+)*`, 'gu');
const CJK_CHAR = new RegExp(`^[${CJK}]$`, 'u');

/** A text's words, in order, punctuation and spaces aside. */
const wordsIn = (s: string): string[] => cleaned(s).match(WORD) ?? [];

/** How many words they count for: a CJK character half of one (about two make a word). */
const weight = (w: readonly string[]): number => w.reduce((n, x) => n + (CJK_CHAR.test(x) ? 0.5 : 1), 0);

/** A text's sentences, each as its words: a sentence ends at an end mark before a space or the end, a CJK end mark, or a line end. */
const sentencesIn = (s: string): string[][] => cleaned(s).split(/[.!?;:]+(?=\s|$)|[\u3002\uff01\uff1f\uff1b\uff1a]+|\n+/u).map((x) => x.match(WORD) ?? []).filter((w) => w.length > 0);

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Where `part` stands as a run of whole words inside `whole`, or -1. */
function runAt(whole: readonly string[], part: readonly string[]): number {
  if (!part.length) return -1;
  for (let i = 0; i + part.length <= whole.length; i++) if (part.every((x, j) => whole[i + j] === x)) return i;
  return -1;
}

/** A TLDR found inside a longer text repeats it from this many words on (shorter, it is a word the text happens to use, not its sentence). */
const HELD_WORDS = 3;

/**
 * The text says the TLDR's words: the same sentence (one of its sentences, or the whole of it), or, a
 * TLDR of HELD_WORDS words or more, the same words in a row inside it. A short TLDR ("No.", "Done.")
 * is never said by a longer sentence that only uses its word ("Cover the beds now", "Two rows are done").
 */
function says(text: string, tldr: readonly string[]): boolean {
  const all = wordsIn(text);
  if (same(all, tldr) || sentencesIn(text).some((s) => same(s, tldr))) return true;
  return weight(tldr) >= HELD_WORDS && runAt(all, tldr) >= 0;
}

/**
 * Words that turn a title into a question or a request and say nothing of their own ("Should we order
 * compost for the bed?" under "Order compost for the bed"). A CJK TLDR around its title keeps its words.
 */
const FILLER = new Set(['should', 'shall', 'we', 'i', 'you', 'do', 'does', 'can', 'could', 'will', 'would', 'is', 'are', 'it', 'please', 'the', 'a', 'an', 'so', 'ok', 'okay', 'then', 'just']);
/** At most this many filler words around a title held inside the TLDR. */
const FILLER_AROUND = 2;

/**
 * The title held inside the TLDR says it only when the TLDR adds nothing: a few filler words around it
 * at most. "Order compost for the bed before Friday?" keeps "before Friday" under "Order compost for
 * the bed". A title cut short (an ellipsis) says the words the TLDR starts with up to its cut.
 */
function titleHeld(tldr: readonly string[], named: readonly string[], cut: boolean): boolean {
  if (weight(named) < HELD_WORDS) return false;
  if (cut && runAt(tldr, named) === 0) return true;
  return fillerAround(tldr, named);
}

/** `named` stands inside `x` with at most FILLER_AROUND filler words around it, and nothing else. */
function fillerAround(x: readonly string[], named: readonly string[]): boolean {
  const at = runAt(x, named);
  if (at < 0) return false;
  const around = [...x.slice(0, at), ...x.slice(at + named.length)];
  return around.length <= FILLER_AROUND && around.every((w) => FILLER.has(w));
}

/** A title cut short ends in an ellipsis: it says the words before it. */
const ELLIPSIS = /(\u2026|\.\.\.)\s*$/u;

/**
 * The TLDR says what the card already draws, read by whole words (says): its title (the same words,
 * the TLDR inside the title, the title inside the TLDR with only filler around it, or the same question
 * reworded: questionSaidByTitle), or a whole text it draws holds it (its summary, its question row, a
 * box's words). Pure.
 */
export function tldrSaid(tldr: string, title: string, drawn: readonly Drawn[] = []): boolean {
  const x = wordsIn(tldr);
  if (!x.length) return false;
  const cut = ELLIPSIS.test(title);
  const bare = title.replace(ELLIPSIS, '');
  const named = wordsIn(bare);
  if (named.length && (says(bare, x) || titleHeld(x, named, cut) || questionSaidByTitle(title, tldr))) return true;
  return drawn.some((d) => !!d && says(d, x));
}

/** A fenced code block's fence line. */
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
/** A heading line: a block of its own. */
const HEADING = /^\s{0,3}#{1,6}(\s|$)/;
/** A block that is no paragraph (a list, a quote, a table, HTML, an indented code line): never taken out. */
const NOT_PROSE = /^(\s{0,3}([-*+]\s|\d+[.)]\s|>|\||<)|\s{4,}|\t)/;

/**
 * A block of a reply's body IS the title, stricter than tldrSaid (the head line's rule, which also
 * reads a reworded question and a text the title only starts as its own): its words are the title's
 * words (sameWords: case, punctuation and Markdown marks aside), or the title with at most a few filler
 * words around it ("So, mulch the beds?"). A title cut short (an ellipsis) is its whole words before
 * the cut, the last one maybe cut in half; a block that goes on past the cut says more than the head
 * drew and stays. An answer that rewords the question ("No, do not move the tomatoes") always stays.
 */
function blockIsTitle(block: string, title: string): boolean {
  const x = wordsIn(block);
  const cut = ELLIPSIS.test(title);
  const named = wordsIn(title.replace(ELLIPSIS, ''));
  if (!x.length || !named.length) return false;
  if (same(x, named)) return true;
  if (!cut) return weight(named) >= HELD_WORDS && fillerAround(x, named);
  const whole = named.slice(0, -1), half = named[named.length - 1]!;
  if (weight(whole) >= HELD_WORDS && same(x, whole)) return true;
  return x.length === named.length && same(x.slice(0, -1), whole) && x[x.length - 1]!.startsWith(half);
}

/**
 * A first line that is a line of its own (the renderer draws a newline as a break): a whole bold line,
 * or one that ends its sentence. A line that runs on into the next is part of a longer sentence.
 */
const lineOfItsOwn = (line: string): boolean => {
  const t = line.trim();
  return /^(\*\*|__)[^*_]+(\*\*|__)$/.test(t) || /[.!?\u3002\uff01\uff1f]$/u.test(t.replace(/(\*\*|__|`)+$/, ''));
};

/**
 * A reply's body as a card draws it under its title: each paragraph or heading that IS the title
 * (blockIsTitle) left out, and so is the body's first line when it is the title and a line of its own
 * (a bold line, or a sentence, over its words). The rest is the text as it was; a body that was only
 * its title is ''. Code, lists and quotes stay whole; a longer sentence, a reworded answer to a question
 * title, a paragraph that goes on past a cut title and a soft-wrapped first line keep every word.
 * 2026-12-18 (QA, three task-opened cards): the opener's first paragraph was the title, drawn a second
 * time in the reply; review r1: the head's looser rule cut real answers. Guard:
 * tests/web/reply-body-title-guard.test.ts. Pure.
 */
export function bodyWithoutTitle(text: string, title: string | null | undefined): string {
  if (!text) return '';
  if (!title?.trim()) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let changed = false;
  let first = true;
  for (let i = 0; i < lines.length;) {
    const line = lines[i]!;
    if (!line.trim()) { out.push(line); i++; continue; }
    if (FENCE.test(line)) {
      const mark = FENCE.exec(line)![1]!;
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trimStart().startsWith(mark)) j++;
      out.push(...lines.slice(i, j + 1));
      i = j + 1; first = false; continue;
    }
    if (HEADING.test(line)) {
      if (blockIsTitle(line, title)) changed = true; else out.push(line);
      i++; first = false; continue;
    }
    let j = i + 1;
    while (j < lines.length && lines[j]!.trim() && !HEADING.test(lines[j]!) && !FENCE.test(lines[j]!)) j++;
    const block = lines.slice(i, j);
    if (NOT_PROSE.test(line)) out.push(...block);
    else if (blockIsTitle(block.join('\n'), title)) changed = true;
    else if (first && block.length > 1 && lineOfItsOwn(line) && blockIsTitle(line, title)) { out.push(...block.slice(1)); changed = true; }
    else out.push(...block);
    i = j; first = false;
  }
  // Blank lines left at its start or end go; a first line's own indent (code) stays.
  return changed ? out.join('\n').replace(/^\s*\n/, '').trimEnd() : text;
}

/**
 * Where a reply's opening may end: a full stop, a question or an exclamation mark (and the emphasis it
 * closes) before a space or the end, their CJK marks, or a line end (a heading or a bold line of its
 * own, drawn as a break). Never a colon or a semicolon: what follows one is the same sentence ("Yes:
 * two beds." under "Yes" keeps its words; review r1 of 2026-12-19).
 */
const SENTENCE_END = /[.!?]+(?:\*\*|__|[*_`])*(?=\s|$)|[\u3002\uff01\uff1f]+(?:\*\*|__|[*_`])*|\n/gu;

/** Emphasis the cut part opened and did not close: the rest opens it again, so its words keep their look. */
const reopened = (cut: string): string => ['**', '__'].filter((m) => cut.split(m).length % 2 === 0).join('');

/**
 * A reply's body as drawn under a head that says `head`: its leading sentence or sentences that say the
 * head's line word for word (sameWords: case, punctuation and Markdown marks aside) left out, the rest
 * drawn from the next sentence on (2026-12-19, QA on his data: a card's `latest` was the first sentence
 * of its newest reply, read under the title and again in the box). A body that is nothing but the line
 * keeps every word (the head gives way instead: headTldrOf), and so does one that opens with a list, a
 * quote, a table or code, or says the line inside a longer sentence. Only what is drawn: copy, Show all
 * and Split read the stored reply. Guard: tests/web/head-line-box-echo-guard.test.ts. Pure.
 */
export function bodyWithoutHead(text: string, head: string | null | undefined): string {
  const line = head ? wordsIn(head) : [];
  if (!text || !line.length) return text;
  const first = text.replace(/^\s+/, '');
  if (FENCE.test(first) || NOT_PROSE.test(first)) return text;
  for (const m of first.matchAll(SENTENCE_END)) {
    const end = m.index! + m[0].length;
    const cut = first.slice(0, end);
    const said = wordsIn(cut);
    if (said.length > line.length) break;
    if (!same(said, line)) continue;
    let rest = first.slice(end);
    if (!wordsIn(rest).length) return text;
    // Cut inside its first line: a heading's mark stays with its rest; else the rest starts on its next line.
    const sameLine = !cut.includes('\n') && !/^[ \t]*\n/.test(rest);
    rest = sameLine ? (/^#{1,6}[ \t]+/.exec(first)?.[0] ?? '') + rest.trimStart() : rest.replace(/^([ \t]*\n)+/, '');
    return reopened(cut) + rest;
  }
  return text;
}

/** A text's sentences as the line draws them: each line, then each sentence in it, its marks off; a code or a password masked first. */
function lineSentences(s: string | null | undefined): string[] {
  const out: string[] = [];
  for (const line of withoutCredentials(s ?? '').split('\n')) {
    let rest = line.replace(/^[#>*\-\s]+/, '').trim();
    while (rest) {
      const m = /^.*?(?:[.!?]+(?=\s|$)|[\u3002\uff01\uff1f]+)/u.exec(rest);
      const piece = m ? m[0] : rest;
      const words = said(piece.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim());
      if (words) out.push(words);
      rest = rest.slice(piece.length).trim();
    }
  }
  return out;
}

/** The line is the whole of a text the card draws (the same words, nothing more): a box that says more keeps it under the head. */
const wholeOf = (line: string, drawn: readonly Drawn[]): boolean => { const x = wordsIn(line); return drawn.some((d) => !!d && same(wordsIn(d), x)); };

/** Two texts say the same words, whole words, case and marks aside. Pure. */
export const sameWords = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && same(wordsIn(a), wordsIn(b));

/**
 * Words that close a line as an ask and say nothing of their own (", ok?", "shall I go ahead?", "what do
 * you think?"). Never a word that answers (review of 2026-12-18: "yes", "no", "not now", a time, a reason
 * under the title is the answer, never filler), and a tail counts only on a line that asks (nearTitle).
 */
const ASK_TAIL = new Set(['go', 'ahead', 'confirm', 'agree', 'fine', 'sound', 'sounds', 'good', 'what', 'think', 'thoughts', 'proceed', 'approve', 'or', 'let', 'me', 'know', 'that', 'this']);
/** The line ends as a question: only then is its tail an ask ("Mulch the beds: go ahead." is his yes). */
const ASKS = /[?\uff1f]\s*$/u;
/** At most this many such words close the line. */
const ASK_TAIL_MAX = 5;

/**
 * The line says the title again, nearly (2026-12-18, QA on his data: merged records' folded rows read
 * almost the same sentence twice, their title and a line from the thread they went into): tldrSaid's
 * title rule, or the title's words in the same order with only case, punctuation and filler words
 * apart, and at its end at most a short ask ("Mulch the rose beds, shall I go ahead?" under "Mulch the
 * rose beds"). A line that adds a word of its own ("before Friday"), or answers ("not now", "? No.",
 * "go ahead." said as his yes), stays. Pure.
 */
export function nearTitle(line: string | null | undefined, title: string): boolean {
  if (!line?.trim() || !title.trim()) return false;
  if (tldrSaid(line, title)) return true;
  const named = wordsIn(title.replace(ELLIPSIS, '')).filter((w) => !FILLER.has(w));
  if (weight(named) < HELD_WORDS) return false;
  const x = wordsIn(line).filter((w) => !FILLER.has(w));
  let end = x.length;
  if (ASKS.test(line)) while (end > named.length && ASK_TAIL.has(x[end - 1]!)) end--;
  return x.length - end <= ASK_TAIL_MAX && same(x.slice(0, end), named);
}

/**
 * A thread as the head line reads it: its title, ask, state, own `latest`, opener and messages (with the
 * node's answers); `went`, on a record that keeps no words (a merge's record, a move's pointer), the words
 * of the thread it went into (core/org/thread-went-words.ts).
 */
export type HeadThread = Described & {
  title: string; ask?: string; state?: string; latest?: string; latest_at?: string; replyIs?: string; description?: string;
  opener?: { text?: string }; messages?: readonly { text?: string; answer?: { text?: string } }[];
  went?: WentWords;
};

/** A record with no words of its own read as the thread it went into (its latest, summary and own description; never its messages' words), its own title kept; its description's time with it. */
function wentThread(t: HeadThread): { t: HeadThread; desc: { at?: string } } | null {
  const w = t.went;
  if (!w) return null;
  return {
    t: {
      title: t.title, state: 'answered',
      ...(w.latest ? { latest: w.latest, ...(w.latest_at ? { latest_at: w.latest_at } : {}) } : {}),
      ...(w.reply ? { reply: w.reply } : {}),
      ...(w.description ? { description: w.description } : {}),
    },
    desc: w.reply_at ? { at: w.reply_at } : {},
  };
}

/**
 * The line under a card's title: the thread's own TLDR (2026-12-18, the user: the thread must have its
 * own one-line summary, always shown, kept up to date as a task is; never a copy of the conversation).
 * Its stored `latest` (the one line its agent keeps on every card line and thread_update:
 * src/core/org/thread-latest-write.ts) whenever it has one written for the current description
 * (freshLatest, the folded row's own rule: `desc` is the description the card draws, its time); a box
 * that opens with it draws from its next sentence on (bodyWithoutHead). It gives way only when it is
 * nearly the title, or the whole of a reply, answer or summary the card draws (that box keeps its words;
 * the folded row, drawing none, keeps the line). A thread with none, or
 * a stale one, takes the approved fallback ("while the thread waits on your decision, it says what you
 * decide; otherwise the first sentence of its summary"), never its title again (tldrSaid's whole-word
 * title rule). The candidates, in order: the ask's first line while it waits on him (or the held ask
 * the card passes), kept unless it is word for word the title (a card waiting on his decision always
 * says what he decides: "Mulch the rose beds, shall I go ahead?" stays under "Mulch the rose beds");
 * the decision box's own words, the summary (never one that is a message filed again: summaryIsMessage,
 * its reply drawn below), its own description field, each by sentence, then an ask it no longer waits
 * on, each never nearly the title (nearTitle); the first that is not a text the card draws whole (a
 * drawn text whole only when nothing else is left), so a folded row (drawing nothing) and its open
 * card say the same line; never a sentence of the card's Description row (`drawn.descriptionWords`)
 * while another is left. Never a sentence cut out of a
 * message: not his opener or later words, not a reply or answer body (2026-12-19, QA on his data: 10
 * closed cards with no latest read one of their replies word for word under the title; a reply keeps
 * no line of its own to take instead). A record with no words of its own (a merge's, a move's
 * pointer) reads the thread it went into (`went`) by the same rule. Null when nothing is left.
 * Guard: tests/web/card-head-no-raw-reply-guard.test.ts. Pure.
 */
export function headTldrOf(given: HeadThread, { ask, drawn = [], desc: drawnDesc }: { ask?: string; drawn?: readonly Drawn[]; desc?: { at?: string } | null } = {}): string | null {
  const went = wentThread(given);
  const t = went?.t ?? given;
  const desc = went ? went.desc : drawnDesc;
  // The replies, answers and summary the card draws, as drawn under its title.
  const replies = ((drawn as Partial<CardDrawn>).replyWords ?? []).map((d) => bodyWithoutTitle(d ?? '', t.title));
  const latest = said(withoutCredentials(freshLatest(t, desc) ?? '').replace(/\s+/g, ' ').trim());
  const kept = latest && !nearTitle(latest, t.title) ? latest : null;
  // A reply that is nothing but its latest keeps its words (bodyWithoutHead): the head takes the next line of its chain then.
  const echoed = !!kept && wholeOf(kept, replies);
  if (kept && !echoed) return kept;
  const own = withoutCredentials((ask ?? (t.state === 'needs' ? t.ask : undefined)) ?? '').trim();
  const asked = own ? said(askLine(own)) : null;
  const words = (drawn as Partial<CardDrawn>).decisionWords;
  // The Description row under the head holds these whole: the head never says one of them again.
  const described = lineSentences((drawn as Partial<CardDrawn>).descriptionWords);
  // A summary sentence a box still draws under a head that says it (review r2 finding 3): the box drops a
  // head line only where it opens with it (bodyWithoutHead), so one inside its words would be read twice.
  const boxWords = ((drawn as Partial<CardDrawn>).boxWords ?? []).filter((w): w is string => !!w);
  const inBoxes = (x: string): boolean => wholeOf(x, boxWords) || boxWords.some((w) => lineSentences(bodyWithoutHead(w, x)).some((s) => sameWords(s, x)));
  const pool = [
    // What he decides, unless it is only the title again (then the decision box asks it).
    ...(asked && !sameWords(asked, t.title) ? [asked] : []),
    ...[
      ...lineSentences(words),
      // The summary, unless it is an answer or a part of a reply filed again: that is the conversation, drawn below;
      // never a sentence of it a box draws whole, shown or behind Load earlier (review r1 B3: the head and the box said it at once).
      // Nor one a box draws under it, its opening sentence aside (that one the box leaves out under the head).
      ...(summaryIsMessage(t) ? [] : lineSentences(descriptionOf(t)).filter((x) => !inBoxes(x))),
      // Its own description (thread_create, thread_update: OrgThread.description), the thread's words, never a message's.
      ...lineSentences(ownDescriptionOf(t)),
      // An ask it no longer waits on (answered, closed): the card draws it as its summary when nothing else is there (thread-view.ts cardView).
      ...(own ? [] : lineSentences(t.ask)),
    ].filter((x) => !nearTitle(x, t.title)),
  ];
  const lines = pool.filter((x) => !described.some((d) => sameWords(d, x)));
  // Its latest gave way to a reply drawn whole (2026-12-19): the next line is neither a reply drawn
  // whole nor the question its decision box draws (review r1, P3), else no line.
  if (echoed) {
    const q = (drawn as Partial<CardDrawn>).questionWords;
    const asks = (x: string): boolean => !!q && (sameWords(x, askLine(q)) || lineSentences(q).some((s) => sameWords(s, x)));
    const left = lines.filter((x) => !asks(x));
    return left.find((x) => !wholeOf(x, drawn) && !wholeOf(x, replies)) ?? [...left, ...pool.filter((x) => !asks(x))].find((x) => !wholeOf(x, replies)) ?? null;
  }
  const free = lines.find((x) => !wholeOf(x, drawn));
  if (free) return free;
  // Every word it has is the Description's (an explicit open with no latest yet: its own description
  // field): the head still has its line, the Description's first, as the row is folded by default.
  return lines[0] ?? pool[0] ?? null;
}

/**
 * A decision box's question says again what the card's title says (tldrSaid's whole-word rule, a
 * question reworded too): then the box draws no question line (2026-12-18, the user's card read its
 * title a second time as its question). The head's line never stands in for it: that is one plain line
 * cut short, the box's question is whole with its links (review r1). Pure.
 */
export function questionSaysTitle(question: string | null | undefined, title: string): boolean {
  const q = question?.trim();
  return !!q && tldrSaid(q, title);
}

/** The TLDR line a head last drew, and whether it was held then (heldTldrOf). */
export interface HeldTldr { held: boolean; line: string | null }

/**
 * The TLDR line a head draws while `held` (thread-fold.tsx useThreadFold `nameHeld`: the stretch its
 * latest line is held, from the turn his press started to his next input in the list outside the card):
 * drawn, or not, as it was when the hold began. What the card draws changes in that stretch (a decision
 * he answered leaves its box when his stay ends), so the line `now` would come or go with it and move
 * the box he reads (2026-12-18: the head grew 21 px after a decision's stay); a line drawn at the start
 * keeps its place with its newest words. Not held: `now`. Pure.
 */
export function heldTldrOf(was: HeldTldr, now: string | null, held: boolean): string | null {
  if (!held || !was.held) return now;
  return was.line === null ? null : now ?? was.line;
}

/** A card's boxes as drawn open: each box's own words, his messages in it, and the decision box's (behind Earlier: not drawn until he opens it). */
interface OpenBox { text?: string; messages?: readonly { text?: string }[] }
interface OpenBoxes { decision?: OpenBox | null; open: readonly OpenBox[]; earlier?: readonly OpenBox[] }
const boxTexts = (x: OpenBox | null | undefined): Drawn[] => (x ? [x.text, ...(x.messages ?? []).map((m) => m.text)] : []);
const openBoxTexts = (b: OpenBoxes | null | undefined): Drawn[] => (b ? [...boxTexts(b.decision), ...b.open.flatMap(boxTexts)] : []);
/** Every box's own words, the decision's, the open ones' and those behind Load earlier, open or shut (CardDrawn boxWords). */
export const everyBoxText = (b: OpenBoxes | null | undefined): Drawn[] => (b ? [b.decision?.text, ...b.open.map((x) => x.text), ...(b.earlier ?? []).map((x) => x.text)] : []);
/** The boxes' own words, his messages in them aside (drawn as his bubbles, never through bodyWithoutHead). */
const boxBodies = (b: OpenBoxes | null | undefined, earlierOpen = false): Drawn[] => (b ? [b.decision?.text, ...b.open.map((x) => x.text), ...(earlierOpen ? (b.earlier ?? []).map((x) => x.text) : [])] : []);

/** The words a card's entries draw (thread-reply-entries.tsx, drawn without boxes): each answer row's, each holding row's. */
export const entryWords = (entries: readonly { text?: string }[], holding: readonly { answer?: { text?: string } }[]): Drawn[] => [...entries.map((e) => e.text), ...holding.map((h) => h.answer?.text)];

/**
 * What the node's own card draws whole besides its title (OrgThreads.tsx ThreadCard): its body's
 * summary, its head's latest line, its open boxes, its decision's background and summary (the held
 * decision's detail, the summary a box with no words takes), and a held ask drawn without boxes (its
 * question and detail). Its decision's question is not in it: the box drops a question its title says
 * (questionSaysTitle), never the head a line the question says. The decision box's own words (its
 * detail, else its box's text) are a candidate for the line. Folded (its copy in Watching, one line
 * until he opens it) it draws its head alone: its latest line, nothing of its decision, body or held ask.
 * Its replies (replyWords): its body, its boxes' own words (those behind Load earlier while it is open)
 * and, drawn without boxes, its entries (thread-reply-entries.tsx).
 */
export function drawnOnNodeCard(x: {
  folded?: boolean; body?: Drawn; latest?: Drawn; boxes?: OpenBoxes | null;
  decision?: { detail?: Drawn; summary?: Drawn } | null;
  /** What its held ask draws whole without boxes: one text, or the ask card's question and background, each a whole text of its own (2026-12-20, top-thread-one-ask.spec.ts: the head's line repeated the ask card's question). */
  held?: Drawn | readonly Drawn[];
  /** Its Description row's words (thread-description.ts cardDescriptionOf), while it draws that row. */
  description?: Drawn;
  /** Drawn without boxes, the words of its entries (its answers and holding replies, each its own row). */
  entries?: readonly Drawn[] | null;
  /** Its boxes behind Load earlier are open (thread-card-text.tsx CardEarlierOpen). */
  earlierOpen?: boolean;
  /** The question its decision box draws whole (thread-card-decision.tsx ownQuestion). */
  question?: Drawn;
}): CardDrawn {
  if (x.folded) return cardDrawn([x.latest]);
  return cardDrawn([x.body, x.latest, ...openBoxTexts(x.boxes), ...(x.decision ? [x.decision.detail, x.decision.summary] : []), ...(Array.isArray(x.held) ? x.held : [x.held as Drawn]), x.description], {
    decisionWords: x.decision ? (x.decision.detail || x.boxes?.decision?.text) : undefined, descriptionWords: x.description,
    replyWords: [x.body, ...boxBodies(x.boxes, x.earlierOpen), ...(x.entries ?? [])], questionWords: x.question, boxWords: everyBoxText(x.boxes),
  });
}

/**
 * What a thread of a task below draws whole besides its title (PoppedThreadCard.tsx): its question
 * row (only while it decides nothing: a decision says its question in its box, which drops one its
 * title says); its detail (the held decision's, else the summary); its reply body's summary; its open
 * boxes. With a decision box, its own words (the detail, else the box's text) are a candidate for the line.
 */
export function drawnOnPoppedCard(x: {
  ask?: Drawn; detail?: Drawn; summary?: Drawn; boxes?: OpenBoxes | null; description?: Drawn;
  /** Its body is its entries (thread-reply-body.tsx): their words, and its detail is not drawn. */
  entries?: readonly Drawn[] | null;
  earlierOpen?: boolean; question?: Drawn;
}): CardDrawn {
  return cardDrawn([x.ask, x.detail, x.summary, ...openBoxTexts(x.boxes), x.description], {
    decisionWords: x.boxes?.decision ? (x.detail || x.boxes.decision.text) : undefined, descriptionWords: x.description,
    replyWords: [...(x.entries ? x.entries : [x.detail]), x.summary, ...boxBodies(x.boxes, x.earlierOpen)], questionWords: x.question, boxWords: everyBoxText(x.boxes),
  });
}

/**
 * What a folded row draws besides its title (thread-fold.tsx ThreadFoldedItem: a card folded by its word or
 * by him, a read card, a closed one, a merged record): nothing, so its line is the thread's own data alone,
 * its latest or the fallback's first candidate (2026-12-18, QA: 45 of his cards drew the name and no words).
 * `description`: the Description its open card draws (thread-description.ts cardDescriptionOf), so the row
 * skips its sentences as the open card's head does and both say the same line (review of 2026-12-18).
 * `boxWords`: the words of the boxes its open card draws (everyBoxText), skipped as there too (review r2 finding 4).
 */
export function drawnOnFoldedRow(description?: Drawn, boxWords?: readonly Drawn[]): CardDrawn {
  return cardDrawn([], { descriptionWords: description, ...(boxWords ? { boxWords } : {}) });
}

/** What the chat card draws whole besides its title (sessions/chat-thread-card.tsx): its words, full or light (none while its fold is shut), and its Description row's words while it draws that row. */
export function drawnOnChatCard(x: { words?: Drawn; description?: Drawn }): CardDrawn {
  return cardDrawn([x.words, x.description], { descriptionWords: x.description, replyWords: [x.words] });
}

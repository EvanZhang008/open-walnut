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
 * head-line-box-echo-guard.test.ts). A line that is a question the card draws in a box is not drawn: the
 * question says it (2026-12-27; card-says-what-it-asks.test.ts).
 */
import { nothingLeft, withoutCredentials } from '../../../../src/core/credential-text';
import { firstSentence } from '../../../../src/core/org/ask-card';
import { sentenceEnds } from '../../../../src/lib/sentence-ends';
import { descriptionOf, summaryIsMessage, type Described } from '../../../../src/core/org/thread-reply-view';
import { ELLIPSIS, FILLER, HELD_WORDS, fillerAround, same, tldrSaid, weight, wordsIn } from '../../../../src/core/org/title-said';
import { freshLatest } from './thread-reply-card-model';
import { lastDecided, lineOver } from '../../../../src/core/org/thread-line-over';
import { pickLabelOf } from '../../../../src/core/org/thread-repick';
import { choseWord } from './stay-words';
import { ownDescriptionOf } from './thread-description';
import type { WentWords } from '../../../../src/core/org/thread-went-words';

export { tldrSaid };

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
export type CardDrawn = readonly Drawn[] & { readonly __cardDrawn: true; readonly decisionWords?: Drawn; readonly descriptionWords?: Drawn; readonly replyWords?: readonly Drawn[]; readonly questionWords?: readonly Drawn[]; readonly boxWords?: readonly Drawn[] };
/**
 * `decisionWords`: the decision box's own words (its description), a candidate for the line after the ask.
 * `descriptionWords`: the card's Description row's words (thread-description.ts cardDescriptionOf, the one
 * the card hands its boxes too): none of its sentences is the line (review r1 of 2026-12-18, P3).
 * `replyWords`: the replies, answers and summary it draws now, each under the head line through
 * bodyWithoutHead (never a question row, a held ask, his own words, or a box behind a closed fold): a
 * latest that is one of them whole is not the line (2026-12-19).
 * `questionWords`: each question it draws whole, the one it waits on and those it keeps open: the line is never one of them, whatever
 * candidate says it (2026-12-27, the user's cards: the same question stood under the title and in its box).
 * `boxWords`: each box's own words, the open ones' and those behind Load earlier alike (one press shows
 * them): a sentence of the summary one of them draws whole is no line (review r1 of 2026-12-20, B3).
 */
interface DrawnParts { decisionWords?: Drawn; descriptionWords?: Drawn; replyWords?: readonly Drawn[]; questionWords?: readonly Drawn[]; boxWords?: readonly Drawn[] }
const cardDrawn = (x: Drawn[], { decisionWords, descriptionWords, replyWords = [], questionWords = [], boxWords = [] }: DrawnParts = {}): CardDrawn => Object.assign(x, {
  __cardDrawn: true as const, ...(decisionWords ? { decisionWords } : {}), ...(descriptionWords ? { descriptionWords } : {}), replyWords: replyWords.filter(Boolean), questionWords: questionWords.filter(Boolean), boxWords: boxWords.filter(Boolean),
});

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
 * Where a reply's opening may end: at a sentence's end (src/lib/sentence-ends.ts) or a line's (a heading or a bold line of
 * its own, drawn as a break). Never a colon or a semicolon: what follows one is the same sentence ("Yes:
 * two beds." under "Yes" keeps its words; review r1 of 2026-12-19).
 */
function* openingEnds(text: string): Generator<number> {
  for (let from = 0; from < text.length;) {
    const at = text.indexOf('\n', from), end = at < 0 ? text.length : at, line = text.slice(from, end), ends = sentenceEnds(line);
    for (const x of ends) yield from + x;
    if (at >= 0) yield at + 1;
    from = end + 1;
  }
}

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
  for (const end of openingEnds(first)) {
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
    const rest = line.replace(/^[#>*\-\s]+/, '').trim();
    let from = 0;
    for (const end of [...sentenceEnds(rest), rest.length]) {
      const words = said(rest.slice(from, end).replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim());
      if (words) out.push(words);
      from = end;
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
  title: string; ask?: string; state?: string; latest?: string; latest_at?: string; latestSaid?: string; replyIs?: string; description?: string;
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
 * the card passes), kept unless it is word for word the title (a row waiting on his decision always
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
 * pointer) reads the thread it went into (`went`) by the same rule. Null when nothing is left, and when
 * the line would be the question the card draws in its box: the question says it (2026-12-27).
 * Guard: tests/web/card-head-no-raw-reply-guard.test.ts. Pure.
 */
export function headTldrOf(given: HeadThread, o: HeadLineFrom = {}): string | null {
  const line = chainLine(given, o);
  return line && inQuestion(line, o.drawn) ? null : line;
}

interface HeadLineFrom { ask?: string; drawn?: readonly Drawn[]; desc?: { at?: string } | null }

/** `line` stands in a question the card draws whole: its first line, or a sentence of it. */
const inQuestion = (line: string, drawn: readonly Drawn[] = []): boolean =>
  ((drawn as Partial<CardDrawn>).questionWords ?? []).some((q) => !!q && (sameWords(line, askLine(q)) || lineSentences(q).some((s) => sameWords(s, line))));

/** The first line of the chain headTldrOf reads, a question the card draws or not. */
function chainLine(given: HeadThread, { ask, drawn = [], desc: drawnDesc }: HeadLineFrom): string | null {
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
  // He has decided what that line asked: until the node writes the next, it says what he chose.
  const decided = lastDecided(t), pick = decided && pickLabelOf(decided, t), chose = pick ? said(withoutCredentials(choseWord(pick))) : null;
  if (chose && lineOver(t)) return chose;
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
      // Never one he has decided: what he chose says that.
      ...(own || decided ? [] : lineSentences(t.ask)),
      ...(chose ? [chose] : []),
    ].filter((x) => !nearTitle(x, t.title)),
  ];
  const lines = pool.filter((x) => !described.some((d) => sameWords(d, x)));
  // Its latest gave way to a reply drawn whole (2026-12-19): the next line is neither a reply drawn
  // whole nor the question its decision box draws (review r1, P3), else no line.
  if (echoed) {
    const left = lines.filter((x) => !inQuestion(x, drawn));
    return left.find((x) => !wholeOf(x, drawn) && !wholeOf(x, replies)) ?? [...left, ...pool.filter((x) => !inQuestion(x, drawn))].find((x) => !wholeOf(x, replies)) ?? null;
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

/** The TLDR line a head last drew, whether it was held then (heldTldrOf), and the words of the decision's box that left that line out, as the head says it. */
export interface HeldTldr { held: boolean; line: string | null; leftOut?: string | null }

/**
 * The TLDR line a head draws while `held` (thread-fold.tsx useThreadFold `nameHeld`: the stretch its
 * latest line is held, from the turn his press started to his next input in the list outside the card):
 * drawn, or not, as it was when the hold began. What the card draws changes in that stretch (a decision
 * he answered leaves its box when his stay ends), so the line `now` would come or go with it and move
 * the box he reads (2026-12-18: the head grew 21 px after a decision's stay); a line drawn at the start
 * keeps its place with its newest words. Not held: `now`. Pure.
 *
 * `words`: those the decision's box draws. A sentence they leave out for the head stays in the head while that box draws them: a reply
 * gave it back to the box, and his choices went a line down under his eyes (2026-12-29, 21 px at 390). Drawn anew, the head says the newest.
 */
export function heldTldrOf(was: HeldTldr, now: string | null, held: boolean, words: string | null = null): string | null {
  if (words && was.leftOut === words) return was.line;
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
  held?: Drawn;
  /** Its Description row's words (thread-description.ts cardDescriptionOf), while it draws that row. */
  description?: Drawn;
  /** Drawn without boxes, the words of its entries (its answers and holding replies, each its own row). */
  entries?: readonly Drawn[] | null;
  /** Its boxes behind Load earlier are open (thread-card-text.tsx CardEarlierOpen). */
  earlierOpen?: boolean;
  /** The questions it draws whole, each in its box (kept-question.ts questionsDrawn). */
  questions?: readonly Drawn[];
}): CardDrawn {
  if (x.folded) return cardDrawn([x.latest]);
  return cardDrawn([x.body, x.latest, ...openBoxTexts(x.boxes), ...(x.decision ? [x.decision.detail, x.decision.summary] : []), x.held, x.description], {
    decisionWords: x.decision ? (x.decision.detail || x.boxes?.decision?.text) : undefined, descriptionWords: x.description,
    replyWords: [x.body, ...boxBodies(x.boxes, x.earlierOpen), ...(x.entries ?? [])], questionWords: x.questions, boxWords: everyBoxText(x.boxes),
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
  earlierOpen?: boolean; questions?: readonly Drawn[];
}): CardDrawn {
  return cardDrawn([x.ask, x.detail, x.summary, ...openBoxTexts(x.boxes), x.description], {
    decisionWords: x.boxes?.decision ? (x.detail || x.boxes.decision.text) : undefined, descriptionWords: x.description,
    replyWords: [...(x.entries ? x.entries : [x.detail]), x.summary, ...boxBodies(x.boxes, x.earlierOpen)], questionWords: x.questions, boxWords: everyBoxText(x.boxes),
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
export function drawnOnChatCard(x: { words?: Drawn; description?: Drawn; questions?: readonly Drawn[] }): CardDrawn {
  return cardDrawn([x.words, x.description], { descriptionWords: x.description, replyWords: [x.words], questionWords: x.questions });
}

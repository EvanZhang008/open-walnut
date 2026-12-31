/**
 * Every card of a turn that has no words of its own speaks for the words the turn gave its thread
 * (fix pass 1 of the build, then review round 1, 2026-12-02).
 * A line the Stop check held (held lines keep no part: the hook's shape has no words), or a line of
 * the final message with no words above it, has lost its part. Without this, a result the session
 * wrote above a line that a hold then sent back never reached its card, and a turn ending on a
 * placement line alone gave another thread's words to that card (review round 1, M1, M2).
 *
 * One rule, at the turn's end (reply-card.ts applyReplyCards), for EVERY card with no part and no
 * summary of its own: the card takes the turn's words for its thread, every message's line for it
 * with words above it joined by the turn's rule (lib/card-turn.ts joinTurnWords: a later one added
 * below the earlier ones, in place only of words it says again; the lines as they name threads
 * now: cardsNow). When no
 * message of the turn holds one, the turn's last message with words gives its whole text only when
 * that message holds no card line at all and no message of the turn holds an opening line
 * (threads_card_stream: the turn is read as one, card-turn.ts, and a fault's words go on no card).
 * When that message holds lines (none opening), the words after its last line are no line's part
 * (lib/card-turn.ts textAfterLastLine): they go to the one thread whose line is left with no words
 * (the line first, the answer below it: 2026-12-16 review of the misanswer fix), and to none when two
 * are (whose they are cannot be told). Otherwise the card gets no part (its state and latest line
 * only: another thread's words never land on it). reply-part.ts partWords then decides what is
 * written, as for any part.
 *
 * Where the turn's messages come from: the turn-end hook's own record (session-hooks/derive/session.ts
 * noteReply, handed as OnTurnCompletePayload.replies): every main-lane message of the turn the user
 * saw, by message id, as the stream gave it, so its card lines stand where they stood. The transcript
 * cannot give them: its rows carry the words with Walnut's lines taken out (history-parse.ts
 * splitInternalLines, the lines in `hidden` with no place) and fold a message of lines only into the
 * row before it (review round 1: the first read from it gave one thread's words to another). So
 * nothing is read at the turn's end. The hook state is in memory: what a restart lost before the
 * turn's end is not there, and such a card is written with no part, as a card with no words always
 * was; a message cut at the record's cap loses its tail, so its line, and its card gets no part too.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { namesToo } from './answers-too.js';
import { cardReadNow } from './card-read-now.js';
import { readTurnBlocks } from '../../lib/card-turn-blocks.js';
import { textAfterLastLine, turnOpensCards, turnWordsOf } from '../../lib/card-turn.js';
import { withoutWalnutControl } from '../../lib/walnut-control-text.js';
import { REPLY_PART_MAX, replyPartText } from './reply-part.js';
import { cardsNow, lineSlot, saysTheDecision, turnLinesNow } from './reply-card-decision.js';
import { cardStreamNow } from './card-stream-switch.js';
import type { ThreadsFile } from './threads-model.js';

/** A card that carries no words: no part, no summary (an older-rule line keeps its summary as its words), and none of the turn's answers beside it (CardTag `also`). Pure. */
const wordless = (c: CardTag): boolean => !replyPartText(c.part) && !c.summary?.trim() && !c.also?.length;

/** A message's text with Walnut's lines out, its paragraphs folded as the chat shows them. Pure. */
const wholeText = (text: string): string => replyPartText(withoutWalnutControl(text).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n'));

/**
 * The cards with their parts taken from the turn's `messages` (oldest first, each whole with its
 * card lines: see the header). `file`: the threads now, so a line naming an id a merge put under
 * another thread speaks for that thread, as the cards do. Pure but for the switch.
 */
export function partsFromTurn(cards: readonly CardTag[], replies: readonly string[], file?: ThreadsFile): CardTag[] {
  const { reads, texts } = readTurnBlocks(replies, cardReadNow()), messages = texts.map((x) => x ?? '');
  // Named as the threads are now, the one way every reader names them (reply-card-decision.ts turnLinesNow).
  const byMessage = file ? turnLinesNow(file, reads) : reads;
  const at = messages.map((m) => wholeText(m) !== '').lastIndexOf(true);
  // threads_card_stream in force (cardStreamNow): a turn with an opening line is never filed whole.
  const whole = at >= 0 && !(cardStreamNow() && turnOpensCards(reads));
  const lastWhole = whole && !reads[at].tagged ? wholeText(messages[at]) : '';
  // That message's words below its last line: no line's part, so the one line left with no words speaks for them (see the header).
  const below = whole && reads[at].tagged ? wholeText(textAfterLastLine(messages[at])) : '';
  let wholeTaken = false;
  const turned = cards.map((c) => {
    if (!wordless(c) || c.merge) return c;
    if (c.state === 'needs') {
      const t = file?.threads.find((x) => x.id === c.thread);
      if (!byMessage.some((r) => r.cards.some((x) => x.thread === c.thread && !x.merge && !!replyPartText(x.part) && saysTheDecision(t, x)))) return c;
    }
    // It says whom an answer that stands is for too: the turn's other words are none of its.
    const too = namesToo(file?.threads.find((x) => x.id === c.thread), c);
    if (too) return { ...c, answersToo: too };
    // The turn's words for its thread, by the turn's one rule (lib/card-turn.ts joinTurnWords).
    const { words, total } = turnWordsOf(byMessage, c.thread, { max: REPLY_PART_MAX });
    return replyPartText(words) ? { ...c, part: words, ...(total !== undefined ? { turnTotal: total } : {}) } : c;
  });
  const left = new Set(turned.filter((c) => wordless(c) && !c.merge && !c.answersToo).map((c) => c.thread));
  const out = turned.map((c) => {
    if (!wordless(c) || c.merge || c.answersToo) return c;
    if (lastWhole) { wholeTaken = true; return { ...c, part: lastWhole }; }
    return below && left.size === 1 ? { ...c, part: below } : c;
  });
  // A merge line takes no thread's words (its thread's state line does: turn-words.ts), only a
  // message of words with no line at all that no other line took (review answer-once r1, A m2: never on two), which
  // then lands where reply-card-merged.ts mergeWordsLand says.
  return out.map((c) => {
    if (!c.merge || !wordless(c) || !lastWhole || wholeTaken) return c;
    wholeTaken = true;
    return { ...c, part: lastWhole };
  });
}

/**
 * The turn's lines (`cards`) and its messages' own (`reads`), a merge line with no words given the turn's message of words
 * no other line takes (partsFromTurn). Such a line merges nothing more (it is refused, or the session's call merged its
 * thread already), but it still says which thread the turn answered: its words land there (reply-card-merged.ts
 * turnWordsNow), and the chat's read leaves them to it (thread-answer-rows.ts turnNamesThreads). Every other
 * line stays as given. Pure but for the switch.
 */
export function withMergeWords<R extends { cards: CardTag[] }>(cards: CardTag[], reads: R[], replies: readonly string[], file?: ThreadsFile): { cards: CardTag[]; reads: R[] } {
  const all = [...cards, ...reads.flatMap((r) => r.cards)];
  if (!replies.length || !all.some((c) => c.merge && wordless(c))) return { cards, reads };
  const worded = partsFromTurn(all, replies, file).map((c, i) => (c.merge ? c : all[i]!));
  let at = cards.length;
  return { cards: worded.slice(0, at), reads: reads.map((r) => ({ ...r, cards: worded.slice(at, at += r.cards.length) })) };
}

/** The turn's cards, each with no words of its own given the words the turn's messages gave its thread (see the header). Pure. */
export function withEarlierParts(cards: CardTag[], replies: readonly string[], file?: ThreadsFile): CardTag[] {
  return cards.some(wordless) && replies.length ? partsFromTurn(cards, replies, file) : cards;
}

/**
 * The lines of the turn's earlier messages (`blocks`, oldest first), as they name threads now: the newest
 * of each kind for a thread two name (reply-card-decision.ts lineSlot: a merge line never drops a state
 * line), reply-card.ts. Pure.
 */
export function earlierLines(file: ThreadsFile, blocks: readonly (readonly CardTag[])[]): CardTag[] {
  const seen = new Set<string>();
  const newest: CardTag[] = [];
  for (const b of [...blocks].reverse()) for (const c of [...b].reverse()) if (!seen.has(lineSlot(c))) { seen.add(lineSlot(c)); newest.unshift(c); }
  return cardsNow(file, newest);
}

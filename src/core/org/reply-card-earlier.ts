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
 * message of the turn holds one, the words no line has are the turn's last message with words (or what stands below that
 * message's last line), or all it said under <walnut-answer>. Whose they are is read from what the lines SAY, never from the words:
 *  - a line at work or aside (wip, snoozed), or with owed="yes", says itself that no answer is there: it takes none. Its agent
 *    tells how the work goes in plain words between two tool calls, and such a sentence stood on a card as an unread answer
 *    under a message of his that came after it (2026-12-31).
 *  - one line that is done, or puts a decision, takes them: many turns write the answer, run one more tool and end on the line
 *    alone. Only where no message of his it may be about came after them (turn-arrivals.ts). Not a close on his own words, nor a line with an emoji.
 *  - a merge line takes them only where no other line of the turn is left with none.
 *  - two such lines: whose they are cannot be told, so neither does, and the session is told once which card has no words (`bare`).
 *  - a turn whose messages hold an opening line is read as one (threads_card_stream, card-turn.ts): plain words outside its
 *    pairs are the chat's.
 * Otherwise the card gets no part (its state and latest line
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
import { isItsAnswer } from './turn-words.js';
import { cardReadNow } from './card-read-now.js';
import type { CardRead } from '../../lib/card-tag-types.js';
import { readTurnBlocks } from '../../lib/card-turn-blocks.js';
import { endsOnWords, namesRequest, textAfterLastLine, textOutside, turnOpensCards, turnWordsOf } from '../../lib/card-turn.js';
import { wordsUnderMark } from '../../lib/answer-tag.js';
import { withoutWalnutControl } from '../../lib/walnut-control-text.js';
import { REPLY_PART_MAX, replyPartText } from './reply-part.js';
import { cardsNow, closesNow, lineSlot, saysTheDecision, turnLinesNow } from './reply-card-decision.js';
import { cardStreamNow } from './card-stream-switch.js';
import type { Arrived } from './turn-arrivals.js';
import { withNumbers } from './request-by-id.js';
import { waitsOnceBack } from './unnamed-answer.js';
import type { OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';

/** A card that carries no words: no part, no summary (an older-rule line keeps its summary as its words), and none of the turn's answers beside it (CardTag `also`) but those said before his newest message came. Pure. */
const wordless = (c: CardTag): boolean => !replyPartText(c.part) && !c.summary?.trim() && !c.also?.some(isItsAnswer);

/** A line that ends its matter, so an answer goes with it. No close on his words, which needs none, nor one with an emoji: that line says itself what his message gets. Pure. */
const ends = (c: CardTag): boolean => endsOnWords(c) && !closesNow(c) && !c.emoji;

/** A message's text with Walnut's lines out, its paragraphs folded as the chat shows them. Pure. */
const wholeText = (text: string): string => replyPartText(withoutWalnutControl(text).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n'));

/** Words of the turn no line has, and the message of the turn they are in. */
export interface LooseWords { msg: number; text: string }

/** What the turn said under <walnut-answer> outside every line's words, oldest first: its agent says itself that they are an answer. Pure but for the switch. */
export function markedWords(replies: readonly string[]): LooseWords[] {
  const { reads, texts, of } = readTurnBlocks(replies, cardReadNow());
  return reads.flatMap((r, i) => { const text = wholeText(wordsUnderMark(textOutside(r, texts[i]))); return text ? [{ msg: of[i]!, text }] : []; });
}

/** Whether the turn's last words stand on no card, after a line with an emoji and no state: if they answer him only the agent can say. Pure but for the switch. */
export function wordsBelowReceipt(replies: readonly string[]): boolean {
  const { reads, texts } = readTurnBlocks(replies, cardReadNow()), at = texts.map((x) => wholeText(x ?? '') !== '').lastIndexOf(true);
  return at >= 0 && !!wholeText(textOutside(reads[at]!, texts[at])) && reads.slice(0, at + 1).some((r) => r.reacts?.some((x) => x.receipt));
}

/** `arrived`: where his messages reached the turn (turn-arrivals.ts);  `bare` gets the threads whose line has no words though the turn said some, for the session to be told. */
export interface GivenHow { arrived?: Arrived; bare?: string[]; /** Gets every other one whose line ends its matter with no words that answer. */ stale?: string[]; /** Gets those a line of which ends nothing, where the turn said plain words on no card before it (`msg`: in which of its messages). */ aside?: Array<{ thread: string; msg: number }>; /** The cards other tasks hold that its lines name. */ held?: readonly OrgThread[] }

/**
 * The cards with their parts taken from the turn's `messages` (oldest first, each whole with its
 * card lines: see the header). `file`: the threads now, so a line naming an id a merge put under
 * another thread speaks for that thread, as the cards do. Pure but for the switch.
 */
export function partsFromTurn(cards: readonly CardTag[], replies: readonly string[], file?: ThreadsFile, how: GivenHow = {}): CardTag[] {
  const { reads, texts, of } = readTurnBlocks(replies, cardReadNow()), arrived = how.arrived ?? (() => 0);
  // Named as the threads are now, the one way every reader names them (reply-card-decision.ts turnLinesNow).
  const byMessage = file ? turnLinesNow(file, reads) : reads, threadOf = (c: CardTag) => file?.threads.find((x) => x.id === c.thread) ?? how.held?.find((x) => x.id === c.thread);
  const turned = cards.map((c) => {
    if (!wordless(c) || c.merge || c.also) return c;
    const t = threadOf(c);
    if (c.state === 'needs' && !byMessage.some((r) => r.cards.some((x) => x.thread === c.thread && !x.merge && !!replyPartText(x.part) && saysTheDecision(t, x)))) return c;
    // It says whom an answer that stands is for too: the turn's other words are none of its.
    const too = namesToo(t, c);
    if (too) return { ...c, answersToo: too };
    // The turn's words for its thread, by the turn's one rule (lib/card-turn.ts joinTurnWords).
    const { words, total } = turnWordsOf(byMessage, c.thread, { max: REPLY_PART_MAX });
    return replyPartText(words) ? { ...c, part: words, ...(total !== undefined ? { turnTotal: total } : {}) } : c;
  });
  const left = turned.filter((c) => wordless(c) && !c.answersToo), lines = left.filter((c) => !c.merge), ids = (cs: readonly CardTag[]) => [...new Set(cs.map((c) => c.thread))];
  // A line that ends one Request of a card whose last line, for another of them, is at work: its words are that Request's answer all the same.
  const over = byMessage.flatMap((r) => r.cards).filter((x) => !x.merge && wordless(x) && ends(x) && namesRequest(x) && lines.some((c) => c.thread === x.thread && !endsOnWords(c) && String(c.continues) !== String(x.continues)));
  const ended = ids([...lines.filter(ends), ...over]), merges = ids(left.filter((c) => !!c.merge && !c.owed));
  // `stale` is every line that ends a matter until one of them takes the words.
  const marked = markedWords(replies), at = texts.map((x) => wholeText(x ?? '') !== '').lastIndexOf(true);
  // Words below the last line of their message (threads_card_stream in force: a turn with an opening line is never filed whole).
  const below = at >= 0 && reads[at]!.tagged, plain = at >= 0 && !(cardStreamNow() && turnOpensCards(reads)) ? wholeText(below ? textAfterLastLine(texts[at]) : texts[at]!) : '';
  const loose = marked.length ? marked : plain ? [{ msg: of[at]!, text: plain }] : [];
  how.stale?.push(...ended);
  if (!loose.length) return turned;
  // One line that says it is done, or puts a decision, speaks for them; words under other lines of the message, only where no line beside it is left with none.
  const one = ended.length === 1 && (marked.length || !below || ids(lines).length === 1) ? ended[0] : undefined;
  // An answer its agent marks below the one line that owes it is the owed one, beside whatever words that line has.
  const owing = turned.filter((c) => !c.merge && c.owed), owes = ids(owing), since = owes.length === 1 && !ended.length ? byMessage.map((r) => r.cards.some((c) => c.thread === owes[0] && !!c.owed)).lastIndexOf(true) : -1;
  const paid = marked.length && since >= 0 && marked[0]!.msg >= of[since]! ? owes[0] : undefined;
  const joins = !lines.length && merges.length === 1 && (marked.length || !below) ? merges[0] : undefined;
  let taken = false;
  const out = turned.map((whole) => {
    const its = paid && !whole.merge ? whole.thread === paid && owing.includes(whole) : left.includes(whole) && (whole.merge ? whole.thread === joins && !taken : whole.thread === one);
    if (!its) return whole;
    const c = whole.merge || ends(whole) ? whole : paid ? { ...whole, owed: undefined, emoji: undefined } : over.filter((x) => x.thread === one).at(-1)!;
    const t = threadOf(c), last = loose.at(-1)!, his = t?.messages ?? [];
    const words = loose.filter((w) => !his.some((m) => arrived(m) > w.msg && arrived(m) <= last.msg)).map((w) => w.text).join('\n\n');
    // Said before a message of his came that the line may be about: whose they are cannot be told, so nobody's.
    const names = withNumbers(t, c).continues;
    if (his.some((m) => arrived(m) > last.msg && (!names || !m.req || names.includes(m.req)))) return whole;
    taken = true; how.stale?.splice(0);
    if (c === whole || (paid && wordless(whole))) return { ...c, part: words };
    // The owed answer was said last: it is the line's own words, and those above the line stand before it.
    if (paid) { const { also = [], ...first } = whole; return { ...c, part: words, also: [...also, first] }; }
    return { ...whole, also: [...(whole.also ?? []), { ...c, part: words }] };
  });
  // Said once by id: a line that ends a matter with no words, and one at work whose agent put words where a line's would be read.
  if (how.bare && !taken && !cards.some((c) => replyPartText(c.part).includes(loose.at(-1)!.text))) how.bare.push(...(ended.length ? ended : marked.length || below ? ids(marked.length ? [...lines, ...owing] : lines.filter((c) => !c.owed)) : []));
  // A line that ends nothing says itself that no answer is there, yet plain words before it may be one: only the agent can say. Not one with an emoji, which says what his message gets.
  if (!marked.length && !below && !ended.length) how.aside?.push(...ids(lines.filter((c) => !c.emoji)).map((thread) => ({ thread, msg: loose.at(-1)!.msg })));
  return out;
}

/** His messages on `t` the agent has read, of this turn or an older one. */
type ReadOfHis = (t: OrgThread) => readonly ThreadMessage[];

/** His messages that wait on those of `ids`, by thread, of the ones the agent has read. Pure. */
export function waitingOn(ids: readonly string[], threads: readonly OrgThread[], his: ReadOfHis): Map<string, string[]> {
  return new Map(threads.filter((t) => ids.includes(t.id)).map((t) => [t.id, waitsOnceBack(t as never, his(t).map((m) => m.id))] as const).filter(([, waits]) => waits.length));
}

/** `cards` where a line on one of `bare` ends a matter while a question of his there has no word (waitingOn): that matter goes on, so the line says it is at work. Answers those messages by thread. Pure. */
export function leftOpen(cards: CardTag[], bare: readonly string[], threads: readonly OrgThread[], his: ReadOfHis): { cards: CardTag[]; open: Map<string, string[]> } {
  const open = waitingOn(bare.filter((id) => cards.some((c) => c.thread === id && c.state !== 'needs' && ends(c))), threads, his);
  return { cards: cards.map((c) => (!c.merge && open.has(c.thread) ? { ...c, state: 'working' as const } : c)), open };
}

/** What the turn said on no card beside lines with no words, for its agent to be told: `text`, words that the lines of two cards stood below; `his`, his messages that wait there, for which it is told at once. */
export interface WordsToTell { threads: string[]; his: string[]; text?: string }

/** `cards` with each matter he waits on left open (leftOpen), and what is told: `marked`, the turn said words its agent calls an answer. Pure. */
export function wordsToTell(cards: CardTag[], turn: { reads: readonly CardRead[]; bare: readonly string[]; stale: readonly string[]; aside: ReadonlyArray<{ thread: string; msg: number }>; arrived: Arrived; marked: boolean }, threads: readonly OrgThread[], his: ReadOfHis): { cards: CardTag[]; told: WordsToTell[] } {
  const shared = turn.reads.flatMap((r) => r.shared ?? []).filter((s) => !cards.some((c) => replyPartText(c.part).includes(wholeText(s.text))));
  const apart = new Set(shared.flatMap((s) => s.threads)), { cards: out, open } = leftOpen(cards, [...turn.bare, ...turn.stale, ...apart], threads, his);
  // An answer its agent marked is told at once wherever he waits, whatever those lines say; words two cards share, where a line there says an answer goes with it.
  const answers = (ids: readonly string[]) => cards.some((c) => ids.includes(c.thread) && ends(c));
  const waits = (ids: readonly string[], all: boolean) => [...(all ? waitingOn(ids, threads, his) : new Map([...open].filter(([id]) => ids.includes(id)))).values()].flat();
  const told: WordsToTell[] = shared.map((s) => ({ threads: s.threads, his: answers(s.threads) ? waits(s.threads, true) : [], text: s.text }));
  const bare = [...new Set([...turn.bare, ...open.keys()])].filter((id) => !apart.has(id)), 
    // Only for a message of his that was there before those words.
    aside = turn.aside.filter((x) => !apart.has(x.thread) && !bare.includes(x.thread) && waitingOn([x.thread], threads, (t) => his(t).filter((m) => turn.arrived(m) <= x.msg)).size).map((x) => x.thread);
  if (bare.length) told.push({ threads: bare, his: waits(bare, turn.marked) });
  if (aside.length) told.push({ threads: aside, his: [] });
  return { cards: out, told };
}

/**
 * The turn's lines (`cards`) and its messages' own (`reads`), a merge line with no words given the turn's words
 * no other line takes (partsFromTurn). Such a line merges nothing more (it is refused, or the session's call merged its
 * thread already), but it still says which thread the turn answered: its words land there (reply-card-merged.ts
 * turnWordsNow), and the chat's read leaves them to it (thread-answer-rows.ts turnNamesThreads). Every other
 * line stays as given. Pure but for the switch.
 */
export function withMergeWords<R extends { cards: CardTag[] }>(cards: CardTag[], reads: R[], replies: readonly string[], file?: ThreadsFile, how: GivenHow = {}): { cards: CardTag[]; reads: R[] } {
  const all = [...cards, ...reads.flatMap((r) => r.cards)];
  if (!replies.length || !all.some((c) => c.merge && wordless(c))) return { cards, reads };
  const worded = partsFromTurn(all, replies, file, { ...how, bare: undefined }).map((c, i) => (c.merge ? c : all[i]!));
  let at = cards.length;
  return { cards: worded.slice(0, at), reads: reads.map((r) => ({ ...r, cards: worded.slice(at, at += r.cards.length) })) };
}

/** The turn's cards, each with no words of its own given the words the turn's messages gave its thread (see the header). Pure. */
export function withEarlierParts(cards: CardTag[], replies: readonly string[], file?: ThreadsFile, how?: GivenHow): CardTag[] {
  return cards.some((c) => wordless(c) || c.owed) && replies.length ? partsFromTurn(cards, replies, file, how) : cards;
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

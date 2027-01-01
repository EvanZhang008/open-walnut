/**
 * A turn's messages cut where one says more on a card that had its line already, so each block of one card is read as a
 * message of its own is (card-turn.ts readCardTurn): its words, its line, and the Request that line names. One message that
 * answered three of his questions on one card, each block with its own continues="#N", kept its first block alone; the others
 * were on no card (2026-12-26). A block starts at an opening line, or at a line with none: a line that only closes the card
 * needs no opening, and an answer above it was lost with it. What the server reads at a turn's end goes through here, and the
 * chat draws the same blocks (card-chat-pieces.ts). Two blocks that name no Request are one answer that goes on, as two
 * messages are (core/org/turn-words.ts).
 *
 * The blocks of one message are said at once, so a decision or a close on his words is its card's last line wherever it
 * stands (decidedLast). Not cut: what stands beside a merge line of its card, for the two are read as one (card-merge-line.ts),
 * and a line inside the words of another card.
 * Pure.
 */
import { CARD_TAG_NAME, cardSpans, type CardRead, type CardReadOptions, type CardSpan, type CardTag } from './card-tag.js';
import { openingOf, tagText, withoutEmptyOpenings } from './card-pairs.js';
import { openingsAlone } from './card-open-inline.js';
import { withoutReceiptWords } from './card-receipt.js';
import { closesNow, pieceOf, readCardTurn } from './card-turn.js';

const NAMED = /\sthread="([^"]*)"/u;
const MERGES = /\smerge="/u;

/** Where the blocks after the first start, by line, and the span each starts with. `spans`: withoutEmptyOpenings'. Pure. */
export function blockStarts(lines: readonly string[], spans: readonly CardSpan[]): Array<{ from: number; span: number }> {
  const starts: Array<{ from: number; span: number }> = [];
  // Of this block: the cards it opened, and those that had their line. Of the message: the cards with a merge line.
  let opened = new Set<string>(), lined = new Set<string>();
  const merged = new Set<string>();
  spans.forEach((s, n) => {
    const tag = s.closed ? tagText(lines, s) : '', o = openingOf(tag);
    const card = o ? ('thread' in o ? o.thread : undefined) : NAMED.exec(tag)?.[1];
    if (!card) return;
    // An opening right over its own line opened nothing: the words above both are that line's (card-pairs.ts withoutEmptyOpenings).
    const again = o || s.line !== undefined ? opened.has(card) || lined.has(card) : lined.has(card) && [...opened].every((t) => lined.has(t));
    if (again && !merged.has(card) && !MERGES.test(tag)) {
      starts.push({ from: o ? s.start : (spans[n - 1]?.end ?? -1) + 1, span: n });
      opened = new Set(); lined = new Set();
    }
    if (o) opened.add(card);
    else { lined.add(card); if (MERGES.test(tag)) merged.add(card); }
  });
  return starts;
}

/** One message as its blocks, in order: itself when it says one thing on each card. Pure. */
export function messageBlocks(text: string | undefined): Array<string | undefined> {
  if (!text?.includes(`<${CARD_TAG_NAME}`)) return [text];
  const lines = openingsAlone(text).text.split('\n');
  const cuts = blockStarts(lines, withoutEmptyOpenings(lines, cardSpans(lines))).map((x) => x.from);
  if (!cuts.length) return [text];
  return [0, ...cuts].map((from, i) => lines.slice(from, cuts[i] ?? lines.length).join('\n'));
}

/** A turn read block by block: `texts`, each block's text; `of`, the message each is of. */
export interface TurnBlocks { reads: CardRead[]; texts: Array<string | undefined>; of: number[] }

/**
 * A turn's messages (oldest first) read by their blocks. What a message's lines got wrong is told on its last block, so a
 * reader that asks the turn's last message has all of it. Pure.
 */
export function readTurnBlocks(messages: ReadonlyArray<string | undefined>, opts: Omit<CardReadOptions, 'carry' | 'last'> = {}): TurnBlocks {
  // Words above an emoji with no state are on no card (card-receipt.ts).
  const without = messages.map((m) => (opts.reply && m ? withoutReceiptWords(m) : { text: m, notes: [] }));
  const cut = without.map((m) => (opts.reply ? messageBlocks(m.text) : [m.text]));
  const texts = cut.flat(), out: TurnBlocks = { reads: [], texts: [], of: [] };
  const read = readCardTurn(texts, opts);
  for (const [i, blocks] of cut.entries()) {
    const mine = decidedLast(ownWords(read.splice(0, blocks.length))), last = mine.at(-1)!;
    if (mine.length > 1) {
      const unclosed = mine.flatMap((r) => r.unclosed ?? []), left = mine.flatMap((r) => r.left ?? []), told = mine.flatMap((r) => r.told ?? []);
      Object.assign(last, { errors: mine.flatMap((r) => r.errors), unread: mine.flatMap((r) => r.unread), unnamed: mine.flatMap((r) => r.unnamed), tagged: true, ...(unclosed.length ? { unclosed } : {}), ...(left.length ? { left } : {}), ...(told.length ? { told } : {}) });
      for (const r of mine.slice(0, -1)) { r.errors = []; r.unread = []; r.unnamed = []; delete r.unclosed; delete r.left; delete r.told; }
    }
    if (without[i]!.notes.length) last.notes = [...(last.notes ?? []), ...without[i]!.notes];
    out.reads.push(...mine); out.texts.push(...mine.map((_r, k) => (k < blocks.length ? blocks[k] : ''))); out.of.push(...mine.map(() => i));
  }
  return out;
}

/**
 * Words right above the lines of two cards are the nearest one's where its message says other words of every other card there below; else no card's (card-merge-line.ts sharedRuns).
 * A line right after a merge line shares its words (card-tag.ts partRanges), unless its message says other words of its card below.
 */
function ownWords(reads: CardRead[]): CardRead[] {
  const saysMore = (c: CardTag, i: number) => reads.slice(i + 1).some((x) => x.cards.some((y) => y.thread === c.thread && pieceOf(y)));
  for (const [i, r] of reads.entries()) {
    const shared = r.shared?.filter((s) => {
      const left = r.cards.filter((c) => s.threads.includes(c.thread) && (c.thread === s.threads[0] || !saysMore(c, i)));
      if (left.length !== 1) return true;
      r.cards = r.cards.map((c) => (c === left[0] ? { ...c, part: s.text } : c));
      return false;
    });
    if (shared?.length) r.shared = shared; else delete r.shared;
    r.cards = r.cards.map((c, n) => (pieceOf(c) && r.cards.slice(0, n).some((x) => x.thread !== c.thread && x.part === c.part) && saysMore(c, i) ? { ...c, part: '' } : c));
  }
  return reads;
}

/** What the session is told of a second decision, or close on his words, of one card in one message. */
const TWO_ENDS = 'two lines of one reply say how ';
/** Whether `error` tells of such a line: what it asks or says is on no card, so it is told of a message that is not the turn's last too. Pure. */
export const endsTwice = (error: string): boolean => error.startsWith(TWO_ENDS);

/** A line that says how its card stands after the message: a decision, or a close on his words. */
const ends = (c: CardTag): boolean => !c.merge && !c.rides && (c.state === 'needs' || closesNow(c));

/**
 * One message's blocks with the line that ends a card last of that card: what stands below it was said with it. Such a line
 * goes into a block of its own at the end, and its words with it. A card ends one way in a message: the first line that says
 * how is read, and another is told.
 */
function decidedLast(reads: CardRead[]): CardRead[] {
  const first = new Map<string, CardTag>(), errors: string[] = [];
  const early = reads.flatMap((r, i) => r.cards.flatMap((c) => {
    if (!ends(c)) return [];
    if (first.has(c.thread)) return [c];
    first.set(c.thread, c);
    return reads.slice(i + 1).some((x) => x.cards.some((y) => y.thread === c.thread && !y.merge)) ? [c] : [];
  }));
  if (!early.length) return reads;
  for (const r of reads) r.cards = r.cards.filter((c) => !early.includes(c));
  const kept = early.filter((c) => first.get(c.thread) === c);
  for (const c of early) if (!kept.includes(c)) errors.push(`${TWO_ENDS}${c.thread} ends, a decision or a close on his words each: the first was read, the later one was not${pieceOf(c) ? '; the words above it went on no card: give them again above another line' : ''}`);
  const { carry } = reads.at(-1)!;
  return [...reads, { text: '', cards: kept, errors, unread: [], unnamed: [], tagged: true, ...(carry ? { carry, outside: '' } : {}) }];
}

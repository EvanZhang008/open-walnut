/**
 * A turn's messages cut where one opens the same thread again, so each block of one thread is read as a message of its own
 * is (card-turn.ts readCardTurn): its words, its line, and the Request that line names. One message that answered three of
 * his questions on one card, each block with its own continues="#N", kept its first block alone; the others were on no card
 * (2026-12-26). What the server reads at a turn's end goes through here. Two blocks that name no Request are one answer that
 * goes on, as two messages are (core/org/turn-words.ts).
 *
 * Not cut below a block whose line decides more than its words: a decision, a merge, a close on his words. The line kept for
 * a thread is its last one, so a block after such a line would take its place; that block is refused and told, as before
 * (card-pairs.ts).
 * Pure.
 */
import { cardSpans, type CardRead, type CardReadOptions } from './card-tag.js';
import { openingOf, tagText, withoutEmptyOpenings } from './card-pairs.js';
import { openingsAlone } from './card-open-inline.js';
import { readCardTurn } from './card-turn.js';

const NAMED = /\sthread="([^"]*)"/u;
/** A line that does more than say its words: nothing of its thread comes after it in one message. */
const DECIDES = /\s(?:merge|words|options|ask)="|\sstate="needs"/u;

/** One message as its blocks, in order: itself when it opens no thread twice. Pure. */
export function messageBlocks(text: string | undefined): Array<string | undefined> {
  if (!text?.includes('open="')) return [text];
  const lines = openingsAlone(text).text.split('\n');
  const spans = withoutEmptyOpenings(lines, cardSpans(lines));
  const cuts: number[] = [];
  // The threads this block opened, or gave a line.
  let named = new Set<string>();
  const decided = new Set<string>();
  spans.forEach((s, n) => {
    if (!s.closed) return;
    const tag = tagText(lines, s), o = openingOf(tag);
    const line = o ? undefined : NAMED.exec(tag)?.[1];
    // An opening right over its own line opened nothing: the words above both are that line's (card-pairs.ts withoutEmptyOpenings).
    const thread = o ? ('thread' in o ? o.thread : undefined) : s.line === undefined ? undefined : line;
    if (thread && named.has(thread) && !decided.has(thread)) {
      cuts.push(o ? s.start : (spans[n - 1]?.end ?? -1) + 1);
      named = new Set();
    }
    for (const t of [thread, line]) if (t) named.add(t);
    if (line && DECIDES.test(tag)) decided.add(line);
  });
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
  const cut = messages.map((m) => (opts.reply ? messageBlocks(m) : [m]));
  const texts = cut.flat(), of = cut.flatMap((b, i) => b.map(() => i));
  const reads = readCardTurn(texts, opts);
  for (const [i, blocks] of cut.entries()) {
    if (blocks.length < 2) continue;
    const mine = reads.filter((_r, k) => of[k] === i), last = mine.at(-1)!;
    const unclosed = mine.flatMap((r) => r.unclosed ?? []);
    Object.assign(last, { errors: mine.flatMap((r) => r.errors), unread: mine.flatMap((r) => r.unread), unnamed: mine.flatMap((r) => r.unnamed), tagged: true, ...(unclosed.length ? { unclosed } : {}) });
    for (const r of mine.slice(0, -1)) { r.errors = []; r.unread = []; r.unnamed = []; delete r.unclosed; }
  }
  return { reads, texts, of };
}

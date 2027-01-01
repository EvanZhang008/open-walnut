/**
 * Which replies of a turn hold a card the user reads (threads_chat_cards), so the turn's "Worked for" fold never takes
 * them: only the user's Acknowledge folds a card. Without this rule a card written before the turn's last words counts
 * as short words on the way to the fold and goes in with the steps, so one that asks a question while the turn goes on
 * would leave the chat right after it is answered. Bare holding words of a thread (a light card) still fold,
 * and so does a card the same turn writes again below (a reply sent back and rewritten): its newest one stays.
 *
 * An older card with other words is no such copy: it folds only once the server says the user is through with its reply.
 * Otherwise unread older answers of one stretch would go into "Worked for" while the newest still says Needs you, with
 * nothing to show why. Whatever is not known to be handled stays (card-rows.ts).
 */
import { writtenForCards, type LaterLines } from '../../../../src/lib/card-chat-pieces';
import { memoByText } from '../../../../src/lib/bounded-cache';
import { CARD_STREAM_READ } from '../../../../src/lib/card-stream';
import { hasCardLine, readCardTags } from '../../../../src/lib/card-tag';
import { rewritesUnits, unitsSaid } from '../../../../src/lib/card-turn-join';
import { chatCardsWhileWritten } from './chat-cards-held';
import { lightPartOf } from './chat-thread-card-model';

/**
 * A reply: its words as shown, the lines Walnut left out of them, and the reply as written where the chat holds it. `turn`: which
 * turn wrote it, where the reader knows. `at`: when it was written, `turnAt` when its turn's end filed it: the server says that
 * on the turn's last reply alone.
 */
export interface CardReply { words: string; lines: string; written?: string | undefined; turn?: number | undefined; at?: string | undefined; turnAt?: string | undefined }

/** The reply as its cards read it (card-chat-pieces.ts writtenForCards). Pure. */
export const writtenReply = (written: string | undefined, row: LaterLines): Pick<CardReply, 'written'> => ({ written: written && writtenForCards(written, row) });

/** A card's words, and from when to when (ms) its reply can be kept at: its own time to its turn's end. */
export interface CardSaid<K> { key: K; words: string; span: { from: number; to: number } }
/** A card with another of its thread below it in the same stretch. `again`: the ones below that say all of its words. `oneTurn`: no turn's end is known between it and the first of those. */
export interface OlderCard<K> extends CardSaid<K> { thread: string; again: readonly CardSaid<K>[]; oneTurn: boolean }
/** The threads a reply as written draws a full card of: the chat's own pieces (chat-cards.tsx). */
const drawnIn = memoByText((written): string => ids((chatCardsWhileWritten(written, false)?.pieces ?? []).flatMap((p) => (p.kind === 'card' && !lightPartOf(p, p.text) ? [p.thread] : []))));

/**
 * The same from its lines alone, before the chat has read the reply as written: each part opened here (a reply that opens
 * none is its lines' own words), those of bare holding words left out, line by line. A line with no words of its own is no card.
 */
const openedIn = memoByText((key): string => {
  const at = key.indexOf('\u0000');
  const said = key.slice(0, at).split('\n').filter((l) => l.trim()), lines = key.slice(at + 1);
  if (!said.length || !hasCardLine(lines)) return '';
  const { cards } = readCardTags(lines, CARD_STREAM_READ);
  const opened = [...lines.matchAll(/ open="([^"]+)"/g)].map((m) => m[1]!);
  const light = (id: string) => { const tag = cards.find((c) => c.thread === id); return !!tag && said.every((l) => lightPartOf({ closed: true, tag }, l)); };
  return ids((opened.length ? opened : cards.map((c) => c.thread)).filter((id) => !light(id)));
});

const ids = (threads: readonly string[]): string => [...new Set(threads)].join(' ');
const threadsOf = (r: CardReply): string => (r.written ? drawnIn(r.written) : openedIn(`${r.words}\u0000${r.lines}`));

/** The words a reply's cards of `thread` draw: its own parts, or the whole reply before the chat holds it as written. `writing`: it may still grow, so it is not kept. */
function wordsOf(r: CardReply, thread: string, writing: boolean): string {
  const parts = chatCardsWhileWritten(r.written ?? r.lines, writing)?.pieces.flatMap((p) => (p.kind === 'card' && p.thread === thread ? [p.text] : [])) ?? [];
  return parts.join('\n\n').trim() || r.words;
}

/**
 * Of a turn's replies in order: those that hold its newest card of some thread (`newest`, their keys), and the cards above one
 * of those (`older`), each with the later ones that say its words again. Each card's words are read once. Pure.
 */
export function turnCards<K>(replies: Iterable<readonly [K, CardReply]>): { newest: ReadonlySet<K>; older: OlderCard<K>[] } {
  const all = [...replies], by = new Map<string, number[]>();
  all.forEach(([, r], i) => { for (const id of threadsOf(r).split(' ')) if (id) { const l = by.get(id); if (l) l.push(i); else by.set(id, [i]); } });
  const newest = new Set([...by.values()].map((l) => all[l[l.length - 1]!]![0]));
  // The first reply from each one down whose turn's end is known.
  const endAt = new Array<number>(all.length);
  for (let i = all.length - 1, end = all.length - 1; i >= 0; i--) { if (all[i]![1].turnAt) end = i; endAt[i] = end; }
  const ms = (x: string | undefined) => Date.parse(x ?? '');
  const spanOf = (i: number) => { const end = all[endAt[i]!]![1]; return { from: ms(all[i]![1].at), to: ms(end.turnAt ?? end.at) }; };
  const older = [...by].flatMap(([thread, l]) => {
    if (l.length < 2) return [];
    const said = l.map((i, n) => { const words = wordsOf(all[i]![1], thread, n === l.length - 1 && !all[i]![1].written); return { i, words, units: unitsSaid(words) }; });
    const card = (x: typeof said[number]): CardSaid<K> => ({ key: all[x.i]![0], words: x.words, span: spanOf(x.i) });
    return said.slice(0, -1).flatMap((x, n): OlderCard<K>[] => {
      if (newest.has(all[x.i]![0])) return [];
      const again = said.slice(n + 1).filter((y) => all[y.i]![1].turn === all[x.i]![1].turn && rewritesUnits(x.units, y.units));
      return [{ ...card(x), thread, again: again.map(card), oneTurn: !!again[0] && endAt[x.i]! >= again[0].i }];
    });
  });
  return { newest, older };
}

/** The live turn's cards that stay where they are: every one but a copy, for the user cannot be through with what is still being written. Pure. */
export function liveCardKeys<K>(replies: Iterable<readonly [K, CardReply]>): ReadonlySet<K> {
  const { newest, older } = turnCards(replies);
  return new Set([...newest, ...older.filter((c) => !c.again.length).map((c) => c.key)]);
}

/**
 * The same of the rows drawn. `turns`: each turn's rows in order; `replyAt`: the row's reply, or null when it holds no card
 * line. A turn is read from its first row drawn on: a row above that decides nothing of the ones under it, and one the window
 * leaves out below may still write a card again. Turns with no row drawn are not read: a chat holds hundreds of rows and draws
 * a part of them. Pure.
 */
export function cardRowsOf(turns: Iterable<readonly number[]>, drawn: ReadonlySet<number>, replyAt: (row: number) => CardReply | null): { newest: ReadonlySet<number>; older: OlderCard<number>[] } {
  const newest = new Set<number>(), older: OlderCard<number>[] = [];
  for (const rows of turns) {
    const from = rows.findIndex((g) => drawn.has(g));
    if (from < 0) continue;
    const turn = turnCards(rows.slice(from).flatMap((g) => { const reply = replyAt(g); return reply ? [[g, reply] as const] : []; }));
    for (const g of turn.newest) if (drawn.has(g)) newest.add(g);
    older.push(...turn.older.filter((c) => drawn.has(c.key)));
  }
  return { newest, older };
}

/**
 * Which replies of a turn hold a card he reads (threads_chat_cards), so the turn's "Worked for" fold never takes
 * them: only his Acknowledge folds a card (2026-12-23, the user). A card written before the turn's last words was
 * short words on the way to the fold, and went in with the steps: one that asked him while the turn went on left
 * the chat a second after he chose on it (QA, same day). Bare holding words of a thread (a light card) still fold,
 * and so does a card the same turn writes again below (a reply sent back and rewritten): its newest one stays.
 *
 * An older card with other words is no such copy: it folds only once he read it (2026-12-26: three answers of one stretch,
 * all unread, and the two older ones went into "Worked for", the newest still said Needs you and nothing showed why).
 * What he has not read is the server's status of its reply (chat-thread-card-model.ts partNeedsHim), never its words.
 */
import { memoByText } from '../../../../src/lib/bounded-cache';
import { CARD_STREAM_READ } from '../../../../src/lib/card-stream';
import { hasCardLine, readCardTags } from '../../../../src/lib/card-tag';
import { rewrites } from '../../../../src/lib/card-turn-join';
import { chatCardsWhileWritten } from './chat-cards-held';
import { lightPartOf } from './chat-thread-card-model';

/**
 * A reply: its words as shown, the lines Walnut left out of them, and the reply as written where the chat holds it. `turnOf`:
 * which turn wrote its part of a thread, where the stretch read is several turns (none: they are one).
 */
export interface CardReply { words: string; lines: string; written?: string | undefined; turnOf?: ((thread: string) => string | undefined) | undefined }

/** A card with another of its thread below it in the same stretch, which does not say its words again. */
export interface OlderCard<K> { key: K; thread: string; words: string }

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

/** The words a reply's card of `thread` draws: its own part, or the whole reply before the chat holds it as written. */
function wordsOf(r: CardReply, thread: string): string {
  const part = chatCardsWhileWritten(r.written ?? r.lines, !r.written)?.pieces.find((p) => p.kind === 'card' && p.thread === thread);
  return (part?.kind === 'card' && part.text.trim()) || r.words;
}

/**
 * Of a turn's replies in order: those that hold its newest card of some thread (`newest`, their keys), and the cards above one of
 * those that are no copy of it (`older`). A copy is what the store keeps once: words the same turn said again (rewrites). Pure.
 */
export function turnCards<K>(replies: Iterable<readonly [K, CardReply]>): { newest: ReadonlySet<K>; older: OlderCard<K>[] } {
  const by = new Map<string, Array<readonly [K, CardReply]>>();
  for (const at of replies) for (const id of threadsOf(at[1]).split(' ')) if (id) { const l = by.get(id); if (l) l.push(at); else by.set(id, [at]); }
  const newest = new Set([...by.values()].map((l) => l[l.length - 1]![0]));
  const older = [...by].flatMap(([thread, l]) => l.slice(0, -1).flatMap(([key, r], i) => {
    if (newest.has(key)) return [];
    const words = wordsOf(r, thread), turn = r.turnOf?.(thread);
    return l.slice(i + 1).some(([, b]) => b.turnOf?.(thread) === turn && rewrites(words, wordsOf(b, thread))) ? [] : [{ key, thread, words }];
  }));
  return { newest, older };
}

/** The live turn's cards that stay where they are: every one that is no copy, for he cannot have read what is still being written. Pure. */
export function liveCardKeys<K>(replies: Iterable<readonly [K, CardReply]>): ReadonlySet<K> {
  const { newest, older } = turnCards(replies);
  return new Set([...newest, ...older.map((c) => c.key)]);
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

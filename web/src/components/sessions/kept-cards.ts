/**
 * Which replies of a turn hold a card he reads (threads_chat_cards), so the turn's "Worked for" fold never takes
 * them: only his Acknowledge folds a card (2026-12-23, the user). A card written before the turn's last words was
 * short words on the way to the fold, and went in with the steps: one that asked him while the turn went on left
 * the chat a second after he chose on it (QA, same day). Bare holding words of a thread (a light card) still fold,
 * and so does a card the same turn writes again below (a reply sent back and rewritten): its newest one stays.
 */
import { memoByText } from '../../../../src/lib/bounded-cache';
import { CARD_STREAM_READ } from '../../../../src/lib/card-stream';
import { hasCardLine, readCardTags } from '../../../../src/lib/card-tag';
import { chatCardsWhileWritten } from './chat-cards-held';
import { lightPartOf } from './chat-thread-card-model';

/** A reply: its words as shown, the lines Walnut left out of them, and the reply as written where the chat holds it. */
export interface CardReply { words: string; lines: string; written?: string | undefined }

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

/**
 * Of a turn's replies in order, the ones that hold the turn's newest card of some thread (their keys). Pure.
 */
export function keptCardKeys<K>(replies: Iterable<readonly [K, CardReply]>): ReadonlySet<K> {
  const newest = new Map<string, K>();
  for (const [key, r] of replies) for (const id of threadsOf(r).split(' ')) if (id) newest.set(id, key);
  return new Set(newest.values());
}

/**
 * The rows drawn that hold their turn's newest card of some thread. `turns`: each turn's rows in order; `replyAt`: the
 * row's reply, or null when it holds no card line. A turn is read from its first row drawn on: a row above that decides
 * nothing of the ones under it, and one the window leaves out below may still write a card again. Turns with no row
 * drawn are not read: a chat holds hundreds of rows and draws a part of them. Pure.
 */
export function keptCardRows(turns: Iterable<readonly number[]>, drawn: ReadonlySet<number>, replyAt: (row: number) => CardReply | null): ReadonlySet<number> {
  const out = new Set<number>();
  for (const rows of turns) {
    const from = rows.findIndex((g) => drawn.has(g));
    if (from < 0) continue;
    const replies = rows.slice(from).flatMap((g) => { const reply = replyAt(g); return reply ? [[g, reply] as const] : []; });
    for (const g of keptCardKeys(replies)) if (drawn.has(g)) out.add(g);
  }
  return out;
}

/**
 * Which answer of a thread a reply's part in the chat is (experiment threads_chat_cards,
 * chat-thread-card.tsx), his presses on it, and which reply rows draw cards. Pure but for the press store.
 *
 * The store files a reply's part as the answer under a message of his on the thread, at the reply
 * row's own time (core/org/thread-answers.ts; reply-thread-index.ts reads it back by that time and
 * its words together). So the card's answer is the box of the thread's card (thread-card-boxes-model.ts
 * boxesOfCard, the Threads list's own boxes) whose answer was filed at the row's time; the words only
 * choose between boxes of that same time (one row answering two of his messages). Its Acknowledge is
 * that box's, the very same write: none when the box is read already, or the answer was replaced or
 * is gone. None either while the row streams (its time is the client's, and the store's answer still
 * grows: he has not seen it whole), on a part whose end line has not come, or on a row with no time.
 * A part spread over several messages gets it only on the row the store filed it at: a lost button,
 * never an acknowledgement of words he did not see (2026-12-11 review).
 */
import { cardView } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { boxesOfCard } from '@/components/org/thread-card-boxes-model';
import type { WriteFailure } from '@/components/org/thread-write-failure';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';

/** The answer a part is on its thread's card: what its Acknowledge sends (null: nothing to acknowledge), and its box. */
export interface PartAnswer { box: string; ack: { id: string; at: string } | null }

/** Words compared by their start, as the reply index finds an answer's row. */
const HEAD_CHARS = 80;
const head = (text: string) => text.replace(/\s+/gu, ' ').trim().slice(0, HEAD_CHARS);

/** The reply row a part is in: its time, and whether it is still written. */
export interface PartRow { at: string; streaming: boolean }

/** The box of `t`'s card that holds the part `words` (its end line came: `closed`) filed at `row`'s time, or null. Pure. */
export function partAnswerOf(t: OrgThread, shared: ReadonlySet<string>, now: number, row: PartRow, part: { words: string; closed: boolean }): PartAnswer | null {
  if (!row.at || row.streaming || !part.closed) return null;
  const card = cardView(t, shared, { reply: true });
  const boxes = boxesOfCard(t, card, shared, false, now);
  const all = [...boxes.open.map((b) => ({ b, open: true })), ...boxes.earlier.map((b) => ({ b, open: false }))];
  const filed = all.filter(({ b }) => b.exchange?.answer?.at === row.at);
  const said = head(part.words);
  const hit = filed.length === 1 ? filed[0] : said ? filed.find(({ b }) => !!b.text && head(b.text) === said) : undefined;
  if (!hit) return null;
  return { box: hit.b.key, ack: hit.open ? hit.b.ack : null };
}

/** His press of a chat card's Acknowledge, until his Undo: what it read, and the server's record of it (its Undo names it). */
export interface ChatPress { ack: { id: string; at: string }; undoAt?: string }

/**
 * A chat card's marks: his press while the server holds it, and the write of his that did not go
 * (an Acknowledge refused or skipped as stale: no press; an Undo refused: the press stays), said
 * beside the key he pressed in the shared words (thread-write-failure.tsx). His next press clears it.
 */
export interface ChatCardMarks { press?: ChatPress; failed?: WriteFailure }

const marks = new Map<string, ChatCardMarks>();
const listeners = new Set<() => void>();
const tell = () => { for (const fn of [...listeners]) fn(); };

/** One card in the chat: its thread and its reply row. */
export const pressKey = (thread: string, row: string): string => `${thread}\n${row}`;

export const chatPresses = {
  subscribe(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; },
  get(key: string): ChatCardMarks | undefined { return marks.get(key); },
  set(key: string, m: ChatCardMarks | undefined): void {
    if (m && (m.press || m.failed)) marks.set(key, m); else marks.delete(key);
    tell();
  },
};

/**
 * The reply as written draws its cards only where it is the row's words with Walnut's lines taken out
 * (its tags, markers and question tag): a reply cut per question (tagged-reply-split.ts) shows one part
 * of it in each row, and a row whose path was rewritten for a remote host shows other words; either is
 * drawn as today, never twice (2026-12-11 review; the lining-up replyPartsOf does). Pure.
 */
export function writtenIsShown(written: string, shown: string, streaming: boolean): boolean {
  const flat = (s: string) => s.replace(/\s+/gu, ' ').trim();
  return flat(stripTurnMarker(stripQuestionTag(written), streaming)) === flat(shown);
}

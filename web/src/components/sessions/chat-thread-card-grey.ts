/**
 * When a chat thread card (experiment threads_chat_cards, chat-thread-card.tsx) is greyed in place, what
 * its label says, and where it stands. Pure.
 *
 * 2026-12-14, the user, paraphrased: a card he replied on should grey out, so it reads as done and he
 * need not think about it again; every kind of card can take that state. So his Reply greys EVERY kind
 * of card the chat draws (ChatCardKind) whole, in place, as the Threads list greys a card his typed
 * reply held: the stay's look (utils/stay-live.ts STAY_GREYED) and the list's word for it
 * (stay-words.ts REPLIED_WORD), with no Undo (a sent reply is not taken back). His Acknowledge, or a
 * read the store records, greys the card it reads as before ("Acknowledged", "Read").
 *
 * The card's colour says one thing: whether he has looked at it (2026-12-14, the user, paraphrased: the
 * colour means whether a person looked at it; acknowledged is grey, working on it is grey too). So the
 * light card that only says the work goes on, which asks nothing of him, is greyed as well, with no label
 * (its status word says working or waiting) and no Acknowledge. What the work is doing is said by the
 * status word and its dot, never by the card's colour.
 *
 * Derived from the thread's own data (his replies as stored: chat-card-reply-model.ts sentRepliesOf),
 * so the card is greyed the same after a reload and in another window; his Reply on its way counts
 * from the moment the server took it (its id), never before, so a send that failed greys nothing.
 */
import type { PartFoot } from './chat-thread-card-model';
import { READ_WORD } from './chat-thread-card-model';
import type { SentReply } from './chat-card-reply-model';
import { REPLIED_WORD } from '@/components/org/stay-words';
import { hisOwnMessage } from '../../../../src/core/org/thread-answer-facts';

/**
 * Every kind of card the chat draws for a thread it reads here: each standing of its foot (PartFoot)
 * and the light one-line card (lightPartOf). A thread it does not read here (moved, gone) takes no
 * Reply, so nothing of his can grey it.
 */
export type ChatCardKind = PartFoot | 'light';

/**
 * Where the greyed label of each kind of card stands once his Reply greyed it, so no kind is left
 * without a greyed state (tests/web/chat-card-greyed-guard.test.ts reads the kinds from the source):
 *   foot  in the card's foot, over the Acknowledge's room (that key leaves, its room kept: nothing moves)
 *   line  beside its quiet foot line, whose words and link stay (they only go somewhere)
 *   row   in the light card's one row, before its keys
 */
export const REPLIED_SEATS: Record<ChatCardKind, 'foot' | 'line' | 'row'> = {
  ack: 'foot',
  read: 'foot',
  replaced: 'line',
  updated: 'line',
  kept: 'line',
  missing: 'line',
  light: 'row',
};

/**
 * His replies from the card count once one of his own is stored and on its way or delivered, or the
 * server took the one on its way (its id). His own: the server's one reading (thread-answer-facts.ts
 * hisOwnMessage), so a message another task or an agent filed on the thread (`delivery.by`), which the
 * card still draws, never greys it, nor one whose delivery ended for good (2026-12-14 review). Pure.
 */
export function repliedOn(replies: readonly Pick<SentReply, 'm'>[], going: { id?: string | undefined } | null | undefined): boolean {
  return replies.some((r) => hisOwnMessage(r.m)) || !!going?.id;
}

/**
 * A greyed card: where its label stands and what it says (undefined: the stay's default, "Acknowledged");
 * `labelled` false: greyed with no label (a light card nothing of his greyed: its status word says it).
 */
export interface CardGrey { seat: 'foot' | 'line' | 'row'; word: string | undefined; replied: boolean; labelled: boolean }

/**
 * Whether the card of `kind` is greyed and how: his Reply first (it is the newest thing he did on it),
 * else his Acknowledge here (`pressed`) or a read the store records (`read`, said "Acknowledged" where
 * his Acknowledge read it). A light card asks nothing of him: always greyed, labelled only by his Reply.
 * Null: live. Pure.
 */
export function cardGreyOf(kind: ChatCardKind | null, s: { replied: boolean; pressed: boolean; read: boolean; acknowledged: boolean }): CardGrey | null {
  if (s.replied && kind) return { seat: REPLIED_SEATS[kind], word: REPLIED_WORD, replied: true, labelled: true };
  if (kind === 'light') return { seat: 'row', word: undefined, replied: false, labelled: false };
  if (!(s.pressed || s.read)) return null;
  return { seat: 'foot', word: s.pressed || s.acknowledged ? undefined : READ_WORD, replied: false, labelled: true };
}


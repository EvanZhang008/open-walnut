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
 * from his Enter, and a send that is refused or fails takes the grey off again.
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
 * His replies from the card count once one of his own is stored and on its way or delivered, or from
 * his Enter on the card's Reply (`going`, its words on their way: chatReplies.sending), before the
 * server answers, and once it took one with no id to match (`went`: chatReplies.went). A send that is
 * refused or fails takes `going` away, and the card is live again. His own: the server's one reading
 * (thread-answer-facts.ts hisOwnMessage), so a message another task or an agent filed on the thread
 * (`delivery.by`), which the card still draws, never greys it, nor one whose delivery ended for good
 * (2026-12-14 review). Pure.
 *
 * 2026-12-14: the grey waited for the server's id, and on a busy machine the card stayed white with its
 * Acknowledge for 4.8 s after his Enter. Guard: tests/web/chat-card-own-action-final.test.ts.
 */
export function repliedOn(replies: readonly Pick<SentReply, 'm'>[], going: object | null | undefined, went = false): boolean {
  return replies.some((r) => hisOwnMessage(r.m)) || !!going || went;
}

/**
 * A greyed card: where its label stands and what it says (undefined: the stay's default, "Acknowledged");
 * `labelled` false: greyed with no label (a light card nothing of his greyed: its status word says it).
 */
export interface CardGrey { seat: 'foot' | 'line' | 'row'; word: string | undefined; replied: boolean; labelled: boolean }

/** What greys a card: what he did on it here, and what the store records of it. */
export interface CardGreyState { replied: boolean; pressed: boolean; read: boolean; acknowledged: boolean }

/**
 * Each action of his on a chat card, and the input of cardGreyOf it sets the moment he takes it, before
 * any answer of the server (his Reply: chatReplies.sending at his Enter; his Acknowledge: chatPresses at
 * his press); a refused one takes it off again. The other inputs (STORED_FACTS) are read from the stored
 * thread. No state he causes by his own action waits for the server to show (2026-12-14: the grey of his
 * Reply waited for the server, up to 4.8 s). Guard: tests/web/chat-card-own-action-final.test.ts, which
 * fails on an input that is neither, and on an action whose state right after it is not the final one.
 */
export const OWN_ACTIONS = { reply: 'replied', acknowledge: 'pressed' } as const satisfies Record<string, keyof CardGreyState>;
export const STORED_FACTS = ['read', 'acknowledged'] as const satisfies readonly (keyof CardGreyState)[];

/**
 * Whether the card of `kind` is greyed and how: his Reply first (it is the newest thing he did on it),
 * else his Acknowledge here (`pressed`) or a read the store records (`read`, said "Acknowledged" where
 * his Acknowledge read it). A light card asks nothing of him: always greyed, labelled only by his Reply.
 * Null: live. Pure.
 */
export function cardGreyOf(kind: ChatCardKind | null, s: CardGreyState): CardGrey | null {
  if (s.replied && kind) return { seat: REPLIED_SEATS[kind], word: REPLIED_WORD, replied: true, labelled: true };
  if (kind === 'light') return { seat: 'row', word: undefined, replied: false, labelled: false };
  if (!(s.pressed || s.read)) return null;
  return { seat: 'foot', word: s.pressed || s.acknowledged ? undefined : READ_WORD, replied: false, labelled: true };
}


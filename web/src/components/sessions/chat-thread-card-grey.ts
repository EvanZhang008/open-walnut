/**
 * When a chat thread card (experiment threads_chat_cards, chat-thread-card.tsx) is greyed in place, what
 * its label says, and where it stands. Pure.
 *
 * A reply settles a card: once the user has replied on it, it must look finished and ask for no more
 * attention, whatever its kind. So his Reply greys EVERY kind
 * of card the chat draws (ChatCardKind) whole, in place, as the Threads list greys a card his typed
 * reply held: the stay's look (utils/stay-live.ts STAY_GREYED) and the list's word for it
 * (stay-words.ts REPLIED_WORD), with no Undo (a sent reply is not taken back). His Acknowledge, or a
 * read the store records, greys the card it reads as before ("Acknowledged", "Read").
 *
 * The card's colour says one thing: whether the user has seen it. An acknowledged card is grey, and so
 * is one whose work is still going on. So the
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
import { NOTHING_WORD } from './chat-card-stored-reply';
import type { SentReply } from './chat-card-reply-model';
import { ACK_WORD, CHOSE_WORD, REPLIED_WORD, choseWord } from '@/components/org/stay-words';
import { STATUS_LOOK } from '@/components/org/conversation-status';
import { leftOnPress, type Press } from '@/components/org/thread-pressed';
import type { OrgThread } from '@/api/org-threads';
import { DECISION_KEY } from '../../../../src/core/org/thread-status5';
import { hisOwnMessage } from '../../../../src/core/org/thread-answer-facts';
import { cardSeen, replySeen, type Seen } from '../../../../src/core/org/card-seen';

/**
 * Every kind of card the chat draws for a thread it reads here: each standing of its foot (PartFoot)
 * and the light one-line card (lightPartOf). A thread it does not read here (moved, gone) takes no
 * Reply, so nothing of his can grey it.
 */
export type ChatCardKind = PartFoot | 'light';

/**
 * Where the greyed label of each kind of card stands once it is greyed (his Reply, his Acknowledge
 * or its seen mark), so no kind is left without a greyed state (tests/web/chat-card-greyed-guard.test.ts
 * reads the kinds from the source):
 *   foot  in the card's foot, over the Acknowledge's room (that key leaves, its room kept: nothing moves)
 *   line  in its quiet foot line's keys, where its Acknowledge stood; the line's words and link stay (they only go somewhere)
 *   row   in the light card's one row, before its keys
 */
export const REPLIED_SEATS: Record<ChatCardKind, 'foot' | 'line' | 'row'> = {
  ack: 'foot',
  read: 'foot',
  updated: 'line',
  kept: 'line',
  light: 'row',
};

/**
 * How the white card of each kind is marked seen (every white card must offer an Acknowledge, and a
 * card once seen turns grey): `box`, its box's Acknowledge, the thread store's own read (the same write
 * as the Threads list's); `mark`, the card's seen mark (src/core/org/card-seen.ts), which reads no box
 * and changes nothing of the thread; `grey`, never white (read already, or a light card that asks
 * nothing of him). Guard: tests/web/chat-thread-card-model.test.ts (a new kind fails until placed here).
 */
export const SEEN_BY: Record<ChatCardKind, 'box' | 'mark' | 'grey'> = {
  ack: 'box',
  read: 'grey',
  updated: 'mark',
  kept: 'mark',
  light: 'grey',
};

/** The Acknowledge a card of `kind` draws while it is white (`grey` null): its box's or its seen mark's; null: none (greyed, or no kind yet). Pure. */
export function cardAckOf(kind: ChatCardKind | null, grey: CardGrey | null): 'box' | 'mark' | null {
  if (!kind || grey) return null;
  const by = SEEN_BY[kind];
  return by === 'grey' ? null : by;
}

/**
 * His replies from the card count once one of his own is stored and on its way or delivered, or from
 * his Enter on the card's Reply (`going`, its words on their way: chatReplies.sending), before the
 * server answers, and once it took one with no id to match (`went`: chatReplies.went). A send that is
 * refused or fails takes `going` away, and the card is live again. His own: the server's one reading
 * (thread-answer-facts.ts hisOwnMessage), so a message another task or an agent filed on the thread
 * (`delivery.by`), which the card still draws, never greys it, nor one whose delivery ended for good
 * (it never reached the thread). Pure.
 *
 * The grey must not wait for the server's id: on a busy machine the card would stay white with its
 * Acknowledge for seconds after his Enter. Guard: tests/web/chat-card-own-action-final.test.ts.
 */
export function repliedOn(replies: readonly Pick<SentReply, 'm'>[], going: object | null | undefined, went = false): boolean {
  return replies.some((r) => hisOwnMessage(r.m)) || !!going || went;
}

/**
 * A greyed card: where its label stands and what it says (undefined: the stay's default, "Acknowledged");
 * `labelled` false: greyed with no label, its one quiet word instead (nothing of his greyed it: NOTHING_WORD, or how its
 * reply ended, chat-card-stored-reply.ts endOf), with no tick; `byMark`: greyed by his seen mark of the card, so his Undo takes that mark off.
 */
export interface CardGrey { seat: 'foot' | 'line' | 'row'; word: string | undefined; replied: boolean; labelled: boolean; byMark: boolean }

export { NOTHING_WORD };

/**
 * The label of a card with no box to read drawn before the seen-mark store began (the upgrade that
 * brought it): counted seen, since no mark of it could have been kept, so an upgrade never turns every old card white.
 */
export const EARLIER_WORD = 'Earlier';

/** The label of a card seen so: undefined is the stay's default ("Acknowledged"). */
const SEEN_WORDS: Record<Seen, string | undefined> = { acknowledged: undefined, chose: CHOSE_WORD, replied: REPLIED_WORD, read: READ_WORD, nothing: NOTHING_WORD, earlier: EARLIER_WORD };

/** A card's seen mark as the grey reads it: its writer (only his own greys the card) and when the store took it (absent: on its way). */
export type MarkBy = { by: string; at?: string | undefined; reply?: true | undefined };

/**
 * What greys a card: what he did on it here, and what the store records of it. `mark`: the card's seen
 * mark (stored, or his press of it on its way); `earlier`: the card's row is older than the seen-mark
 * store itself (CardSeenRead.since), so no mark of it could have been kept; `boxFiledAt`: when the words of
 * the card's open box were filed (ms; null: no box to read), so a mark he made before it reads that box
 * seen (card-seen.ts replySeen); `noBox`: its reply is still his and no open box of the thread holds it (a newer answer took
 * its place), so his mark of the card stands where it is all a press there wrote, before a press named the reply;
 * one written beside such a press (`mark.reply`) greys nothing: that reply is unread, so he took the press back; `word`: how
 * a read one ended with no act of his, as the server says of its reply (PartStanding.word).
 */
export interface CardGreyState { replied: boolean; pressed: boolean; read: boolean; acknowledged: boolean; mark: MarkBy | null; earlier: boolean; boxFiledAt: number | null; noBox: boolean; word?: string | undefined }

/**
 * Each action of his on a chat card, and the input of cardGreyOf it sets the moment he takes it, before
 * any answer of the server (his Reply: chatReplies.sending at his Enter; his Acknowledge: chatPresses at
 * his press; the card's seen mark: chatCardSeen at his press of a line's Acknowledge); a refused one takes it off again. The other inputs (STORED_FACTS) are read from the stored
 * thread. No state he causes by his own action waits for the server to show, since a busy
 * server can take seconds to answer. Guard: tests/web/chat-card-own-action-final.test.ts, which
 * fails on an input that is neither, and on an action whose state right after it is not the final one.
 */
export const OWN_ACTIONS = { reply: 'replied', acknowledge: 'pressed', seenMark: 'mark' } as const satisfies Record<string, keyof CardGreyState>;
export const STORED_FACTS = ['read', 'acknowledged', 'earlier', 'boxFiledAt', 'noBox', 'word'] as const satisfies readonly (keyof CardGreyState)[];

/**
 * Whether the card of `kind` is greyed and how, by the one rule of whether a reply is seen
 * (card-seen.ts replySeen): his Reply first (it is the newest thing he did on it), else his seen mark
 * (`mark`: stored, or his press of it on its way; read on a kind with no box to read, and on a box filed
 * after it: he marked these words before a box held them),
 * his Acknowledge of its box here (`pressed`) or a read the store records (`read`, said "Acknowledged"
 * where his Acknowledge read it). A light card asks nothing of him: always greyed, its quiet word
 * saying so unless his Reply greyed it. Null: live (white). Pure.
 */
export function cardGreyOf(kind: ChatCardKind | null, s: CardGreyState): CardGrey | null {
  if (!kind) return null;
  const read = s.pressed || (s.read && s.acknowledged) ? 'acknowledged' : s.read ? 'read' : null;
  const box = SEEN_BY[kind] === 'box' && !s.noBox ? { filedAt: s.boxFiledAt ?? Number.NaN, open: true } : null;
  const mark = s.noBox && s.mark?.reply ? null : s.mark;
  const seen = kind === 'light'
    ? cardSeen({ replied: s.replied, nothingForHim: true })
    : replySeen(null, { replied: s.replied, mark, read, earlier: s.earlier, box });
  if (!seen) return null;
  const byMark = seen === 'acknowledged' && !read && !box;
  // No act of his ended it: its own word, never one that says he did.
  const word = seen === 'read' || seen === 'nothing' ? s.word : undefined;
  return { seat: REPLIED_SEATS[kind], word: word ?? SEEN_WORDS[seen], replied: seen === 'replied', labelled: !word && seen !== 'nothing', byMark };
}

/** How far before its row's time a choice made while that row was still written may stand. */
export const CHOSE_BEFORE_MS = 2 * 60_000;

/**
 * What he chose on the card of a reply that asked him with `options`, as his thread keeps it, so a card
 * drawn after a reload says it too and never only "Read": his first choice among them from
 * the reply's row on (`from`), before the thread's next card (`until`). Undefined: none kept. Pure.
 */
export function chosenOn(options: readonly string[] | undefined, messages: readonly { text: string; at: string; chose?: true | undefined }[], from: number, until = Number.POSITIVE_INFINITY): string | undefined {
  if (!options?.length || !Number.isFinite(from)) return undefined;
  const m = messages.find((x) => x.chose && options.some((o) => o.trim() === x.text.trim()) && Date.parse(x.at) >= from - CHOSE_BEFORE_MS && Date.parse(x.at) < until);
  return m && choseWord(m.text);
}

/** What he answered, in the words his answer has on this page's cards at his press: "Chose ..." "Acknowledged" with nothing chosen, or, in words of his own, "Replied". Pure. */
export const answeredWord = (ended: { pick?: string; acked?: true }): string => (ended.pick ? choseWord(ended.pick) : ended.acked ? ACK_WORD : REPLIED_WORD);

/**
 * The head of the greyed card of thread `t`, which says the thread's status as the Threads page does: it no longer asks
 * for what he did on this card (`done`: the answers his press or his Reply on it is of), and goes on saying "Needs you"
 * while any other answer of the thread is unread, by the one reading that page's heads ask (thread-pressed.ts
 * leftOnPress), so an Acknowledge on the newest of several unread answers never makes the head say Done. A decision
 * still on it (its group) stands. Pure but for the clock.
 */
export function greyedHead<B extends { label: string; dot: string; group: string }>(badge: B, grey: Pick<CardGrey, 'replied' | 'labelled'> | null, t: OrgThread, done: readonly Press[], now: number): B {
  if (!grey?.labelled || badge.label !== STATUS_LOOK.read.word || badge.group === 'needs') return badge;
  const left = leftOnPress(t, done, now);
  if (left.his) return badge;
  const { word, dot } = STATUS_LOOK[grey.replied ? 'wip' : left.status ?? 'done'];
  return { ...badge, label: word, dot };
}

/** What a card he chose on says at its head in place of his choice: "Needs you" while an answer of its thread is still unread. Null: his choice. Pure but for the clock. */
export function headOverChoice<B extends { label: string; dot: string }>(badge: B | null, t: OrgThread | undefined, now: number): B | null {
  if (!badge || !t || !leftOnPress(t, [{ id: DECISION_KEY }], now).his) return null;
  const { word, dot } = STATUS_LOOK.read;
  return { ...badge, label: word, dot };
}

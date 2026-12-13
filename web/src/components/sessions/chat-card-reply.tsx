/**
 * A chat thread card's Reply (experiment threads_chat_cards; 2026-12-12, the user, paraphrased: every
 * card gets a Reply key, a key first, he clicks it, then types). The key sits in the card's foot,
 * right of its Acknowledge, its greyed label or its quiet line (useCardReply's `key`); nothing else
 * changes until he presses it. Its press opens one row under the foot, inside the card (`row`): the
 * field the panel hosting the chat gives (ReplyThreadHost.replyField, chat-card-reply-row.tsx). Escape,
 * Cancel or a send that went closes it and puts the focus back on the key. Then his words, in the
 * list's own bubble, and "Waiting for an answer" until the thread holds an answer to them (`sent`:
 * SentReplies, read from the stored threads, so the same after a reload and in a second window), drawn
 * between the card's words and its foot, as a conversation reads: the foot stays the card's last line.
 *
 * On a greyed card it stays live ([data-stay-live], stay-label.tsx): a greyed card stays greyed.
 */
import { createContext, useContext, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { jumpTo } from '@/hooks/scroll-jump';
import { Bubble } from '@/components/org/thread-bubble';
import { deliveryNote } from '@/components/org/ThreadSentWords';
import { SENDING_WORD } from '@/components/org/stay-words-sent';
import type { OrgThreadMessage } from '@/api/org-threads';
import { REPLY_WORDS, UNDELIVERED_OWNER, WAITING_WORDS, chatReplies, nextCardAtOf, pendingShown, sentRepliesOf, type ChatCardReplyFieldProps, type ReplyTarget } from './chat-card-reply-model';

/** Each thread's card rows in the chat, oldest first (cardTimesOf), given by the chat history: a card's Reply span ends at its thread's next card. */
export const ChatCardTimesContext = createContext<ReadonlyMap<string, readonly number[]> | null>(null);
/** The chat history's hold on following its end while he acts on a card (SessionChatHistory holdAtCard): the row opens under the card and never moves it. */
export const ChatCardHoldContext = createContext<(() => void) | null>(null);

/** The card's Reply: its key (for the foot), his words sent from it (`sent`, above the foot) and the row while open (`row`, under the foot). */
export function useCardReply({ t, threads, chat, field, target, rowAt, turnAt, box, cardKey, partThread }: {
  /** The thread the card is of now (undefined: one the chat cannot read here, no Reply). */
  t: OrgThread | undefined; chat: string | undefined;
  /** The chat's threads: a Reply on a closed card is filed as a thread that follows it, and is read from there. */
  threads: readonly OrgThread[] | null | undefined;
  /** The host's Reply field (none: no Reply). */
  field: ComponentType<ChatCardReplyFieldProps> | undefined;
  target: ReplyTarget | null; rowAt: string;
  /** When the row's turn filed this part, when later than the row (ReplyThread.turnAt). */
  turnAt?: string | undefined;
  /** The box of the thread's card this part is (null: in none). */
  box: string | null;
  cardKey: string;
  /** The thread the part named (the card's thread may be another now, merged into it): its next card bounds the span too. */
  partThread: string;
}) {
  const times = useContext(ChatCardTimesContext);
  const holdAtCard = useContext(ChatCardHoldContext);
  const nextAt = useMemo(() => nextCardAtOf(times, t ? [t.id, partThread] : [partThread], rowAt), [times, t?.id, partThread, rowAt]);
  const [replying, setReplying] = useState(false);
  const keyRef = useRef<HTMLButtonElement>(null);
  const onClose = useLeanCallback(() => {
    setReplying(false);
    // Back on the key once the row is gone (the field held the focus).
    requestAnimationFrame(() => keyRef.current?.focus({ preventScroll: true }));
  }, []);
  // The chat stops following its end before the row grows the card, so the card stays where he pressed;
  // a row the chat's bottom would cut off comes into view by the smallest move (jumpTo, block nearest).
  const onOpen = useLeanCallback(() => {
    holdAtCard?.();
    setReplying(true);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = keyRef.current?.closest('[data-testid="chat-thread-card"]')?.querySelector('[data-testid="chat-thread-card-reply-row"]');
      if (row) jumpTo(row, { block: 'nearest' });
    }));
  }, [holdAtCard]);
  if (!t || !chat || !field || !target) return { key: null, sent: null, row: null };
  const Field = field;
  const key = (
    <button ref={keyRef} type="button" className="btn btn-sm chat-thread-card-reply-key" data-testid="chat-thread-card-reply" data-stay-live=""
      aria-expanded={replying} onClick={(e) => { e.stopPropagation(); if (replying) setReplying(false); else onOpen(); }}>{REPLY_WORDS}</button>
  );
  const sent = <SentReplies t={t} threads={threads} rowAt={rowAt} turnAt={turnAt} box={box} nextAt={nextAt} cardKey={cardKey} />;
  const row = replying ? <Field t={t} chat={chat} target={target} rowAt={rowAt} cardKey={cardKey} onClose={onClose} /> : null;
  return { key, sent, row };
}

/** His words sent from this card, each in the list's own bubble, and the grey line while the last waits. */
function SentReplies({ t, threads, rowAt, turnAt, box, nextAt, cardKey }: { t: OrgThread; threads: readonly OrgThread[] | null | undefined; rowAt: string; turnAt: string | undefined; box: string | null; nextAt: string | undefined; cardKey: string }) {
  const sends = useSyncExternalStore(chatReplies.subscribe, chatReplies.all);
  const replies = useMemo(() => sentRepliesOf(t, { at: rowAt, turnAt, box, nextAt }, cardKey, sends, threads ?? undefined), [t, threads, rowAt, turnAt, box, nextAt, cardKey, sends]);
  // His words on their way from this card, until the stored thread holds them (chatReplies.sending).
  const p = useSyncExternalStore(chatReplies.subscribe, () => chatReplies.pendingAll().get(cardKey));
  const going = pendingShown(p, replies) ? p : null;
  const goingMessage = useMemo((): OrgThreadMessage | null => (going ? { id: `sending:${cardKey}`, at: going.at, text: going.text } as OrgThreadMessage : null), [going, cardKey]);
  if (!replies.length && !goingMessage) return null;
  const last = replies[replies.length - 1];
  return (
    <div className="chat-thread-card-sent" data-testid="chat-thread-card-sent">
      {replies.map((r) => <Bubble key={r.m.id} m={r.m} t={r.t} onShow={null} />)}
      {goingMessage && <Bubble key={goingMessage.id} m={goingMessage} t={t} onShow={null} />}
      {/* On its way: the held field's word until the server took it, then the wait as any Reply. */}
      {going ? <p className="org-thread-entry-by chat-thread-card-waits" data-testid={going.id ? 'chat-thread-card-waits' : 'chat-thread-card-sending'}>{going.id ? WAITING_WORDS : SENDING_WORD}</p>
      /* Its way ended for good: said as the Threads list says it (ThreadSentWords), never "Waiting for an answer". */
      : !last ? null : last.undelivered
        ? <p className="org-thread-entry-by chat-thread-card-waits" data-testid="chat-thread-card-undelivered">{deliveryNote(last.m, UNDELIVERED_OWNER)}</p>
        : last.waits && <p className="org-thread-entry-by chat-thread-card-waits" data-testid="chat-thread-card-waits">{WAITING_WORDS}</p>}
    </div>
  );
}

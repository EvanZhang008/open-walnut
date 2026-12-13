/**
 * A chat thread card's Reply (experiment threads_chat_cards; 2026-12-12, the user, paraphrased: every
 * card gets a Reply key, a key first, he clicks it, then types). The key sits in the card's foot,
 * right of its Acknowledge, its greyed label or its quiet line (useCardReply's `key`); nothing else
 * changes until he presses it. Its press opens one row under the foot, inside the card: the field the
 * panel hosting the chat gives (ReplyThreadHost.replyField, chat-card-reply-row.tsx). Escape, Cancel
 * or a send that went closes it and puts the focus back on the key. Then his words, in the list's own
 * bubble, and "Waiting for an answer" until the thread holds an answer to them (SentReplies, read
 * from the stored thread, so the same after a reload and in a second window).
 *
 * On a greyed card it stays live ([data-stay-live], stay-label.tsx): a greyed card stays greyed.
 */
import { useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { Bubble } from '@/components/org/thread-bubble';
import { REPLY_WORDS, WAITING_WORDS, chatReplies, sentRepliesOf, type ChatCardReplyFieldProps, type ReplyTarget } from './chat-card-reply-model';

/** The card's Reply: its key (for the foot), and what goes under the foot (the row while open, then his words). */
export function useCardReply({ t, chat, field, target, rowAt, cardKey }: {
  /** The thread the card is of now (undefined: one the chat cannot read here, no Reply). */
  t: OrgThread | undefined; chat: string | undefined;
  /** The host's Reply field (none: no Reply). */
  field: ComponentType<ChatCardReplyFieldProps> | undefined;
  target: ReplyTarget | null; rowAt: string; cardKey: string;
}) {
  const [replying, setReplying] = useState(false);
  const keyRef = useRef<HTMLButtonElement>(null);
  const onClose = useLeanCallback(() => {
    setReplying(false);
    // Back on the key once the row is gone (the field held the focus).
    requestAnimationFrame(() => keyRef.current?.focus({ preventScroll: true }));
  }, []);
  if (!t || !chat || !field || !target) return { key: null, under: null };
  const Field = field;
  const key = (
    <button ref={keyRef} type="button" className="btn btn-sm chat-thread-card-reply-key" data-testid="chat-thread-card-reply" data-stay-live=""
      aria-expanded={replying} onClick={(e) => { e.stopPropagation(); setReplying((v) => !v); }}>{REPLY_WORDS}</button>
  );
  const under = (
    <>
      {replying && <Field t={t} chat={chat} target={target} rowAt={rowAt} cardKey={cardKey} onClose={onClose} />}
      <SentReplies t={t} target={target} rowAt={rowAt} cardKey={cardKey} />
    </>
  );
  return { key, under };
}

/** His words sent from this card, each in the list's own bubble, and the grey line while the last waits. */
function SentReplies({ t, target, rowAt, cardKey }: { t: OrgThread; target: ReplyTarget; rowAt: string; cardKey: string }) {
  const sent = useSyncExternalStore(chatReplies.subscribe, () => chatReplies.get(cardKey));
  const replies = useMemo(() => sentRepliesOf(t, target, rowAt, sent), [t, target, rowAt, sent]);
  if (!replies.length) return null;
  const waits = replies[replies.length - 1]!.waits;
  return (
    <div className="chat-thread-card-sent" data-testid="chat-thread-card-sent">
      {replies.map(({ m }) => <Bubble key={m.id} m={m} t={t} onShow={null} />)}
      {waits && <p className="org-thread-entry-by chat-thread-card-waits" data-testid="chat-thread-card-waits">{WAITING_WORDS}</p>}
    </div>
  );
}

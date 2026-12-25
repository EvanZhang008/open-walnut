/**
 * The row a chat thread card's Reply opens (chat-card-reply.tsx): the Threads list's own box field
 * (thread-card-answer.tsx FollowUp, the chat's composer: Enter sends, Shift+Enter a new line, its
 * "Not sent" line on a failed send with his words kept) and Cancel. Escape or Cancel closes it, its
 * draft kept for that card (chatCardDraftKey). It sends through the box field's own send
 * (thread-follow-up-send.ts threadFollowUp) where chat-card-reply-model.ts replyTargetOf says. With a
 * box named it carries no time and no `seen`, so it reads nothing: replying never acknowledges. With
 * none (threads_box_input off, a closed card) it is the card's one field's send, filed and read as
 * the Threads list's own Follow up is.
 *
 * Given to the chat by the panel that hosts it (ReplyThreadHost.replyField: SessionPanel, the Org
 * node's chat), never imported by the chat history: the composer's tree reads the router and holds
 * menus of its own, which the chat history keeps out (tests/web/route-location-readers-ratchet.test.ts).
 */
import { useEffect, useRef, useState } from 'react';
import type { ImageAttachment } from '@/api/chat';
import { useStoreTask } from '@/contexts/TasksContext';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useSessionSend } from '@/hooks/useSessionSend';
import { resolveTaskSessionId } from '@/utils/session-status';
import { log } from '@/utils/log';
import { parkAfterSend } from '@/utils/composer-caret-keep';
import { typingOutside } from '@/utils/focus-unless-typing';
import { FollowUp } from '@/components/org/thread-card-answer';
import { chatCardDraftKey } from '@/components/org/thread-box-draft';
import { FollowUpRefused, threadFollowUp } from '@/components/org/thread-follow-up-send';
import { REPLY_WORDS, STILL_SENDING, chatReplies, sendingFrom, type ChatCardReplyFieldProps } from './chat-card-reply-model';

export function ChatCardReplyRow({ t, chat, target, rowAt, cardKey, open, opened, onClose, onReopen, onSending, onSettled }: ChatCardReplyFieldProps) {
  const ref = useRef<HTMLDivElement>(null);
  // His Reply on its way from this row: the row leaves the card at his Enter (onSending: hidden, kept
  // mounted until the send settles, so a refused send brings it back with his words and its "Not sent"
  // line), as his words are drawn under the card. So the card takes its size once, at the Enter, and
  // nothing moves again at the server's accept (2026-12-14: the row closed only at the accept, 52 to
  // 88 px a moment after the card had grown).
  // A refused send puts the focus back in the field, unless he went on to type in a field elsewhere
  // meanwhile (another card's, the composer): it never takes the caret from there (typingOutside).
  const [refocus, setRefocus] = useState(0);
  const owner = useStoreTask(chat) ?? undefined;
  const sessionId = owner ? resolveTaskSessionId(owner) : null;
  const { send: sendIt } = useSessionSend(sessionId, { sendOnly: true });
  // A message of this chat like any he types: its row stands there from his Enter (chat-row-sends.ts).
  const send = useLeanCallback<typeof sendIt>((sid, text, images, opts) => sendIt(sid, text, images, { ...opts, chatRow: () => { requestAnimationFrame(() => requestAnimationFrame(() => chatReplies.left(cardKey))); } }), [sendIt, cardKey]);
  // threads_box_input off: the card's one field's send, naming no box (the server files it on the thread).
  const boxInput = useExperimental('threads_box_input');
  const re = boxInput ? target.re : null;
  // The focus goes to the field at each press of the key that opens it (the composer never takes it by
  // itself), and after a refusal while he had not moved on.
  useEffect(() => { fieldIn(ref.current)?.focus({ preventScroll: true }); }, [opened, refocus]);
  const cardOf = () => ref.current?.closest('[data-testid="chat-thread-card"]') ?? null;
  // The row leaves at his Enter: the focus goes to the card's Reply key first, so it never drops to the page.
  // What he types on at once opens it again (this row, or a new one once the send settled: read from the card).
  const leave = () => {
    const card = cardOf();
    parkAfterSend(card?.querySelector<HTMLButtonElement>('[data-testid="chat-thread-card-reply"]'), () => {
      onReopen();
      return fieldIn(card?.querySelector<HTMLElement>('[data-testid="chat-thread-card-reply-row"]') ?? null);
    });
    onSending();
  };
  const onSend = useLeanCallback(async (text: string, images?: ImageAttachment[]) => {
    if (!sessionId) return false;
    log.info('chat-thread-card', 'reply sent from the chat card', { taskId: chat, sessionId, threadId: target.threadId, boxId: re ?? '' });
    // From a box: the one reply this card is, so the server reads that one; none recorded, no `at` and no `seen`, and it reads nothing.
    // The field empties at his Enter: the card draws his words on their way until the answer (chatReplies.sending).
    // One Reply on its way per card: a second Enter before the server took the first sends nothing and
    // keeps its words in the field (FollowUp's "Not sent" line says why), so no second entry takes the first one's id.
    const now = new Date();
    if (sendingFrom(cardKey, now.getTime())) throw new FollowUpRefused(STILL_SENDING);
    // `at` names this send: the late answer of an earlier one (SENDING_HOLD_MS let this one through) never touches it.
    const at = now.toISOString();
    chatReplies.sending(cardKey, text, at);
    leave();
    const back = () => {
      chatReplies.failed(cardKey, at);
      if (!typingOutside(ref.current)) setRefocus((n) => n + 1);
      onSettled(false);
    };
    const ok = await threadFollowUp(send, sessionId)(target.threadId, text, images, re ? { re, ...(target.reply ? { at: target.reply.at, reply: target.reply.id } : {}) } : undefined, (id) => chatReplies.add(cardKey, id, at))
      .catch((e: unknown) => { back(); throw e; });
    // Taken: this send settles, and only it (a row he opened again stays, with his focus and his words).
    if (ok) { chatReplies.went(cardKey, at); onSettled(true); }
    else back();
    if (!ok) log.warn('chat-thread-card', 'reply from the chat card not sent', { taskId: chat, sessionId, threadId: target.threadId });
    return ok;
  }, [sessionId, send, target.threadId, target.reply, re, cardKey, chat, onReopen, onSending, onSettled]);
  return (
    <div ref={ref} className="chat-thread-card-reply-row" data-testid="chat-thread-card-reply-row" data-stay-live="" hidden={!open}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <FollowUp threadId={target.threadId} title={t.title} owner={owner} cardOwner={t.owner} placeholder={`${REPLY_WORDS}\u2026`} box={{ key: re ?? 'card', name: t.title }}
        draft={chatCardDraftKey(target.threadId, rowAt)} onSend={onSend} />
      <button type="button" className="btn btn-sm" data-testid="chat-thread-card-reply-cancel" onClick={(e) => { e.stopPropagation(); onClose(); }}>Cancel</button>
    </div>
  );
}

/** The row's text field. */
const fieldIn = (row: HTMLElement | null) => row?.querySelector<HTMLTextAreaElement>('textarea') ?? null;

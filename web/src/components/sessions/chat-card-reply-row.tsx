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
import { useEffect, useRef } from 'react';
import type { ImageAttachment } from '@/api/chat';
import { useStoreTask } from '@/contexts/TasksContext';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useSessionSend } from '@/hooks/useSessionSend';
import { resolveTaskSessionId } from '@/utils/session-status';
import { log } from '@/utils/log';
import { FollowUp } from '@/components/org/thread-card-answer';
import { chatCardDraftKey } from '@/components/org/thread-box-draft';
import { FollowUpRefused, threadFollowUp } from '@/components/org/thread-follow-up-send';
import { REPLY_WORDS, STILL_SENDING, chatReplies, sendingFrom, type ChatCardReplyFieldProps } from './chat-card-reply-model';

export function ChatCardReplyRow({ t, chat, target, rowAt, cardKey, onClose }: ChatCardReplyFieldProps) {
  const ref = useRef<HTMLDivElement>(null);
  const owner = useStoreTask(chat) ?? undefined;
  const sessionId = owner ? resolveTaskSessionId(owner) : null;
  const { send } = useSessionSend(sessionId, { sendOnly: true });
  // threads_box_input off: the card's one field's send, naming no box (the server files it on the thread).
  const boxInput = useExperimental('threads_box_input');
  const re = boxInput ? target.re : null;
  // The focus goes to the field when it opens (the composer never takes it by itself).
  useEffect(() => { ref.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true }); }, []);
  const onSend = useLeanCallback(async (text: string, images?: ImageAttachment[]) => {
    if (!sessionId) return false;
    log.info('chat-thread-card', 'reply sent from the chat card', { taskId: chat, sessionId, threadId: target.threadId, boxId: re ?? '' });
    // From a box: no `at`, no `seen`, so the server reads nothing with it and replying never acknowledges.
    // The field empties at his Enter: the card draws his words on their way until the answer (chatReplies.sending).
    // One Reply on its way per card: a second Enter before the server took the first sends nothing and
    // keeps its words in the field (FollowUp's "Not sent" line says why), so no second entry takes the first one's id.
    const now = new Date();
    if (sendingFrom(cardKey, now.getTime())) throw new FollowUpRefused(STILL_SENDING);
    // `at` names this send: the late answer of an earlier one (SENDING_HOLD_MS let this one through) never touches it.
    const at = now.toISOString();
    chatReplies.sending(cardKey, text, at);
    const ok = await threadFollowUp(send, sessionId)(target.threadId, text, images, re ? { re } : undefined, (id) => chatReplies.add(cardKey, id, at))
      .catch((e: unknown) => { chatReplies.failed(cardKey, at); throw e; });
    if (ok) { chatReplies.went(cardKey, at); onClose(); }
    else chatReplies.failed(cardKey, at);
    if (!ok) log.warn('chat-thread-card', 'reply from the chat card not sent', { taskId: chat, sessionId, threadId: target.threadId });
    return ok;
  }, [sessionId, send, target.threadId, re, cardKey, chat, onClose]);
  return (
    <div ref={ref} className="chat-thread-card-reply-row" data-testid="chat-thread-card-reply-row" data-stay-live=""
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <FollowUp threadId={target.threadId} title={t.title} owner={owner} placeholder={`${REPLY_WORDS}\u2026`} box={{ key: re ?? 'card', name: t.title }}
        draft={chatCardDraftKey(target.threadId, rowAt)} onSend={onSend} />
      <button type="button" className="btn btn-sm" data-testid="chat-thread-card-reply-cancel" onClick={(e) => { e.stopPropagation(); onClose(); }}>Cancel</button>
    </div>
  );
}

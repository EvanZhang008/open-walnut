/**
 * The field of a chat thread card's Reply, in the row of the card's keys (chat-card-reply.tsx): the Threads list's own box
 * field (thread-card-answer.tsx FollowUp, the chat's composer: Enter sends, Shift+Enter a new line, its
 * "Not sent" line on a failed send with his words kept), its draft kept for that card (chatCardDraftKey). Escape, or
 * leaving it, brings the plain box back while it holds nothing. It sends through the box field's own send
 * (thread-follow-up-send.ts threadFollowUp) where chat-card-reply-model.ts replyTargetOf says. His
 * words read the answer this card is, and no other (org/box-reply-ref.ts). With
 * none named (threads_box_input off, a closed card whose answer the thread does not hold) it is the card's one field's send, filed and read as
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
import { typingOutside } from '@/utils/focus-unless-typing';
import { fieldEmpty, fieldIn, openReplyWord, useLeftEmpty, useWholeInSight } from '@/components/org/open-reply';
import { FollowUp } from '@/components/org/thread-card-answer';
import { chatCardDraftKey } from '@/components/org/thread-box-draft';
import { FollowUpRefused, threadFollowUp } from '@/components/org/thread-follow-up-send';
import { hadTo } from '@/components/org/words-begun';
import { STILL_SENDING, chatReplies, sendingFrom, type ChatCardReplyFieldProps } from './chat-card-reply-model';

const CARD = '[data-testid="chat-thread-card"]';

export function ChatCardReplyRow({ t, chat, target, rowAt, cardKey, open, stays, opened, focus, onClose, onReopen, onSending, onStays, onSettled }: ChatCardReplyFieldProps) {
  const ref = useRef<HTMLDivElement>(null);
  // His Reply on its way from this field: it empties at his Enter and stays until the send settles and he left it (`stays`), so
  // a refused send brings back his words and its "Not sent" line. The card takes its size once, at the Enter.
  // A refused send puts the focus back in the field, unless he went on to type in a field elsewhere
  // meanwhile (another card's, the composer): it never takes the caret from there (typingOutside).
  const [refocus, setRefocus] = useState(0);
  const owner = useStoreTask(chat) ?? undefined;
  const sessionId = owner ? resolveTaskSessionId(owner) : null;
  const { send: sendIt } = useSessionSend(sessionId, { sendOnly: true });
  // A message of this chat like any he types: its row stands there from his Enter (chat-row-sends.ts).
  const send = useLeanCallback<typeof sendIt>((sid, text, images, opts) => sendIt(sid, text, images, { ...opts, chatRow: (row) => { chatReplies.inRow(cardKey, row); requestAnimationFrame(() => requestAnimationFrame(() => chatReplies.left(cardKey))); } }), [sendIt, cardKey]);
  // threads_box_input off: the card's one field's send, naming no box (the server files it on the thread).
  const boxInput = useExperimental('threads_box_input');
  const box = boxInput ? target.box : undefined;
  // The focus goes to the field once at each press that opens it, and after a refusal while he had not moved on.
  const take = () => fieldIn(ref.current)?.focus({ preventScroll: true });
  useEffect(() => { if (opened > focus.current.answered) { focus.current.answered = opened; take(); } }, [opened, focus]);
  useEffect(() => { if (refocus) take(); }, [refocus]);
  // And as it is drawn: for what he types on with after his answer (`stays`), or where the field drawn before it had the focus, unless
  // he types elsewhere by now. Never for words that wait in it, his or another window's.
  useEffect(() => {
    const at = document.activeElement, card = ref.current?.closest(CARD);
    if ((stays || focus.current.inIt) && (!at || at === document.body || card?.contains(at))) take();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- as it is drawn
  const left = useLeftEmpty(ref, () => onClose(false));
  useWholeInSight(ref, open);
  // Whatever comes into it after his Enter, by any keyboard, voice or paste, is his next Reply. Words the composer writes itself (its own microphone) come by `onWords`.
  const again = () => { if (!open) onReopen(); };
  const onSend = useLeanCallback(async (text: string, images?: ImageAttachment[]) => {
    if (!sessionId) return false;
    log.info('chat-thread-card', 'reply sent from the chat card', { taskId: chat, sessionId, threadId: target.threadId, boxId: box?.re ?? '', reply: box?.reply ?? '' });
    // The field empties at his Enter: the card draws his words on their way until the answer (chatReplies.sending).
    // One Reply on its way per card: a second Enter before the server took the first sends nothing and
    // keeps its words in the field (FollowUp's "Not sent" line says why), so no second entry takes the first one's id.
    const now = new Date();
    if (sendingFrom(cardKey, now.getTime())) throw new FollowUpRefused(STILL_SENDING);
    // `at` names this send: the late answer of an earlier one (SENDING_HOLD_MS let this one through) never touches it.
    const at = now.toISOString();
    chatReplies.sending(cardKey, text, at);
    onSending(!!ref.current?.contains(document.activeElement));
    const back = () => {
      chatReplies.failed(cardKey, at);
      if (!typingOutside(ref.current)) setRefocus((n) => n + 1);
      onSettled(false);
    };
    // Up to this card, less what of the thread was not on his screen: that he has yet to read.
    const drewTo = box && hadTo(t, undefined, box.drewTo), on = box && drewTo ? { ...box, drewTo } : box;
    const ok = await threadFollowUp(send, sessionId)(target.threadId, text, images, on, (id) => chatReplies.add(cardKey, id, at))
      .catch((e: unknown) => { back(); throw e; });
    // Taken: this send settles, and only it (a row he opened again stays, with his focus and his words).
    if (ok) { chatReplies.went(cardKey, at); onSettled(true); }
    else back();
    if (!ok) log.warn('chat-thread-card', 'reply from the chat card not sent', { taskId: chat, sessionId, threadId: target.threadId });
    return ok;
  }, [sessionId, send, target.threadId, box, t, cardKey, chat, onReopen, onSending, onSettled]);
  return (
    <div ref={ref} className="chat-thread-card-reply-row" data-testid="chat-thread-card-reply-row" data-stay-live="" data-ready={!open && stays ? '' : undefined}
      onFocus={() => { focus.current.inIt = true; left.onFocus(); if (!open) onStays(true); }} onBlur={(e) => { if (document.activeElement !== e.target) focus.current.inIt = false; left.onBlur(e); }} onCompositionStart={again} onInput={again} onPaste={again}
      // Escape is the field's own: with words in it they stay, and nothing round it closes.
      onKeyDown={(e) => { if (e.key !== 'Escape' || e.defaultPrevented || !ref.current) return; e.preventDefault(); e.stopPropagation(); if (fieldEmpty(ref.current)) onClose(true); }}>
      <FollowUp threadId={target.threadId} title={t.title} owner={owner} cardOwner={t.owner} placeholder={openReplyWord(t.owner, chat)} inRow box={{ key: box?.re ?? 'card', name: t.title }}
        draft={chatCardDraftKey(target.threadId, rowAt)} onSend={onSend} onWords={(words) => { if (words && !open && ref.current?.contains(document.activeElement)) onReopen(true); }} />
    </div>
  );
}

/**
 * One thread's part of a reply, drawn in the chat as that thread's card (experiment threads_chat_cards;
 * 2026-12-11, the user, paraphrased: the reply reads as the cards it answered, the card shows the basic
 * information, its parent and its status, and he can press Acknowledge right there).
 *
 * The Threads list's own parts, never a second style: its head is the card's state (ThreadState,
 * threadBadge) and the thread's title, which opens the thread where a thread line under a reply
 * opens it (useOpenReplyThread: followed to where it is now through a merge or a move, threadNow);
 * then the card's Parent line (ThreadParentLine); then the part's words, drawn by the chat's own
 * renderer; then the foot of a box of the card: the Acknowledge of the answer this part is
 * (chat-thread-card-model.ts partAnswerOf), the same write as on the Threads list, so both agree at
 * once. After his press the card is greyed in place with the stay's label ("Acknowledged", Undo:
 * stay-label.tsx StayLabel), never moved or taken away; his Undo takes that one press back.
 *
 * Nothing in it moves the words: the head reads the thread's store, never the reply's end line, so a
 * reply still written shows the frame from its opening line on and the end line arriving changes
 * nothing above the words (chat-thread-cards.spec.ts measures it).
 */
import { useContext, useMemo, useSyncExternalStore } from 'react';
import type { ReplyThread } from '@open-walnut/reply-thread';
import { sharedAnswers } from '@open-walnut/thread-view';
import type { ChatPiece } from '../../../../src/lib/card-chat-pieces';
import type { OrgThread } from '@/api/org-threads';
import { RichMarkdown } from '@/components/chat/RichBlocks';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useMinuteNow } from '@/utils/minute-clock';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { log } from '@/utils/log';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import { threadBadge } from '@/components/org/thread-badge';
import { useAtWork } from '@/components/org/at-work-hooks';
import { ThreadState } from '@/components/org/ThreadState';
import { ThreadParentLine } from '@/components/org/ThreadParentLine';
import { StayLabel } from '@/components/org/stay-label';
import { ackAnswersPatch } from '@/components/org/thread-card-ack';
import { filedPress } from '@/components/org/useAckStay';
import { ReplyThreadContext, useOpenReplyThread } from './reply-thread-line';
import { threadNow } from './hidden-card-lines-model';
import { chatPresses, partAnswerOf, pressKey } from './chat-thread-card-model';
import '@/styles/thread-reply-entries.css';
import '@/styles/thread-card-boxes.css';
import '@/styles/thread-ack-stay.css';
import '@/styles/chat-thread-card.css';

/** What the chat's renderer needs to draw words (SessionMessage's own props for RichMarkdown). */
export interface ChatWordsProps { cwd?: string | undefined; host?: string | undefined; inlineImages?: boolean | undefined }

/** The card's own frame: its greyed state is read by the stay's styles and its label's quiet scope. */
export const CHAT_CARD_ROWS = '[data-testid="chat-thread-card"]';
const UNKNOWN_TITLE = 'A thread';

/** The word for a thread the chat cannot read here: moved to another task, or no longer kept. */
function elsewhereWord(at: ReplyThread): string | null {
  if (at.gone) return 'No longer kept';
  if (at.node) return 'Moved';
  return null;
}

export function ChatThreadCard({ piece, rowAt, scope, streaming, md }: {
  piece: Extract<ChatPiece, { kind: 'card' }>;
  /** The reply row's time: the store files the part's answer at it. */
  rowAt: string;
  /** The words' scope for the renderer (one per piece of the row). */
  scope: string;
  /** The reply is still written: its last words may hold the start of a tag. */
  streaming: boolean;
  md: ChatWordsProps;
}) {
  const host = useContext(ReplyThreadContext);
  const state = useOrgThreads(host?.chat, !!host);
  const threads = state.threads;
  const now = useMinuteNow();
  const working = useAtWork();
  const open = useOpenReplyThread();
  const where = useMemo(() => threadNow(piece.thread, threads), [piece.thread, threads]);
  const at = where.thread;
  const t: OrgThread | undefined = !at.node && !at.gone ? threads?.find((x) => x.id === at.id) : undefined;
  const shared = useMemo(() => sharedAnswers(threads ?? []), [threads]);
  const answer = useMemo(() => (t ? partAnswerOf(t, shared, now, rowAt, piece.text) : null), [t, shared, now, rowAt, piece.text]);
  const key = pressKey(piece.thread, rowAt);
  const press = useSyncExternalStore(chatPresses.subscribe, () => chatPresses.get(key));
  const greyed = !!press;
  const ack = answer?.ack ?? null;
  const title = t?.title || where.title || piece.tag?.title || UNKNOWN_TITLE;
  const merged = at.id !== piece.thread && !at.gone;
  const badge = t ? threadBadge(t, true, now, working, undefined, shared) : null;
  const words = useMemo(() => stripTurnMarker(stripQuestionTag(piece.text), streaming), [piece.text, streaming]);

  const onAck = useLeanCallback(async () => {
    if (!t || !ack) return;
    chatPresses.set(key, { ack });
    log.info('chat-thread-card', 'acknowledged in the chat', { taskId: host?.chat ?? '', threadId: t.id, boxId: ack.id });
    const ok = await state.update(t.id, ackAnswersPatch([ack]), undefined, {
      box: ack.id,
      saved: (s) => { const f = filedPress(s, [ack.id]); const p = chatPresses.get(key); if (f && p) chatPresses.set(key, { ...p, undoAt: f.at }); },
    });
    if (!ok) chatPresses.set(key, undefined);
  }, [t, ack, key, state, host?.chat]);
  const onUndo = useLeanCallback(async () => {
    const p = chatPresses.get(key);
    if (!t || !p?.undoAt) return;
    log.info('chat-thread-card', 'acknowledge undone in the chat', { taskId: host?.chat ?? '', threadId: t.id, boxId: p.ack.id });
    const ok = await state.update(t.id, { unack: { at: p.undoAt, boxes: [p.ack.id] } }, undefined, { box: p.ack.id });
    if (ok) chatPresses.set(key, undefined);
  }, [t, key, state, host?.chat]);

  const elsewhere = elsewhereWord(at);
  return (
    <section className="chat-thread-card" data-testid="chat-thread-card" data-thread-id={piece.thread} data-now-id={at.id} data-closed={piece.closed ? 'true' : 'false'}
      {...(greyed ? { 'data-ack-stay-box': '' } : {})}>
      <div className="chat-thread-card-head" data-testid="chat-thread-card-head">
        {badge ? <ThreadState badge={badge} threadId={t!.id} /> : elsewhere && <span className="org-thread-state" data-testid="chat-thread-card-elsewhere">{elsewhere}</span>}
        <span className="chat-thread-card-title">
          <button type="button" className="btn btn-link btn-link-inline" data-testid="chat-thread-card-title" disabled={!host || !!at.gone}
            title={at.gone ? 'This thread is no longer kept' : 'Open this thread'} onClick={(e) => { e.stopPropagation(); open(at); }}>{title}</button>
        </span>
      </div>
      {merged && <p className="org-thread-follows" data-testid="chat-thread-card-merged">Merged into this thread</p>}
      {t && threads && <ThreadParentLine t={t} all={threads} state={state} node={host?.chat} />}
      <div className="chat-thread-card-words" data-testid="chat-thread-card-words">
        {words && <RichMarkdown text={words} cwd={md.cwd} host={md.host} inlineImages={md.inlineImages} scope={scope} />}
      </div>
      {(ack || greyed) && (
        <div className="org-thread-entry-meta chat-thread-card-foot">
          <span className="org-thread-box-end">
            <StayLabel on={greyed} scope={CHAT_CARD_ROWS} place="end" {...(press?.undoAt ? { undo: () => void onUndo() } : {})} />
            {(ack || greyed) && <button type="button" className="btn btn-sm org-thread-entry-ack" data-testid="chat-thread-card-ack" onClick={() => void onAck()}>Acknowledge</button>}
          </span>
        </div>
      )}
    </section>
  );
}

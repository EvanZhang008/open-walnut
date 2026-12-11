/**
 * A reply drawn with its threads' parts as their cards (experiment threads_chat_cards): the pieces
 * (src/lib/card-chat-pieces.ts, the store's own readers) of the reply as written, each words piece
 * drawn as the chat draws a reply's words, each part as its card (chat-thread-card.tsx), in order.
 * And the chat header's Cards | Plain choice (chat-cards-mode.ts).
 *
 * The reply as written is the row's own while it streams (`rawText`), else the chat's read of the
 * replies as written (written-replies.tsx, which reads for this mode too); a row it holds no text
 * for yet, a part of a reply cut per question, or one that is no plain reply is drawn as today.
 */
import { useContext, useEffect, useMemo } from 'react';
import { chatCardPieces, type ChatPiece } from '../../../../src/lib/card-chat-pieces';
import { SegmentedControl } from '@/components/controls';
import { RichMarkdown } from '@/components/chat/RichBlocks';
import type { ReplyThread } from '@open-walnut/reply-thread';
import type { SessionHistoryMessage } from '@/types/session';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { CHAT_CARDS_VIEWS, useChatCardsOffered, useChatCardsOn, useChatCardsView, type ChatCardsView } from './chat-cards-mode';
import { ChatThreadCard, type ChatWordsProps } from './chat-thread-card';
import { ReplyThreadsContext } from './reply-thread-line';
import { threadNow } from './hidden-card-lines-model';
import { writtenIsShown } from './chat-thread-card-model';
import { useWrittenReply } from './written-replies';

/**
 * The pieces of this reply with the mode on, else null (drawn as today). `written`: the reply as
 * written, as the row holds it (SessionMessage `written`); `shown`: the row's words; `eligible`: the
 * row is a plain reply. A row whose words are not the written reply less Walnut's lines (one part of a
 * reply cut per question, a path rewritten for a remote host) is drawn as today (writtenIsShown).
 */
export function useChatCardPieces(message: Pick<SessionHistoryMessage, 'msgId' | 'rawText'>, written: string | undefined, shown: string | undefined, eligible: boolean): ChatPiece[] | null {
  const on = useChatCardsOn();
  const { remember } = useWrittenReply(message.msgId);
  const streaming = message.rawText !== undefined;
  // A reply that streamed here hands its text as written to its saved row, which then draws its cards at once.
  useEffect(() => {
    if (on && message.msgId && message.rawText !== undefined) remember?.(message.msgId, message.rawText);
  }, [on, remember, message.msgId, message.rawText]);
  return useMemo(() => (on && eligible && written && writtenIsShown(written, shown ?? '', streaming) ? chatCardPieces(written, streaming) : null), [on, eligible, written, shown, streaming]);
}

/** The ids, as they are now, of the threads this reply draws as cards: their lines under the reply are not drawn again. */
export function useCardThreadIds(pieces: ChatPiece[] | null): ReadonlySet<string> | null {
  const threads = useContext(ReplyThreadsContext);
  return useMemo(() => {
    if (!pieces) return null;
    const ids = new Set<string>();
    for (const p of pieces) if (p.kind === 'card') { ids.add(p.thread); ids.add(threadNow(p.thread, threads).thread.id); }
    return ids;
  }, [pieces, threads]);
}

/** The reply's pieces in order: words as the reply's words, parts as their cards. */
export function ChatCardPieces({ pieces, msgId, rowAt, rowThreads, streaming, md }: {
  pieces: readonly ChatPiece[]; msgId: string | undefined; rowAt: string; streaming: boolean; md: ChatWordsProps;
  /** The row's thread entries as served (`thread`, then `wrote`): each card finds its answer's time there. */
  rowThreads?: readonly ReplyThread[] | undefined;
}) {
  const last = pieces.length - 1;
  return (
    <>
      {pieces.map((p, i) => {
        // The first piece keeps the reply's own scope, so nothing of it is built again when a card arrives below it.
        const scope = i === 0 ? msgId : `${msgId ?? ''}:p${i}`;
        if (p.kind === 'card') return <ChatThreadCard key={`c${i}:${p.thread}`} piece={p} rowAt={rowAt} rowThreads={rowThreads} rowStreaming={streaming} scope={scope ?? `p${i}`} streaming={streaming && i === last} md={md} />;
        const text = stripTurnMarker(stripQuestionTag(p.text), streaming && i === last);
        return text ? <RichMarkdown key={`w${i}`} text={text} cwd={md.cwd} host={md.host} inlineImages={md.inlineImages} scope={scope} /> : null;
      })}
    </>
  );
}

const OPTIONS = CHAT_CARDS_VIEWS.map((v) => ({ value: v, label: v === 'cards' ? 'Cards' : 'Plain', testId: `chat-cards-${v}`, title: v === 'cards' ? 'Draw the part of a reply that answers a thread as that thread\'s card' : 'Draw every reply as plain words' }));

/** The chat header's choice (a tool-row item of its own: `hidden` is the row fit's say). Nothing where the mode is not offered. */
export function ChatCardsChoice({ hidden }: { hidden: 'true' | 'false' }) {
  const offered = useChatCardsOffered();
  const [view, setView] = useChatCardsView();
  if (!offered) return null;
  return (
    <span className="session-header-item chat-cards-choice" data-header-id="cards" data-hidden={hidden} data-testid="chat-cards-choice">
      <SegmentedControl<ChatCardsView> value={view} options={OPTIONS} onChange={setView} aria-label="Thread cards in the chat" horizontalKeys />
    </span>
  );
}

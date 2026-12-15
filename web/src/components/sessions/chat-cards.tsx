/**
 * A reply drawn with its threads' parts as their cards (experiment threads_chat_cards): the pieces
 * (src/lib/card-chat-pieces.ts, the store's own readers) of the reply as written, each words piece
 * drawn as the chat draws a reply's words, each part as its card (chat-thread-card.tsx), in order.
 * Whether a chat draws them: chat-cards-mode.ts (the + menu's Threads row, "On, as cards").
 *
 * The reply as written is the row's own while it streams (`rawText`), else the chat's read of the
 * replies as written (written-replies.tsx, which reads for this mode too); a row it holds no text
 * for yet, a part of a reply cut per question, or one that is no plain reply is drawn as today; so is
 * every reply until the chat has read its threads, so a card is drawn whole (chat-cards-threads.tsx).
 * While an end line streams in, its part is its card once the line names its thread (chat-cards-held.ts).
 */
import { useContext, useEffect, useMemo } from 'react';
import type { ChatCards } from '../../../../src/lib/card-chat-pieces';
import { chatCardsWhileWritten } from './chat-cards-held';
import { RichMarkdown } from '@/components/chat/RichBlocks';
import type { ReplyThread } from '@open-walnut/reply-thread';
import type { SessionHistoryMessage } from '@/types/session';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { useChatCardsOn } from './chat-cards-mode';
import { useChatThreadsSettled } from './chat-cards-threads';
import { ChatThreadCard, type ChatWordsProps } from './chat-thread-card';
import { ReplyThreadsContext } from './reply-thread-line';
import { threadNow } from './hidden-card-lines-model';
import { writtenIsShown } from './chat-thread-card-model';
import { useWrittenReply } from './written-replies';
import { useExperimental } from '@/hooks/useExperimental';

/**
 * The pieces of this reply with the mode on, one card per thread by the reply's own merge lines (chatCards: read
 * once per reply text, so a reload of the threads builds no card again), else null (drawn as today). `written`: the reply as
 * written, as the row holds it (SessionMessage `written`); `shown`: the row's words; `eligible`: the
 * row is a plain reply. A row whose words are not the written reply less Walnut's lines (one part of a
 * reply cut per question, a path rewritten for a remote host) is drawn as today (writtenIsShown).
 */
export function useChatCardPieces(message: Pick<SessionHistoryMessage, 'msgId' | 'rawText'>, written: string | undefined, shown: string | undefined, eligible: boolean): ChatCards | null {
  const on = useChatCardsOn();
  // The threads_list_hidden switch: the row's words and its pieces lose the agent's own thread list lines alike.
  const listHidden = useExperimental('threads_list_hidden');
  // A card's state and foot come from the chat's threads: no card before they are read.
  const settled = useChatThreadsSettled();
  const { remember } = useWrittenReply(message.msgId);
  const streaming = message.rawText !== undefined;
  // A reply that streamed here hands its text as written to its saved row, which then draws its cards at once.
  useEffect(() => {
    if (on && message.msgId && message.rawText !== undefined) remember?.(message.msgId, message.rawText);
  }, [on, remember, message.msgId, message.rawText]);
  return useMemo(() => (on && settled && eligible && written && writtenIsShown(written, shown ?? '', streaming, listHidden) ? chatCardsWhileWritten(written, streaming, listHidden) : null), [on, settled, eligible, written, shown, streaming, listHidden]);
}

/** The ids, as they are now, of the threads this reply draws as cards: their lines under the reply are not drawn again. */
export function useCardThreadIds(chat: ChatCards | null, rowThreads?: readonly ReplyThread[]): ReadonlySet<string> | null {
  const threads = useContext(ReplyThreadsContext);
  // The row's own thread entries: a line kept apart with no title follows its record only to one of them (review r27 M3).
  const rowKey = rowThreads?.map((e) => e.id).join(' ') ?? '';
  return useMemo(() => {
    if (!chat) return null;
    const ids = new Set<string>();
    const row = rowKey ? rowKey.split(' ') : undefined;
    for (const p of chat.pieces) {
      if (p.kind !== 'card') continue;
      for (const t of [p.thread, ...(p.joined ?? [])]) { ids.add(t); ids.add(threadNow(t, threads, t === p.thread ? p.tag : undefined, row).thread.id); }
    }
    return ids;
  }, [chat, threads, rowKey]);
}

/** The reply's pieces in order: words as the reply's words, parts as their cards, one card per thread (chatCards). */
export function ChatCardPieces({ pieces: chat, msgId, rowAt, rowThreads, streaming, md }: {
  pieces: ChatCards; msgId: string | undefined; rowAt: string; streaming: boolean; md: ChatWordsProps;
  /** The row's thread entries as served (`thread`, then `wrote`): each card finds its answer's time there. */
  rowThreads?: readonly ReplyThread[] | undefined;
}) {
  // The piece still written while the reply streams is the one holding its last words, wherever a fold put it.
  const { pieces, tail } = chat;
  const listHidden = useExperimental('threads_list_hidden');
  return (
    <>
      {pieces.map((p, i) => {
        // The first piece keeps the reply's own scope, so nothing of it is built again when a card arrives below it.
        const scope = i === 0 ? msgId : `${msgId ?? ''}:p${i}`;
        if (p.kind === 'card') return <ChatThreadCard key={`c${i}:${p.thread}`} piece={p} rowAt={rowAt} rowId={msgId} rowThreads={rowThreads} rowStreaming={streaming} scope={scope ?? `p${i}`} streaming={streaming && i === tail} md={md} />;
        // A piece's kept list lines are already their words (thread-list-lines.ts ListHideOptions keptAsWords).
        const text = stripTurnMarker(stripQuestionTag(p.text), streaming && i === tail, listHidden, { keptAsWords: true });
        return text ? <RichMarkdown key={`w${i}`} text={text} cwd={md.cwd} host={md.host} inlineImages={md.inlineImages} scope={scope} /> : null;
      })}
    </>
  );
}

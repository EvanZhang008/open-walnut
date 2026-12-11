/**
 * Whether a session chat draws the parts of a reply that answer threads as their cards (experiment
 * threads_chat_cards, chat-thread-card.tsx): only in the chat of a task that keeps Threads (the chat
 * has a thread host, reply-thread-line.tsx ReplyThreadContext), and only while the chat's header
 * choice says Cards. One choice for every chat, kept with the page's views; Cards once the
 * experiment is on.
 */
import { useContext } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { usePageView } from '@/utils/view-memory';
import { ReplyThreadContext } from './reply-thread-line';

export type ChatCardsView = 'cards' | 'plain';
export const CHAT_CARDS_VIEWS: readonly ChatCardsView[] = ['cards', 'plain'];
const isChatCardsView = (v: unknown): v is ChatCardsView => v === 'cards' || v === 'plain';

/** The header's choice, shared by every chat (view-memory.ts). */
export function useChatCardsView(): [ChatCardsView, (v: ChatCardsView) => void] {
  return usePageView<ChatCardsView>('session', 'chat.threadCards', 'cards', isChatCardsView);
}

/** The choice is offered here: the experiment is on and this chat's task keeps Threads. */
export function useChatCardsOffered(): boolean {
  const on = useExperimental('threads_chat_cards');
  const host = useContext(ReplyThreadContext);
  return on && !!host;
}

/** This chat draws thread cards now. */
export function useChatCardsOn(): boolean {
  const offered = useChatCardsOffered();
  const [view] = useChatCardsView();
  return offered && view === 'cards';
}

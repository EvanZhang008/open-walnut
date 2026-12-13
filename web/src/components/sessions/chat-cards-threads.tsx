/**
 * The chat's thread cards are drawn whole (experiment threads_chat_cards). A card's state, its Parent
 * line and its foot come from the chat's threads; drawn before those were read, every card of the
 * chat grew by those rows a second or more after it appeared, and the chat jumped by a row or two per
 * card (2026-12-13, measured on a copy of real data: 15 cards, 998 px). So:
 *  - the threads are read as the chat opens in this mode (ChatCardsThreads, mounted with the chat's
 *    written replies), never only when the first card draws;
 *  - a reply is drawn as cards once they are read, or their read failed and nothing more is to wait
 *    for (useChatThreadsSettled): until then it is drawn as today, plain.
 */
import { useContext, useSyncExternalStore } from 'react';
import { orgThreadsSettled, subscribeOrgThreads, useOrgThreads } from '@/components/org/useOrgThreads';
import { useChatCardsOn } from './chat-cards-mode';
import { ReplyThreadContext } from './reply-thread-line';

/** Reads the chat's threads while it draws cards; draws nothing. */
export function ChatCardsThreads(): null {
  const host = useContext(ReplyThreadContext);
  const on = useChatCardsOn();
  useOrgThreads(host?.chat, on && !!host);
  return null;
}

/** The chat's threads are read, or their read failed: its replies may draw as cards. */
export function useChatThreadsSettled(): boolean {
  const host = useContext(ReplyThreadContext);
  return useSyncExternalStore(subscribeOrgThreads, () => orgThreadsSettled(host?.chat));
}

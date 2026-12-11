/**
 * Whether a session chat draws the parts of a reply that answer threads as their cards (experiment
 * threads_chat_cards, chat-thread-card.tsx): only in the chat of a task that keeps Threads (the chat
 * has a thread host, reply-thread-line.tsx ReplyThreadContext), and only while that task's choice
 * says cards: the + menu's Threads row "On, as cards" (session-threads-model.ts threadsModeChoice).
 * The task's stored Threads setting stays On; the choice is a view kept per task (view-memory.ts),
 * plain until picked, so Threads On alone reads the chat as before (2026-12-11, the user).
 */
import { useContext } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { usePageViewOf } from '@/utils/view-memory';
import { ReplyThreadContext } from './reply-thread-line';

export type ChatCardsView = 'cards' | 'plain';
const isChatCardsView = (v: unknown): v is ChatCardsView => v === 'cards' || v === 'plain';

/** The page and name the choice is kept under, one value per task id (view-memory.ts usePageViewOf). */
export const CHAT_CARDS_PAGE = 'session';
export const CHAT_CARDS_NAME = 'chat.cardsByTask';

/** A task's choice (plain until "On, as cards" is picked) and its setter. */
export function useChatCardsView(taskId: string): [ChatCardsView, (v: ChatCardsView) => void] {
  const [view, setView] = usePageViewOf<ChatCardsView>(CHAT_CARDS_PAGE, CHAT_CARDS_NAME, taskId, 'plain', isChatCardsView);
  return [view, setView];
}

/** The rule: the experiment is on, the chat has a thread host, and its task's choice is cards. */
export function chatCardsOn(experiment: boolean, hostTask: string | null | undefined, view: ChatCardsView): boolean {
  return experiment && !!hostTask && view === 'cards';
}

/** This chat draws thread cards now: the choice of the chat's own task (its thread host names it). */
export function useChatCardsOn(): boolean {
  const on = useExperimental('threads_chat_cards');
  const host = useContext(ReplyThreadContext);
  const [view] = useChatCardsView(host?.chat ?? '');
  return chatCardsOn(on, host?.chat, view);
}

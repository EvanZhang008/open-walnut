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
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { usePageViewOf } from '@/utils/view-memory';
import { ReplyThreadContext } from './reply-thread-line';

export type ChatCardsView = 'cards' | 'plain';
const isChatCardsView = (v: unknown): v is ChatCardsView => v === 'cards' || v === 'plain';

/** The page and name the choice is kept under, one value per task id (view-memory.ts usePageViewOf). */
export const CHAT_CARDS_PAGE = 'session';
export const CHAT_CARDS_NAME = 'chat.cardsByTask';

/**
 * What a pick keeps for the task: cards, or nothing at all. Plain is the default, so it is never
 * written: a list of per-task views holds a bounded number of ids (view-memory.ts VIEW_IDS_MAX),
 * and a "plain" written for every task that picks On would push the real choices out (review 2026-12-11).
 */
export function chatCardsKept(cards: boolean): ChatCardsView | undefined {
  return cards ? 'cards' : undefined;
}

/** A task's choice (plain until "On, as cards" is picked) and its pick: true keeps cards, false takes the task's entry out. */
export function useChatCardsView(taskId: string): [ChatCardsView, (cards: boolean) => void] {
  const [view, setView, clearView] = usePageViewOf<ChatCardsView>(CHAT_CARDS_PAGE, CHAT_CARDS_NAME, taskId, 'plain', isChatCardsView);
  const pick = useLeanCallback((cards: boolean) => {
    const kept = chatCardsKept(cards);
    if (kept) setView(kept); else clearView();
  }, [setView, clearView]);
  return [view, pick];
}

/** The rule: the experiment is on, the chat has a thread host, and its task's choice is cards. */
export function chatCardsOn(experiment: boolean, hostTask: string | null | undefined, view: ChatCardsView): boolean {
  return experiment && !!hostTask && view === 'cards';
}

/**
 * This chat draws thread cards now: the choice of the chat's own task (its thread host names it).
 * Undefined while the chat has no thread host: its task is not known yet, or keeps no Threads.
 */
export function useChatCardsOn(): boolean | undefined {
  const on = useExperimental('threads_chat_cards');
  const host = useContext(ReplyThreadContext);
  const [view] = useChatCardsView(host?.chat ?? '');
  return host?.chat ? chatCardsOn(on, host.chat, view) : undefined;
}

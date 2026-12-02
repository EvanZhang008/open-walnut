/**
 * The one path for "he acted on this card": every control on a thread card that takes it out of his
 * sight goes through here (tests/web/thread-leave-guard.test.ts), wherever the card is drawn (the
 * Threads view and Threads only, the card above the chat, a task row's card, a node's rail).
 *
 * With threads_leave_at_once on, the card leaves in the frame of the action (the store's mark,
 * thread-left.ts) and comes back with the reason when the write fails; his words stay in the box
 * (the composer keeps a refused send's words under the card's draft key). Off, each control does
 * what it did before: Acknowledge and Snooze through the list's write, a reply or a choice sent
 * first and drawn once it went (state.heard), a plain Follow up left to the server.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { afterPaint } from '@/utils/after-paint';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import type { LeftFailure, OrgThreadsState } from './useOrgThreads';
import type { AnswerSettle } from './OrgInlineAnswer';
import { patchLeaves, type LeaveHow } from './thread-left';
import { noteOwnLeave } from './leave-motion-parts';

/** What a send of his words came back with: taken or not, and the thread's record when the server answered with it. */
export type WordsSent = boolean | { ok: boolean; saved?: OrgThread; why?: string };

export interface CardLeave {
  /** His words went from the card: it leaves now, `send` is the write. Resolves whether it was taken. */
  words: (how: Extract<LeaveHow, 'follow-up' | 'reply' | 'choice'>, words: string, send: () => Promise<WordsSent>) => Promise<boolean>;
  /** Acknowledge, Snooze (and every other patch of the card's own controls). */
  patch: (patch: OrgThreadPatch) => Promise<boolean>;
  /** An answer settled later (a letter's, a Board choice's, the held ask's): it leaves now; settle it with the server's answer. */
  answer: (said?: string) => AnswerSettle;
  /** His last action here failed, while the card is back: which control, and why. */
  failure: LeftFailure | null;
}

const NO_FAILURE = (): null => null;
const noSettle: AnswerSettle = () => {};

/** The card a control sits in (OrgThreads ThreadItem's own id): the one that goes in the frame of his action. */
export const ThreadCardId = createContext<string | undefined>(undefined);

export function useLeaveCard(state: OrgThreadsState, threadId: string): CardLeave {
  const atOnce = useExperimental('threads_leave_at_once');
  const motion = useExperimental('threads_close_motion');
  const card = useContext(ThreadCardId);
  const failure = useSyncExternalStore(state.subscribeLeft ?? NOOP_SUBSCRIBE, state.failureOf ? () => state.failureOf!(threadId) : NO_FAILURE);
  const on = atOnce && !!state.leave;
  return {
    words: async (how, words, send) => {
      // His own close (threads_close_motion, leave-motion.ts): never held for a card under the pointer.
      noteOwnLeave(threadId, motion);
      const settle = on ? state.leave!(threadId, how, words, card) : null;
      // The send re-renders the chat (its bubble): after the frame that shows the card gone.
      if (settle) await afterPaint();
      const r = await send().catch((): WordsSent => false);
      const ok = typeof r === 'boolean' ? r : r.ok;
      const saved = typeof r === 'boolean' ? undefined : r.saved;
      if (settle) settle(ok, saved, typeof r === 'boolean' ? undefined : r.why);
      // Off: a reply on a card waiting on him was drawn once it went; a plain Follow up waited for the server.
      else if (ok && how !== 'follow-up') state.heard(threadId, saved, words);
      return ok;
    },
    patch: (patch) => {
      if (patchLeaves(patch)) noteOwnLeave(threadId, motion);
      return state.update(threadId, patch, card);
    },
    answer: (said) => {
      noteOwnLeave(threadId, motion);
      if (!on) return noSettle;
      const settle = state.leave!(threadId, 'answer', said ?? '', card);
      return (f) => settle(!f, undefined, f?.message);
    },
    failure: on ? failure : null,
  };
}

/**
 * The same path for one control over many cards (a parent card's Acknowledge all, ThreadParentCard):
 * each thread's patch as its own card's would be, marked with the card (`card`, the parent card's id)
 * its row is drawn in. Resolves whether every one was taken.
 */
export function useLeaveMany(state: OrgThreadsState | undefined, card: string): { patch: (threadIds: readonly string[], patch: OrgThreadPatch) => Promise<boolean> } {
  return {
    patch: async (threadIds, patch) => {
      if (!state) return false;
      // Each with the card it is drawn in, so each row leaves in the frame of the click (useLeftNow).
      const done = await Promise.all(threadIds.map((id) => state.update(id, patch, card)));
      return done.every(Boolean);
    },
  };
}

const NOOP_SUBSCRIBE = (): (() => void) => () => {};
const NOT_LEFT = (): boolean => false;

/** He just took this card (`card`, its ThreadItem's id) away himself: it draws nothing (OrgThreads ThreadItem). */
export function useLeftNow(state: OrgThreadsState, threadId: string, card: string): boolean {
  return useSyncExternalStore(state.subscribeLeft ?? NOOP_SUBSCRIBE, state.isLeft ? () => state.isLeft!(threadId, card) : NOT_LEFT);
}

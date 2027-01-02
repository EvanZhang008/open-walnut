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
 *
 * A list that holds its cards (useAckStay.tsx, threads_ack_stays) keeps the card of his choice on a
 * decision (a choice, a reply typed in its field, an answer) greyed in place for the stay, as his
 * Acknowledge does, either way: its `leave` holds it, and `hold` with threads_leave_at_once off.
 */
import type { Unpick } from './pick-undo';
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { paintedBeforeWrite } from '@/utils/write-after-paint';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import type { HeardBox, LeftFailure, OrgThreadsState } from './useOrgThreads';
import { readNothing } from './org-threads-state';
import type { AnswerSettle } from './OrgInlineAnswer';
import { patchLeaves, type LeaveHow } from './thread-left';
import { ackAnswersPatch } from './thread-card-ack';
import { entryAcksAnswered, noteOwnEntryAcks, noteOwnLeave } from './leave-motion-parts';
import { FollowUpRefused } from './thread-follow-up-send';
import { UNDONE } from './ack-grace';
import type { ApprovalPress } from '@/components/approvals/ApprovalPrompts';

/** What a send of his words came back with: taken or not, and the thread's record when the server answered with it. */
export type WordsSent = boolean | { ok: boolean; saved?: OrgThread; why?: string };

export interface CardLeave {
  /** His words went from the card: it leaves now, `send` is the write. Resolves whether it was taken. `drewTo`: how far the card went for him, as the send says it (box-ref.ts).
   * His answer to the decision has to name it: the card greys what that answer reads, and with none all of its Request (2026-12-31, another pick). */
  words: <H extends Extract<LeaveHow, 'follow-up' | 'reply' | 'choice'>>(how: H, words: string, send: () => Promise<WordsSent>, ...with_: H extends 'follow-up' ? [pictures?: number, drewTo?: string] : [pictures: number, drewTo: string | undefined]) => Promise<boolean>;
  /**
   * Acknowledge, Snooze (and every other patch of the card's own controls); `box`: the box whose own
   * Acknowledge sent it; `saved`: told the thread as the server answered (what a press's Undo names).
   */
  patch: (patch: OrgThreadPatch, box?: string, saved?: (t: OrgThread | undefined) => void) => Promise<boolean>;
  /** His pick on a decision of the card taken back (pick-undo.tsx). None: this list has no way to. */
  unpick?: Unpick | undefined;
  /**
   * His words from one box's own field (threads_box_input): `send` first; once taken, the box is read
   * as its Acknowledge reads it (`seen`: none when it drew no Acknowledge), with the same motion, and
   * the card drawn as the server files it (state.heard with the box). Resolves whether it was taken.
   */
  boxWords: (box: HeardBox, words: string, send: () => Promise<boolean>) => Promise<boolean>;
  /** An answer settled later (a letter's, a Board choice's, the held ask's): it leaves now; settle it with the server's answer. */
  answer: (said?: string, drewTo?: string, /** `said` is what he pressed or ticked, not words he typed. */ pressed?: boolean) => AnswerSettle;
  /**
   * His answer to the approval `approvalId` drawn on the card (ThreadApprovals.tsx; `others`: another
   * one drawn on it still waits), as he gives it: a list that holds every press greys the card, or that
   * approval, for its stay (state.approved); anywhere else nothing. Never writes: the answer key does
   * (ApprovalPrompts pressApproval). Returns what to tell once the answer was written, whether it was taken.
   */
  approval: (how: ApprovalPress, approvalId: string, others: boolean) => ((taken: boolean) => void) | undefined;
  /** The list this card is in greys it at his press and draws its Undo (useAckStay.tsx hold). */
  greys: boolean;
  /** His last action here failed, while the card is back: which control, and why. */
  failure: LeftFailure | null;
}

/** "Mark unread" of the replies `boxes` names, on the message `box`: the card stays where it is (useAckStay.tsx `unread`). */
export const markUnread = (leave: CardLeave, boxes: string[], box: string): void => void leave.patch({ unack: { boxes } }, box);

const NO_FAILURE = (): null => null;
const noSettle: AnswerSettle = () => {};

/** The card a control sits in (OrgThreads ThreadItem's own id): the one that goes in the frame of his action. */
export const ThreadCardId = createContext<string | undefined>(undefined);

/** `owner`: the task whose record the card drew (its row's `owner.task_id`: a card of a task below); every write it sends names it (WriteOpts.owner). */
export function useLeaveCard(state: OrgThreadsState, threadId: string, owner?: string): CardLeave {
  const atOnce = useExperimental('threads_leave_at_once');
  const motion = useExperimental('threads_close_motion');
  const card = useContext(ThreadCardId);
  const failure = useSyncExternalStore(state.subscribeLeft ?? NOOP_SUBSCRIBE, state.failureOf ? () => state.failureOf!(threadId) : NO_FAILURE);
  const on = atOnce && !!state.leave;
  // One object while what it reads is the same: each message of the card is handed it, and drew again for a new one (request-row-kept.tsx).
  return useMemo(() => leaveCardOf({ state, threadId, owner, on, motion, card, failure }), [state, threadId, owner, on, motion, card, failure]);
}

interface LeaveCardParts { state: OrgThreadsState; threadId: string; owner?: string; on: boolean; motion: boolean; card?: string; failure: LeftFailure | null }

/** What useLeaveCard hands a card. Built here, so it holds these parts and no render of the card. */
function leaveCardOf({ state, threadId, owner, on, motion, card, failure }: LeaveCardParts): CardLeave {
  return {
    words: async (how, words, send, ...[pictures, drewTo]) => {
      // His own close (threads_close_motion, leave-motion.ts): never held for a card under the pointer.
      const undo = noteOwnLeave(threadId, motion);
      const went = state.answers?.(threadId, words);
      const settle = on ? state.leave!(threadId, how, words, card, pictures, drewTo) : null;
      // Off: a list that holds its cards greys this one for the stay all the same (useAckStay.tsx hold).
      const held = settle ? undefined : state.hold?.(threadId, how, words, pictures, drewTo);
      // The send re-renders the chat (its bubble): after the frame that shows the card gone.
      if (settle) await paintedBeforeWrite();
      const r = await send().catch((): WordsSent => false);
      const ok = typeof r === 'boolean' ? r : r.ok;
      const saved = typeof r === 'boolean' ? undefined : r.saved;
      // Not sent: no leave of the card is his (noteOwnLeave).
      if (!ok) undo();
      held?.(ok, typeof r === 'boolean' ? undefined : r.why);
      if (settle) settle(ok, saved, typeof r === 'boolean' ? undefined : r.why);
      // Off: a reply on a card waiting on him was drawn once it went; a plain Follow up waited for the server.
      else if (ok && how !== 'follow-up') state.heard(threadId, saved, words, undefined, drewTo);
      went?.(ok);
      return ok;
    },
    unpick: state.unpick && ((askId, draft) => state.unpick!(threadId, askId, owner ?? state.threads?.find((t) => t.id === threadId)?.owner?.task_id, draft)),
    patch: (patch, box, saved) => patchCard(state, threadId, patch, motion, card, box, saved, owner),
    boxWords: async (box, words, send) => {
      // Before the send: it empties the field and disables a clicked Send (ack-stay-focus.ts BoxPress).
      const dropPress = state.boxPress?.(threadId, box);
      // His answer reads the rest of its Request at his press, as one to the thread's own decision does (2026-12-29: they said "Needs you" for 1 to 2 s more).
      const went = box.answers ? state.answers?.(threadId, words, box) : undefined, undrawn = box.answers ? state.answering?.(threadId, words, box) : undefined;
      // A refusal that says why goes on to the box's "Not sent" line (thread-follow-up-send.ts FollowUpRefused).
      const ok = await send().catch((e: unknown) => { if (e instanceof FollowUpRefused) { dropPress?.(); undrawn?.(); went?.(false); throw e; } return false; });
      if (!ok) { dropPress?.(); undrawn?.(); went?.(false); return false; }
      if (box.seen) {
        // The same motion his Acknowledge of this box makes (patch above): the card's close when it was its last box, else that box's.
        const row = state.threads?.find((t) => t.id === threadId);
        const how = patchLeaves(ackAnswersPatch([box.seen]), row, state.threads ?? undefined);
        if (how) noteOwnLeave(threadId, motion);
        else noteOwnEntryAcks(threadId, [box.seen.id], motion);
      }
      state.heard(threadId, undefined, words, box);
      undrawn?.();
      went?.(true);
      return true;
    },
    answer: (said, drewTo, pressed) => {
      noteOwnLeave(threadId, motion);
      const went = state.answers?.(threadId, said);
      if (!on) {
        const held = state.hold?.(threadId, 'answer', said, 0, drewTo, pressed);
        return held || went ? (f) => { held?.(!f, f?.undone ? UNDONE : undefined); went?.(!f); } : noSettle;
      }
      const settle = state.leave!(threadId, 'answer', said ?? '', card, 0, drewTo, pressed);
      return (f) => { settle(!f, undefined, f?.undone ? UNDONE : f?.message); went?.(!f); };
    },
    approval: (how, approvalId, others) => {
      return state.approved?.(threadId, how, approvalId, others);
    },
    // Every write of his that did not go, said on its card (thread-write-failure.tsx), whatever the switches.
    failure, greys: !!state.hold,
  };
}

/**
 * His press on a card's own control (Acknowledge, Snooze, a box's Acknowledge): noted as his own leave
 * for the close motion, then written. A write the server refuses takes the note back: only an accepted
 * write makes a leave his (leave-motion-parts.ts noteOwnLeave), and one it read nothing of (every entry
 * it named filed anew since he saw it: `skipped`) takes it back too. `box`: the box whose own
 * Acknowledge sent it (its failure is said there); `owner`, the task whose record the card drew. The hook's `patch`.
 */
export async function patchCard(state: OrgThreadsState, threadId: string, patch: OrgThreadPatch, motion: boolean, card?: string, box?: string, saved?: (t: OrgThread | undefined) => void, owner?: string): Promise<boolean> {
  const row = state.threads?.find((t) => t.id === threadId);
  const how = patchLeaves(patch, row, state.threads ?? undefined);
  let undo: () => void = () => {};
  if (how) {
    undo = noteOwnLeave(threadId, motion);
  }
  // One answer read alone, the card staying: that answer leaves the card with the close motion.
  else if (patch.ack_answers) undo = noteOwnEntryAcks(threadId, patch.ack_answers.map((a) => a.id), motion);
  const named = (patch.ack_answers?.length ?? 0) + (patch.ack_answer !== undefined ? 1 : 0);
  let none = false;
  const ok = await state.update(threadId, patch, card, { ...(box !== undefined ? { box } : {}), ...(owner ? { owner } : {}), ...(saved ? { saved } : {}), skipped: (s) => { none = named > 0 && readNothing(s, named); } });
  // Refused, or read nothing: whatever leaves next is not his (the node's move a moment later is the node's).
  if (!ok || none) undo();
  // Taken: the card his read takes away goes now; one that goes later is the node's (ANSWERED_MS).
  else if (!how && patch.ack_answers && motion) entryAcksAnswered(threadId);
  return ok;
}

const NOOP_SUBSCRIBE = (): (() => void) => () => {};
const NOT_LEFT = (): boolean => false;

/** He just took this card (`card`, its ThreadItem's id) away himself: it draws nothing (OrgThreads ThreadItem). */
export function useLeftNow(state: OrgThreadsState, threadId: string, card: string): boolean {
  return useSyncExternalStore(state.subscribeLeft ?? NOOP_SUBSCRIBE, state.isLeft ? () => state.isLeft!(threadId, card) : NOT_LEFT);
}

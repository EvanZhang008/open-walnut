/**
 * What a node's thread store (useOrgThreads.ts) gives every surface that draws its threads: the rows,
 * the writes, and the marks of his own actions with their failures.
 */
import type { OrgThread, OrgThreadPatch, OrgThreadSkip } from '@/api/org-threads';
import type { AckSeen, LeaveHow } from './thread-left';
import type { HeardBox } from './thread-drawn-now';
import type { WriteFailure } from './thread-write-failure';
import type { ApprovalPress } from '@/components/approvals/ApprovalPrompts';

export interface OrgThreadsState {
  threads: OrgThread[] | null;
  error: string | null;
  /** `card`: the card he acted on (useLeaveCard.ts), which an Acknowledge or a Snooze takes away in this frame. */
  /** `quiet`: a write he did not make himself (a passive read mark): a refusal is logged, never shown to him. */
  /** `box`: the box whose own control sent it (its ack id); none: the card's own control. Its failure is said there. */
  /** `skipped`: told what the server did not read of his press (an entry filed anew since he saw it), before it resolves. */
  update: (threadId: string, patch: OrgThreadPatch, card?: string, opts?: WriteOpts) => Promise<boolean>;
  /** One message out into its own thread; `request`: its whole request, a sub-thread (Branch out), `made` hearing the thread it made. */
  split: (threadId: string, messageId: string, opts?: { request?: boolean; made?: (t: OrgThread) => void }) => Promise<boolean>;
  /** One of his questions out of the Request it was joined to (`apart`), or `back` in it; `went` hears the write before the list is read. */
  regroup: (threadId: string, messageId: string, within: 'apart' | 'back', went: () => void) => Promise<boolean>;
  /**
   * His reply on a thread went (a card's box, a choice, a Follow up): the thread is drawn as the
   * server files it at once (his message makes it working, out of Needs you), `saved` when the
   * server answered with the record, and a read already out is dropped (2026-11-20, the user: a
   * card he replied on stayed in Needs you; on his data a read takes seconds).
   */
  heard: (threadId: string, saved?: OrgThread, words?: string, box?: HeardBox) => void;
  /**
   * His press on a box's own Send (threads_box_input), told before its send goes: a list that holds
   * his presses reads that box and the card then (useAckStay.tsx). Returns what lets the record go
   * when the send fails.
   */
  boxPress?: (threadId: string, box: HeardBox) => () => void;
  /**
   * He acted on a thread's card (experiment threads_leave_at_once, thread-left.ts): it is drawn out of
   * his sight now, on every surface of the node; settle it with the write's outcome (a failure brings
   * it back with `why`). The one way in is useLeaveCard.ts.
   */
  leave?: (threadId: string, how: LeaveHow, words?: string, card?: string, pictures?: number, seen?: readonly AckSeen[]) => LeaveSettle;
  /**
   * Only a list that holds its cards (useAckStay.tsx): his choice `how` on this thread's decision (a
   * choice, a reply, an answer; `words`: what he chose or typed, `pictures`: how many went with them) greys
   * its card in place for the stay. Returns the settle of the write, called once with its answer (true: it
   * went; none or false: it did not, the card is back), or undefined when nothing is held. useLeaveCard.ts
   * calls it with threads_leave_at_once off; with it on, the list's `leave` holds the card itself.
   */
  hold?: (threadId: string, how: LeaveHow, words?: string, pictures?: number, seen?: readonly AckSeen[]) => ((ok?: boolean) => void) | undefined;
  /**
   * Only a list that holds every press (useAckStay.tsx `every`: the Threads list and the new Threads
   * screen's old cards): his answer to the approval `approvalId` drawn on this thread's card greys the
   * card in place for the stay, saying what he answered, or only that approval while anything else on
   * the card is still his (`others`: another approval drawn on it waits; useAckStay reads the rest).
   * Returns the settle of the answer, called once with whether it was taken (none or false: it did not
   * go, the approval is back). useLeaveCard.ts `approval` calls it.
   */
  approved?: (threadId: string, how: ApprovalPress, approvalId: string, others: boolean) => ((taken?: boolean) => void) | undefined;
  /**
   * Only a list that holds every press: the approvals live on this thread's card now (ThreadApprovals.tsx).
   * One that was not live on it before it greyed whole is news for him: its grey ends and its place is
   * kept (ack-stay.ts approvalNews).
   */
  approvalsLive?: (threadId: string, ids: readonly string[]) => void;
  /** His last action on this thread that failed, and why, while its card is back; null once he acts again. */
  failureOf?: (threadId: string) => LeftFailure | null;
  /** He just took this card (a ThreadItem's own id) away himself: it draws nothing until the lists redraw without it. No `card`: any card of the thread. */
  isLeft?: (threadId: string, card?: string) => boolean;
  /**
   * Subscribe to the marks and failures alone (isLeft, failureOf): his action redraws only the
   * cards of its thread in the frame of the action; the node's lists, counts and dots follow a frame later.
   */
  subscribeLeft?: (fn: () => void) => () => void;
  /** Reads that caught this node's surfaces up (useThreadsCatchUp): a Threads pane draws no move across one. */
  catchUp?: number;
}

/** How a write is made: by him or not, from which control, and who hears what the server skipped. */
/**
 * How a write is sent: `quiet`, no failure line; `box`, the box whose control sent it (its failure is
 * said there); `held`, a stay draws his press, so the card leaves only once the server read it
 * (useAckStay.tsx); `skipped`, told what the server did not read; `saved`, told the thread's record the
 * server answered with (open or closed), before it resolves; `undo`, it takes back a press of his (the
 * Undo of his Snooze): the row is then drawn as the server answered it, never his patch over the row the
 * press left (that row of a task's thread had lost its owner, so its card was drawn anew twice).
 */
/** `failed`: the write was refused or never reached the server, with what it threw. */
/** `owner`: the task whose record the card that sent it drew (its row's `owner`: a card of a task below); none for the node's own (api/thread-owner.ts ownerField). */
export interface WriteOpts { owner?: string; quiet?: boolean; box?: string; held?: boolean; undo?: boolean; skipped?: (skipped: readonly OrgThreadSkip[]) => void; saved?: (saved: OrgThread | undefined) => void; failed?: (err: unknown) => void }

/** His action on a card that failed: which control and why, said on that card (thread-write-failure.tsx). */
export type LeftFailure = WriteFailure;

/** The outcome of a write he started with `leave`: taken (with the thread's record when the server answered with it), or not. */
export type LeaveSettle = (ok: boolean, saved?: OrgThread, why?: string) => void;

/**
 * What a node's thread store (useOrgThreads.ts) gives every surface that draws its threads: the rows,
 * the writes, and the marks of his own actions with their failures.
 */
import type { OrgThread, OrgThreadPatch, OrgThreadSkip } from '@/api/org-threads';
import type { LeaveHow } from './thread-left';
import type { HeardBox } from './thread-drawn-now';
import type { UndoableChange } from '../../../../src/core/org/thread-undoable';
import type { WriteFailure } from './thread-write-failure';
import type { ApprovalPress } from '@/components/approvals/ApprovalPrompts';

export interface OrgThreadsState {
  threads: OrgThread[] | null;
  /** The id the caller named a card by (useOrgThreads `card`, `asked`) is of one merged into another: `to` is the card it names now. */
  went?: { from: string; to: string } | undefined;
  error: string | null;
  /** `card`: the card he acted on (useLeaveCard.ts), which an Acknowledge or a Snooze takes away in this frame. */
  /** `quiet`: a write he did not make himself (a passive read mark): a refusal is logged, never shown to him. */
  /** `box`: the box whose own control sent it (its ack id); none: the card's own control. Its failure is said there. */
  /** `skipped`: told what the server did not read of his press (an entry filed anew since he saw it), before it resolves. */
  update: (threadId: string, patch: OrgThreadPatch, card?: string, opts?: WriteOpts) => Promise<boolean>;
  /** Takes back one change an agent or Walnut made to a thread (`undoable` on its row); false: refused, said on the card (failureOf, `box` UNDO_LINE). */
  takeBack: (threadId: string, change: UndoableChange, owner?: string) => Promise<boolean>;
  /** His pick on a decision taken back (pick-undo.tsx): what to say when it did not go; null: it went. */
  unpick?: (threadId: string, askId: string, owner?: string, draft?: string) => Promise<string | null>;
  /**
   * His reply on a thread went (a card's box, a choice, a Follow up): the thread is drawn as the
   * server files it at once (his message makes it working, out of Needs you), `saved` when the
   * server answered with the record, and a read already out is dropped: a read can be slow, and one
   * sent before the reply would put the card back in Needs you.
   */
  heard: (threadId: string, saved?: OrgThread, words?: string, box?: HeardBox, drewTo?: string) => void;
  /**
   * He answers what this thread asks him, told at his press, before the send goes: every other place of this page that draws the
   * question has it answered from then on (answered-asks-here.ts). `box`: a question kept open, in its own field. Returns what became of it.
   */
  answers?: (threadId: string, words?: string, box?: HeardBox) => (ok: boolean) => void;
  /**
   * His press on a box's own Send (threads_box_input), told before its send goes: a list that holds
   * his presses reads that box and the card then (useAckStay.tsx). Returns what lets the record go
   * when the send fails.
   */
  boxPress?: (threadId: string, box: HeardBox) => () => void;
  /**
   * His answer to a question the thread keeps open beside another goes out (KeptAnswer.tsx): what the server reads with it is
   * drawn read from his press on, on every surface of the node. Returns what ends that: once `heard` draws it, or it did not go.
   */
  answering?: (threadId: string, words: string, box: HeardBox) => () => void;
  /**
   * He acted on a thread's card (experiment threads_leave_at_once, thread-left.ts): it is drawn out of
   * his sight now, on every surface of the node; settle it with the write's outcome (a failure brings
   * it back with `why`). The one way in is useLeaveCard.ts.
   */
  leave?: (threadId: string, how: LeaveHow, words?: string, card?: string, pictures?: number, drewTo?: string, pressed?: boolean) => LeaveSettle;
  /**
   * Only a list that holds its cards (useAckStay.tsx): his choice `how` on this thread's decision (a
   * choice, a reply, an answer; `words`: what he chose or typed, `pictures`: how many went with them) greys
   * its card in place for the stay. Returns the settle of the write, called once with its answer (true: it
   * went; none or false: it did not, the card is back), or undefined when nothing is held. useLeaveCard.ts
   * calls it with threads_leave_at_once off; with it on, the list's `leave` holds the card itself.
   */
  hold?: (threadId: string, how: LeaveHow, words?: string, pictures?: number, drewTo?: string, pressed?: boolean) => ((ok?: boolean, why?: string) => void) | undefined;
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

/**
 * Whether the server read nothing of a press that named `named` boxes, by what it said it skipped: THE one count of it.
 * `too_many` is no such word: a box with more replies than one press reads names each one left, and read the rest. Pure.
 */
export function readNothing(skipped: readonly OrgThreadSkip[] | undefined, named: number): boolean {
  const unread = (skipped ?? []).filter((s) => s.code !== 'too_many').length;
  return unread > 0 && unread >= named;
}

/** How a write is made: by him or not, from which control, and who hears what the server skipped. */
/**
 * How a write is sent: `quiet`, no failure line; `box`, the box whose control sent it (its failure is
 * said there); `held`, a stay draws his press, so the card leaves only once the server read it
 * (useAckStay.tsx); `skipped`, told what the server did not read; `saved`, told the thread's record the
 * server answered with (open or closed), before it resolves; `undo`, it takes back a press of his (the
 * Undo of his Snooze): the row is then drawn as the server answered it, never his patch over the row the
 * press left (that row of a task's thread has no owner, so its card would be drawn anew twice).
 */
/** `failed`: the server refused the write, with what it threw. `waiting`: the server is away, the press is kept and goes when it is back (api/kept-writes.ts). */
/** `owner`: the task whose record the card that sent it drew (its row's `owner`: a card of a task below); none for the node's own (api/thread-owner.ts ownerField). */
export interface WriteOpts { owner?: string; quiet?: boolean; box?: string; held?: boolean; undo?: boolean; skipped?: (skipped: readonly OrgThreadSkip[]) => void; saved?: (saved: OrgThread | undefined) => void; failed?: (err: unknown) => void; waiting?: () => void }

/** His action on a card that failed: which control and why, said on that card (thread-write-failure.tsx). */
export type LeftFailure = WriteFailure;

/** The outcome of a write he started with `leave`: taken (with the thread's record when the server answered with it), or not. */
export type LeaveSettle = (ok: boolean, saved?: OrgThread, why?: string) => void;

/** The card `id` names now, as `state` has it: itself, or the one it was merged into. */
export const namesNow = (state: Pick<OrgThreadsState, 'went'>, id: string): string => (state.went?.from === id ? state.went.to : id);

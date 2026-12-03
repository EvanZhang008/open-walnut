/**
 * His own action on a thread card takes the card out of his sight in the frame of the action
 * (experiment threads_leave_at_once, 2026-12-01: a card he followed up on stayed on screen until the
 * server answered, the event came and the list was read again, 2 to 3 s with a slow server).
 *
 * The node's thread store (useOrgThreads) keeps one mark per thread he just acted on and draws the
 * thread through it, as the server will file it (his words make it working, an Acknowledge closes it,
 * a Snooze puts it aside), on every surface at once. The mark holds until a read from the server
 * shows something he reads on that thread changed since he acted (changedForHimAt): his message
 * filed, or news that came after it, which then shows as the server has it. A read that raced his
 * action (the server's row still as he saw it) draws nothing back. A write that fails takes the mark
 * away at once: the card is back where it was. A mark the server never overtakes ends after
 * LEFT_HOLD_MS, and the server's row wins.
 *
 * Pure: the store holds the marks and its own timers.
 */
import { changedForHimAt, listedForHim } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import { ackAnswersLeave } from '../../../../src/core/org/thread-answer-ack';

/** What he did on the card: words of his (a Follow up, a reply on a card waiting on him, a choice
 *  clicked, an answer to the ask the card holds), an Acknowledge, a Snooze. */
export type LeaveHow = 'follow-up' | 'reply' | 'choice' | 'answer' | 'ack' | 'snooze';

export interface LeftMark {
  how: LeaveHow;
  /** When he acted (Date.now()). */
  at: number;
  /** What he read on the thread when he acted (changedForHimAt of the server's row): a read still at it raced his action. */
  base: string;
  /** The thread as it is drawn while the mark holds. */
  view: (t: OrgThread) => OrgThread;
  /**
   * The card he acted on (a ThreadItem's own id): it draws nothing in the frame of his action. Every
   * other card of the thread (the top of the chat, a task row, Watching) follows a frame later, with
   * the node's lists, so their layout work never delays that frame. Cleared once the lists drew it.
   */
  card?: string;
}

/** How long a mark holds at most when the server never shows his action: then the server wins. */
export const LEFT_HOLD_MS = 20_000;

/**
 * A patch of his that takes a card out of his sight: an Acknowledge, a Snooze to a time (an unsnooze,
 * a watch or a reopen does not), or "Acknowledge all" (`ack_answers`) that reads every entry left on
 * `row` (the server's own rule, core/org/thread-answer-ack.ts ackAnswersLeave). Pure.
 */
export function patchLeaves(patch: OrgThreadPatch, row?: OrgThread): LeaveHow | null {
  if (patch.close) return 'ack';
  if (patch.ack_answers && row && ackAnswersLeave(row, patch.ack_answers)) return 'ack';
  if (patch.snooze) return 'snooze';
  return null;
}

/** The mark for his action on `row` (the server's row as last read). Pure. */
export function leftMark(row: OrgThread | undefined, how: LeaveHow, view: LeftMark['view'], now: number = Date.now()): LeftMark {
  return { how, at: now, base: row ? changedForHimAt(row) : '', view };
}

/** The mark still holds at `now`: within LEFT_HOLD_MS of his action. Pure. */
export const leftHolds = (m: LeftMark, now: number = Date.now()): boolean => now - m.at < LEFT_HOLD_MS;

/**
 * The marks a fresh read from the server overtook: its row is out of his sight already (his action
 * filed: working, closed, put aside), shows a change he reads since he acted (news after it), or is
 * gone. A row still listed as he saw it keeps its mark (a read that raced his action). Pure.
 */
export function overtaken(marks: ReadonlyMap<string, LeftMark>, read: readonly OrgThread[], now: number = Date.now()): string[] {
  if (!marks.size) return [];
  const listed = new Set(listedForHim(read, now).map((t) => t.id));
  const out: string[] = [];
  for (const [id, m] of marks) {
    const row = read.find((t) => t.id === id);
    if (!row || !listed.has(id) || changedForHimAt(row) !== m.base) out.push(id);
  }
  return out;
}

/** The rows as drawn under the marks that still hold: each marked one as he left it, carrying `left`. Pure. */
export function drawLeft(rows: readonly OrgThread[], marks: ReadonlyMap<string, LeftMark>, now: number = Date.now()): OrgThread[] {
  if (!marks.size) return rows as OrgThread[];
  return rows.map((t) => {
    const m = marks.get(t.id);
    return m && leftHolds(m, now) ? { ...m.view(t), left: { how: m.how, at: new Date(m.at).toISOString() } } : t;
  });
}

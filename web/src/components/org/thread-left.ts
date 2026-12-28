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
import { pressedReplies, withRepliesPressed } from '../../../../src/core/org/thread-press-replies';
import { changedForHimAt, inOneRead, listedForHim, listsForHim, nodeShared, sharedAnswers } from '@open-walnut/thread-view';
import { headOf, threadGroupOf, type ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import { ackAnswersOn, ackClosesCard, ackOwedState } from '../../../../src/core/org/thread-answer-ack';
import { statusItemsOf, type Status5Thread } from '../../../../src/core/org/thread-status5';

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
  /** His words are on their way still, kept while the server is away (api/kept-writes.ts): the mark holds till the server answered. */
  out?: true;
  /** When the server answered it: the hold runs from there, till a read shows it. */
  answered?: number;
}

/** How long a mark holds at most when the server never shows his action: then the server wins. */
export const LEFT_HOLD_MS = 20_000;

/**
 * A patch of his that takes a card out of his sight: an Acknowledge, a Snooze to a time (an unsnooze,
 * a watch or a reopen does not), or answers read (`ack_answers`: "Acknowledge all", or one answer's
 * own Acknowledge) that take the card from where it is drawn (answersTakeCard). `rows`: the node's
 * threads, `row` among them. Pure.
 */
export function patchLeaves(patch: OrgThreadPatch, row?: OrgThread, rows?: readonly OrgThread[]): LeaveHow | null {
  if (patch.close) return 'ack';
  if (patch.ack_answers && row && answersTakeCard(row, patch.ack_answers, rows)) return 'ack';
  if (patch.snooze) return 'snooze';
  return null;
}

export type AckSeen = NonNullable<OrgThreadPatch['ack_answers']>[number];

/**
 * `t` as the server files it once `seen` is read (core/org/thread-answer-ack.ts, threads-store.ts
 * ackLastIsClose): closed as his Acknowledge when no entry is left on an answered card, worked on
 * again when only a question of his on holding words is left (Waiting when only a hand-off's
 * result is owed), else only read; null when none of it
 * can be read. `shared`: the answers one reply gave to this and another thread (sharedAnswers of the
 * node's threads, as the server reads them). The one prediction: the list draws it so at once, and
 * the motion reads it. Pure.
 */
export function answersReadOn(t: OrgThread, seen: readonly AckSeen[], at: string, shared?: ReadonlySet<string>): OrgThread | null {
  // Read already by its message's mark, unread by its reply (thread-press-replies.ts): only those replies, unless they were the last.
  const press = pressedReplies(t, seen, shared);
  if (press.replies.length) {
    const pressed = withRepliesPressed(t, press.replies, at);
    return press.answers.length ? answersReadOn(pressed, press.answers as AckSeen[], at, shared) ?? pressed : pressed;
  }
  const acked = ackAnswersOn(t, seen, at, shared);
  if (!acked.ok) return null;
  // A node entry read on its own (a boxed card's box) keeps its read mark, as the server stores it: on a card this press ends too, for whoever asks what is left there (thread-pressed.ts pressedOn).
  const read = acked.entriesRead ? { entriesRead: acked.entriesRead } : {};
  // A question that still waits on him keeps the card open, as the server has it (threads-store.ts ackLastIsClose): closed here, the question was off the page until the next read.
  if (ackClosesCard(t, acked) && !decidesStill(t)) return { ...t, messages: acked.messages, ...read, closed: { how: 'acked', at, by: 'human' }, updatedAt: at };
  // Still owed: Working again, or Waiting when only a hand-off's result is owed (ackOwedState).
  const state = ackOwedState(t, acked, shared);
  return state ? { ...t, messages: acked.messages, ...read, state, updatedAt: at } : { ...t, messages: acked.messages, ...read };
}

/** A decision of his waits on `t`, whatever else he reads there: the one judge's own list says it. */
const decidesStill = (t: OrgThread): boolean => statusItemsOf(t as unknown as Status5Thread).some((x) => x.item.author === 'node' && !!x.item.decision);

/** The head `t` is drawn under among `rows` (headOf): from his to decide to his to read is no move. Pure but for the switches. */
function drawnGroupOf(t: OrgThread, rows: readonly OrgThread[], now: number): ThreadGroup {
  const shared = nodeShared(rows);
  // Its own rows alone are judged: every press asks this, and a long list took most of the frame it shows in (2026-12-25).
  const listed = rows.some((x) => x.id === t.id && listsForHim(x, shared, now));
  return headOf(threadGroupOf(t, listed, now, undefined, undefined, shared));
}

/**
 * Reading `seen` takes the card from where it is drawn, by the card's own facts: it closes (his
 * Acknowledge, the last entry read), or what kept it in its group goes (the one unread answer that
 * kept a card at work in Needs you: it moves to Working). His click is then the card's leave, one
 * close of the whole card from the click, never the answer's first and the card's a moment later
 * when the server's answer moves it (2026-12-05, a live recording: the answer grey, the whole card
 * grey about 340 ms later, gone after about 4.1 s, two report rows). Another unread answer on the
 * card keeps it where it is: only that answer goes. Pure but for the switches.
 */
export function answersTakeCard(row: OrgThread, seen: readonly AckSeen[], rows: readonly OrgThread[] = [row], now: number = Date.now()): boolean {
  const after = answersReadOn(row, seen, new Date(now).toISOString(), sharedAnswers(rows));
  return !!after && cardMoves(row, after, rows, now);
}

/**
 * `after` (the row as predicted, or as the server filed it) takes the card from where `row` is drawn
 * among `rows`: it closes, or it is drawn in another group. Pure but for the switches.
 */
export function cardMoves(row: OrgThread, after: OrgThread, rows: readonly OrgThread[] = [row], now: number = Date.now()): boolean {
  if (after.closed) return true;
  return inOneRead(() => drawnGroupOf(row, rows, now) !== drawnGroupOf(after, rows.map((t) => (t.id === row.id ? after : t)), now));
}

/** The mark for his action on `row` (the server's row as last read). Pure. */
export function leftMark(row: OrgThread | undefined, how: LeaveHow, view: LeftMark['view'], now: number = Date.now()): LeftMark {
  return { how, at: now, base: row ? changedForHimAt(row) : '', view };
}

/** The mark still holds at `now`: within LEFT_HOLD_MS of his action. Pure. */
export const leftHolds = (m: LeftMark, now: number = Date.now()): boolean => !!m.out || now - (m.answered ?? m.at) < LEFT_HOLD_MS;
/** The server answered the action `m` stands for. */
export function leftAnswered(m: LeftMark | undefined, now: number = Date.now()): void { if (m?.out) { delete m.out; m.answered = now; } }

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

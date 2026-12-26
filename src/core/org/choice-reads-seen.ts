/**
 * What his answer to a decision reads (an option clicked, words typed in the decision's own field, a
 * Reply on it), in the same write that files it (threads-model.ts fileMessage): that decision with the
 * words it carries, and nothing else on its card. Every message has a status of its own, and one act of
 * his touches one message, so an answer beside the decision that he has not read still needs him.
 *
 * The words a decision carries are its own box (choice-reads.ts decisionBoxSeen), the words that made
 * what he answers (held-marks.ts heldAskSeen), and the node's words that only say the decision again
 * (thread-card-boxes.ts decisionRepeats): the same words said again are the same message, drawn in no
 * box, and they would come back as unread once the decision is off the card. Pure.
 *
 * A client may still send every entry its card drew at his press (`threadSeen` on a session's send,
 * `card_seen` on a thread's reply): from 2026-12-11 his answer read them all, for a card that greyed
 * whole at his press. Nothing reads either field now.
 */
import type { AckSeen } from './thread-answer-ack.js';
import { ackAnswersOn } from './thread-answer-ack.js';
import { questionAt } from './choice-reads.js';
import { decisionRepeats } from './thread-card-boxes.js';
import { cardView, joinedNoteUnread, type ViewMessage, type ViewThread } from './thread-view.js';

/** The words of `t` that only said its decision again, to read with his answer; none for an answer sent at `sentAt`, before the card asked this. Pure. */
export function repeatsSeen<M extends ViewMessage>(t: ViewThread<M> & { needsAt?: string }, shared: ReadonlySet<string>, sentAt?: string): AckSeen[] {
  return sentAt !== undefined && (questionAt(t) ?? '') > sentAt ? [] : decisionRepeats(t, cardView(t, shared, { reply: true }));
}

/** Of `seen`, what his answer to the decision of `t` reads: not the summary while a merge keeps a result he has not read folded under it. Pure. */
export function decisionReads<M extends ViewMessage>(t: ViewThread<M>, seen: AckSeen | readonly AckSeen[] | null): AckSeen[] {
  const list: readonly AckSeen[] = !seen ? [] : 'id' in seen ? [seen] : seen;
  return joinedNoteUnread(t) ? list.filter((s) => s.id !== 'description') : [...list];
}

/** `t` with what his answer to its decision reads (`carried`: the words the decision carries) read at `at`, each through its Acknowledge rule; nothing readable, `t` as it was. Pure. */
export function decisionReadOn<M extends ViewMessage, T extends ViewThread<M> & { id?: string }>(t: T, carried: readonly AckSeen[], at: string, shared: ReadonlySet<string>): T {
  const once = carried.filter((s, i) => carried.findIndex((x) => x.id === s.id) === i);
  const read = ackAnswersOn(t, decisionReads(t, once), at, shared);
  return read.ok ? { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) } : t;
}

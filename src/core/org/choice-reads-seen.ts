/**
 * His choice (an option clicked) or his reply (words typed in the decision's own field) on a card
 * waiting on his decision reads every answer of that card he could see at his press: the same read
 * his "Acknowledge all" would make at that moment, in the same write that files his message
 * (threads-model.ts fileMessage), so no box comes back unread when the page's greyed stay ends.
 *
 * The bound is what the page sends: the entries of the card's boxes as drawn at his press (`seen`,
 * box-ref.ts SeenRef, the wire's `threadSeen`). Each is read through its Acknowledge rule
 * (thread-answer-ack.ts ackAnswersOn): one filed anew since he saw it (another `at`), read already or
 * gone is skipped, and an answer that arrived after his press is never named, so it stays unread.
 * The decision's own box (choice-reads.ts decisionBoxSeen) is read beside them as before. With no
 * list (an older client), exactly what choiceReadOn reads: the decision's box alone. Pure.
 *
 * The node's words that only say the decision again are drawn in no box (thread-card-boxes.ts
 * decisionRepeats), so no list names them: his answer reads them too, or they would come back as
 * unread words once the decision is off the card.
 */
import type { AckSeen } from './thread-answer-ack.js';
import { ackAnswersOn } from './thread-answer-ack.js';
import { choiceReadOn, questionAt } from './choice-reads.js';
import { decisionRepeats } from './thread-card-boxes.js';
import { cardView, joinedNoteUnread, type ViewMessage, type ViewThread } from './thread-view.js';

/** The words of `t` that only said its decision again, to read with his answer; none for an answer sent at `sentAt`, before the card asked this. Pure. */
export function repeatsSeen<M extends ViewMessage>(t: ViewThread<M> & { needsAt?: string }, shared: ReadonlySet<string>, sentAt?: string): AckSeen[] {
  return sentAt !== undefined && (questionAt(t) ?? '') > sentAt ? [] : decisionRepeats(t, cardView(t, shared, { reply: true }));
}

/** `decision` first, then every entry of `seen` whose id it does not name already. Pure. */
export function choiceSeenList(decision: AckSeen | null, seen: readonly AckSeen[]): AckSeen[] {
  const out: AckSeen[] = decision ? [decision] : [];
  for (const s of seen) if (!out.some((x) => x.id === s.id)) out.push(s);
  return out;
}

/** Of `seen`, what his answer to the decision of `t` reads: not the summary while a merge keeps a result he has not read folded under it. Pure. */
export function decisionReads<M extends ViewMessage>(t: ViewThread<M>, seen: AckSeen | readonly AckSeen[] | null): AckSeen[] {
  const list: readonly AckSeen[] = !seen ? [] : 'id' in seen ? [seen] : seen;
  return joinedNoteUnread(t) ? list.filter((s) => s.id !== 'description') : [...list];
}

/**
 * `t` with the decision's box and every entry his card showed at his press (`seen`) read at `at`;
 * with no `seen`, choiceReadOn (the decision's box alone). Nothing readable: `t` as it was. Pure.
 */
export function choiceSeenReadOn<M extends ViewMessage, T extends ViewThread<M> & { id?: string }>(t: T, decision: AckSeen | null, seen: readonly AckSeen[] | undefined, at: string, shared: ReadonlySet<string>): T {
  if (!seen?.length) return choiceReadOn(t, decision, at, shared);
  const read = ackAnswersOn(t, decisionReads(t, choiceSeenList(decision, seen)), at, shared);
  return read.ok ? { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) } : t;
}

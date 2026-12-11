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
 */
import type { AckSeen } from './thread-answer-ack.js';
import { ackAnswersOn } from './thread-answer-ack.js';
import { choiceReadOn } from './choice-reads.js';
import type { ViewMessage, ViewThread } from './thread-view.js';

/** `decision` first, then every entry of `seen` whose id it does not name already. Pure. */
export function choiceSeenList(decision: AckSeen | null, seen: readonly AckSeen[]): AckSeen[] {
  const out: AckSeen[] = decision ? [decision] : [];
  for (const s of seen) if (!out.some((x) => x.id === s.id)) out.push(s);
  return out;
}

/**
 * `t` with the decision's box and every entry his card showed at his press (`seen`) read at `at`;
 * with no `seen`, choiceReadOn (the decision's box alone). Nothing readable: `t` as it was. Pure.
 */
export function choiceSeenReadOn<M extends ViewMessage, T extends ViewThread<M> & { id?: string }>(t: T, decision: AckSeen | null, seen: readonly AckSeen[] | undefined, at: string, shared: ReadonlySet<string>): T {
  if (!seen?.length) return choiceReadOn(t, decision, at, shared);
  const read = ackAnswersOn(t, choiceSeenList(decision, seen), at, shared);
  return read.ok ? { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) } : t;
}

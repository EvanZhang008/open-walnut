/**
 * A hand-off's outcome (thread-handoff-run.ts handOffThread) and the line an op's outcome says about
 * it. Its own module, with no import but a type, so the op registry (src/ops/), which the slim CLI
 * bundles whole (src/cli-fast.ts), names the line without loading the thread store or its follow
 * pass (threads-model.ts, thread-follow.ts).
 */
import type { MoveEnd } from './threads-model.js';

export interface HandOffResult {
  /**
   * `same_card`: moved to the task itself under threads_one_id; the caller shows that one card
   * (thread-one-id-view.ts). `quoted`: no thread was named, and the handed text quoted his words
   * waiting on it (threads_hand_quoted, thread-hand-quote.ts): it went as if named.
   */
  moved: Array<{ id: string; title: string; to: MoveEnd; same_card?: true; quoted?: true }>;
  /**
   * `stays`: why it stayed on the caller with threads_one_id on. `guessed`: no thread was named and
   * his message waiting on this one made it the thread (awaitingThreads); `was`: its tasks before.
   * `quoted`: as on `moved`.
   */
  linked: Array<{ id: string; title: string; stays?: string; guessed?: { was: string[] }; quoted?: true }>;
  /**
   * No thread was named and none was linked by itself: the threads his waiting messages are on, and
   * the task the work went to. `node`: that task is an Org node, which a thread never lists (the
   * thread goes to it whole: thread_move).
   */
  unnamed?: { task: string; threads: Array<{ id: string; title: string }>; more?: number; node?: true };
  /** Why the named thread was not handed on. */
  refused?: string;
}

const q = (s: string) => JSON.stringify(s);

/** The line an op's outcome carries about a hand-off (empty when there was none). */
export function handOffLine(r: HandOffResult | null | undefined): string {
  if (!r) return '';
  const parts: string[] = [];
  // threads_hand_quoted: a thread nobody named says why it went.
  const head = (x: { id: string; title: string; quoted?: true }) => `Thread ${x.id} ${q(x.title)}${x.quoted ? ' (taken from his words you quoted; you named no thread)' : ''}`;
  for (const m of r.moved) parts.push(`${head(m)} ${m.same_card ? `is on ${m.to.title}'s Threads now, same id: your Threads show that one card while it has something for the user` : `moved to ${m.to.title}'s Threads with the work; it is closed on yours`}.`);
  for (const l of r.linked) {
    parts.push(l.guessed
      // No thread named: what was linked and the call that takes it off, in one line.
      ? `Thread ${l.id} ${q(l.title)} lists this task now: his message waiting on it is what you are answering, and you named no thread. Not for it: thread_update ${JSON.stringify({ id: l.id, tasks: l.guessed.was })}.`
      : l.quoted
        // threads_hand_quoted: listed at the send; the sender's turn end decides the rest (thread-hand-quote.ts quoteSettleDecision).
        ? `${head(l)} lists this task now. When your turn ends it goes with the work as if you had named it, unless your reply answers it or asks him, or you quoted it to another task too.`
        : `${head(l)} lists this task now${l.stays ? `; it stays on yours: ${l.stays}` : ''}.`);
  }
  if (r.unnamed?.threads.length) {
    const u = r.unnamed;
    const names = u.threads.map((t) => `${t.id} ${q(t.title)}`).join(', ') + (u.more ? ` and ${u.more} more` : '');
    parts.push(`You named no thread, and his messages waiting for your answer are on ${names}: none lists this task. For the one this work is for: ${u.node
      ? `thread_move ${JSON.stringify({ id: u.threads[0].id, to: u.task })} hands the thread to that node`
      : `thread_update ${JSON.stringify({ id: u.threads[0].id, add_tasks: [u.task] })} (a thread whose tasks all work in another team goes there with them)`}.`);
  }
  if (r.refused) parts.push(r.refused);
  return parts.join(' ');
}

/**
 * A hand-off's outcome (thread-handoff-run.ts handOffThread) and the line an op's outcome says about
 * it. Its own module, with no import but a type, so the op registry (src/ops/), which the slim CLI
 * bundles whole (src/cli-fast.ts), names the line without loading the thread store or its follow
 * pass (threads-model.ts, thread-follow.ts).
 */
import type { MoveEnd } from './threads-model.js';

export interface HandOffResult {
  /**
   * `quoted`: no thread was named, and the handed text quoted his words waiting on it
   * (threads_hand_quoted, thread-hand-quote.ts): it went as if named.
   */
  moved: Array<{ id: string; title: string; to: MoveEnd; quoted?: true }>;
  /**
   * `guessed`: no thread was named and his message waiting on this one made it the thread
   * (awaitingThreads); `was`: its tasks before. `quoted`: as on `moved`.
   */
  linked: Array<{ id: string; title: string; guessed?: { was: string[] }; quoted?: true }>;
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

/**
 * The line the task that gets the work reads, at the end of the handing message (2026-12-22, the user:
 * a thread is like a task anyone can look up; the node hands it over and the task updates THAT one,
 * else it never knows which). Said in the sender's voice, since its message carries it. `holder`:
 * where the thread lives after the hand-off: the sender's own Threads, the receiver's, or another
 * node's by its title. Nothing moves for it and nothing is refused by it. Pure.
 */
export function handedTaskLine(t: { id: string; title: string }, holder: 'mine' | 'yours' | { title: string }): string {
  const where = holder === 'mine' ? 'on my Threads, which list you' : holder === 'yours' ? 'on your Threads now' : `on ${holder.title}'s Threads, which list you`;
  return `This work is thread ${t.id} ${q(t.title)}, ${where}: write your updates for it on that thread `
    + `(your line with thread="${t.id}", or thread_update {"id":"${t.id}"}), not on a new one.`;
}

/**
 * handedTaskLine for each thread a create handed on, as the create's answer names them
 * (`target`: the new task): its start's message carries them. A thread only guessed or quoted is
 * not named: none. Pure.
 */
export function handedTaskLines(r: HandOffResult | null | undefined, target: string): string {
  if (!r) return '';
  return [
    ...r.moved.filter((m) => !m.quoted).map((m) => handedTaskLine(m, m.to.task === target ? 'yours' : m.to)),
    ...r.linked.filter((l) => !l.guessed && !l.quoted).map((l) => handedTaskLine(l, 'mine')),
  ].join('\n');
}

/** The line an op's outcome carries about a hand-off (empty when there was none). */
export function handOffLine(r: HandOffResult | null | undefined): string {
  if (!r) return '';
  const parts: string[] = [];
  // threads_hand_quoted: a thread nobody named says why it went.
  const head = (x: { id: string; title: string; quoted?: true }) => `Thread ${x.id} ${q(x.title)}${x.quoted ? ' (taken from his words you quoted; you named no thread)' : ''}`;
  for (const m of r.moved) parts.push(`${head(m)} moved to ${m.to.title}'s Threads with the work; it is closed on yours.`);
  for (const l of r.linked) {
    parts.push(l.guessed
      // No thread named: what was linked and the call that takes it off, in one line.
      ? `Thread ${l.id} ${q(l.title)} lists this task now: his message waiting on it is what you are answering, and you named no thread. Not for it: thread_update ${JSON.stringify({ id: l.id, tasks: l.guessed.was })}.`
      : l.quoted
        // threads_hand_quoted: listed at the send; the sender's turn end decides the rest (thread-hand-quote.ts quoteSettleDecision).
        ? `${head(l)} lists this task now. When your turn ends it goes with the work as if you had named it, unless your reply answers it or asks him, or you quoted it to another task too.`
        : `${head(l)} lists this task now.`);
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

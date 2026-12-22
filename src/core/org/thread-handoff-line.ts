/**
 * A hand-off's outcome (thread-handoff-run.ts handOffThread) and the line an op's outcome says about
 * it. Its own module, with no import but a type, so the op registry (src/ops/), which the slim CLI
 * bundles whole (src/cli-fast.ts), names the line without loading the thread store or its follow
 * pass (threads-model.ts, thread-follow.ts).
 */

export interface HandOffResult {
  /**
   * Always empty: a hand-off moves no thread since 2026-12-22 (the user: a thread is global, handing
   * it over is no transfer). Kept in the answer for older clients whose readers still walk it.
   */
  moved: never[];
  /**
   * `guessed`: no thread was named and his message waiting on this one made it the thread
   * (awaitingThreads); `was`: its tasks before. `quoted`: no thread was named, and the handed text quoted his words waiting on it (threads_hand_quoted, thread-hand-quote.ts).
   */
  linked: Array<{ id: string; title: string; guessed?: { was: string[] }; quoted?: true }>;
  /**
   * No thread was named and none was linked by itself: the threads his waiting messages are on, and
   * the task the work went to. `node`: that task is an Org node, which a thread never lists (it is
   * told the thread's id when a message names it).
   */
  unnamed?: { task: string; threads: Array<{ id: string; title: string }>; more?: number; node?: true };
  /** Why the named thread was not handed on. */
  refused?: string;
}

const q = (s: string) => JSON.stringify(s);

/**
 * The line the task that gets the work reads, at the end of the handing message (2026-12-22, the user:
 * a thread is like a task anyone can look up; the node hands it over and the task updates THAT one,
 * else it never knows which). Said in the sender's voice, since its message carries it: the thread
 * stays on the sender's Threads, whichever team the task works in. Pure.
 */
export function handedTaskLine(t: { id: string; title: string }): string {
  return `This work is thread ${t.id} ${q(t.title)}, on my Threads: write your updates for it on that thread `
    + `(your line with thread="${t.id}", or thread_update {"id":"${t.id}"}), not on a new one.`;
}

/** handedTaskLine for each thread a create handed on by name (its start's message carries them). A thread only guessed or quoted: none. Pure. */
export function handedTaskLines(r: HandOffResult | null | undefined): string {
  return (r?.linked ?? []).filter((l) => !l.guessed && !l.quoted).map((l) => handedTaskLine(l)).join('\n');
}

/** The line an op's outcome carries about a hand-off (empty when there was none). */
export function handOffLine(r: HandOffResult | null | undefined): string {
  if (!r) return '';
  const parts: string[] = [];
  // threads_hand_quoted: a thread nobody named says why it went.
  const head = (x: { id: string; title: string; quoted?: true }) => `Thread ${x.id} ${q(x.title)}${x.quoted ? ' (taken from his words you quoted; you named no thread)' : ''}`;
  for (const l of r.linked) {
    parts.push(l.guessed
      // No thread named: what was linked and the call that takes it off, in one line.
      ? `Thread ${l.id} ${q(l.title)} lists this task now: his message waiting on it is what you are answering, and you named no thread. Not for it: thread_update ${JSON.stringify({ id: l.id, tasks: l.guessed.was })}.`
      : l.quoted
        // threads_hand_quoted: listed at the send; the sender's turn end decides the rest (thread-hand-quote.ts quoteSettleDecision).
        ? `${head(l)} lists this task now. When your turn ends it is handed on as if you had named it, unless your reply answers it or asks him, or you quoted it to another task too.`
        : `${head(l)} lists this task now.`);
  }
  if (r.unnamed?.threads.length) {
    const u = r.unnamed;
    const names = u.threads.map((t) => `${t.id} ${q(t.title)}`).join(', ') + (u.more ? ` and ${u.more} more` : '');
    parts.push(`You named no thread, and his messages waiting for your answer are on ${names}: none lists this task. For the one this work is for: ${u.node
      ? `name it in your next message to that node ("thread":"${u.threads[0].id}"), which tells it the thread to write`
      : `thread_update ${JSON.stringify({ id: u.threads[0].id, add_tasks: [u.task] })} (a thread whose tasks all work in another team goes there with them)`}.`);
  }
  if (r.refused) parts.push(r.refused);
  return parts.join(' ');
}

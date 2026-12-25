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
   * `byTool`: Walnut reads no card line of the task that got it (its Threads are off), so it is told the tool alone.
   */
  linked: Array<{ id: string; title: string; guessed?: { was: string[] }; quoted?: true; byTool?: true }>;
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
 * stays on the sender's Threads, whichever team the task works in.
 *
 * 2026-12-24: it said "write your updates for it on that thread", and tasks wrote each step there: every
 * one was one more reply for him to read, and took the place of the whole table the sender had just
 * written. So it says what goes there as a reply (the result, a decision) and what only as the thread's
 * one line (progress), with why. Trial counts: docs/reference/threads.md, "Progress is one line".
 *
 * `byTool`: a task Walnut reads no card line of (2026-12-25) is told the command, which its tool list may lack. Pure.
 */
export function handedTaskLine(t: { id: string; title: string; byTool?: true }): string {
  const way = t.byTool ? `walnut tools call thread_update '{"id":"${t.id}","reply":"..."}'` : `your line with thread="${t.id}", or thread_update {"id":"${t.id}"}`;
  return `This work is thread ${t.id} ${q(t.title)}, on my Threads, never on a new one. Write there `
    + `(${way}), for he opens it from its card in my chat: only its result, once and whole with what he has not read there yet, or a decision. Progress: only its tldr `
    + '(thread_update, no reply, no line): what he can use or see now and when the rest comes, no merge, deploy or queue; details to me. Each reply is one more for him to read and hides the last.';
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
        // Said as it is handed on, not in every session's rules: without the card he has no way to the answer (2026-12-25).
        : `${head(l)} lists this task now and is answered there. Say on its card here who has it (its hidden lines draw the card): he opens the answer from it.`);
  }
  if (r.unnamed?.threads.length) {
    const u = r.unnamed;
    const names = u.threads.map((t) => `${t.id} ${q(t.title)}`).join(', ') + (u.more ? ` and ${u.more} more` : '');
    parts.push(`You named no thread, and his messages waiting for your answer are on ${names}: none lists this task. For the one this work is for: ${u.node
      ? `name it in your next message to that node ("thread":"${u.threads[0].id}"), which tells it the thread to write`
      : `thread_update ${JSON.stringify({ id: u.threads[0].id, add_tasks: [u.task] })}`}.`);
  }
  if (r.refused) parts.push(r.refused);
  return parts.join(' ');
}

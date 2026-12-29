/**
 * A hand-off's outcome (thread-handoff-run.ts handOffThread) and the line an op's outcome says about
 * it. Its own module, with no import but a type, so the op registry (src/ops/), which the slim CLI
 * bundles whole (src/cli-fast.ts), names the line without loading the thread store or its follow
 * pass (threads-model.ts, thread-follow.ts).
 */

/** A task as a card's list names it. */
export interface ListedTask { id: string; title: string; done?: true }
/** All a card lists now, and what gave way for want of room (thread-listed.ts cardListOf). */
export interface CardList { tasks: ListedTask[]; gone?: ListedTask[] }

/**
 * One thread a hand-off went with. `byTool`: Walnut reads no card line of the task that got it (its
 * Threads are off), so it is told the tool alone. `list`: the task was put on the card by this hand-off, and the
 * card lists others too: all of them, with those that gave way (`gone`: it holds 12); `failed`: it could not be put on.
 */
export interface HandOffLink { id: string; title: string; byTool?: true; list?: Partial<CardList> & { failed?: true } }

export interface HandOffResult {
  /**
   * Always empty: a hand-off moves no thread since 2026-12-22 (the user: a thread is global, handing
   * it over is no transfer). Kept in the answer for older clients whose readers still walk it.
   */
  moved: never[];
  linked: HandOffLink[];
  /**
   * No thread was named: the threads his waiting messages are on, and the task the work went to. `node`: that task is an Org node, which a thread never lists (it is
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

/** handedTaskLine for each thread a create handed on by name (its start's message carries them). Pure. */
export function handedTaskLines(r: HandOffResult | null | undefined): string {
  return (r?.linked ?? []).map((l) => handedTaskLine(l)).join('\n');
}

/** The card's row of tasks in words, for the agent that keeps it (thread-listed.ts says when and why). Pure. */
export function listLine(id: string, list: { tasks: readonly ListedTask[]; gone?: readonly ListedTask[] | undefined }): string {
  const name = (t: ListedTask) => `${t.id} ${q(t.title.length > 40 ? `${t.title.slice(0, 39)}…` : t.title)}${t.done ? ' (complete)' : ''}`;
  return `Its card now names ${list.tasks.length} tasks to him as the ones doing this: ${list.tasks.map(name).join(', ')}. Take off each that is not: thread_update {"id":"${id}","drop_tasks":["<its id>"]}.`
    + (list.gone?.length ? ` It holds no more, so ${list.gone.map(name).join(', ')} gave way: put back what still does the work, in place of one that does not.` : '');
}

/** The line an op's outcome carries about a hand-off (empty when there was none). */
export function handOffLine(r: HandOffResult | null | undefined): string {
  if (!r) return '';
  const parts: string[] = [];
  for (const l of r.linked) {
    // Said as it is handed on, not in every session's rules: without the card he has no way to the answer (2026-12-25).
    parts.push(`Thread ${l.id} ${q(l.title)} ${l.list?.failed ? `could not list this task (thread_update {"id":"${l.id}","add_tasks":["<its id>"]} does)` : 'lists this task now'} and is answered there. Say on its card here who has it (its hidden lines draw the card): he opens the answer from it.`);
    if (l.list?.tasks) parts.push(listLine(l.id, { tasks: l.list.tasks, gone: l.list.gone }));
  }
  if (r.unnamed?.threads.length) {
    const u = r.unnamed;
    const names = u.threads.map((t) => `${t.id} ${q(t.title)}`).join(', ') + (u.more ? ` and ${u.more} more` : '');
    parts.push(`You named no thread, and his messages waiting for your answer are on ${names}: none lists this task. If this work is for one of them (if not, leave it): ${u.node
      ? `name it in your next message to that node ("thread":"${u.threads[0].id}"), which tells it the thread to write`
      : `thread_update ${JSON.stringify({ id: u.threads[0].id, add_tasks: [u.task] })}`}.`);
  }
  if (r.refused) parts.push(r.refused);
  return parts.join(' ');
}

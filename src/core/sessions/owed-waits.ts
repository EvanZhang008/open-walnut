/**
 * The threads that wait on the user for a task, for the close gate (owed-to-user.ts).
 *
 * A task must not close while a question about it still waits on the user: a worker can hand a decision
 * to its lead and complete, the lead puts the question on the user's Threads, naming that worker, and
 * the task that is to act on the answer is gone. So an open thread of any org node that waits on the
 * user (stored state needs) and names the task (its tasks, its ask owner, its opener's ref) holds its
 * close, unless the thread reads as a pointer to a task asking it (thread-task-ask.ts): that task's own
 * ask is the item.
 *
 * And the force a non-lead closer may use past what waits on him needs the user's own words
 * (userWordsQuoted): only he settles it; a lead settles its team's items itself (owed-to-user.ts).
 * The task's own prose is never read for a wait: sentence patterns are no evidence of one.
 * Guard tests: tests/core/owed-waits.test.ts and tests/e2e/owed-close.test.ts (every source).
 */
import { tasksByIdOf } from '../task-tree-index.js';
import type { Task } from '../types.js';
import type { OrgThread } from '../org/threads-model.js';
import { asksDecision, keptDecisions } from '../org/undecided.js';
import { waitingDecision } from '../org/kept-served.js';
import { isDecisionId } from '../ask-decision.js';

const ITEM_MAX = 300;

function cut(t: string, max = ITEM_MAX): string {
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : t;
}

/**
 * Whether an open thread waiting on the user is about this task (pure): it was opened about it
 * (opener.ref) or names it as the task that asks it (askOwner); or it lists it among the tasks it went
 * to (tasks), is a lead's above it (`chain`: the task's lead chain), and every other task it lists is
 * closed (`open`). A thread that went to several tasks ("which first?") holds the last one open, so
 * one of them is there to act on his answer.
 */
export function threadNamesTask(
  t: Pick<OrgThread, 'closed' | 'state' | 'tasks' | 'askOwner' | 'opener'> & Partial<Pick<OrgThread, 'messages' | 'askId'>>, taskId: string,
  on?: { node: string; chain: ReadonlySet<string>; open: (taskId: string) => boolean },
): boolean {
  if (!asksDecision({ ...t, messages: t.messages ?? [] })) return false;
  if (t.askOwner?.task === taskId || t.opener?.ref === taskId) return true;
  const tasks = t.tasks ?? [];
  return tasks.includes(taskId) && !!on?.chain.has(on.node) && !tasks.some((id) => id !== taskId && on.open(id));
}

/** The item a thread waiting on the user is for a task: the decision that waits on it, else its title. */
export function threadItemText(t: Pick<OrgThread, 'state' | 'ask' | 'reply' | 'title'>): string {
  return cut(waitingDecision(t)?.ask ?? `Answer the thread "${t.title}"`);
}
/** The id of that decision, for the item his answer on the card ends (hold-items.ts). */
const itemDecision = (t: OrgThread): { decision?: string } => { const id = waitingDecision(t)?.id; return isDecisionId(id) ? { decision: id } : {}; };
/** Why the question of a card is over once its task's close settled it. */
const SETTLED_THERE = 'You settled it when the task it was asked for was closed.';

/** The task's lead chain: its parents up to LEAD_DEPTH (unreadable links end it). */
export async function leadChain(task: Pick<Task, 'id' | 'parent_task_id'>, read: (id: string) => Promise<Pick<Task, 'id' | 'parent_task_id'> | null>): Promise<Set<string>> {
  const out = new Set<string>();
  let parent = task.parent_task_id;
  for (let i = 0; parent && i < 8 && !out.has(parent) && parent !== task.id; i++) {
    out.add(parent);
    parent = (await read(parent).catch(() => null))?.parent_task_id;
  }
  return out;
}

/** `decision`: the id of the decision its card asks, where one is certain. */
export interface ThreadWait { node: string; id: string; text: string; decision?: string }

/** The decisions that wait on him on the task's own cards, by the one reader of them (card-decision.ts askedOnThreads), whichever of its reports or lines put them there. A card that holds a letter
 *  or a Board choice asks that one, which the close counts by itself. Unread adds nothing. */
export async function ownCardWaits(task: Pick<Task, 'id' | 'org_role' | 'threads_on'>): Promise<ThreadWait[]> {
  try {
    const [{ readThreads }, { askedOnThreads }] = await Promise.all([import('../org/threads-store.js'), import('../org/card-decision.js')]);
    return askedOnThreads(task, (await readThreads(task.id)).threads.filter((t) => !t.letter && !t.choice)).map((d) => ({ node: task.id, id: d.thread, text: cut(d.ask), ...(d.id ? { decision: d.id } : {}) }));
  } catch { return []; }
}

/**
 * The threads of every org node that wait on the user for this task, as he reads them: one that reads
 * as a pointer to a task asking its decision (askedIn) is that task's ask, never a second item, and a Board choice's own card
 * is that choice, which owed-to-user.ts reads from the Board.
 * Every store that cannot be read adds nothing.
 */
export async function threadWaitItems(task: Pick<Task, 'id' | 'parent_task_id'>, all: readonly Task[] | undefined): Promise<ThreadWait[]> {
  const out: ThreadWait[] = [];
  try {
    const { threadTaskIds, readThreads } = await import('../org/threads-store.js');
    const { nodeThreadsView } = await import('../org/node-view.js');
    const byId = tasksByIdOf(all ?? []);
    const chain = await leadChain(task, async (id) => byId.get(id) ?? null);
    const open = (id: string): boolean => { const t = byId.get(id); return !!t && t.phase !== 'COMPLETE'; };
    const { keepsThreads, threadsOnNow } = await import('../org/keeps-threads.js');
    const { listTasksByIds } = await import('../task-manager.js');
    // Off as a whole: no thread waits on him, a node whose task is gone included.
    if (!threadsOnNow()) return out;
    for (const node of await threadTaskIds()) {
      if (node === task.id) continue;
      // Threads the user turned off (Task.threads_on) are on no screen: they hold nothing.
      const keeper = byId.get(node) ?? (await listTasksByIds([node]).catch(() => []))[0];
      if (keeper && !keepsThreads(keeper)) continue;
      const file = await readThreads(node).catch(() => null);
      const mine = (file?.threads ?? []).filter((t) => !t.choice && threadNamesTask(t, task.id, { node, chain, open }));
      if (!mine.length) continue;
      // His view of the node (its shared view): a thread in needs reads its pointer by itself and its tasks.
      const ids = new Set(mine.map((t) => t.id));
      // A view that cannot be read leaves this node's threads as stored (a miss shows a wait a task
      // already asks him, never hides one), and the nodes after it are read as ever.
      const view = await nodeThreadsView(node, { carry: false, reader: 'owed-waits' }).catch(() => null);
      const shown: ReadonlyArray<OrgThread & { askedIn?: unknown }> = view ? view.threads.filter((t) => ids.has(t.id)) : mine;
      for (const t of shown) if (asksDecision(t) && !t.askedIn) out.push({ node, id: t.id, text: threadItemText(t), ...itemDecision(t) });
    }
  } catch { /* unread: nothing */ }
  return out;
}

/**
 * Once a close settled what a hold named for the user (his words quoted, or his own close), the
 * threads that asked it of him, stored as waiting on him, go quiet (pending: out of his sight, no
 * overdue clock). Read as a pointer while the task asked, they would ask him again the moment it
 * completed; the lead hears the completion and writes the thread's result. A thread is known by its
 * place, its decision's id or the id of the task's question it points at: one the settle names by none goes on asking. Never throws.
 */
export async function quietSettledThreads(taskId: string, settled: ReadonlyArray<{ id?: string; asked?: { id: string }; threads?: readonly string[] }>, by: `task:${string}` | 'human'): Promise<number> {
  if (!settled.length) return 0;
  let n = 0;
  try {
    // Threads off as a whole: nothing shows them, and nothing rewrites what is kept.
    if (!(await import('../org/keeps-threads.js')).threadsOnNow()) return 0;
    const { threadTaskIds, readThreads, patchThread } = await import('../org/threads-store.js');
    for (const node of await threadTaskIds()) {
      if (node === taskId) continue;
      const file = await readThreads(node).catch(() => null);
      for (const t of file?.threads ?? []) {
        const about = (t.tasks ?? []).includes(taskId) || t.askOwner?.task === taskId || t.opener?.ref === taskId;
        if (!asksDecision(t) || !about || keptDecisions(t).length > 1) continue;
        // Its own decision, or the task's question it points at (askOwner): a pointer is on no list of what the task waits for.
        const decisions = [itemDecision(t).decision, t.askOwner?.task === taskId ? t.askOwner.decision : undefined].filter(Boolean);
        if (!settled.some((s) => s.threads?.includes(`${node}/${t.id}`) || decisions.includes(s.id) || decisions.includes(s.asked?.id))) continue;
        // A state alone would leave the question waiting (org/undecided.ts): it says why it is over.
        await patchThread(node, t.id, { ...(t.state === 'needs' ? { state: 'pending' as const } : {}), ...(by === 'human' && t.state === 'needs' ? {} : { outdated: SETTLED_THERE }) }, by).then(() => { n++; }).catch(() => {});
      }
    }
  } catch { /* nothing quieted */ }
  return n;
}

/**
 * Whether `userWords` quotes a message the user wrote after `since` (the hold that named the items):
 * in the task itself, in a thread about it, or in the closing task (where a lead relays him). Words
 * from before the hold (his first ask of the task) never settle what it named. A force past what
 * waits on him needs it.
 */
export async function userWordsQuoted(task: Pick<Task, 'id' | 'org_role' | 'plugin_only'>, userWords: string | undefined, closerTaskId: string | undefined, since: string): Promise<boolean> {
  const words = (userWords ?? '').trim();
  const sinceMs = Date.parse(since);
  if (!words || !Number.isFinite(sinceMs)) return false;
  const { userWordsIn, quotesWord } = await import('./user-spoke.js');
  const pool = [...await userWordsIn(task)];
  try {
    const { getTask } = await import('../task-manager.js');
    const closer = closerTaskId && closerTaskId !== task.id ? await getTask(closerTaskId).catch(() => null) : null;
    if (closer) pool.push(...await userWordsIn(closer));
    const { threadTaskIds, readThreads } = await import('../org/threads-store.js');
    for (const node of await threadTaskIds()) {
      const file = await readThreads(node).catch(() => null);
      for (const t of file?.threads ?? []) {
        if (!((t.tasks ?? []).includes(task.id) || t.askOwner?.task === task.id || t.opener?.ref === task.id)) continue;
        pool.push(...t.messages.map((m) => ({ at: m.at, text: m.text })));
      }
    }
  } catch { /* what was read is the pool */ }
  return pool.some((w) => Date.parse(w.at) > sinceMs && quotesWord(w, words));
}

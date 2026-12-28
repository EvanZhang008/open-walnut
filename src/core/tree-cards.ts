/**
 * The cards waiting on him on the Threads above a task, for the turn-end status question
 * (same-ask-tree.ts sameAskQuestionFor): the session reads what is asked there already and says itself
 * whether its own ask is one of them (FOR_USER_ASK_SAME). Walnut judges it by no word and no model.
 *
 * Only while the experiment `asks_once_across_org` is on, as the list of his answers beside it (recent-answers.ts):
 * it costs up to THREAD_NODES_MAX Org nodes' and as many plain tasks' Threads read at a turn end, and a line per card.
 */
import { log } from '../logging/index.js';
import type { Task } from './types.js';
import type { TreeAsk } from './same-ask.js';

/** How many tasks' Threads are read, the nearest first: so many Org nodes', and so many plain tasks' beside them. */
const THREAD_NODES_MAX = 4;
/** How many cards left out a log line names. */
const LOGGED_MAX = 8;

/**
 * The cards waiting on him on the Threads over `taskId`: those of every task above it that keeps Threads
 * (keepsThreads: Main, a VP, a lead, and a plain task with Threads on; 2026-12-25: a plain parent's card had
 * asked him for 40 minutes when its subtask asked the same, and was read by nobody), the nearest first, then
 * the leads of its project and the other Org nodes around it; never its own (thread-supersede.ts
 * reads a writer's own asks), at most THREAD_NODES_MAX Org nodes and THREAD_NODES_MAX plain tasks, each with a Threads file, all in its area
 * (treeAround). Plain tasks have places of their own: however many are between, a lead's, a VP's and Main's
 * cards are read as they were before those. In that order, so the nearest task's cards come first. A card that
 * points at a task's ask (askOwner) or holds a task's report ask (reportAsk) is that task's ask, already
 * listed by its status. The sign-in card is left out where its letters are named beside this list
 * (same-ask-tree.ts, both callers). Empty when the experiment is off, or anything cannot be read.
 *
 * Whether a card's words may be told to the task is asked here, by the one rule of a card's words (same-ask-tree.ts toldIn). One
 * that may not is on no list: a status question is answered with no tool, so a session told of it by its ids
 * alone would leave its ask to a card it cannot read. He may then see the decision twice; it is never lost.
 */
export async function treeThreadAsksOf(taskId: string, everything: readonly Task[]): Promise<TreeAsk[]> {
  try {
    if (!(await (await import('./ask-repeat.js')).asksOnceOn())) return [];
    const { treeAround, leadsOver, tasksByIdOf, toldIn } = await import('./same-ask-tree.js');
    const { sameTaskArea } = await import('./router/same-area.js');
    const self = everything.find((t) => t.id === taskId);
    if (!self) return [];
    const { keepsThreads } = await import('./org/keeps-threads.js');
    const { readThreads, threadTaskIds } = await import('./org/threads-store.js');
    const holders = new Set(await threadTaskIds());
    const nodes: Array<{ task: Task; relation: TreeAsk['relation'] }> = [];
    const seen = new Set([taskId]);
    const add = (t: Task, relation: TreeAsk['relation']) => {
      if (seen.has(t.id) || !holders.has(t.id) || !keepsThreads(t) || t.phase === 'COMPLETE' || t.status === 'done' || !sameTaskArea(self, t)) return;
      seen.add(t.id);
      nodes.push({ task: t, relation });
    };
    const around = treeAround(taskId, everything);
    for (const r of around) if (r.relation === 'ancestor') add(r.task, 'ancestor');
    if (!self.org_role) {
      for (const lead of leadsOver(self, everything, tasksByIdOf(everything))) add(lead, 'ancestor');
    }
    for (const r of around) if (r.relation !== 'ancestor' && r.task.org_role) add(r.task, r.relation);
    const { waitingDecision } = await import('./org/kept-served.js');
    const { snoozedNow } = await import('./org/thread-view.js');
    const { cardStillAsks } = await import('./org/card-pointer.js');
    const { isSignInCard } = await import('./human-inbox/sign-in-card.js');
    const { signInLettersNamed } = await import('./sessions/letter-pointer.js');
    const may = await toldIn(self, everything);
    const out: TreeAsk[] = [];
    const untold: string[] = [];
    const places = { org: THREAD_NODES_MAX, plain: THREAD_NODES_MAX };
    for (const { task, relation } of nodes) {
      if (places[task.org_role ? 'org' : 'plain']-- <= 0) continue;
      const file = await readThreads(task.id).catch(() => null);
      for (const t of file?.threads ?? []) {
        if (!cardStillAsks(t) || t.reportAsk || snoozedNow(t)) continue;
        if (isSignInCard(t) && await signInLettersNamed(self, t, everything)) continue;
        const waits = waitingDecision(t), ask = waits?.ask ?? t.title;
        if (!ask?.trim()) continue;
        if (!may({ taskId: task.id, lists: t.tasks })) { untold.push(t.id); continue; }
        out.push({ taskId: task.id, title: task.title, ask, where: 'thread', threadId: t.id, threadTitle: t.title, relation, ...(t.updatedAt ? { at: t.updatedAt } : {}), ...(waits?.at ? { since: waits.at } : {}), ...(t.tasks?.length ? { lists: t.tasks } : {}) });
      }
    }
    if (untold.length) log.task.info('same-ask: cards above are not read, their words may not be told to this task', { taskId, count: untold.length, cards: untold.slice(0, LOGGED_MAX) });
    return out;
  } catch (err) {
    log.task.debug('same-ask: the Threads above were not read', { taskId, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

/**
 * A node's own thread and a thread of a task it names, on one subject: one card for him, never two
 * (2026-11-24, the user: "why the fuck there are so many dupciated thread"; the threads inspection,
 * item 4: his VP held 22 open threads naming six tasks below it, those six held 29 of their own, and
 * a result on a task below never reached the VP where he had asked, since only Needs you pops up).
 *
 * For each task the node's open threads name (and a task under one of them that asks him on a thread
 * of its own), each of that task's own threads is paired with the node's thread naming that task
 * whose title is nearest (nearestCard: the same telling words as the same-subject rule, at least
 * RESULT_SHARED, more than any other, standing in RESULT_PLACES places of the title). Then:
 *   asking    the task's thread asks him now (needs): the node's result on that subject waits
 *             behind it (`askedIn` via thread), only a result the node wrote while it asked;
 *   answered  he answered there: the node's result stays quiet until the node writes it again;
 *   carried   (`carry`, experiment threads_pop_up) the task's thread holds a result for him newer
 *             than anything the node wrote on its thread: that result is listed above the node
 *             (thread-popup.ts, with `carries`), and the node's thread waits behind it;
 *   read      he read that result there (his reaction, his Acknowledge, whatever state that left it
 *             in): the node's thread stays quiet until the node writes it again.
 * Asking outranks a carried result, which outranks a quiet one. A node's thread he sees now (news
 * of its own unread, his word unanswered past the reminder), or with a word of his newer than the
 * task's result, never waits behind it: the
 * result is listed beside it, so a pairing on a few shared words can add a card, never hide one
 * (2026-11-24 review: "mark the margins live + revert the status icon" paired with "status icon:
 * reverted" would have hidden the margins). Pure.
 */
import { isFrozenList } from '../../lib/frozen-list.js';
import { PartById, tasksByIdOf } from '../tasks-by-id.js';
import { sameTaskArea, type AreaScoped } from '../router/same-area.js';
import { threadReactionAt, type ThreadAskedIn } from './thread-view.js';
import { hisLastAt } from './thread-reply-standing.js';
import type { OrgThread } from './threads-model.js';
import { candidatesIn, sharedPlaces, subjectIndex, type SubjectIndex } from './thread-same-subject.js';
import type { AskPointerFacts, AskTask, OwnThread } from './thread-task-ask.js';
import { clockAt, type ViewClock } from './view-clock.js';

export { heldCandidate } from './view-clock.js';

/** Up the parent chain this far: a subtask's subtask under a linked task (subtasks go 3 levels deep). */
const BELOW_DEPTH = 4;

/** The task's status says a thread of its own waits on him now (user-status.ts taskThreadNeeds). */
export const asksOnThread = (t: AskTask): boolean => t.phase !== 'COMPLETE' && t.status !== 'done' && t.user_status?.state === 'needs' && t.user_status.source === 'thread';


/** A thread of the node a carried result may answer: open, not asking him itself, linked to tasks. */
const carryCandidate = (t: Pick<OrgThread, 'closed' | 'state' | 'tasks'>): boolean => !t.closed && t.state !== 'needs' && !!t.tasks?.length;

/**
 * For each task of `byId`, the tasks under it (BELOW_DEPTH up the parent chain, every link in `byId`)
 * whose status says a thread of its own waits on him (a subtask asking for the work its lead's thread
 * names; no file is read for the rest). Built once per `byId`: a walk of all of them for every linked
 * thread, twice a read, was a tenth of the server's samples (2026-12-14). It holds the few that ask, never
 * a row for each task: every node reads a list of its own (node-view-compute.ts), so what this keeps is
 * kept about a hundred times (2026-12-26: 70 MB, with those lists' id maps).
 */
const askersUnder = new WeakMap<ReadonlyMap<string, AskTask>, ReadonlyMap<string, AskTask[]>>();
let ownIndexRows = 0;
/** Tests and the bench: task rows read to build these indexes so far (the work a read pays). */
export function ownIndexRowsRead(): number { return ownIndexRows; }

function askersUnderOf(byId: ReadonlyMap<string, AskTask>): ReadonlyMap<string, AskTask[]> {
  const hit = askersUnder.get(byId);
  if (hit) return hit;
  const under = new Map<string, AskTask[]>();
  for (const task of byId.values()) {
    ownIndexRows++;
    if (!asksOnThread(task)) continue;
    let up = task.parent_task_id ? byId.get(task.parent_task_id) : undefined;
    for (let d = 0; up && d < BELOW_DEPTH; d++) {
      if (up.id !== task.id) (under.get(up.id) ?? under.set(up.id, []).get(up.id)!).push(task);
      up = up.parent_task_id ? byId.get(up.parent_task_id) : undefined;
    }
  }
  askersUnder.set(byId, under);
  return under;
}

/** `found`, in the order `byId` holds them. */
function inOrderOf(byId: ReadonlyMap<string, AskTask>, found: ReadonlySet<AskTask>): AskTask[] {
  if (found.size < 2) return [...found];
  if (!(byId instanceof PartById)) return [...byId.values()].filter((t) => found.has(t));
  return [...found].map((t) => ({ t, at: byId.placeOf(t.id) })).sort((a, b) => a.at - b.at).map((x) => x.t);
}

/** The tasks whose own Threads may hold this thread, in the order of `byId`: each task it names, and
 *  those under it that ask him (askersUnderOf). In the node's area, never the node. Pure. */
function ownThreadTasks(t: Pick<OrgThread, 'tasks'>, node: AreaScoped, byId: ReadonlyMap<string, AskTask>): AskTask[] {
  const named = new Set((t.tasks ?? []).filter((id) => id !== node.id));
  if (!named.size) return [];
  const under = askersUnderOf(byId);
  const out = new Set<AskTask>();
  const add = (task: AskTask | undefined) => { if (task && task.id !== node.id && sameTaskArea(node, task)) out.add(task); };
  for (const id of named) { add(byId.get(id)); under.get(id)?.forEach(add); }
  return inOrderOf(byId, out);
}

/** One id map per task list, so every read of the same list shares one index (ownThreadTaskIds, askPointerView). */
const byIdOf = new WeakMap<readonly AskTask[], { length: number; byId: ReadonlyMap<string, AskTask> }>();
export function askTasksById<T extends AskTask>(tasks: readonly T[]): ReadonlyMap<string, T> {
  if (isFrozenList(tasks)) return tasksByIdOf(tasks);
  const hit = byIdOf.get(tasks);
  // A list grown in place (a test's push) is indexed again. Kept under the list itself: its own rows.
  if (hit && hit.length === tasks.length) return hit.byId as ReadonlyMap<string, T>;
  const byId = tasksByIdOf(tasks);
  byIdOf.set(tasks, { length: tasks.length, byId });
  return byId;
}

/** Files read for one node's pairs at most: the tasks of its newest threads first. */
const OWN_THREAD_TASKS_MAX = 40;

/** The node's threads whose linked tasks are read: its results, and with `carry` every open one that is not asking. */
const pairedThreads = <T extends Pick<OrgThread, 'closed' | 'state' | 'tasks' | 'updatedAt'>>(threads: readonly T[], clock: ViewClock, carry: boolean): T[] =>
  threads.filter((t) => clock.held(t) || (carry && carryCandidate(t)));

/** The tasks whose Threads subjectPairs reads for these threads (ownThreadTasks of each paired thread), newest first. Pure. */
export function ownThreadTaskIds(node: AreaScoped, threads: readonly Pick<OrgThread, 'closed' | 'state' | 'tasks' | 'updatedAt'>[], tasks: readonly AskTask[], now: number | ViewClock = Date.now(), carry = false): Set<string> {
  const ids = new Set<string>();
  const clock = typeof now === 'number' ? clockAt(now) : now;
  const paired = pairedThreads(threads, clock, carry).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!paired.length) return ids;
  const byId = askTasksById(tasks);
  for (const t of paired) {
    for (const task of ownThreadTasks(t, node, byId)) if (ids.size < OWN_THREAD_TASKS_MAX) ids.add(task.id);
  }
  return ids;
}

/** When the node last wrote a thread for him: handed it to him (`needsAt`) or wrote its summary (`replyAt`). */
const lastWrittenAt = (t: Partial<Pick<OrgThread, 'needsAt' | 'replyAt' | 'createdAt'>>): string =>
  [t.needsAt, t.replyAt].filter((x): x is string => !!x).sort().pop() ?? t.createdAt ?? '';

/** The task's thread asked him and he wrote on it since: it asks nothing now. */
const answeredThere = (x: OwnThread): boolean => x.state !== 'needs' && !!x.needsAt && hisLastAt(x) > x.needsAt;

/** When he last showed he read a thread: his reaction there, his Acknowledge (a human known mark or close). */
const seenThereAt = (x: OwnThread): string =>
  [threadReactionAt(x), x.known?.by === 'human' ? x.known.at : undefined, x.closed?.by === 'human' ? x.closed.at : undefined]
    .filter((v): v is string => !!v).sort().pop() ?? '';

/**
 * The task's thread held a result and he read it there: a summary, and his reaction or Acknowledge
 * after its last write. His Acknowledge leaves it pending, closed or answered (thread-ack.ts ackKnown):
 * the state says nothing of it.
 */
const readThere = (x: OwnThread): boolean => !!x.reply?.trim() && seenThereAt(x) > lastWrittenAt(x);

/**
 * A result `after` may stand for the node's thread `t`: `t` is out of his sight now (nothing of its
 * own unread, no word of his left unanswered past the reminder), and no word of his on `t` is newer.
 * A card he sees stays, beside the result (review 2: an overdue card's unanswered question was hidden
 * behind a result of the same task on another subject, and its reminder stopped).
 */
const waitsBehind = (t: OrgThread, after: string, clock: ViewClock): boolean => !clock.shown(t) && hisLastAt(t) < after;

/** A result is paired on this many shared telling words with the task's thread, standing in this many places of its title. */
const RESULT_SHARED = 3;
const RESULT_PLACES = 2;

/**
 * The node's thread among `mine` (its threads naming that task) whose title is nearest `title`:
 * the most shared telling words, RESULT_SHARED at least and more than any other (a tie pairs none),
 * standing in RESULT_PLACES places of the title (the area's name alone is one place). Pure.
 */
export function nearestCard<T extends OrgThread>(index: SubjectIndex, title: string, mine: ReadonlyMap<string, T>): T | undefined {
  const [best, next] = candidatesIn(index, title, { only: mine });
  const t = best ? mine.get(best.id) : undefined;
  if (!best || !t || best.shared < RESULT_SHARED || next?.shared === best.shared) return undefined;
  return sharedPlaces(title, t.title) >= RESULT_PLACES ? t : undefined;
}

/** A result of a task below listed above the node on the subject of the node's own thread `carries`. */
export interface CarriedResult { thread: OwnThread; task: AskTask; carries: string }

const RANK = { asking: 3, carried: 2, quiet: 1 } as const;
const rankOf = (p: ThreadAskedIn): number => (p.result && !p.answered ? RANK.carried : p.answered ? RANK.quiet : RANK.asking);

/** The pairs of the node's threads with its tasks' own threads (see the file's comment): what waits behind which, and the results listed above it. Pure. */
export function subjectPairs<T extends OrgThread>(node: AreaScoped, threads: readonly T[], byId: ReadonlyMap<string, AskTask>, facts: AskPointerFacts): { held: Map<string, ThreadAskedIn>; carried: CarriedResult[] } {
  const held = new Map<string, ThreadAskedIn>();
  const carried: CarriedResult[] = [];
  // Every read of the time goes through the clock (view-clock.ts), so a kept view can be checked at another time.
  const clock = facts.clock ?? clockAt(facts.nowMs ?? Date.now());
  const carry = !!facts.carry;
  if (!facts.threadsOf || !pairedThreads(threads, clock, carry).length) return { held, carried };
  const hold = (id: string, p: ThreadAskedIn): void => {
    const was = held.get(id);
    if (!was || rankOf(p) > rankOf(was)) held.set(id, p);
  };
  // Per task a paired thread names: every open thread of the node linked to it. The nearest of them
  // is the task's subject, whatever its state.
  const byTask = new Map<string, { task: AskTask; mine: Map<string, T> }>();
  for (const t of pairedThreads(threads, clock, carry)) {
    for (const task of ownThreadTasks(t, node, byId)) {
      const row = byTask.get(task.id) ?? { task, mine: new Map<string, T>() };
      row.mine.set(t.id, t);
      byTask.set(task.id, row);
    }
  }
  for (const t of threads) {
    if (t.closed) continue;
    for (const id of t.tasks ?? []) byTask.get(id)?.mine.set(t.id, t);
  }
  // The index keeps what the clock calls recent; it reads no time of its own (`now` unused with `keep`).
  const index = subjectIndex([{ task: { id: node.id, title: '' }, threads }], Number.NaN, { keep: (t) => clock.recent(t) });
  for (const { task, mine } of byTask.values()) {
    // Only his words newer than a result linked to this task can hold one: older threads are not scored.
    const oldest = [...mine.values()].filter((t) => clock.held(t)).map(lastWrittenAt).sort()[0];
    const open = task.phase !== 'COMPLETE' && task.status !== 'done';
    for (const x of facts.threadsOf(task.id) ?? []) {
      if (x.movedTo) continue;
      const asking = open && !x.closed && x.state === 'needs';
      // A result for him there outranks his answer there: it is news since.
      const result = carry && !x.closed && x.state === 'answered' && clock.shown(x);
      const answered = !asking && !result && oldest !== undefined && answeredThere(x) && hisLastAt(x) > oldest;
      const read = !asking && !answered && !result && carry && readThere(x);
      if (!asking && !answered && !result && !read) continue;
      const t = nearestCard(index, x.title, mine);
      if (!t) continue;
      const p: ThreadAskedIn = { task: task.id, title: task.title, ask: x.title, via: 'thread', thread: x.id };
      if (asking || answered) {
        // A result written before the task asked is not about its ask: it was in his view then and stays there.
        if (!clock.held(t) || !x.needsAt || lastWrittenAt(t) < x.needsAt) continue;
        if (asking) hold(t.id, p);
        else if (hisLastAt(x) > lastWrittenAt(t)) hold(t.id, { ...p, answered: true });
        continue;
      }
      // A result older than what the node wrote on its own thread is not news over it.
      if (lastWrittenAt(x) <= lastWrittenAt(t)) continue;
      if (!carryCandidate(t)) continue;
      if (result) {
        carried.push({ thread: x, task, carries: t.id });
        if (waitsBehind(t, lastWrittenAt(x), clock)) hold(t.id, { ...p, result: true });
      } else if (seenThereAt(x) > lastWrittenAt(t) && waitsBehind(t, seenThereAt(x), clock)) {
        hold(t.id, { ...p, result: true, answered: true });
      }
    }
  }
  return { held, carried };
}

/** The node's threads that wait behind a task's own thread (subjectPairs `held`), by thread id. Pure. */
export function heldResults<T extends OrgThread>(node: AreaScoped, threads: readonly T[], byId: ReadonlyMap<string, AskTask>, facts: AskPointerFacts): Map<string, ThreadAskedIn> {
  return subjectPairs(node, threads, byId, facts).held;
}

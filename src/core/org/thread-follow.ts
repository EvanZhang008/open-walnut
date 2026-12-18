/**
 * A thread goes with its work (2026-11-08, the user, after his research thread stayed on one VP's
 * Threads while another VP did the work: "why this is ehre ... shoidl be walnut vp"; then, translated:
 * once the task is moved under the other VP, "then you no longer need to monitor it"). One of his Threads
 * (threads-model.ts) belongs to the Org node whose team does its work. When the work leaves a node,
 * the thread leaves with it: his messages, the answers, its state, watch and links move to the other
 * node's Threads, saying where it came from, and the old node keeps a closed copy pointing there
 * (`moved`), so it stops following it. Both nodes are told in one line riding their next message.
 *
 * Every way a thread's ask can leave a node, and what moves it:
 *
 *   1. its work moves: a thread's tasks are now in another lead's team (a task moved to another
 *      project or under another task, a project put under another VP, a task the node handed to
 *      another team and linked): `planThreadFollows`, a state rule over the tasks and the threads,
 *      run by `startThreadFollow` on every task or threads change (debounced) and every few
 *      minutes, so any path that changes a task (any route, a sync pull, a bulk move) is covered;
 *   2. the node itself goes: a lead whose project another VP took over (org-tree.ts successorOf)
 *      hands every open thread to that VP;
 *   3. the node hands it on: task_send, org_send, task_start or task_create naming `thread` (and a
 *      task_send or task_start with `hands_on` to another team, for the threads that list that
 *      task): `handOffThread` (thread-handoff-run.ts), called by each route in HANDOFF_ROUTES once the send succeeded. A
 *      send or start that asks for work and names no thread lists the task on the one thread his
 *      waiting message is on (`asks`; thread-handoff.ts awaitingThreads), so his card carries the
 *      task either way. Listing it moves nothing then (only a task of the lead's own team is
 *      listed); a later hand-off or a task that changes teams still takes the thread along.
 *      With threads_hand_quoted on, a hand-off whose text quotes his waiting words lists the task
 *      on the threads they are on, guesses nothing beside, and the sender's turn end hands them
 *      on as if named when that turn left them to the task (thread-hand-quote-settle.ts);
 *   4. by hand: thread_move (POST /tasks/:id/threads/:thread/move).
 *
 * Main's threads never move by themselves (every team is under Main); Main moves one by handing it
 * on (3) or by thread_move (4). Only to an open lead: a thread never moves to Main by the state rule.
 * tests/core/org/thread-handoff-paths-guard.test.ts fails on a send, start or create route or op that
 * does not hand the thread on.
 */
import { log } from '../../logging/index.js';
import { withReadScope } from '../read-scope.js';
import { isRowId } from '../session-queue-store.js';
import type { Task } from '../types.js';
import { projectOrInbox, sameProject } from '../inbox-project.js';
import { leadsAlso, orgDisplayTitle, pickLead, pickMain, successorOf } from './org-tree.js';
import { isOpen, threadIdNow, type MoveEnd, type OrgThread, type ThreadMoveKind, type ThreadWriter } from './threads-model.js';
import { keepsThreads, threadsOnNow } from './keeps-threads.js';
import { oneIdNow } from './thread-one-id.js';
import { holdsHanded } from './thread-one-id-view.js';
import { marksOnly } from '../../lib/threads-change.js';

/** The task fields the rule reads. */
export type FollowTask = Pick<Task, 'id' | 'title' | 'org_role' | 'parent_task_id' | 'project' | 'org_leads' | 'phase' | 'status' | 'created_at' | 'org_name' | 'threads_on'>;

const openTask = (t: FollowTask | undefined): boolean => !!t && t.phase !== 'COMPLETE' && t.status !== 'done';
/** Main or a lead: an Org node (the follow rule and the hand-off move threads between these). */
export const isNode = (t: FollowTask | undefined): boolean => t?.org_role === 'main' || t?.org_role === 'lead';

export interface OrgPlaces {
  byId: ReadonlyMap<string, FollowTask>;
  /** The open lead answering for a project, if any. */
  leadOf: (project: string | undefined) => FollowTask | undefined;
  main: FollowTask | undefined;
  all: readonly FollowTask[];
}

export function orgPlaces(all: readonly FollowTask[]): OrgPlaces {
  const byId = new Map(all.map((t) => [t.id, t] as const));
  const openLeads = all.filter((t) => t.org_role === 'lead' && openTask(t));
  const main = pickMain(all.filter((t) => t.org_role === 'main' && openTask(t)) as Task[]);
  // '' is the Inbox, whose lead is found like any project's (pickLead compares by projectKey).
  return { byId, leadOf: (project) => pickLead(openLeads as Task[], projectOrInbox(project)), main, all };
}

/**
 * The Org node whose team does a task's work: the task itself when it is one, else its nearest
 * node above it in the parent chain (the order statusFollowersOf in sessions/status-push.ts
 * follows), else the lead of its top task's project, else Main. One exception: a task a lead filed
 * that now sits in a project another open lead answers for, and this lead does not, is that lead's
 * work (2026-11-08, the user: moving the task into a project under the other VP is the whole
 * handoff), though its parent link still names the lead that made it. The current project
 * assignment also wins when that same project was delegated to another VP.
 */
export function ownerNodeOf(task: FollowTask, p: OrgPlaces): FollowTask | undefined {
  if (isNode(task)) return task;
  let top = task;
  const seen = new Set([task.id]);
  for (let id = task.parent_task_id; id && !seen.has(id);) {
    seen.add(id);
    const parent = p.byId.get(id);
    if (!parent) break;
    if (isNode(parent)) {
      if (parent.org_role === 'lead') {
        const there = p.leadOf(top.project);
        if (there && there.id !== parent.id && (leadsAlso(there, top.project ?? '')
          || ![parent.project, ...(parent.org_leads ?? [])].some((project) => sameProject(project, top.project)))) return there;
      }
      return parent;
    }
    top = parent;
    id = parent.parent_task_id;
  }
  return p.leadOf(top.project) ?? p.main;
}

/**
 * Where a thread moved by hand to `target` lands (thread_move): the task itself when it keeps its
 * own Threads (an Org node, or a task with Threads on: keeps-threads.ts), else the node whose team
 * does its work. 2026-11-23: a thread moved to a subtask with Threads on landed on its VP, and the
 * move back was refused as already there.
 */
export function moveTargetOf(target: FollowTask, p: OrgPlaces): FollowTask | undefined {
  return keepsThreads(target) ? target : ownerNodeOf(target, p);
}

/** The node a hand-off from `from` to `target` sends a thread's work to. A task with Threads on is no Org node: none. */
export function handOffTo(from: FollowTask, target: FollowTask, p: OrgPlaces): FollowTask | undefined {
  return isNode(from) ? ownerNodeOf(target, p) : undefined;
}

/** The nodes a task reports up through: its owner, the VP leading that owner's project, Main. */
export function orgNodesAbove(task: FollowTask, p: OrgPlaces): Set<string> {
  const out = new Set<string>();
  const owner = ownerNodeOf(task, p);
  if (owner) {
    out.add(owner.id);
    if (owner.org_role === 'lead') {
      const vp = p.leadOf(owner.project);
      if (vp && leadsAlso(vp, owner.project ?? '')) out.add(vp.id);
    }
  }
  if (p.main) out.add(p.main.id);
  return out;
}

/** Where each of a thread's listed tasks does its work, as one key: `task=node,...` (ThreadMove.owners). */
export function ownersKey(taskIds: readonly string[] | undefined, p: OrgPlaces): string {
  return [...new Set(taskIds ?? [])].map((id) => {
    const t = p.byId.get(id);
    return `${id}=${t ? ownerNodeOf(t, p)?.id ?? '' : ''}`;
  }).sort().join(',');
}

/**
 * A thread handed on: did the work of a task it listed then move to another team since? Tasks
 * listed later do not count (the node holding it chose them; it hands the thread on itself), and a
 * thread handed with no task stays where it was handed.
 */
function workMovedSince(owners: string, p: OrgPlaces): boolean {
  return owners.split(',').filter(Boolean).some((pair) => {
    const [id, was] = pair.split('=');
    const t = p.byId.get(id);
    return !!t && (ownerNodeOf(t, p)?.id ?? '') !== was;
  });
}

/** Every task `tasks` lists was listed when the keep was made (its owners key names it). Pure. */
function keepCovers(owners: string, tasks: readonly string[] | undefined): boolean {
  const covered = new Set(owners.split(',').filter(Boolean).map((pair) => pair.split('=')[0]));
  return (tasks ?? []).every((id) => covered.has(id));
}

export interface PlannedMove {
  from: FollowTask;
  to: FollowTask;
  threadId: string;
  title: string;
  why: string;
}

const q = (s: string) => JSON.stringify(s);

/**
 * Pure: the threads whose work is now elsewhere. A lead's open thread moves to lead M when every
 * task it lists does its work in M's team and none in this lead's (a thread with no task, or with a
 * task still here, stays: the node still holds part of it); a lead another VP took over hands every
 * open thread to that VP. Main's threads stay; nothing moves to Main or to a closed lead.
 * `quoteHeld` (threads_hand_quoted on): a thread a quoted hand-off marked (OrgThread.handQuoted)
 * is left to its sender's turn end, which decides it as if named (thread-hand-quote-settle.ts):
 * listed by the send, it would otherwise go to the listed task's lead before the sender's reply
 * is read, and the move would drop the mark. One that settle kept (OrgThread.quoteKept) stays
 * too, until its tasks' work moves on since the keep, or it lists a task the keep did not cover.
 */
export function planThreadFollows(nodes: ReadonlyArray<{ node: FollowTask; threads: readonly OrgThread[] }>, p: OrgPlaces, opts: { quoteHeld?: boolean } = {}): PlannedMove[] {
  const moves: PlannedMove[] = [];
  for (const { node, threads } of nodes) {
    if (node.org_role !== 'lead') continue;
    const succ = successorOf(p.all.filter((t) => t.org_role === 'lead') as Task[], node as Task);
    for (const t of threads) {
      if (!isOpen(t)) continue;
      if (!openTask(node) && succ && openTask(succ) && succ.id !== node.id) {
        moves.push({ from: node, to: succ, threadId: t.id, title: t.title, why: `${orgDisplayTitle(node as Task)} handed its project over to ${orgDisplayTitle(succ as Task)}` });
        continue;
      }
      if (opts.quoteHeld && t.handQuoted?.length) continue;
      // Kept by a quoted hand-off's settle (the lead answered him itself, or quoted him to several
      // tasks): its tasks never pull it to their lead while their work is where it was then. A task
      // listed after the keep is the lead's new word: followed as before (review 2026-12-04, S2).
      if (opts.quoteHeld && t.quoteKept && keepCovers(t.quoteKept.owners, t.tasks) && !workMovedSince(t.quoteKept.owners, p)) continue;
      const listed = (t.tasks ?? []).map((id) => p.byId.get(id)).filter((x): x is FollowTask => !!x);
      if (!listed.length || listed.some((x) => orgNodesAbove(x, p).has(node.id))) continue;
      const owners = [...new Map(listed.map((x) => ownerNodeOf(x, p)).filter((o): o is FollowTask => !!o).map((o) => [o.id, o] as const)).values()];
      const to = owners.length === 1 ? owners[0] : undefined;
      if (!to || to.id === node.id || to.org_role !== 'lead' || !openTask(to)) continue;
      // Handed on on purpose (a node's hand-off, or by hand, once or through several nodes): its
      // tasks never pull it back while their work is where it was then; once that work moves on, it follows.
      const hand = t.movedFrom?.kind === 'hand' ? t.movedFrom : undefined;
      if (hand && (hand.owners !== undefined ? !workMovedSince(hand.owners, p) : hand.task === to.id)) continue;
      const toName = orgDisplayTitle(to as Task);
      moves.push({
        from: node, to, threadId: t.id, title: t.title,
        why: listed.length === 1 && listed[0].id !== to.id ? `its work ${q(listed[0].title)} is in ${toName}'s team` : `its work is with ${toName}`,
      });
    }
  }
  return moves;
}

/** A move's end as the thread records it. */
export function moveEnd(t: FollowTask): MoveEnd { return { task: t.id, title: orgDisplayTitle(t as Task) }; }

/** What the node a thread came to reads about it. */
const cameInLine = (move: { from: FollowTask; threadId: string; title: string; why: string }): string =>
  `Thread ${move.threadId} ${q(move.title)} moved to your Threads from ${orgDisplayTitle(move.from as Task)} (${move.from.id}), because ${move.why}: the user's messages and the answers came with it. It is yours now: keep it current with thread_update and answer him in it.`;

/**
 * The node a thread came to is told how a merge there ended, by the caller that made it
 * (thread-tree-merge.ts; the move itself told that node nothing, `tellTo: false`). Merged: the
 * line names the thread it is under now, never the id that is gone (2026-11-27, real use: the line
 * said "Thread <old id> ... is yours now", the task wrote that id for a day, and each line was
 * refused). Not merged after all: the plain line, the thread is open there under its own id. The
 * org off: nobody is told. Never throws.
 */
export async function tellMergedIn(move: { from: Task; to: string; threadId: string; title: string; why: string }, into: { id: string; title: string } | null): Promise<void> {
  try {
    const { isOrgEnabled } = await import('./org-enabled.js');
    if (!(await isOrgEnabled())) return;
    const { leadSession } = await import('./org-store.js');
    const { tellOrRide } = await import('../sessions/status-push.js');
    const session = await leadSession(move.to);
    if (!session) return;
    await tellOrRide(session.claudeSessionId, `thread-moved-in:${move.threadId}`, into
      ? `Thread ${move.threadId} ${q(move.title)} from ${orgDisplayTitle(move.from)} (${move.from.id}) was merged into your thread ${into.id} ${q(into.title)}: the user's messages and the answers on it are in ${into.id} now. Keep ${into.id} current and answer him in it; a line or call that names ${move.threadId} is read as ${into.id}.`
      : cameInLine(move));
  } catch (err) {
    log.task.warn('org threads: merge not told', { threadId: move.threadId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** One line for each node, riding its next message (never a wake). The org off: nobody is told. */
async function tellNodes(move: { from: FollowTask; to: FollowTask; threadId: string; title: string; why: string }, opts: { tellFrom: boolean; toLine?: string; tellTo?: boolean }): Promise<void> {
  try {
    const { isOrgEnabled } = await import('./org-enabled.js');
    // A task's own line (threads_one_id) is told with the org off too: a task with Threads on keeps them without it.
    if (opts.toLine === undefined && !(await isOrgEnabled())) return;
    const { leadSession } = await import('./org-store.js');
    const { tellOrRide } = await import('../sessions/status-push.js');
    const toName = orgDisplayTitle(move.to as Task);
    const toSession = await leadSession(move.to.id);
    // An empty `toLine`: the message that handed the work over already said it (thread-handoff.ts).
    // `tellTo: false`: the caller tells that node itself, once it knows how the move ended (tellMergedIn).
    if (toSession && opts.toLine !== '' && opts.tellTo !== false) {
      await tellOrRide(toSession.claudeSessionId, `thread-moved-in:${move.threadId}`, opts.toLine ?? cameInLine(move));
    }
    if (!opts.tellFrom) return;
    const fromSession = await leadSession(move.from.id);
    if (fromSession) {
      await tellOrRide(fromSession.claudeSessionId, `thread-moved-out:${move.threadId}`,
        `Thread ${move.threadId} ${q(move.title)} moved to ${toName} (${move.to.id}), because ${move.why}: it is closed on your Threads and you no longer follow it.`);
    }
  } catch (err) {
    log.task.warn('org threads: move not told', { threadId: move.threadId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * His Follow up on a moved thread reached the node it left (a card opened before the move): his
 * message goes to the node holding the thread now as his own message, words and pictures whole, filed
 * in that thread there, so that node answers it in its chat and the answer is read into the thread
 * (thread-answers.ts). `filed`: the store already filed it there under `key` (it moved between the
 * plan and the write), so the send finds it filed and files nothing again. With no session there, it is filed only. Never throws.
 */
export async function deliverMovedFollowUp(input: {
  node: string; threadId: string; title: string; message: string; key: string; from: string; filed: boolean;
  /** File it where the thread lives now and send nothing (its words reached a session already), at `at`. */
  fileOnly?: boolean; at?: string;
  /** With `fileOnly`: filed after the fact (threads-model.ts FileMessageInput.filedLate), its caller says. */
  filedLate?: boolean;
  /** The box of his card it was typed in (threads_box_input): it never reads more than that box there (reads-nothing.ts typedInBox). */
  box?: import('./thread-box-follow-up.js').BoxRef;
}): Promise<void> {
  const store = await import('./threads-store.js');
  const fileOnly = async (): Promise<void> => {
    if (input.filed) return;
    const { userWordsOf } = await import('./thread-capture.js');
    const words = userWordsOf(input.message, { inChat: true });
    // A filing only (its words reached a session already): not live from his card (threads-model.ts ThreadMessage.notLive),
    // and typed in the list of `from` (`via`, as thread-reply.ts writes): where the thread is a card of a
    // task below `from`, an answer he has not read keeps it listed there (review F4). Delivered and told.
    const at = input.at ?? new Date().toISOString();
    const typedIn = input.fileOnly ? { delivery: { state: 'delivered' as const, at, via: input.from, told: true } } : {};
    if (words) await store.fileThreadMessage(input.node, { text: words.text, images: words.images, via: 'follow-up', threadId: input.threadId, key: input.key, at, ...typedIn, ...(input.fileOnly ? { notLive: true as const } : {}), ...(input.fileOnly && input.filedLate ? { filedLate: {} } : {}), ...(input.box ? { re: input.box.re } : {}) });
  };
  if (input.fileOnly) {
    await fileOnly().catch((err) => log.task.warn('org threads: moved follow-up not filed', { threadId: input.threadId, node: input.node, error: err instanceof Error ? err.message : String(err) }));
    return;
  }
  // Where this follow-up's time went, logged when it ends, failed or not (sessions/send-steps.ts).
  const clock = (await import('../sessions/send-steps.js')).sendSteps('thread:follow', { log: 'task' });
  try {
    const { leadSession } = await import('./org-store.js');
    const s = await leadSession(input.node);
    clock.mark('lead');
    if (!s) { await fileOnly(); return; }
    const { prepareHintedSend } = await import('../hints/hint-send.js');
    const { sendMessageToSession } = await import('../session-message-queue.js');
    // Already filed (under `key`): the holder's own capture finds it filed and only says so.
    const prepared = await prepareHintedSend(s.claudeSessionId, s, input.message, { sentBy: 'person', threadId: input.threadId, threadKey: input.key, clock, ...(input.box ? { threadBox: input.box } : {}) });
    clock.mark('hints');
    // Under its key, the id it was filed under, so the row is that message (org/reply-queued.ts),
    // unless the key is a queue row's id already (a chat send's, hint-send.ts rowId: that row went to
    // the node it left too, and the same id is the same send again to the queue, which would read
    // this one as sent once that one ran): then a fresh id, placed by his words.
    const own = isRowId(input.key) ? {} : { messageId: input.key };
    await sendMessageToSession(s.claudeSessionId, prepared.displayText, { source: 'ui', taskId: input.node, enqueueMessage: prepared.enqueueText, hinted: true, ...own, clock });
    clock.mark('enqueue');
    await prepared.commit(s.claudeSessionId);
    clock.mark('commit');
  } catch (err) {
    log.task.warn('org threads: moved follow-up not delivered', { threadId: input.threadId, node: input.node, error: err instanceof Error ? err.message : String(err) });
    await fileOnly().catch(() => {});
  } finally {
    clock.done({ taskId: input.node, threadId: input.threadId });
  }
}

export async function runMove(move: PlannedMove, by: ThreadWriter, opts: { tellFrom: boolean; owners?: string; toLine?: string }, kind: ThreadMoveKind): Promise<OrgThread | null> {
  const { moveThread } = await import('./threads-store.js');
  try {
    const thread = await moveThread({ from: moveEnd(move.from), to: moveEnd(move.to), threadId: move.threadId, by, why: move.why, kind, ...(opts.owners !== undefined ? { owners: opts.owners } : {}) });
    log.task.info('org thread moved with its work', { threadId: move.threadId, from: move.from.id, to: move.to.id, why: move.why, by });
    await tellNodes(move, opts);
    return thread;
  } catch (err) {
    log.task.warn('org thread not moved', { threadId: move.threadId, from: move.from.id, to: move.to.id, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

async function readAllNodes(p: OrgPlaces): Promise<Array<{ node: FollowTask; threads: OrgThread[] }>> {
  const { listThreadNodes, readThreads } = await import('./threads-store.js');
  const out: Array<{ node: FollowTask; threads: OrgThread[] }> = [];
  for (const id of await listThreadNodes()) {
    const node = p.byId.get(id);
    if (!node || node.org_role !== 'lead') continue;
    const threads = (await readThreads(node.id)).threads.filter(isOpen);
    if (threads.length) out.push({ node, threads });
  }
  return out;
}

/** The ids whose change can move a thread: the tasks threads list and their ancestors (every node counts too). */
let watched = new Set<string>();

function watchSet(nodes: ReadonlyArray<{ threads: readonly OrgThread[] }>, p: OrgPlaces): Set<string> {
  const out = new Set<string>();
  for (const { threads } of nodes) {
    for (const t of threads) {
      for (const id of t.tasks ?? []) {
        const seen = new Set<string>();
        for (let cur: string | undefined = id; cur && !seen.has(cur); cur = p.byId.get(cur)?.parent_task_id) { seen.add(cur); out.add(cur); }
      }
    }
  }
  return out;
}

/** When the next Known thread is due to settle (thread-ack.ts settleKnown): the follow loop wakes then. */
let knownDueAt: number | undefined;
/** How long the follow loop waits before trying a due Known step again that is already past. */
const KNOWN_RETRY_MS = 30_000;

/**
 * One pass of the state rule over every lead's open threads. Returns how many moved. `now`: the
 * clock the Known threads are settled by (the test seam). One read (core/read-scope.ts): its steps
 * read every node's threads, most of them each node (the quoted marks, the leads, the Known
 * threads), and each node's file is stat'd once in it, every node's at once at its start.
 */
export function runThreadFollowPass(opts: { now?: number } = {}): Promise<number> {
  return withReadScope(() => followPass(opts));
}

async function followPass(opts: { now?: number }): Promise<number> {
  const { isFollower } = await import('../server-role.js');
  // Threads off as a whole (the experiment threads): no thread moves, and none is read for it.
  if (isFollower() || !threadsOnNow()) return 0;
  const store = await import('./threads-store.js');
  await store.prefetchThreadReads(await store.listThreadNodes());
  const { orgTaskView } = await import('./org-store.js');
  // threads_hand_quoted: a quoted hand-off mark no turn end or answered check settled (a restart, a
  // crash) is dropped first, moving nothing (no verdict, no move), so the plan below reads what it
  // left; younger marks hold their threads.
  let n = await (await import('./thread-hand-quote-settle.js')).dropStaleQuoted(opts.now ?? Date.now()).catch(() => 0);
  const quoteHeld = await (await import('./thread-hand-quote.js')).handQuotedOn();
  const p = orgPlaces(await orgTaskView());
  const nodes = await readAllNodes(p);
  // Known threads (thread-known.ts): their tasks are watched too; the node hears once when their
  // waits end, and Walnut settles the ones it left.
  const ack = await import('./thread-ack.js');
  const acked = await ack.ackedThreads();
  watched = watchSet([...nodes, ...acked], p);
  for (const move of planThreadFollows(nodes, p, { quoteHeld })) if (await runMove(move, 'agent', { tellFrom: true }, 'work')) n++;
  // threads_one_id: a thread handed to a task that finished while it waits on him goes back with its work.
  n += await (await import('./thread-one-id-view.js')).returnFinishedAsks(p).catch(() => 0);
  knownDueAt = undefined;
  // Judged against every task, as at his ack (orgTasks leaves test-run tasks out, which would read as done).
  const all = await (await import('../task-manager.js')).taskStoreSnapshot();
  await ack.settleKnown(acked, ack.openTasksOf(all), opts.now)
    .then((r) => { knownDueAt = r.nextAt; })
    .catch((err) => log.task.warn('org threads: known threads not settled', { error: err instanceof Error ? err.message : String(err) }));
  // threads_complete_task_closes: a task completed a day ago, its answered threads close into Done (never throws).
  await (await import('./thread-complete-close-run.js')).closeCompletedTaskThreads(all, opts.now);
  return n;
}

/**
 * Move one thread by hand (thread_move): to the node `to` names (a node's task id, a task that
 * keeps its own Threads, a task whose team's node takes it, a project or a VP's name), from any
 * task that keeps Threads (moveTargetOf).
 */
export async function moveThreadTo(input: { from: Task; threadId: string; to: string; by: ThreadWriter; why?: string; tellTo?: boolean }): Promise<{ thread: OrgThread; to: MoveEnd }> {
  const { orgTasks, resolveOrgContact } = await import('./org-store.js');
  const { ThreadError } = await import('./threads-model.js');
  const p = orgPlaces(await orgTasks());
  const want = input.to.trim();
  let target: FollowTask | undefined;
  if (want.length >= 6) {
    const { matchIdRef } = await import('../../lib/id-ref.js');
    const named = matchIdRef(p.byId.values(), want);
    if (named.length === 1) target = named[0];
  }
  if (!target) target = (await resolveOrgContact(want).catch(() => null))?.task;
  if (!target) throw new ThreadError('bad_input', 404, `No node, task, project or VP named "${want}". Read org_get for the nodes.`);
  const to = moveTargetOf(p.byId.get(target.id) ?? target, p);
  if (!to) throw new ThreadError('bad_input', 404, `"${want}" is in no team Walnut can find.`);
  if (to.id === input.from.id) throw new ThreadError('same_node', 409, `Thread ${input.threadId} is already on ${orgDisplayTitle(to as Task)}'s Threads.`);
  if (!openTask(to)) throw new ThreadError('bad_input', 409, `${orgDisplayTitle(to as Task)} is closed: a thread moves only to an open node.`);
  const from = p.byId.get(input.from.id) ?? input.from;
  const why = input.why?.trim() || `${input.by === 'human' ? 'the user' : orgDisplayTitle(from as Task)} moved it there`;
  const { moveThread, readThreads } = await import('./threads-store.js');
  const held = (await readThreads(from.id)).threads.find((t) => t.id === input.threadId);
  // A node handing its own thread on by hand: a reply of that turn filed under his waiting message is
  // holding words, as a named hand-off's (review 2026-12-04, S3). His own move holds nothing of the node's.
  if (input.by === `task:${from.id}` && held) await (await import('./thread-handoff-run.js')).holdForHandOff({ fromId: from.id, t: held, to: [to.id] });
  const thread = await moveThread({ from: moveEnd(from), to: moveEnd(to), threadId: input.threadId, by: input.by, why, kind: 'hand', owners: ownersKey(held?.tasks, p) });
  log.task.info('org thread moved by hand', { threadId: input.threadId, from: from.id, to: to.id, by: input.by });
  await tellNodes({ from, to, threadId: input.threadId, title: thread.title, why }, { tellFrom: input.by === 'human', ...(input.tellTo === false ? { tellTo: false } : {}) });
  return { thread, to: moveEnd(to) };
}

const DEBOUNCE_MS = 5_000;
const SCAN_MS = 10 * 60_000;

/** The running follow loop's test seams (startThreadFollow), null while none runs. */
let loopSeams: { settle: () => Promise<void>; hold: () => () => void } | null = null;

/**
 * Tests: run the follow loop's waiting pass now and resolve once no pass waits or runs, so a test
 * reads a move whole (the copy in, the source closed, both nodes told: moveThread, then tellNodes)
 * on the loop's own work, never on the debounce's clock or on its first step.
 */
export async function settleThreadFollowForTest(): Promise<void> {
  await loopSeams?.settle();
}

/**
 * Tests: the follow loop starts no pass until the returned release (a pass asked for meanwhile runs
 * then), so a test's own hand-off is not raced by the pass its change set off.
 */
export function holdThreadFollowForTest(): () => void {
  return loopSeams?.hold() ?? (() => {});
}

/**
 * The primary runs the state rule on every change that can move a thread (a task a thread lists, or
 * one above it; any Org node; a node's threads; a bulk change) and every SCAN_MS, one pass at a time.
 * `WALNUT_THREAD_FOLLOW=0` turns it off.
 */
export function startThreadFollow(opts: { debounceMs?: number; firstMs?: number } = {}): { stop: () => void } {
  if (process.env.WALNUT_THREAD_FOLLOW === '0') return { stop: () => {} };
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let again = false;
  /** The pass running now (settleThreadFollowForTest waits for it). */
  let current: Promise<void> | null = null;
  /** Holds of a test (holdThreadFollowForTest), and whether a pass was asked for under them. */
  let held = 0;
  let heldPass = false;
  const debounce = opts.debounceMs ?? DEBOUNCE_MS;
  const nodeKeys = new Map<string, string>();
  const pass = async (): Promise<void> => {
    if (stopped) return;
    if (held > 0) { heldPass = true; return; }
    if (running) { again = true; return; }
    running = true;
    current = (async () => {
      try { await runThreadFollowPass(); } catch (err) {
        log.task.warn('org threads: follow pass failed', { error: err instanceof Error ? err.message : String(err) });
      } finally {
        running = false;
        current = null;
        if (again && !stopped) { again = false; schedule(); }
        knownAt();
      }
    })();
    await current;
  };
  // A Known thread settles KNOWN_CLOSE_MS after its waits end: a pass then, not up to SCAN_MS later.
  let knownTimer: ReturnType<typeof setTimeout> | null = null;
  const knownAt = (): void => {
    if (knownTimer) { clearTimeout(knownTimer); knownTimer = null; }
    if (stopped || knownDueAt === undefined) return;
    // Never a tight loop: a due time already past (a write the pass could not make) waits KNOWN_RETRY_MS.
    const wait = knownDueAt - Date.now();
    knownTimer = setTimeout(() => { knownTimer = null; void pass(); }, Math.min(wait > 0 ? wait + 1_000 : KNOWN_RETRY_MS, SCAN_MS));
    knownTimer.unref?.();
  };
  const schedule = (): void => {
    if (stopped || timer) return;
    timer = setTimeout(() => { timer = null; void pass(); }, debounce);
    timer.unref?.();
  };
  void (async () => {
    const { bus, EventNames } = await import('../event-bus.js');
    if (stopped) return;
    bus.subscribe('org-thread-follow', (event) => {
      const d = event.data as { task?: FollowTask | null; taskIds?: string[]; kind?: string } | undefined;
      if (event.name === EventNames.ORG_THREADS_CHANGED) {
        // Its own moves and answers read from a chat change no task list, nor a turn's marks (lib/threads-change.ts).
        if (d?.kind !== 'moved' && d?.kind !== 'answered' && d?.kind !== 'below' && !marksOnly(d)) schedule();
        return;
      }
      const task = d?.task;
      if (!task) { schedule(); return; }
      if (oneIdNow() && task.phase === 'COMPLETE' && holdsHanded(task.id)) { schedule(); return; }
      if (isNode(task)) {
        // A node's own turns update it all the time: only what it leads, or its closing, can move a thread.
        const key = `${task.project ?? ''}|${(task.org_leads ?? []).join(',')}|${task.phase ?? ''}|${task.org_role ?? ''}`;
        if (nodeKeys.get(task.id) !== key) { nodeKeys.set(task.id, key); schedule(); }
        return;
      }
      if (watched.has(task.id) || d?.taskIds?.some((id) => watched.has(id))) schedule();
    }, { global: true, interest: [EventNames.TASK_CREATED, EventNames.TASK_UPDATED, EventNames.TASK_COMPLETED, EventNames.ORG_THREADS_CHANGED] });
  })();
  const scan = setInterval(() => { void pass(); }, SCAN_MS);
  scan.unref?.();
  const first = setTimeout(() => { void pass(); }, opts.firstMs ?? 30_000);
  first.unref?.();
  const seams = {
    settle: async (): Promise<void> => {
      // A pass a change asked for meanwhile is run too; a bounded number of rounds, as settleUserStatusSync.
      for (let i = 0; i < 8; i++) {
        if (timer && held === 0) { clearTimeout(timer); timer = null; void pass(); }
        if (current) { await current; continue; }
        if (!timer || held > 0) return;
      }
    },
    hold: (): (() => void) => {
      held++;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        if (--held === 0 && heldPass) { heldPass = false; schedule(); }
      };
    },
  };
  loopSeams = seams;
  return {
    stop: () => {
      stopped = true;
      if (loopSeams === seams) loopSeams = null;
      clearInterval(scan);
      clearTimeout(first);
      if (timer) clearTimeout(timer);
      if (knownTimer) clearTimeout(knownTimer);
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe('org-thread-follow'));
    },
  };
}

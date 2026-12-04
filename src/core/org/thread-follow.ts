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
 *      task): `handOffThread`, called by each route in HANDOFF_ROUTES once the send succeeded. A
 *      send or start that asks for work and names no thread lists the task on the one thread his
 *      waiting message is on (`asks`; thread-handoff.ts awaitingThreads), so his card carries the
 *      task either way. Listing it moves nothing then (only a task of the lead's own team is
 *      listed); a later hand-off or a task that changes teams still takes the thread along.
 *      With threads_hand_quoted on, a hand-off whose text quotes his waiting words whole takes
 *      the threads they are on as if named (thread-hand-quote.ts), and guesses nothing beside;
 *   4. by hand: thread_move (POST /tasks/:id/threads/:thread/move).
 *
 * Main's threads never move by themselves (every team is under Main); Main moves one by handing it
 * on (3) or by thread_move (4). Only to an open lead: a thread never moves to Main by the state rule.
 * tests/core/org/thread-handoff-paths-guard.test.ts fails on a send, start or create route or op that
 * does not hand the thread on.
 */
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { projectOrInbox, sameProject } from '../inbox-project.js';
import { leadsAlso, orgDisplayTitle, pickLead, pickMain, successorOf } from './org-tree.js';
import { isOpen, threadIdNow, type MoveEnd, type OrgThread, type ThreadMoveKind, type ThreadWriter } from './threads-model.js';
import { keepsThreads } from './keeps-threads.js';
import { oneIdNow, oneIdOn, sameIdTaskLine, stayWords } from './thread-one-id.js';
import { holdsHanded } from './thread-one-id-view.js';
import { AWAITING_NAMED_MAX, awaitingThreads, handOffParties, sameIdDecision, type HandOffResult } from './thread-handoff.js';

export { handOffLine, type HandOffResult } from './thread-handoff.js';

/** Every route that hands work to another task, and so may hand a thread on with it (guard test). */
export const HANDOFF_ROUTES = [
  { method: 'POST', path: '/messages', file: 'src/web/routes/messages-v1.ts' },
  { method: 'POST', path: '/tasks/:id/start', file: 'src/web/routes/task-v1.ts' },
  { method: 'POST', path: '/tasks', file: 'src/web/routes/api-v1.ts' },
] as const;

/** The task fields the rule reads. */
export type FollowTask = Pick<Task, 'id' | 'title' | 'org_role' | 'parent_task_id' | 'project' | 'org_leads' | 'phase' | 'status' | 'created_at' | 'org_name' | 'threads_on'>;

const openTask = (t: FollowTask | undefined): boolean => !!t && t.phase !== 'COMPLETE' && t.status !== 'done';
const isNode = (t: FollowTask | undefined): boolean => t?.org_role === 'main' || t?.org_role === 'lead';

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
 */
export function planThreadFollows(nodes: ReadonlyArray<{ node: FollowTask; threads: readonly OrgThread[] }>, p: OrgPlaces): PlannedMove[] {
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

function end(t: FollowTask): MoveEnd { return { task: t.id, title: orgDisplayTitle(t as Task) }; }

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
}): Promise<void> {
  const store = await import('./threads-store.js');
  const fileOnly = async (): Promise<void> => {
    if (input.filed) return;
    const { userWordsOf } = await import('./thread-capture.js');
    const words = userWordsOf(input.message, { inChat: true });
    if (words) await store.fileThreadMessage(input.node, { text: words.text, images: words.images, via: 'follow-up', threadId: input.threadId, key: input.key, at: input.at ?? new Date().toISOString(), ...(input.fileOnly && input.filedLate ? { filedLate: {} } : {}) });
  };
  if (input.fileOnly) {
    await fileOnly().catch((err) => log.task.warn('org threads: moved follow-up not filed', { threadId: input.threadId, node: input.node, error: err instanceof Error ? err.message : String(err) }));
    return;
  }
  try {
    const { leadSession } = await import('./org-store.js');
    const s = await leadSession(input.node);
    if (!s) { await fileOnly(); return; }
    const { prepareHintedSend } = await import('../hints/hint-send.js');
    const { sendMessageToSession } = await import('../session-message-queue.js');
    // Already filed (under `key`): the holder's own capture finds it filed and only says so.
    const prepared = await prepareHintedSend(s.claudeSessionId, s, input.message, { sentBy: 'person', threadId: input.threadId, threadKey: input.key });
    await sendMessageToSession(s.claudeSessionId, prepared.displayText, { source: 'ui', taskId: input.node, enqueueMessage: prepared.enqueueText, hinted: true });
    await prepared.commit(s.claudeSessionId);
  } catch (err) {
    log.task.warn('org threads: moved follow-up not delivered', { threadId: input.threadId, node: input.node, error: err instanceof Error ? err.message : String(err) });
    await fileOnly().catch(() => {});
  }
}

export async function runMove(move: PlannedMove, by: ThreadWriter, opts: { tellFrom: boolean; owners?: string; toLine?: string }, kind: ThreadMoveKind): Promise<OrgThread | null> {
  const { moveThread } = await import('./threads-store.js');
  try {
    const thread = await moveThread({ from: end(move.from), to: end(move.to), threadId: move.threadId, by, why: move.why, kind, ...(opts.owners !== undefined ? { owners: opts.owners } : {}) });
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
 * clock the Known threads are settled by (the test seam).
 */
export async function runThreadFollowPass(opts: { now?: number } = {}): Promise<number> {
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return 0;
  const { orgTaskView } = await import('./org-store.js');
  const p = orgPlaces(await orgTaskView());
  const nodes = await readAllNodes(p);
  // Known threads (thread-known.ts): their tasks are watched too; the node hears once when their
  // waits end, and Walnut settles the ones it left.
  const ack = await import('./thread-ack.js');
  const acked = await ack.ackedThreads();
  watched = watchSet([...nodes, ...acked], p);
  let n = 0;
  for (const move of planThreadFollows(nodes, p)) if (await runMove(move, 'agent', { tellFrom: true }, 'work')) n++;
  // threads_one_id: a thread handed to a task that finished while it waits on him goes back with its work.
  n += await (await import('./thread-one-id-view.js')).returnFinishedAsks(p).catch(() => 0);
  // threads_hand_quoted: a quoted hand-off whose sender's turn ended with no turn-end hook (a restart, a crash).
  n += await (await import('./thread-hand-quote-settle.js')).settleStaleQuoted(opts.now ?? Date.now()).catch(() => 0);
  knownDueAt = undefined;
  // Judged against every task, as at his ack (orgTasks leaves test-run tasks out, which would read as done).
  const { taskStoreSnapshot } = await import('../task-manager.js');
  await ack.settleKnown(acked, ack.openTasksOf(await taskStoreSnapshot()), opts.now)
    .then((r) => { knownDueAt = r.nextAt; })
    .catch((err) => log.task.warn('org threads: known threads not settled', { error: err instanceof Error ? err.message : String(err) }));
  return n;
}

/**
 * A node handed work to task `target` (a send, a start, a create). With `threadId`, that thread of
 * the caller's goes with it: to the target's node when that is another node, else it only lists the
 * target. With `handsOn` (a request handed on), the caller's open threads that list the target go to
 * its node when that is another lead. `told`: threads whose line the handing message carried
 * (thread-handoff.ts). `asks`: the send or start asks the target for work (it expects a reply, or
 * starts its session); with no thread named, the threads his waiting messages are on list the
 * target (linkAwaiting). `text`: the words handed on; with no thread named, each thread of the
 * caller's whose waiting words of his it quotes (experiment threads_hand_quoted,
 * thread-hand-quote.ts) lists the target and is marked, nothing is guessed beside it, and the
 * caller's turn end decides whether it goes on as if named (thread-hand-quote-settle.ts).
 * `quoted`: those threads as the check before the send found them (sameIdLineBeforeSend), so both
 * read one answer; absent, they are read here. Null when nothing was asked of a thread. Never throws.
 */
export async function handOffThread(input: { callerSid?: string; target: string; threadId?: string; handsOn?: boolean; told?: readonly string[]; asks?: boolean; text?: string; quoted?: ReadonlyArray<{ thread: string; messages: string[] }> }): Promise<HandOffResult | null> {
  if (!input.threadId && !input.handsOn && !input.asks) return null;
  try {
    const refuse = (why: string): HandOffResult | null => (input.threadId ? { moved: [], linked: [], refused: why } : null);
    const parties = await handOffParties(input.callerSid, input.target);
    if ('refused' in parties) return refuse(parties.refused);
    const { from, target, p } = parties;
    const store = await import('./threads-store.js');
    const mine = (await store.readThreads(from.id)).threads;
    const open = mine.filter(isOpen);
    // The thread the caller named as it is here now: an id a merge put under another thread names that one.
    const now = (id: string) => threadIdNow({ threads: mine }, id);
    const named = input.threadId ? now(input.threadId) : undefined;
    const told = input.told?.map(now);
    const picked = named
      ? open.filter((t) => t.id === named)
      : input.handsOn ? open.filter((t) => (t.tasks ?? []).includes(target.id)) : [];
    const gone = named && !picked.length ? mine.find((t) => t.id === named)?.movedTo : undefined;
    if (input.threadId && !picked.length) return refuse(gone ? `Thread ${input.threadId} is on ${gone.title}'s Threads already (${gone.task}): it was handed on before, so it stays there.` : `No open thread ${input.threadId} on your Threads: none was handed on.`);
    const to = handOffTo(from, target, p);
    const writer: ThreadWriter = `task:${from.id}`;
    const out: HandOffResult = { moved: [], linked: [] };
    const oneId = !!input.threadId && await oneIdOn();
    // A thread named, or listing the task a request was handed on to, was given away on purpose: a
    // reply of this turn filed under his message waiting there is holding words, not his answer
    // (thread-handed-on.ts). Never the guessed link below (linkAwaiting), nor a quoted thread
    // before the turn end: each keeps its chip only.
    const { noteHandedOn } = await import('./thread-handed-on.js');
    for (const t of picked) noteHandedOn(t, [target.id]);
    for (const t of picked) await handOne({ from, target, p, to, writer, oneId, named: !!named, ...(told ? { told } : {}) }, t, out);
    // threads_hand_quoted: none named, and the send or start hands work on with his words quoted.
    const quoted = !named && (input.asks || input.handsOn) ? await quotedHere(input, mine, open, target.id) : [];
    if (quoted.length) await listByQuote({ from, target, to, writer, sid: input.callerSid, out }, quoted);
    // His quoted words said which thread the work is for: nothing is guessed beside them.
    if (!input.threadId && input.asks && !quoted.length) await linkAwaiting({ from, target, p, mine, writer, out });
    return out.moved.length || out.linked.length || out.unnamed ? out : null;
  } catch (err) {
    log.task.warn('org threads: hand-off failed', { target: input.target, threadId: input.threadId, error: err instanceof Error ? err.message : String(err) });
    return input.threadId ? { moved: [], linked: [], refused: `The thread was not handed on: ${err instanceof Error ? err.message : String(err)}` } : null;
  }
}

/** What one thread's hand-off knows: who hands it, to whom, where its work is, and whether it was named. */
export interface HandOneContext {
  from: FollowTask;
  target: FollowTask;
  p: OrgPlaces;
  /** The node the target's work is in (handOffTo). */
  to: FollowTask | undefined;
  writer: ThreadWriter;
  /** threads_one_id is on for this thread. */
  oneId: boolean;
  /** Named (or settled from his quoted words): it moves wherever its work went; else only to another lead. */
  named: boolean;
  /** Threads whose line the handing message carried. */
  told?: readonly string[];
  /** Tell the caller too (a hand-off it did not name: the quoted one settled at its turn end). */
  tellFrom?: boolean;
}

/**
 * The named path for one thread: to the target itself under its id (threads_one_id, sameIdDecision),
 * else listed on it, and moved to the target's node when that is another node. The one place a
 * hand-off moves a thread: handOffThread for a named thread or hands_on, and the turn end of a
 * quoted one (thread-hand-quote-settle.ts).
 */
export async function handOne(c: HandOneContext, t: OrgThread, out: HandOffResult): Promise<void> {
  const { from, target, p, to, writer } = c;
  const store = await import('./threads-store.js');
  const why = `${orgDisplayTitle(from as Task)} handed it to ${q(target.title)}`;
  const tellFrom = c.tellFrom === true;
  // threads_one_id: a thread named for a task of the caller's own team that keeps Threads goes to that task, same id.
  const same = c.oneId && c.named ? sameIdDecision({ from, target, thread: t, to, p }) : null;
  const toLine = c.told?.includes(t.id) ? '' : sameIdTaskLine(t.id, t.title);
  if (same?.move && await runMove({ from, to: target, threadId: t.id, title: t.title, why }, writer, { tellFrom, owners: ownersKey(t.tasks, p), toLine }, 'hand')) {
    out.moved.push({ id: t.id, title: t.title, to: end(target), same_card: true });
    return;
  }
  const stays = stayWords(same);
  const link = () => { out.linked.push({ id: t.id, title: t.title, ...(stays ? { stays } : {}) }); };
  // The thread lists the task it went to (a node needs no chip of itself).
  if (to?.id !== target.id && !(t.tasks ?? []).includes(target.id)) {
    await store.patchThread(from.id, t.id, { add_tasks: [target.id] }, writer).catch(() => {});
  }
  if (!to || to.id === from.id || !openTask(to)) { link(); return; }
  // hands_on alone moves it only to another lead's team; a thread named moves wherever its work went.
  if (!c.named && to.org_role !== 'lead') { link(); return; }
  const tasks = (t.tasks ?? []).includes(target.id) || to?.id === target.id ? t.tasks : [...(t.tasks ?? []), target.id];
  const moved = await runMove({ from, to, threadId: t.id, title: t.title, why }, writer, { tellFrom, owners: ownersKey(tasks, p) }, 'hand');
  if (moved) out.moved.push({ id: t.id, title: t.title, to: end(to) });
}

/** The caller's open threads the handed text quotes his waiting words from: the check before the send's answer when it gave one. */
async function quotedHere(input: { text?: string; quoted?: ReadonlyArray<{ thread: string; messages: string[] }> }, mine: readonly OrgThread[], open: readonly OrgThread[], target: string): Promise<Array<{ thread: OrgThread; messages: string[] }>> {
  if (input.quoted) {
    // Read once before the send: a thread that moved, closed or came to list the target since is skipped quietly.
    return input.quoted.map((q) => ({ thread: open.find((t) => t.id === q.thread && !(t.tasks ?? []).includes(target)), messages: q.messages }))
      .filter((x): x is { thread: OrgThread; messages: string[] } => !!x.thread && x.messages.length > 0);
  }
  return input.text ? (await import('./thread-hand-quote.js')).quotedNow(mine, input.text, target) : [];
}

/**
 * threads_hand_quoted at the send: each thread his quoted words are on lists the target (a node
 * needs no chip of itself) and is marked, so the caller's turn end settles it
 * (thread-hand-quote-settle.ts). Nothing moves here: the caller's own reply of this turn is read first.
 */
async function listByQuote(c: { from: FollowTask; target: FollowTask; to: FollowTask | undefined; writer: ThreadWriter; sid?: string; out: HandOffResult }, quoted: ReadonlyArray<{ thread: OrgThread; messages: string[] }>): Promise<void> {
  const store = await import('./threads-store.js');
  const at = new Date().toISOString();
  for (const { thread: t, messages } of quoted) {
    if (c.to?.id !== c.target.id) await store.patchThread(c.from.id, t.id, { add_tasks: [c.target.id] }, c.writer).catch(() => {});
    await store.noteHandQuoted(c.from.id, t.id, { task: c.target.id, at, messages, ...(c.sid ? { sid: c.sid } : {}) }).catch(() => {});
    c.out.linked.push({ id: t.id, title: t.title, quoted: true });
  }
  // One row per hand-off that listed a thread by his quoted words: ids only, never the words.
  log.task.info('org threads: work handed on, thread listed from his quoted words', { taskId: c.from.id, target: c.target.id, taken: quoted.map((x) => x.thread.id), byQuote: true });
}

/**
 * Work handed on with no thread named: the thread the node is answering him on now (awaitingThreads)
 * lists the task it went to, so his card carries who has it. Only the plain case is listed by
 * itself: one thread waiting (with two, each would list the other's task), a task that is no Org
 * node (a node never completes, so a thread listing one would never end: thread-ended.ts; a thread
 * goes to a node whole), and, for a lead, a task of its own team (a lead's thread goes where its
 * listed tasks work, planThreadFollows: listing one moves nothing then). Anything else is named in
 * the outcome with the call that does it (`unnamed`).
 */
async function linkAwaiting(input: { from: FollowTask; target: FollowTask; p: OrgPlaces; mine: readonly OrgThread[]; writer: ThreadWriter; out: HandOffResult }): Promise<void> {
  const { from, target, p, out } = input;
  const done = new Set([...out.moved, ...out.linked].map((x) => x.id));
  const awaiting = awaitingThreads(input.mine, Date.now()).filter((t) => !done.has(t.id) && !(t.tasks ?? []).includes(target.id));
  if (!awaiting.length) return;
  const ownTeam = from.org_role !== 'lead' || orgNodesAbove(target, p).has(from.id);
  const why = isNode(target) ? 'node' : awaiting.length > 1 ? 'several' : ownTeam ? '' : 'other_team';
  if (why) {
    const shown = awaiting.slice(0, AWAITING_NAMED_MAX);
    out.unnamed = {
      task: target.id, threads: shown.map((t) => ({ id: t.id, title: t.title })),
      ...(awaiting.length > shown.length ? { more: awaiting.length - shown.length } : {}), ...(why === 'node' ? { node: true as const } : {}),
    };
    log.task.info('org threads: work handed on, no thread named, none listed', { taskId: from.id, target: target.id, awaiting: awaiting.map((t) => t.id), why });
    return;
  }
  const [t] = awaiting;
  const store = await import('./threads-store.js');
  const listed = await store.patchThread(from.id, t.id, { add_tasks: [target.id] }, input.writer).then(() => true).catch(() => false);
  if (!listed) return;
  out.linked.push({ id: t.id, title: t.title, guessed: { was: t.tasks ?? [] } });
  log.task.info('org threads: work handed on, no thread named, listed', { taskId: from.id, target: target.id, thread: t.id });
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
  const listed = (await readThreads(from.id)).threads.find((t) => t.id === input.threadId)?.tasks;
  const thread = await moveThread({ from: end(from), to: end(to), threadId: input.threadId, by: input.by, why, kind: 'hand', owners: ownersKey(listed, p) });
  log.task.info('org thread moved by hand', { threadId: input.threadId, from: from.id, to: to.id, by: input.by });
  await tellNodes({ from, to, threadId: input.threadId, title: thread.title, why }, { tellFrom: input.by === 'human', ...(input.tellTo === false ? { tellTo: false } : {}) });
  return { thread, to: end(to) };
}

const DEBOUNCE_MS = 5_000;
const SCAN_MS = 10 * 60_000;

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
  const debounce = opts.debounceMs ?? DEBOUNCE_MS;
  const nodeKeys = new Map<string, string>();
  const pass = async (): Promise<void> => {
    if (stopped) return;
    if (running) { again = true; return; }
    running = true;
    try { await runThreadFollowPass(); } catch (err) {
      log.task.warn('org threads: follow pass failed', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      running = false;
      if (again && !stopped) { again = false; schedule(); }
      knownAt();
    }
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
        // Its own moves and answers read from a chat change no task list.
        if (d?.kind !== 'moved' && d?.kind !== 'answered' && d?.kind !== 'below') schedule();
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
  return {
    stop: () => {
      stopped = true;
      clearInterval(scan);
      clearTimeout(first);
      if (timer) clearTimeout(timer);
      if (knownTimer) clearTimeout(knownTimer);
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe('org-thread-follow'));
    },
  };
}

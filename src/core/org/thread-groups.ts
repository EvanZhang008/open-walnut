/**
 * The groups of a node's Threads (experiment brief_off, org/brief-off.ts): his Threads by group
 * take the Brief's place, and a Board card's status reads its task's threads the same way. One rule
 * for the server (GET /api/v1/thread-states), the web (@open-walnut/thread-groups) and the phone's
 * port (ios-native OrgThreadModel). Pure.
 *
 * The counts of a node's Threads come from the same groups (threadsForHim, threadCounts): every
 * number, badge and red line counts only the threads drawn in Needs you (a decision, or a result
 * that waits on the card for him to read). A thread's task being at work moves it between Working and Waiting only, so
 * the counts never take the `working` lookup (tests/core/org/thread-groups-working.test.ts).
 */
import { changedForHimAt, choiceLeftUnread, decidesHere, hasUnreadReply, inOneRead, listedForHim, nodeShared, orderedForHim, snoozedNow, watchingOf, watchedNow, type ThreadCounts, type ViewThread } from './thread-view.js';
import { STATUS5_WORDS } from './status-words.js';
import { inAcknowledged, isKnown, placedSinceAck, resultOver } from './thread-known.js';
import { doneGroupShown, doneKind } from './thread-done-kind.js';
import { atWork, backingNode, nodeWorks, withTasks, workingByTaskOn, type WorkingTasks } from './thread-at-work.js';
import { questionOwed, threadStatus, type Status5Thread } from './thread-status5.js';
import { statusReads } from './reads-nothing.js';
import type { ThreadEntered } from './thread-entered.js';
import { asksDecision, type AskingThread } from './undecided.js';
import { waitingDecision } from './waiting-decision.js';

// The web reads a thread he acknowledged at work (isKnown) through this module (@open-walnut/thread-groups), the one it groups by.
// It reads which items a thread holds here too (thread-holds.ts), the server's rule for the same.
export { HELD_BY_THREAD, holderOf, type HoldingThread } from './thread-holds.js';
export { ackCardLine, backFromKnown, inAcknowledged, isKnown, placedSinceAck, resultOver, type AckPlaced, type AckWaits } from './thread-known.js';
// The finished kind's rule and whether a side draws its group, for the web through this module too (thread-done-kind.ts).
export { DONE_DAY_MS, doneForNothing, doneGroupShown, doneKind, drawDoneGroup } from './thread-done-kind.js';
// A thread whose task is working is drawn in Working (experiment threads_working_by_task, thread-at-work.ts).
export { atWork, backingNode, handedWorkOf, nodeWorks, setHandedWorkRead, setWorkingByTaskRead, threadTaskIds, withTasks, workingByTaskOn, workingTaskIds, type HandedWorkOf, type WorkingTasks } from './thread-at-work.js';
// A thread's group is its status's group (experiment threads_conversation_status, thread-status5.ts).
export { setStatusReads } from './reads-nothing.js';
// Threads under a parent (experiment threads_layers): the one rule of the line a card carries and of the menu's places (thread-layers-view.ts).
export { branchesDrawn, moveTargets, parentLines, parentTarget, threadParents, type BranchFrom, type BranchVia, type LayerParent, type ParentLine, type ParentTarget, type ThreadBranchOf } from './thread-layers-view.js';

/**
 * The group a thread is drawn in, in his own words (2026-11-20, the user: "No Need you, Done,
 * waiting / snoozed, Acknowlegde, closed, archived", then of Acknowledge: "if I ack and ai should
 * determine if it should go to closed or wait or wip", "keep Acknowledged, simpler"). Every thread
 * is in exactly one:
 *   needs     Needs you: a question or a decision for him, a thread of a task below included (one
 *             listed above only because his reply is on its way there reads by its state)
 *   read      drawn under Needs you too (headOf): the agent finished and the result waits on the card for him to read (listed for him)
 *   working   WIP: the node's move (new, working), or placed in Working from Acknowledged;
 *             with threads_working_by_task on and the callers' `working` lookup given, also a thread
 *             one of whose tasks is working now (thread-at-work.ts)
 *   waiting   Snoozed: on something or someone or a time that is not at work now (pending,
 *             asked in a task, a result he already read, or placed in Waiting from Acknowledged), or
 *             he snoozed it. Every way in names what it waits on (WAIT_REASONS)
 *   known     Acknowledged: a result he has read (resultOver), only while the folded Done group is not
 *             drawn (doneGroupShown); with it drawn, such a thread is in finished at once
 *   finished  Done, folded: a result he has read (resultOver), or the node said done on it, nothing for him to review (thread-done-kind.ts;
 *             never under Needs you); also a thread closed as finished with its reason, by its node or by
 *             Walnut (closedAsFinished: threads_node_closes_finished, threads_complete_task_closes),
 *             only while the Done group is drawn (doneGroupShown), else in Closed; for a day, then
 *             Archived like every close, kept while unread (threads-model.ts closedKept)
 *   done      Closed: really over (acknowledged, dropped, moved on)
 *   archived  Archived: closed ARCHIVE_AFTER_MS ago or more
 * The ids are the wire's (GET /api/v1/thread-states, kept view choices), so older clients read them;
 * THREAD_GROUP_LABELS are the words he reads. `listed`: his view lists it now (listedForHim). Pure.
 */
export type ThreadGroup = 'needs' | 'read' | 'working' | 'waiting' | 'known' | 'finished' | 'done' | 'archived';
export const THREAD_GROUPS: readonly ThreadGroup[] = ['needs', 'read', 'working', 'waiting', 'known', 'finished', 'done', 'archived'];
export const THREAD_GROUP_LABELS: Record<ThreadGroup, string> = {
  needs: STATUS5_WORDS.decide, read: STATUS5_WORDS.read, working: STATUS5_WORDS.wip, waiting: STATUS5_WORDS.wait, known: STATUS5_WORDS.acknowledged, finished: STATUS5_WORDS.done, done: 'Closed', archived: 'Archived',
};

/** The word of the head a group is drawn under (THREAD_GROUP_LABELS). */
export function groupLabel(g: ThreadGroup): string {
  return THREAD_GROUP_LABELS[g];
}

/**
 * The head a group is drawn under in his Threads. What waits on his decision (`needs`) and what waits
 * for him to read (`read`) are ONE group on screen, Needs you (2026-12-23, the user: anything that
 * needs him is Needs you, a thing to look at too, and a card must not jump between two heads as it
 * goes from one to the other). Every place that draws, folds, orders or compares groups goes by this;
 * which of the two a card is, its own word says (web thread-badge.ts). The ids stay two on the wire. Pure.
 */
export const headOf = (g: ThreadGroup): ThreadGroup => (g === 'read' ? 'needs' : g);

/**
 * A closed thread is Archived a day after it closed (the server deletes it a week after,
 * threads-model.ts CLOSED_KEEP_MS): Closed keeps what he closed today at hand.
 */
export const ARCHIVE_AFTER_MS = 24 * 3600_000;

/** Closed ARCHIVE_AFTER_MS ago or more. Pure. */
export function archivedNow(t: { closed?: { at?: string } }, now: number): boolean {
  const at = t.closed?.at ? Date.parse(t.closed.at) : NaN;
  return Number.isFinite(at) && now - at >= ARCHIVE_AFTER_MS;
}

/** A thread as the groups read it. `entered`: when it entered its group (thread-entered.ts). */
export type GroupedThread = ViewThread & { state: string; closed?: { at?: string; why?: string; by?: string }; tasks?: readonly string[]; entered?: ThreadEntered };

/**
 * A thread closed as finished or no longer valid, with its one line of why and no reaction of his, by
 * its node (thread-node-close.ts, threads_node_closes_finished) or by Walnut as its task completed
 * (thread-complete-close.ts, threads_complete_task_closes): drawn in Done while that group is drawn,
 * else in Closed (never back in Needs you). Done for a day, then Archived (archivedNow, the
 * one rule every close follows), kept while unread (threads-model.ts closedKept). Pure.
 */
export const closedAsFinished = (t: { closed?: { why?: string; by?: string } }): boolean => !!t.closed?.why && t.closed.by !== 'human';

/**
 * Why a thread is in Waiting: every way into the group goes through `waits`, which names one of
 * these (tests/core/org/thread-wait-reasons-guard.test.ts reads the source for it), so a new reason
 * cannot put a thread there without saying what it waits on.
 */
export const WAIT_REASONS = {
  below_not_listed: 'a thread of a task below that is not his to answer: nothing of it is at work now',
  snoozed: 'he put it aside until a time he chose',
  asked_in_task: 'its decision is asked in a task: he answers it there',
  below_needs: 'a thread of a task below that reads needs but is not listed for him: his reply is on its way',
  done_task_needs: 'a completed task\'s thread that reads needs: listed above only for an unread answer to his reply, never his decision there',
  result_read: 'a result he has already read, with something still owed on it, nothing at work now',
  placed_waiting: 'the node put it aside after his Acknowledge and said what it waits on',
  placed_closed: 'the node placed it out of Acknowledged to close it, nothing at work now',
  pending: 'the node handed it to a team or something outside, and none of its tasks is working now',
  no_one_working: 'it says working, but none of its tasks is working now, and its node is a lead or not working itself',
} as const;
export type WaitReason = keyof typeof WAIT_REASONS;

/**
 * Why a thread is in Working, the same way: every way into the group goes through `works`, which
 * names what stands behind it, so a thread never reads Working with nothing behind it (the same
 * guard reads the source for it).
 */
export const WORK_REASONS = {
  task_working: 'one of the tasks it is with is working now',
  node_working: 'its node is a task that works itself and is working now, and the thread says working (a lead, Main or a VP, never backs a thread by being in a turn)',
  placed_working: 'the node took it on again after his Acknowledge',
  still_owed: 'the node said the result is in, and a question of his has no answer yet',
  own_word: 'the node says working and has no task to check it against (or no task lookup was given)',
} as const;
export type WorkReason = keyof typeof WORK_REASONS;

/**
 * Why a thread is in the results group (`read`), the same way: every way into it
 * goes through `reads` (tests/web/results-ack-guard.test.ts reads the source for it, and asks each
 * reason's Acknowledge: a box's or the card's; 2026-12-08, the user, paraphrased: a card there always
 * has an Acknowledge).
 */
export const READ_REASONS = {
  unread_reply: 'a reply to his own words he has not read: the box of those words has its Acknowledge',
  result_in: 'the node says the result is in and it has news for him (listed): the unread entry\'s box, else the card, has its Acknowledge',
  chose_unread: 'a box his card drew when he chose that he has not read since (threads_choice_reads_box): that box has its Acknowledge',
} as const;
export type ReadReason = keyof typeof READ_REASONS;

/**
 * A thread's group, and what put it in Waiting or Working (the other groups need no reason). With an
 * unread reply for him (`why: 'unread_reply'`, threads_reply_is_card) it is drawn in Needs you, for him,
 * and `stands` is the group its state keeps: the word its card reads (Working, Waiting), since the
 * work goes on beside the words for him.
 */
export interface GroupWhy { group: ThreadGroup; why?: WaitReason | WorkReason | ReadReason; stands?: StandsGroup }
/** The word a card drawn for him for an unread reply keeps: where its work stands. */
export type StandsGroup = 'working' | 'waiting';
/** The word an unread reply on a card he acknowledged keeps, by the thread's state (threadGroupWhy). */
const STANDS_OF_STATE: Readonly<Partial<Record<string, StandsGroup>>> = { working: 'working', pending: 'waiting' };
const waits = (why: WaitReason): GroupWhy => ({ group: 'waiting', why });
const works = (why: WorkReason): GroupWhy => ({ group: 'working', why });
const reads = (why: ReadReason): GroupWhy => ({ group: 'read', why });
const only = (group: Exclude<ThreadGroup, 'waiting' | 'working' | 'read'>): GroupWhy => ({ group });

/**
 * The group of a thread and the reason behind Waiting or Working. `working`: the tasks he reads as
 * Working now (workingTaskIds) and `node`: the task whose Threads these are (backingNode: left out for an org lead, which only its tasks back). With threads_working_by_task
 * on and `working` given, a thread is Working while a task it is with works (pending, a result of a
 * task below, an acknowledged one the node did not place in Waiting), and a thread with tasks that
 * says new or working is Working only while one of them, or its node, works. Left out, or the switch
 * off, every thread reads as before. `shared`: the answers shared among the node's own threads, the set
 * its listing read (thread-view.ts nodeShared, listedForHim); a thread of a task below reads none, as
 * listedAbove does. Pure but for the switch.
 */
export function threadGroupWhy(t: GroupedThread, listed: boolean, now: number = Date.now(), working?: WorkingTasks, node?: string, shared?: ReadonlySet<string>): GroupWhy {
  if (statusReads() && !t.closed) return statusGroupWhy(t, now, working, node);
  const by = stateGroupWhy(t, listed, now, working, node);
  // A reply to his own words he has not read is his to read, whatever the state (thread-view.ts
  // hasUnreadReply): in his view (listed) and not put aside (snoozed) nor asked elsewhere, it is
  // drawn for him and counted, its card still saying where the work stands. Never Needs you. So is a
  // box his choice left unread (thread-view.ts choiceLeftUnread): the node works on his choice beside it.
  const asideOrAsked = by.why === 'snoozed' || by.why === 'asked_in_task';
  if (!listed || asideOrAsked || !(by.group === 'working' || by.group === 'waiting' || by.group === 'known' || (by.group === 'finished' && !t.closed && isKnown(t)))) return by;
  const forHim = hasUnreadReply(t, {}, now) ? reads('unread_reply') : choiceLeftUnread(t, t.owner ? undefined : shared) ? reads('chose_unread') : null;
  if (!forHim) return by;
  // His Acknowledge covered what was on the card then: a reply after it is unread, and the card reads
  // its state's word (working, waiting), never Acknowledged (review S1).
  const stands = by.group === 'working' || by.group === 'waiting' ? by.group : STANDS_OF_STATE[t.state];
  return { ...forHim, ...(stands ? { stands } : {}) };
}

/**
 * The group of an open thread by its status (threads_conversation_status), so its word, its group and the keys on it
 * are one rule: what he has not acted on is Needs you, whatever the work beside it; else where the node says it
 * stands, for a reason. The old read marks are asked only through the replies derived from them (thread-status5.ts). Pure.
 */
function statusGroupWhy(t: GroupedThread, now: number, working?: WorkingTasks, node?: string): GroupWhy {
  const status = threadStatus(t as unknown as Status5Thread, now, [], { ...(working ? { working } : {}), ...(node ? { backing: node } : {}) });
  const stands = stateGroupWhy(t, false, now, working, node);
  // A completed task's decision is never his to answer there (decidesHere).
  if (stands.why === 'done_task_needs') return stands;
  if (status === 'decide') return only('needs');
  if (status === 'read') return reads(t.state === 'answered' ? 'result_in' : 'unread_reply');
  if (status === 'wip' && stands.group === 'working') return stands;
  if (status === 'wip') return t.state === 'answered' ? works('still_owed') : works('own_word');
  // Its one answer put aside: the thread waits with it.
  if (status === 'wait') return stands.group === 'waiting' ? stands : waits('snoozed');
  return only('finished');
}

/** The group its state and its tasks give a thread (threadGroupWhy before an unread reply). */
function stateGroupWhy(t: GroupedThread, listed: boolean, now: number, working?: WorkingTasks, node?: string): GroupWhy {
  if (archivedNow(t, now)) return only('archived');
  // A node's finished close goes to Done while that group is drawn; else to Closed, never back into the list it left.
  if (t.closed) return only(closedAsFinished(t) && doneGroupShown() ? 'finished' : 'done');
  // His result, read: over for him, as its status says (thread-status5.ts), whatever still runs beside it.
  const over = !snoozedNow(t, now) && !(t.askedIn && !t.askedIn.answered) && resultOver(t) && (t.state !== 'answered' || (!listed && !(t.owner && hasUnreadReply(t, {}, now))));
  if (over) return questionOwed(t as unknown as Status5Thread) ? works('still_owed') : only(doneGroupShown() ? 'finished' : 'known');
  // The switch is on and the caller knows its tasks: a thread of a task below, or a pending one,
  // goes by its own state and by whether its task is working.
  const byTask = !!working && workingByTaskOn();
  const live = atWork(t, working);
  // A thread of a task below is listed while it waits on him or while his reply is on its way
  // there (thread-view.ts aboveForHim): only the first is his to answer; the second is the task's
  // move (2026-11-20, the user: a card he had replied on stayed in Needs you).
  if (t.owner && !listed && !byTask) return waits('below_not_listed');
  if (snoozedNow(t, now)) return waits('snoozed');
  // Its decision is asked in a task: he answers it there, so it waits here (thread-task-ask.ts).
  if (t.askedIn && !t.askedIn.answered) return waits('asked_in_task');
  if (t.owner && !listed) {
    // Not his: the thread's own state says, while something backs it (2026-12-03, the user: a thread
    // being worked on is Working, and one that only says so is not). Its task is the only backer.
    if (t.state === 'new' || t.state === 'working') return live ? works('task_working') : waits('no_one_working');
    if (t.state === 'needs') return waits('below_needs');
    if (isKnown(t) && placedSinceAck(t)?.to === 'waiting') return waits('placed_waiting');
    if (isKnown(t) && placedSinceAck(t)?.to === 'working') return works('placed_working');
    return live ? works('task_working') : waits('below_not_listed');
  }
  // A completed task's row (aboveReasonsOf: never `his`) is listed for his unread answer: To read, never Needs you.
  if (t.state === 'needs') return decidesHere(t) ? only('needs') : waits('done_task_needs');
  // The finished kind waits on nothing of his (thread-done-kind.ts): never counted.
  if (t.state === 'answered') return !listed ? (live ? works('task_working') : waits('result_read')) : (doneKind(t) ? only('finished') : reads('result_in'));
  // Read while its work goes on: still the node's move. One that owes him something (owesAnswer) waits.
  if (inAcknowledged(t)) return t.ackedResult === false ? works('own_word') : waits('pending');
  if (isKnown(t)) {
    const to = placedSinceAck(t)?.to;
    if (to === 'working') return works('placed_working');
    if (to === 'waiting') return waits('placed_waiting');
    return live ? works('task_working') : waits('placed_closed');
  }
  if (t.state === 'pending') return live ? works('task_working') : waits('pending');
  // new or working: the node's own word. With tasks to check it against, it holds only while a task
  // or the node works; the word goes stale when the node hands the thread on and never says waiting.
  if (byTask && withTasks(t)) return live ? works('task_working') : nodeWorks(t, working, node) ? works('node_working') : waits('no_one_working');
  return works('own_word');
}

/** The group a thread is drawn in (threadGroupWhy). */
export const threadGroupOf = (t: GroupedThread, listed: boolean, now: number = Date.now(), working?: WorkingTasks, node?: string, shared?: ReadonlySet<string>): ThreadGroup =>
  threadGroupWhy(t, listed, now, working, node, shared).group;

/**
 * Every thread in its group, each group in his Threads' order: newest change first (orderedForHim:
 * the card whose content changed last leads; his Acknowledge is no content). A watched thread is
 * in its group as well as in Watching (thread-view.ts watchingOf). Pure.
 */
export function groupThreads<T extends GroupedThread & { id: string; updatedAt: string }>(threads: readonly T[], now: number = Date.now(), working?: WorkingTasks, node?: string): Record<ThreadGroup, T[]> {
  // One read: the listing and the groups share each thread's view work (thread-view.ts inOneRead).
  return inOneRead(() => {
    const listed = new Set(listedForHim(threads, now));
    const shared = nodeShared(threads);
    const out: Record<ThreadGroup, T[]> = { needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] };
    for (const t of orderedForHim(threads)) out[threadGroupOf(t, listed.has(t), now, working, node, shared)].push(t);
    return out;
  });
}

/**
 * The groups as his Threads draw them: what he has to read under Needs you with his decisions
 * (headOf), newest change first, so `read` is always empty here. Pure.
 */
export function drawnGroups<T extends GroupedThread & { id: string; updatedAt: string }>(groups: Record<ThreadGroup, T[]>): Record<ThreadGroup, T[]> {
  if (!groups.read.length) return groups;
  return { ...groups, needs: orderedForHim([...groups.needs, ...groups.read]), read: [] };
}

/**
 * The time a thread written before `entered` existed reads as having entered its group: one that
 * keeps today's order (newest change first) among such threads and comes before every stamped
 * entry, so they keep their places and every later entry goes after them. A pure function of the
 * thread (never its rank in a list), so the store's first stamp of it (stampEntered) writes the
 * very time each reader already ordered it by. Pure.
 */
export function legacyEnteredAt(t: Parameters<typeof changedForHimAt>[0]): string {
  const at = Date.parse(changedForHimAt(t));
  const ms = Number.isFinite(at) ? Math.max(0, Math.min(LEGACY_LAST_MS, LEGACY_MIRROR_MS - at)) : 0;
  return new Date(ms).toISOString();
}
/** 2000-01-01 + 2030-01-01: a change in the 2020s reads as a time in the 2000s, the newer the earlier. */
const LEGACY_MIRROR_MS = Date.UTC(2000, 0, 1) + Date.UTC(2030, 0, 1);
/** No legacy time reaches a real stamp (every one is from 2026 on). */
const LEGACY_LAST_MS = Date.UTC(2020, 0, 1);

/**
 * How long a thread his chat opened waits in Pending triage by its `forNow` mark before the web draws
 * it in its group anyway (a mark no turn end cleared): web thread-triage.ts and hidden-card-lines-model.ts.
 */
export const TRIAGE_MAX_MS = 30 * 60_000;

/**
 * Waiting in Pending triage by its mark, the clock aside (the web's thread-triage.ts awaitsTriage): a
 * thread his chat opened whose turn has not placed it yet. The write that places it (the mark
 * cleared, the agent's card or first answer since) is its entry into its group. Pure.
 */
export function awaitsPlacing(t: { forNow?: string; closed?: unknown; state: string; replyAt?: string; messages?: ReadonlyArray<{ answer?: { at: string } }> }): boolean {
  if (!t.forNow || t.closed || t.state === 'needs') return false;
  if (t.replyAt && t.replyAt >= t.forNow) return false;
  return !(t.messages ?? []).some((m) => m.answer && m.answer.at >= t.forNow!);
}

/** The key of a thread with no entry for its list, or one the page moved itself since the read: after every served entry. */
const ENTERED_LAST = '\uffff';

/**
 * `list` oldest entry first, by the entry the read served (`entered`, never worked out again here).
 * No list of his Threads is drawn in this order any more (2026-12-23, his words: "in list view
 * defualt from newst to oldest": every list is newest change first, orderedForHim); the entry is
 * still stamped and served. `groups`: the groups `list` is drawn as (one, or Done's two with the finished
 * kind in it); a thread whose served entry names another group moved since the read (the page saw it
 * first: a task's state, the clock) and goes last, as an entry does. null: a plain list, each thread
 * by its own entry. Ties (two entries in one millisecond) by thread id, on every client. Pure.
 */
export function inEntryOrder<T extends { id: string; entered?: ThreadEntered }>(list: readonly T[], groups: readonly ThreadGroup[] | null): T[] {
  const key = (t: T) => (t.entered && (!groups || groups.includes(t.entered.group)) ? t.entered.at : ENTERED_LAST);
  return list.map((t) => ({ t, k: key(t) })).sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.t.id < b.t.id ? -1 : a.t.id > b.t.id ? 1 : 0)).map((x) => x.t);
}

/**
 * What a task's own threads say: the group and its newest thread (a Board card's chip reads it).
 * `stands`: that thread is drawn for him for a reply he has not read, and its card's word is where
 * its work stands (threadGroupWhy), which the chip says too.
 */
export interface TaskThreadState { state: 'needs' | 'read' | 'working' | 'waiting'; id: string; title: string; stands?: StandsGroup }

/**
 * The state a task's own open threads give it, the first group that holds one (needs > read >
 * working > waiting), with that group's newest thread; null with none open or only results he
 * acknowledged (`known`): those are Done, so the task's own status says where it stands. `node`: the task whose threads these are. A pointer a moved
 * thread left behind is the other node's, never this one's. Pure.
 */
export function threadStateOf<T extends GroupedThread & { id: string; updatedAt: string; title: string; movedTo?: unknown }>(threads: readonly T[], now: number = Date.now(), working?: WorkingTasks, node?: string): TaskThreadState | null {
  const own = threads.filter((t) => !t.movedTo && !t.owner);
  const groups = groupThreads(own, now, working, node);
  // Only open threads say where the task stands: a closed one is history, never its status now.
  for (const g of ['needs', 'read', 'working', 'waiting'] as const) {
    const t = groups[g][0];
    if (!t) continue;
    // Drawn for him for an unread reply: the word its card reads (the same question as the rail's badge).
    const stands = g === 'read' ? threadGroupWhy(t, true, now, working, node, nodeShared(own)).stands : undefined;
    return { state: g, id: t.id, title: t.title, ...(stands ? { stands } : {}) };
  }
  return null;
}

/** The groups that wait on him: a decision (Needs you) or a result he has not read (`read`), one head on screen (headOf). Always open on his Threads. */
export const FOR_HIM_GROUPS: readonly ThreadGroup[] = ['needs', 'read'];

/**
 * The groups his Threads fold to one line (label, count) under the open ones, in this order; one
 * he opens stays open only while he is there, never remembered (2026-11-21, the user: "the default
 * is the view you need: Needs you first, then Done, and the rest auto collapsed", no row of tabs).
 * Every group is in FOR_HIM_GROUPS or here (tests/web/thread-folds-guard.test.ts).
 */
export const FOLDED_GROUPS: readonly ThreadGroup[] = ['working', 'waiting', 'known', 'finished', 'done', 'archived'];

type Counted = ViewThread & { id: string; state: string; updatedAt: string };

/** How much of the first waiting thread's ask the counts carry (a task's status says it, cut as its ask is). */
const THREAD_ASK_MAX = 300;

/**
 * The threads that wait on him now, in the order given: the ones his Threads draw in Needs you or
 * Done, the result waiting on the card (threadGroupOf). The one rule behind every count of a node's
 * Threads: the Org row's badge and red line, the node's header, the Threads tab, the top of the
 * chat, `user_status.threads` and the phone's list (2026-11-21, the user, on a VP row that read "1"
 * while its Threads held only Working, Waiting and closed ones: "It show 1 but there isn't any").
 * A thread his view lists for another
 * reason (overdue on the node, a task's thread below while his reply travels to it) is in
 * his list but never counted: nothing lights up for a card that is not his to answer or read. Pure.
 */
export function threadsForHim<T extends Counted>(threads: readonly T[], now: number = Date.now()): T[] {
  return inOneRead(() => {
    const listed = new Set(listedForHim(threads, now));
    const shared = nodeShared(threads);
    return threads.filter((t) => FOR_HIM_GROUPS.includes(threadGroupOf(t, listed.has(t), now, undefined, undefined, shared)));
  });
}

/**
 * The counts of one node's Threads (threadsForHim). Pure; the web's header and the server's status
 * read the same. A thread of a task below (`owner`, thread-popup.ts) counts in `shown` and `below`
 * while it waits on him there, never in `needs`: only its owner reads Needs you for it. The title is
 * the node's own unless it has none.
 */
export function threadCounts<T extends Counted & { title: string }>(threads: readonly T[], now: number = Date.now()): ThreadCounts {
  const lit = threadsForHim(threads, now);
  const shown = lit.filter((t) => !t.owner);
  const below = lit.filter((t) => !!t.owner);
  // A thread holding the task's own ask is that task's Needs you, counted there (thread-report-ask.ts).
  const needs = shown.filter((t) => asksDecision(t as unknown as AskingThread) && !t.heldAsk);
  // Newest watch first: the one he watched last names the row when nothing waits on him.
  const watched = watchingOf(shown).reverse();
  const newest = (list: readonly T[]) => list.reduce<T | undefined>((a, t) => (!a || changedForHimAt(t) > changedForHimAt(a) ? t : a), undefined);
  const asking = newest(needs);
  const top = asking ?? watched[0] ?? newest(shown) ?? newest(below);
  const ask = asking ? Array.from(waitingDecision(asking)?.ask?.replace(/\s+/g, ' ').trim() ?? '').slice(0, THREAD_ASK_MAX).join('') : undefined;
  return {
    shown: lit.length, needs: needs.length, ...(watched.length ? { watched: watched.length } : {}),
    ...(top ? { title: top.title, id: top.id, ...(watchedNow(top) ? { titleWatched: true } : {}) } : {}),
    ...(ask ? { ask } : {}),
    ...(below.length ? { below: below.length } : {}),
  };
}

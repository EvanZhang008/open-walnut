/**
 * Which thread card shows each approval waiting (ThreadApprovals.tsx): an open thread whose work is
 * the task that asked (its tasks, the task its decision is asked in, the task below it came from,
 * the task a letter or a choice it holds is from), else the nearest task above the asker that a
 * thread's work names. One card per approval, the thread that changed last; an approval no open
 * thread holds stays on the corner card and the Needs you line. The phone's twin:
 * ios-native/Walnut/Views/Org/OrgThreadApprovals.swift.
 */
import type { Task } from '@open-walnut/core';
import type { Approval } from '@/api/approvals';
import type { OrgThread } from '@/api/org-threads';

/** The tasks a thread's work is: the ones it was handed to, and the ones it points to. */
function workOf(t: OrgThread): Set<string> {
  const ids = [...(t.tasks ?? []), t.askedIn?.task, t.owner?.task_id, t.askOwner?.task, t.letter?.task, t.choice?.task];
  return new Set(ids.filter((id): id is string => !!id));
}

type ParentOf = ReadonlyMap<string, string | undefined>;
interface OpenWork { t: OrgThread; work: Set<string> }

/**
 * Each task's parent and each open thread's work, read once per list. Every thread card asks for its
 * approvals on every draw of the list, with the same task list and the same threads, and nearly
 * always with no approval at all: without this cache each card would index the whole task list again
 * to place no approval, which adds up on a page that redraws under live traffic.
 */
const parentsOf = new WeakMap<readonly object[], ParentOf>();
const openWorkOf = new WeakMap<readonly OrgThread[], readonly OpenWork[]>();
function parents(tasks: readonly Pick<Task, 'id' | 'parent_task_id'>[]): ParentOf {
  let parent = parentsOf.get(tasks);
  if (!parent) parentsOf.set(tasks, (parent = new Map(tasks.map((x) => [x.id, x.parent_task_id]))));
  return parent;
}
function openWork(threads: readonly OrgThread[]): readonly OpenWork[] {
  let open = openWorkOf.get(threads);
  if (!open) openWorkOf.set(threads, (open = threads.filter((t) => !t.closed).map((t) => ({ t, work: workOf(t) })).filter((x) => x.work.size > 0)));
  return open;
}

/**
 * Each approval on at most one open thread: thread id to its approvals, in the order given. Pure for
 * lists never changed in place: `threads` and `tasks` are read by identity, as they stood at their
 * first call (every caller replaces a list to change it).
 */
export function threadApprovals(
  threads: readonly OrgThread[], approvals: readonly Approval[], tasks: readonly Pick<Task, 'id' | 'parent_task_id'>[],
): Map<string, Approval[]> {
  const out = new Map<string, Approval[]>();
  if (!approvals.length) return out;
  const open = openWork(threads);
  if (!open.length) return out;
  const parent = parents(tasks);
  for (const a of approvals) {
    // The asker, then each task above it: the nearest one a thread's work names.
    let id = a.requester.taskId;
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      seen.add(id);
      const at = id;
      const hits = open.filter((x) => x.work.has(at));
      if (hits.length) {
        const pick = hits.reduce((m, x) => (x.t.updatedAt > m.t.updatedAt ? x : m)).t;
        out.set(pick.id, [...(out.get(pick.id) ?? []), a]);
        break;
      }
      id = parent.get(id) ?? undefined;
    }
  }
  return out;
}

/** `all` with `t`, a card's thread as it is drawn, in its own row's place (appended when the list no longer holds it): `all` itself where it is that row. */
function asDrawn(all: readonly OrgThread[], t: OrgThread): readonly OrgThread[] {
  const own = all.filter((x) => x.id === t.id);
  if (!own.length) return [...all, t];
  return own.every((x) => x === t) ? all : all.map((x) => (x.id === t.id ? t : x));
}

/** The approvals the card of `t` shows, among the node's threads: none on a closed thread. Pure, by the lists' identity as threadApprovals. */
export function approvalsOn(t: OrgThread, all: readonly OrgThread[], approvals: readonly Approval[], tasks: readonly Pick<Task, 'id' | 'parent_task_id'>[]): Approval[] {
  return t.closed || !approvals.length ? [] : threadApprovals(asDrawn(all, t), approvals, tasks).get(t.id) ?? [];
}

/**
 * The threads to bring into sight for approvals not shown yet (`seen`, approval ids, which this
 * adds them to): each open thread holding one, once (useRevealApprovalThreads). Pure but for `seen`.
 */
export function threadsToReveal(
  threads: readonly OrgThread[], approvals: readonly Approval[], tasks: readonly Pick<Task, 'id' | 'parent_task_id'>[], seen: Set<string>,
): OrgThread[] {
  const byThread = threadApprovals(threads, approvals, tasks);
  const out: OrgThread[] = [];
  for (const t of threads) {
    const fresh = (byThread.get(t.id) ?? []).filter((a) => !seen.has(a.id));
    if (!fresh.length) continue;
    for (const a of fresh) seen.add(a.id);
    out.push(t);
  }
  return out;
}

/** How many approvals wait on these cards (`waiting`: thread id to its count). Pure. */
export function waitingOn(list: readonly OrgThread[], waiting: ReadonlyMap<string, number>): number {
  return list.reduce((n, t) => n + (waiting.get(t.id) ?? 0), 0);
}

/**
 * A line of the Threads view that would say nothing there is for the user, when approvals wait on its
 * cards: it says they do instead ("2 in progress, 1 approval waits for you"; the phone's
 * OrgThreadApprovalsModel.waitingWords). Every such line goes through this
 * (tests/web/thread-approvals.test.ts).
 */
export function waitingWords(n: number): string {
  return n === 1 ? '1 approval waits for you' : `${n} approvals wait for you`;
}

/** The empty list's title: approvals waiting on the cards below it, else that nothing is for the user. */
export function quietTitle(waiting: number): string {
  return waiting ? `${waitingWords(waiting)} below` : 'Nothing for you now';
}

/**
 * How the card a task left its decision to ended, and the words for it: read once here for every text
 * that tells a task so (card-answered.ts a pointer's notes, standing-asks.ts a mark's, and
 * pointerEndLine for a task whose own ask came back on him).
 *
 * A task that waits on a card must be told when that card closes, moves or is merged into another one:
 * otherwise nobody tracks the matter any more, and the task waits for an answer that cannot come.
 *
 * The end is read from what the card, its task and the record it left SHOW, never from who wrote it:
 * a new way to close, merge or move a card ends it here too (tests/core/sessions/card-end.test.ts).
 */
import { privacyAllows, type Projects } from '../ask-repeat.js';
import { withoutCredentials } from '../credential-text.js';
import { isInboxProject, sameProject } from '../inbox-project.js';
import { asksHim } from '../org/ask-alike.js';
import { hisRepliesSince, pointerNow, type DecisionPointer } from '../org/card-pointer.js';
import { repliesToDecision } from '../org/thread-picked.js';
import { closedByHim } from '../org/thread-closed-by.js';
import { keptFromIn } from '../org/thread-kept-from.js';
import type { OrgThread, ThreadMessage } from '../org/threads-model.js';
import { sameTaskArea } from '../router/same-area.js';
import { foldOf } from '../same-ask.js';
import { tasksByIdOf } from '../tasks-by-id.js';
import type { Task } from '../types.js';
import { followedPlace } from './standing-follow.js';

export type CardEnd =
  /**
   * Another card, or another task, has it now. `to`: that place, by name where this task may be told it, else by ids
   * alone, and then `read`: the call that reads the card there. `own`: it came to this very task. `gone`: it left that place too.
   */
  | { how: 'merged' | 'moved'; to: string; read?: string; own?: true; gone?: true }
  | { how: 'closed'; byHim: boolean }
  /** changed: it asks him another decision. gone: not on its task's list, or no such task. */
  | { how: 'changed' | 'gone' }
  /** The card is still open and he may write on it, but nobody asks him there: settled or put aside by its task, or its task is complete. */
  | { how: 'off' | 'done' };

/** The ends after which nothing he writes there is this decision's any more. */
export const endsForGood = (e: CardEnd | null): boolean => !!e && e.how !== 'off' && e.how !== 'done';

/**
 * How a card, read where it was, ended; null: it asks him still, or its task has his words now (`new`,
 * `working`). `holder`: its task. `wentOn`: it asks another decision, which only the reader knows. Pure.
 */
export function cardEnd(card: OrgThread | undefined, holder: Pick<Task, 'phase' | 'status'> | undefined, wentOn: boolean): CardEnd | null {
  if (!card || !holder) return { how: 'gone' };
  if (card.closed) return { how: 'closed', byHim: closedByHim(card) };
  if (wentOn) return { how: 'changed' };
  if (holder.phase === 'COMPLETE' || holder.status === 'done') return { how: 'done' };
  return asksHim(card) || card.state === 'new' || card.state === 'working' ? null : { how: 'off' };
}

/** What happened to the card, after "The card ... " or "That card ". `beside`: the other lines of that note, so a call one of them gives is not given twice. Pure. */
export function endWords(e: CardEnd, beside = ''): string {
  switch (e.how) {
    case 'merged':
    case 'moved': return `was ${e.how === 'merged' ? 'merged into' : 'moved to'} ${e.to}${e.gone ? ' and is no longer there' : e.read && !beside.includes(e.read) ? ` (${e.read} reads it)` : ''}`;
    case 'closed': return e.byHim ? 'was closed by him' : 'was closed';
    case 'changed': return 'went on to another question';
    case 'gone': return 'is no longer there';
    case 'off': return 'asks him nothing any more: its task settled it or put it aside';
    case 'done': return 'asks him nothing any more: its task is complete';
  }
}

/** What a task does once a sign-in letter, or the card that shows it, asks him no more: mostly he signed in, and the step itself says whether he did. */
export const TRY_AGAIN = 'Try your step again. If it still fails and you need him, ask it yourself as a new decision.';

/** Words in a note, masked before the cut so no part of a value survives it. */
export const quoted = (s: string, max: number): string => {
  const chars = Array.from(withoutCredentials(s).replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : chars.join('');
};
const taskName = (node: string, all: readonly Task[]): string => `"${quoted(all.find((t) => t.id === node)?.title ?? node, 80)}" (${node})`;

/** The call that reads the card `threadId` of `node` as written: without its task the op looks on the reader's own Threads. It answers any session, also one a note tells nothing of the card but its ids (mayBeTold). */
export const readCard = (threadId: string, node: string): string => `thread_get {"id":"${threadId}","task":"${node}"}`;

/** The card by its id, its title when known, and its task. */
export const cardName = (card: Pick<OrgThread, 'id' | 'title'>, node: string, all: readonly Task[]): string =>
  `card ${card.id}${card.title ? ` "${quoted(card.title, 80)}"` : ''} of ${taskName(node, all)}`;

/** The card as a task that may be told it now (`told`, mayBeTold) reads it, else by ids alone: its title and its task's are words of what it is about. */
export const cardFor = (card: Pick<OrgThread, 'id' | 'title'>, node: string, all: readonly Task[], told: boolean): string =>
  (told ? cardName(card, node, all) : `card ${card.id} of the task ${node}`);

/** He replied there since the task pointed at it, or was told (`ref.at`), to none of what it waits on: the card asked in other words, and nobody read whether that was its decision, so such a task must not be told that he wrote nothing to it. `apart`: read, and another decision. */
export function repliedUnread(card: OrgThread, ref: DecisionPointer, apart: DecisionPointer['apart']): boolean {
  const its = hisRepliesSince(card, ref);
  return apart !== 'other' && card.messages.some((m) => repliesToDecision(card, m) && m.at > (ref.at ?? '') && !m.repick && !its.includes(m));
}

/**
 * Which messages of `now`, the card that `threadId` was merged into, came from it. A message names the
 * last card a merge brought it from, so after a second merge its way back is read from what the cards
 * between left (`records`): the copy a move leaves, or the marks of a merge that can be taken back
 * (MergeKept.marks). Any other merge keeps neither: `lost` holds the messages that may be its own.
 */
function cameFrom(now: OrgThread, threadId: string, left: OrgThread | undefined, records: readonly OrgThread[]): { its: ThreadMessage[]; lost: ThreadMessage[] } {
  const record = (id: string) => records.find((t) => t.id === id && t.mergedInto);
  /** The card `m` was first written on, as far back as the records tell; undefined: on one known to be another. */
  const origin = (m: ThreadMessage): string | undefined => {
    const seen = new Set<string>();
    let id = m.mergedFrom;
    while (id && id !== threadId && !seen.has(id)) {
      seen.add(id);
      const r = record(id);
      if (!r?.messages.length && !r?.mergeKept) return id;
      id = (r.messages.find((o) => o.id === m.id) ?? r.mergeKept?.marks?.[m.id])?.mergedFrom;
    }
    return id;
  };
  const copied = new Set(left?.messages.map((m) => m.id));
  const its = now.messages.filter((m) => copied.has(m.id) || origin(m) === threadId);
  // All of a card's messages went the same way: one traced, all are.
  if (its.length) return { its, lost: [] };
  const between = new Set<string>();
  let to = record(threadId)?.mergedInto?.id;
  while (to && to !== now.id && !between.has(to)) { between.add(to); to = record(to)?.mergedInto?.id; }
  return { its, lost: now.messages.filter((m) => { const id = origin(m); return !!id && (to !== now.id || between.has(id)); }) };
}

/**
 * A card that moved or was merged, as its old place knew it (`left`, the record it left there): its
 * title and question there and the words on it from before it left. Another holder has it now, maybe
 * a private one, and may ask something else on it: none of what is there is this reader's, nor what
 * his words are read against. A record that keeps no question leaves it empty, so a reply that names
 * no decision still counts (card-pointer.ts goneOn). A merge whose record is gone is still known by
 * the card it went into (OrgThread.wasBy); with no time it left at, no word is certain. `lost`: words
 * from then that may have been on it. `lists`: the tasks it listed: as the record keeps them (a copy,
 * or the card a merge kept, says so by listing none too), else those of the card now; null when
 * neither says, so its title is never told as if it listed none (mayBeTold).
 */
function asLeft(now: OrgThread | undefined, threadId: string, left: OrgThread | undefined, records: readonly OrgThread[]): { card: OrgThread; lost: ThreadMessage[]; lists: string[] | null } {
  const was = now?.wasBy?.[threadId];
  const at = [left?.movedTo?.at, left?.mergedInto?.at].filter((x): x is string => !!x).sort()[0] ?? was?.at;
  const { its, lost } = !now ? { its: left?.messages ?? [], lost: [] } : now.id === threadId ? { its: now.messages, lost: [] } : cameFrom(now, threadId, left, records);
  const from = left?.mergeKept?.from ?? left;
  const whole = !!left?.mergeKept || !!left?.opener || !!left?.messages.length;
  const lists = from?.tasks ?? (whole ? [] : now?.tasks ?? null);
  const card = { ...from, id: threadId, title: left?.title ?? was?.title ?? '' };
  return at
    ? { card: { ...card, messages: its.filter((m) => m.at < at) } as OrgThread, lost: lost.filter((m) => m.at < at), lists }
    : { card: { ...card, messages: [] as ThreadMessage[] } as OrgThread, lost: [...its, ...lost], lists };
}

/**
 * Whether a note may tell `task` the words of the place `node` whose card lists `tasks` (null: nothing says
 * which, so no): the one rule of every note (tests/core/told-card-one-rule-guard.test.ts). A task of the
 * holder's own project may, whatever mark the card carries: the private mark says that a task is not sent
 * to the service its project syncs to, never that the team beside it may not read it (else a lead's
 * own team would be told of its cards by ids alone). The Inbox is no project here. An area is a wall of its own
 * (router/same-area.ts): so only where the holder and every task the card lists are known and of the
 * reader's area. Any other task may where privacyAllows does. Pure.
 */
export function mayBeToldIn(task: Task, node: string, tasks: readonly string[] | null | undefined, now: { byId: ReadonlyMap<string, Task>; projects: Projects }): boolean {
  if (tasks === null) return false;
  const [own, holder] = [now.byId.get(task.id), now.byId.get(node)];
  const oneArea = (t: Task | undefined): boolean => !!own && !!t && sameTaskArea(own, t);
  if (own && holder && !isInboxProject(own.project) && sameProject(own.project, holder.project) && oneArea(holder) && (tasks ?? []).every((id) => oneArea(now.byId.get(id)))) return true;
  return privacyAllows(task, { tasks: [...new Set([node, ...(tasks ?? [])])] }, now.byId, now.projects);
}

/** mayBeToldIn over the store as it is now. */
export async function mayBeTold(task: Task, node: string, tasks: readonly string[] | null | undefined, all: readonly Task[]): Promise<boolean> {
  return mayBeToldIn(task, node, tasks, { byId: tasksByIdOf(all), projects: await (await import('../task-manager.js')).getStoreProjects() });
}

/** The place a card went to (CardEnd): the card `threadId` of `node`, `now` as it is there. `readIt`: the call that reads it. */
async function placeFor(task: Task, node: string, threadId: string, now: OrgThread | undefined, merged: boolean, all: readonly Task[], readIt: string | undefined): Promise<{ to: string; read?: string; own?: true; gone?: true }> {
  if (node === task.id) return { to: merged ? `your own card ${threadId}` : 'your own Threads', ...(now ? { own: true } : { gone: true }) };
  // A task whose threads are kept from this one (thread-kept-from.ts): neither its name nor a call that names it, which would read nothing.
  if (now && keptFromIn(task.id, node, now, tasksByIdOf(all))) return { to: 'a task that keeps its threads private' };
  const told = await mayBeTold(task, node, now?.tasks, all);
  const to = merged ? cardFor(now ?? { id: threadId, title: '' }, node, all, told) : told ? taskName(node, all) : `the task ${node}`;
  return { to, ...(!readIt ? { gone: true } : told ? {} : { read: readIt }) };
}

export type ThreadsOf = (node: string) => Promise<readonly OrgThread[] | undefined>;

/** Each node's Threads read once; undefined: the read failed. */
export function threadsReader(readThreads: (node: string) => Promise<{ threads: readonly OrgThread[] }>): ThreadsOf {
  const read = new Map<string, Promise<readonly OrgThread[] | undefined>>();
  return (node) => read.get(node) ?? read.set(node, readThreads(node).then((file) => file.threads, () => undefined)).get(node)!;
}

/**
 * The card of `ref` as `task`, which points at it, may read it: the one it was merged into while that asks
 * the pointed decision on (card-pointer.ts pointerNow), else with only what was on it before it left,
 * when it moved or was merged, and how it ended (null: it has not). `lost`: words that may have been on
 * it and cannot be told from others where it went. `lists`: the tasks it lists, for mayBeTold. `readIt`:
 * the call that reads those words, undefined where none does (the card, or the task that has it, is gone).
 * Null: nothing certain is known (a read failed; an empty list may be one, utils/fs.ts).
 */
export async function pointedCard(
  task: Task, ref: DecisionPointer, all: readonly Task[], threadsOf: ThreadsOf, wentOn: (card: OrgThread) => boolean,
): Promise<{ card: OrgThread; end: CardEnd | null; lost: readonly ThreadMessage[]; lists: string[] | null | undefined; readIt?: string; holder?: { node: string; tasks: readonly string[] } } | null> {
  const at = { node: ref.taskId, threadId: pointerNow(ref, (await threadsOf(ref.taskId)) ?? []).thread! };
  const { mark: there, threads } = await followedPlace({ ask: '', with: '', at: '', ...at }, threadsOf);
  if (!threads) return null;
  const now = threads.find((t) => t.id === there.threadId);
  const node = there.node!;
  const holder = all.find((t) => t.id === node);
  if (!now && !threads.length && holder) return null;
  const merged = there.threadId !== at.threadId;
  // On the task it was on: a read by a session finds the card from there wherever it went, also on a task that
  // keeps no Threads, where naming that task is refused. By its old id, unless it was merged on another task:
  // that id names an emptied record there.
  const kept = all.some((t) => t.id === at.node);
  const readIt = now && holder ? readCard(merged && node !== at.node ? now.id : at.threadId, kept ? at.node : node) : undefined;
  // `holder`: the task the card lives on now and the tasks it is handed to there, none when it is gone (a note about it follows the rule of that task's threads).
  if (!merged && node === at.node) return { card: now ?? { id: at.threadId, title: '', messages: [] as OrgThread['messages'] } as OrgThread, end: cardEnd(now, holder, !!now && wentOn(now)), lost: [], lists: now?.tasks, readIt, ...(now ? { holder: { node, tasks: now.tasks ?? [] } } : {}) };
  const old = (await threadsOf(at.node)) ?? [];
  const left = old.find((t) => t.id === at.threadId);
  const place = await placeFor(task, node, there.threadId!, now, merged, all, readIt);
  // The copy a move left has them still.
  const copy = kept && left?.messages.length ? readCard(at.threadId, at.node) : undefined;
  return { ...asLeft(now, at.threadId, left, [...threads, ...old]), end: { how: merged ? 'merged' : 'moved', ...place }, readIt: readIt ?? copy, ...(now ? { holder: { node, tasks: now.tasks ?? [] } } : {}) };
}

/**
 * For a task whose pointer to a card, or a letter, holds nothing any more with no word of his there: its own ask is
 * back on him by itself, so no note wakes it. What reaches its session anyway (the re-check of that
 * ask, the question at its next turn end) says why with this line; the report written then drops the
 * dead pointer, and the line with it. '' otherwise.
 */
export async function pointerEndLine(task: Task | null | undefined): Promise<string> {
  const ref = task?.status_report?.state === 'needs' ? task.status_report.decision_owner : undefined;
  if (task && ref?.letter && !ref.told_at) return (await import('./letter-answered.js')).letterEndLine(task, ref, await (await import('../task-manager.js')).taskStoreSnapshot());
  if (!task || !ref || ref.told_at) return '';
  // Folded under another task's ask: nothing of its own is before him.
  const fold = foldOf(task.user_status);
  if (fold && !fold.answered) return '';
  if (!ref.standing && (!ref.thread || ref.apart)) {
    if (task.user_status?.state !== 'needs') return '';
    const all = await (await import('../task-manager.js')).taskStoreSnapshot();
    const owner = all.find((t) => t.id === ref.taskId);
    // A task that keeps its threads from this one is told its id alone (keptFromIn): no call would read its ask.
    const kept = !!owner && keptFromIn(task.id, owner.id, undefined, tasksByIdOf(all));
    return (await import('./owner-answered.js')).ownerEndLine(ref, owner, await mayBeTold(task, ref.taskId, [], all), kept);
  }
  if (!ref.thread) return '';
  const [{ taskStoreSnapshot }, { readThreads }, { goneOn }] = await Promise.all([import('../task-manager.js'), import('../org/threads-store.js'), import('../org/card-pointer.js')]);
  const all = await taskStoreSnapshot();
  const read = await pointedCard(task, ref, all, threadsReader(readThreads), (card) => goneOn(card, ref));
  // He wrote there: the pointer's own note brings that (card-answered.ts).
  if (!read || hisRepliesSince(read.card, ref).length) return '';
  const end = read.end ?? (asksHim(read.card) ? null : { how: 'off' as const });
  if (!end) return '';
  const told = await mayBeTold(task, ref.taskId, read.lists, all);
  const lost = hisRepliesSince({ ...read.card, messages: [...read.lost] }, ref).length > 0;
  const other = !lost && repliedUnread(read.card, ref, ref.apart);
  const what = other ? `${end.how === 'changed' ? 'has asked him in other words since' : `${endWords(end)}. It had asked him in other words`}, he replied there, and nobody read whether that was to your decision`
    : `${endWords(end)}, and ${lost ? 'what he may have written there to it could not be read' : 'he wrote nothing there to it'}`;
  const went = (end.how === 'merged' || end.how === 'moved') && !end.gone;
  const first = !lost && !other ? '' : went ? 'read the card it went into first, ' : read.readIt ? `read it first (${read.readIt}), ` : '';
  return `You had left this decision to ${cardFor(read.card, ref.taskId, all, told)}. That card ${what}, so your own ask is before him again: ${first}keep it only if you still need it, and do not point at that card.`;
}

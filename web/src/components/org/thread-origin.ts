/**
 * Where a thread on a Threads card came from, said in one quiet line of its head (2026-11-23, the
 * user, on a leader's Threads gathering the threads of the tasks below it: every thread must say
 * whether it is this task's own or which task below it came from, "those are two different things").
 *
 *   this task's own, from his message    "You asked this task"
 *   this task's own, opened by its agent "Opened by this task"
 *   moved here from another node         "Moved here from <that node>" (its first words were not his to this task)
 *   a task's below it (any depth)        "From <that task>": the task holding the thread
 *                                        (core/org/thread-popup.ts `owner`), a grandchild named as itself
 *
 * "This task" is the Threads view's own word for the node it belongs to ("Your requests to this
 * task"); the node's name is in the hover. Every card that draws a thread head reads its line here
 * (guard: tests/web/thread-origin.test.ts).
 *
 * The same origin filters the view (ThreadOriginFilter.tsx; 2026-11-23, the user: a leader "able to
 * see different threads ... there can be a filter by ... by default, at least all"): All, This task,
 * then each task below with a thread in the list. Pure.
 */
import { createContext } from 'react';
import type { OrgThread } from '@/api/org-threads';

/** The filter's picks besides a task below (its id): every thread, this task's own, or the ones of every task below it cannot read. */
export const ORIGIN_ALL = 'all';
export const ORIGIN_OWN = 'own';
export const ORIGIN_GONE = 'gone';

/** One pick of the filter: its words, how many of its threads still need him (`listed`, originChoices), its hover. */
export interface OriginChoice { id: string; label: string; count: number; hover: string }

export type ThreadOrigin =
  | { from: 'own'; opened: 'you' | 'task'; words: string; hover: string }
  | { from: 'below'; taskId: string; title: string; words: string; hover: string; /** The task could be read: its name opens it. */ found: boolean };

/** The word before the name of the task below a thread came from. */
export const FROM_BELOW = 'From';

/** What a card says for a task below the server could not read (removed, or not on this machine). */
const GONE_TITLE = 'a task below';

/** The server could read the task below: it came with its name, not its id for a title (core/org/thread-popup.ts poppedOne). */
const ownerFound = (o: NonNullable<OrgThread['owner']>): boolean => { const own = o.title.trim(); return !!own && own !== o.task_id; };

/** The words a card says for the task below a thread came from: its name, or "a task below" when it cannot be read (never its id). */
export function ownerName(o: NonNullable<OrgThread['owner']>): { title: string; found: boolean } {
  const found = ownerFound(o);
  return { title: found ? o.title.trim() : GONE_TITLE, found };
}

/** The card is drawn in another task's chat (ThreadRefCard.tsx): "this task" would read as that one. */
export const SeenElsewhere = createContext(false);

/** Where `t` came from, as the Threads of `name` read it; `elsewhere`: read from another task. */
export function threadOrigin(t: Pick<OrgThread, 'owner' | 'opener'> & Partial<Pick<OrgThread, 'movedFrom'>>, name: string, elsewhere = false): ThreadOrigin {
  const task = elsewhere ? 'that task' : 'this task';
  if (t.owner) {
    // A task the server could not read (removed, or not here) comes with its id for a title
    // (core/org/thread-popup.ts poppedOne): never an id on screen, and no link to open nothing.
    const { title, found } = ownerName(t.owner);
    return { from: 'below', taskId: t.owner.task_id, title, words: `${FROM_BELOW} ${title}`, hover: found ? `${FROM_BELOW} ${title}, a task below ${name}` : `${FROM_BELOW} a task below ${name} that cannot be found now (removed, or not on this machine)`, found };
  }
  // Moved here with its work or handed on: he did not ask this task (review 2026-11-23).
  const came = t.movedFrom?.title.trim();
  if (came) return { from: 'own', opened: 'task', words: `Moved here from ${came}`, hover: `Moved to ${task} (${name}) from ${came}` };
  // A first post the node wrote (thread_create): its agent opened it. With none, his message filed it.
  if (t.opener && t.opener.by !== 'human') return { from: 'own', opened: 'task', words: `Opened by ${task}`, hover: `Opened by ${task} (${name})` };
  return { from: 'own', opened: 'you', words: `You asked ${task}`, hover: `You asked ${task} (${name})` };
}

/** Whether `t` shows under `pick`: every thread, this task's own, or the threads of one task below. */
export function fromOrigin(t: Pick<OrgThread, 'owner'>, pick: string): boolean {
  if (pick === ORIGIN_ALL) return true;
  if (pick === ORIGIN_OWN) return !t.owner;
  if (pick === ORIGIN_GONE) return !!t.owner && !ownerFound(t.owner);
  return !!t.owner && ownerFound(t.owner) && t.owner.task_id === pick;
}

/**
 * The cards a pick of the filter brings into view that the pick before it hid: his own action shows
 * them, so they are drawn at once, never held behind the feed's dot as new (useFeedHold.ts land). A
 * card the pick before it showed is not one of them: a card held behind the dot for being new (it
 * came while he read) stays held there. Pure.
 */
export function pickBrings(threads: readonly Pick<OrgThread, 'id' | 'owner'>[], was: string, now: string): string[] {
  return threads.filter((t) => !fromOrigin(t, was) && fromOrigin(t, now)).map((t) => t.id);
}

/**
 * The filter over a node's Threads: All, This task, then each task below that has a thread in the
 * list, in the list's order (newest change first). Each counts its threads among `listed`: the
 * cards that still need him (thread-needs-him.ts, the Threads tab's own number, a greyed card left
 * out), so All reads the tab's number and the chips after it are its parts; with the sweep off, the
 * cards the view draws for him, as before. A closed row is never counted. Null when every thread is the node's own: there is
 * nothing to filter by.
 */
export function originChoices(threads: readonly Pick<OrgThread, 'id' | 'owner' | 'opener' | 'closed'>[], listed: ReadonlySet<string>): OriginChoice[] | null {
  const below = new Map<string, OriginChoice>();
  let own = 0;
  // Each card once, as the number counts it (sweepCount), however many rows carry its id.
  const met = new Set<string>();
  for (const t of threads) {
    // A closed row needs nothing of him: the pointer a moved thread left here shares its id with the record below.
    const n = listed.has(t.id) && !t.closed && !met.has(t.id) ? 1 : 0;
    if (n) met.add(t.id);
    const o = threadOrigin(t, '');
    if (o.from === 'own') { own += n; continue; }
    // Every task below it cannot read is one choice: their names are unknown, and two chips alike would say nothing.
    const id = o.found ? o.taskId : ORIGIN_GONE;
    const c = below.get(id);
    if (c) c.count += n;
    else below.set(id, o.found
      ? { id, label: o.title, count: n, hover: `Only the threads from ${o.title}` }
      : { id, label: 'A task below', count: n, hover: 'Only the threads from tasks below that cannot be found now (removed, or not on this machine)' });
  }
  if (!below.size) return null;
  const total = own + [...below.values()].reduce((sum, c) => sum + c.count, 0);
  return [
    { id: ORIGIN_ALL, label: 'All', count: total, hover: "Every thread: this task's own and the ones from the tasks below it" },
    { id: ORIGIN_OWN, label: 'This task', count: own, hover: "Only this task's own threads" },
    ...below.values(),
  ];
}

/** The pick the view shows: one no longer offered (its task's threads left, or none is below now) reads All. */
export function shownOrigin(pick: string, choices: readonly OriginChoice[] | null): string {
  return choices?.some((c) => c.id === pick) ? pick : ORIGIN_ALL;
}

/**
 * The order and the folds of a Threads list's groups once cards fold by their word (experiment
 * threads_fold_by_state). Needs you comes first and starts open; every other group
 * (Watching, Working, Waiting, Acknowledged, the finished Done, Closed, Archived) follows in today's
 * order and starts as one line; Pending triage comes last, below all of them, folded too. Every
 * group folds and opens by its head, the two open ones included, and the choice is kept per node or
 * task (useFoldMemory); a group never touched follows its default. A folded head still says what it
 * holds: its count, and the one unread dot when something in it is for the user (groupHasNews).
 *
 * With the switch off the list keeps the order and folds it had before (OrgThreadsByState). The
 * phone's port of this order is described for the phone's own task; the server's groups are
 * unchanged (core/org/thread-groups.ts). Pure but for the hook at the end.
 */
import { useMemo } from 'react';
import { FOLDED_GROUPS, FOR_HIM_GROUPS, THREAD_GROUPS, doneForNothing, headOf, type ThreadGroup } from '@open-walnut/thread-groups';
import { hasUnreadReply } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { needsHim5 } from '../../../../src/core/org/thread-status5';
import type { ServedStatus5 } from './conversation-status';
import { usePageViewOf } from '@/utils/view-memory';
import { useLeanCallback } from '@/hooks/useLeanCallback';

/** A group a Threads list folds: a state's group, Watching, or Pending triage. */
export type FoldName = ThreadGroup | 'watching' | 'triage';

/** Top to bottom, with the switch on: what is for him (one head: `read` is drawn under Needs you, thread-groups.ts headOf), the rest in their old order, Pending triage last. */
export const FOLD_ORDER: readonly FoldName[] = [...FOR_HIM_GROUPS, 'watching', ...FOLDED_GROUPS, 'triage'];

/** A group whose every card is for him: what is his to decide and to read (what the tab's dot counts). */
export const forHim = (name: FoldName | string): boolean => (FOR_HIM_GROUPS as readonly string[]).includes(name);

/** Whether a group he never folded or opened starts open: today, the ones for him. */
export const startsOpen = (name: FoldName | string): boolean => forHim(name);

/**
 * The folds he chose on one list: the names he opened and, for a group that starts open, the ones
 * he folded (`shut`; left out by a memory that only keeps opened folds).
 */
export interface FoldMemory { opened: ReadonlySet<string>; shut?: ReadonlySet<string>; set: (name: string, open: boolean) => void }

/** His choice on `name`, or undefined when he never made one. Pure. */
export function foldChoice(memory: Pick<FoldMemory, 'opened' | 'shut'>, name: string): boolean | undefined {
  if (memory.opened.has(name)) return true;
  if (memory.shut?.has(name)) return false;
  return undefined;
}

/** Every name whose cards are drawn under the head `name` (headOf): itself, and for Needs you `read` too. Pure. */
export const namesUnder = (name: string): readonly string[] => [name, ...THREAD_GROUPS.filter((g) => g !== name && headOf(g) === name)];

/**
 * Whether `name` is open: the stored choice, else its default. A head that took in another one is folded
 * only when both names are folded: with Needs you folded and `read` still open, one folded line over all
 * of it would hide the cards of the open group. Pure.
 */
export const foldShown = (memory: Pick<FoldMemory, 'opened' | 'shut'>, name: string): boolean => namesUnder(name).some((n) => foldChoice(memory, n) ?? startsOpen(n));

/**
 * The server shows him this card (the `shown` of GET /api/v1/tasks/:id/threads, org-threads-v1.ts):
 * a thread of a task below always; his node's own when his view lists it (`listed`, listedForHim)
 * and it is not a finished one that counts for nothing (thread-done-kind.ts). The phone reads that
 * field; the web reads the same rule from the thread. Pure but for the done-kind switch.
 */
export function serverShows(t: Pick<OrgThread, 'owner' | 'state' | 'messages' | 'replyAt' | 'doneAt' | 'closed'>, listed: boolean): boolean {
  if (t.owner) return true;
  return listed && !doneForNothing(t);
}

/** Something on the card is for him, as its head says it (the served status); with none served, a reply to his words he has not read. Pure but for the reply-card switch. */
export const newsOnCard = (t: OrgThread & ServedStatus5, now: number): boolean => (t.status5 ? needsHim5(t.status5.thread) : hasUnreadReply(t, {}, now));

/** A folded row says "a reply you have not read" (its dot red): only while its status asks him, so a row that says Snoozed or WIP never says it beside that word. Pure but for the same switch. */
export const replyUnreadOn = (t: OrgThread & ServedStatus5, now: number): boolean => hasUnreadReply(t, {}, now) && (!t.status5 || needsHim5(t.status5.thread));

/**
 * Something in a folded group is for him, so its head carries the dot: a card the server shows him
 * (`shown`, serverShows) that is in Needs you (what the tab's dot counts), or anywhere
 * else says it needs him (newsOnCard). A card not shown to him never counts, an unread
 * answer on it included, so a folded Done, Acknowledged or Closed head normally has none (the phone
 * reads the same). Pure but for the reply-card switch hasUnreadReply reads.
 */
export function groupHasNews(name: FoldName, threads: readonly OrgThread[], now: number, shown: (t: OrgThread) => boolean, unread: (t: OrgThread, now: number) => boolean = newsOnCard): boolean {
  return threads.some((t) => shown(t) && (forHim(name) || unread(t, now)));
}

const isNames = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** `was` with `name` in it or out of it, the same list when nothing changes. Pure. */
export function withName(was: readonly string[], name: string, on: boolean): string[] {
  if (on) return was.includes(name) ? [...was] : [...was, name];
  return was.includes(name) ? was.filter((x) => x !== name) : [...was];
}

/** `was` with every one of `names` in it or out of it, `was` itself when nothing changes. Pure. */
export const withNames = (was: string[], names: readonly string[], on: boolean): string[] =>
  names.reduce<string[]>((list, n) => (list.includes(n) === on ? list : withName(list, n, on)), was);

/**
 * One list's fold choices, kept per `id` (a task's Threads only, an Org node's Threads) like every
 * view choice (utils/view-memory.ts): the opened names under `name`, the folded ones that start open
 * under `name` + "Shut", so an older build that keeps only the opened list still reads it.
 */
export function useFoldMemory(page: string, name: string, id: string): FoldMemory {
  const [opened, setOpened] = usePageViewOf<string[]>(page, name, id, [], isNames);
  const [shut, setShut] = usePageViewOf<string[]>(page, `${name}Shut`, id, [], isNames);
  const set = useLeanCallback((name: string, open: boolean) => {
    // A head keeps its fold under every name drawn there, so the two never say different things again.
    const names = namesUnder(name);
    setOpened((was) => withNames(was, names, open));
    // Only a group that starts open has a fold to keep; the others are folded by leaving `opened`.
    if (startsOpen(name)) setShut((was) => withNames(was, names, !open));
  }, [setOpened, setShut]);
  return useMemo<FoldMemory>(() => ({ opened: new Set(opened), shut: new Set(shut), set }), [opened, shut, set]);
}

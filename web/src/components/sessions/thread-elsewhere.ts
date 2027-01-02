/**
 * A thread a chat card names that this chat's own list does not hold: a subtask's own thread its lead
 * answered on, or one that moved. The chat's list says only that it is not here (`away`,
 * hidden-card-lines-model.ts threadNow); where it lives is asked of the server in one request with
 * the chat's other ids (thread-refs-store.ts), and its name, state and TLDR are read from the list of
 * the task that holds it. Only the server's answer that no task holds it makes it gone.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ReplyThread } from '@open-walnut/reply-thread';
import { backingNode } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useStoreTask } from '@/contexts/TasksContext';
import { useOrgThreads } from '@/components/org/useOrgThreads';
import type { RefAt } from './thread-refs-model';
import { refsStamp, relookThreadRef, subscribeThreadRefs, threadRefOf, wantThreadRefs } from './thread-refs-store';
import type { OrgThreadsState } from '@/components/org/org-threads-state';

/** Where a card's thread is: `held` when another task holds it as its own (it never moved from here). */
export type ThreadPlace = ReplyThread & { held?: true };

/**
 * A thread this chat's list does not hold, with what the server answered of it: still away while not
 * answered. A moved one (`node`) is asked for only once the task it moved to does not list it: it
 * moved on, and is followed there; with no answer it stays where its record says. Pure.
 */
export function placeOf(at: ReplyThread, chat: string | undefined, ref: RefAt | undefined): ThreadPlace {
  if (!ref) return at;
  if (at.node) return ref.task_id && ref.task_id !== chat && !ref.gone ? { id: ref.thread_id ?? at.id, node: ref.task_id } : at;
  if (!at.away) return at;
  if (!ref.task_id || ref.gone) return { id: at.id, gone: true };
  const id = ref.thread_id ?? at.id;
  // This chat's own, filed since its list was read: the list's next read draws it.
  return ref.task_id === chat ? { id } : { id, node: ref.task_id, held: true };
}

const NONE: readonly string[] = [];
/** The thread itself in its task's list, never the record a move or a merge left. */
const listed = (all: readonly OrgThread[], id: string) => all.find((t) => t.id === id && !t.owner && !t.movedTo && !t.mergedInto);

/** The place of a card's thread now, the thread as its own task lists it (none for one this chat reads itself), this chat's own that its list does not hold (`mine`: closed past its week, named-threads.ts), that list with its writes, and whether that task is below this chat's (a choice then goes as its leader's: ChatThreadRef.tsx). */
export function useThreadElsewhere(chat: string | undefined, at: ReplyThread): { at: ThreadPlace; there: OrgThread | undefined; mine: OrgThread | undefined; all: OrgThread[] | null; backing: string | undefined; state: OrgThreadsState; below: boolean } {
  const told = useOrgThreads(at.node, !!at.node, { card: at.id }).threads;
  // The task it moved to was read and does not list it: it moved on from there.
  const asks = !!at.away || (!!at.node && !!told && !listed(told, at.id));
  const ids = useMemo(() => (asks ? [at.id] : NONE), [asks, at.id]);
  useSyncExternalStore(subscribeThreadRefs, () => (chat && ids.length ? refsStamp(chat, ids) : ''));
  useEffect(() => (chat && ids.length ? wantThreadRefs(chat, ids) : undefined), [chat, ids]);
  const ref = chat && asks ? threadRefOf(chat, at.id) : undefined;
  const place = useMemo(() => placeOf(at, chat, ref), [at, chat, ref]);
  const own = !!at.away && !!ref?.task_id && !ref.gone && ref.task_id === chat;
  const state = useOrgThreads(own ? chat : place.node, own || !!place.node, { card: place.id });
  const all = state.threads;
  const mine = own && all ? listed(all, place.id) : undefined;
  const there = place.node && all ? listed(all, place.id) : undefined;
  const backing = backingNode(useStoreTask(place.node) ?? undefined);
  // Its task's list has no such thread: it moved or merged since the lookup.
  const lost = !!ref?.task_id && !!place.node && !!all && !there;
  useEffect(() => { if (lost && chat) relookThreadRef(chat, at.id); }, [lost, chat, at.id]);
  return { at: place, there, mine, all: place.node ? all : null, backing, state, below: !!ref?.below };
}

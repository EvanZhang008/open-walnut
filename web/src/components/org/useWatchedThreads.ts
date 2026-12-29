/**
 * The threads the bar over a node's Threads keeps (ThreadWatchBar.tsx), in his order: the node's own that he watches, and those of
 * tasks below it. One of a task below is in the node's list only while something lists it there (core/org/thread-popup.ts), so the
 * watched ones are read apart, and the list's own row, which his press changes at once, stands for the one read.
 */
import { useEffect, useMemo, useRef } from 'react';
import { fetchWatchedBelow, patchOrgThread, type OrgThread, type OrgThreadPatch, type WatchedBelow } from '@/api/org-threads';
import { useEvent } from '@/hooks/useWebSocket';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useSameByKey } from '@/hooks/useSameSet';
import { log } from '@/utils/log';
import { runNowOrWhenShown } from '@/utils/page-rests';
import { marksOnly } from '../../../../src/lib/threads-change';
import { watchedNow } from '@open-walnut/thread-view';
import type { OrgThreadsState } from './useOrgThreads';

/** What the bar and the eyes write: his watch marks alone, so no card leaves his sight by it (that is useLeaveCard.ts). */
export type WatchPatch = Pick<OrgThreadPatch, 'watch' | 'watch_at' | 'watch_seen'>;
/** His write on a watched thread; `owner`: the task it lives on, for one no list names now. */
export type WatchWrite = (id: string, patch: WatchPatch, owner?: string) => void;
export type BarThread = Pick<OrgThread, 'id' | 'title' | 'watched' | 'owner'>;

/** A turn's writes come in a burst: one read for them all. */
const READ_AFTER_MS = 400;

const NONE: readonly WatchedBelow[] = [];
/** The same rows keep their array: most changes below move no watched thread, and the list is not drawn again for them. */
const keepSame = (had: readonly WatchedBelow[], rows: readonly WatchedBelow[]) => (JSON.stringify(had) === JSON.stringify(rows) ? had : rows);

/** `list`: the node's rows; `read`: the watched ones below, as last read. Pure. */
export function barThreads(list: readonly OrgThread[], read: readonly WatchedBelow[]): BarThread[] {
  const here = new Set(list.map((t) => t.id));
  return [...list.filter((t) => watchedNow(t) && (!t.owner || t.watched?.by === 'human')), ...read.filter((t) => !here.has(t.id) && t.watched)]
    .sort((a, b) => a.watched!.at.localeCompare(b.watched!.at) || a.id.localeCompare(b.id));
}

export function useWatchedThreads(node: string | undefined, on: boolean, state: Pick<OrgThreadsState, 'threads' | 'update'>): { threads: BarThread[]; ids: ReadonlySet<string>; update: WatchWrite } {
  const [read, readNow, setRead] = useHeldState<readonly WatchedBelow[]>(NONE, keepSame);
  // `writing`: his writes on one of a task below still out; a read made meanwhile may lack them.
  const asks = useRef(0), writing = useRef(0), timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useLeanCallback(() => {
    if (!node || !on || writing.current) return;
    const n = asks.current += 1;
    fetchWatchedBelow(node).then((rows) => { if (asks.current === n) setRead(rows); }, (err) => log.warn('thread-watch', 'watched threads below not read', { node, error: String(err) }));
  }, [node, on]);
  useEffect(() => {
    setRead(NONE);
    load();
    return () => { asks.current += 1; if (timer.current) clearTimeout(timer.current); timer.current = null; };
  }, [load]);
  // Only a change on a task below: the node's own rows are the list's (core/org/thread-reply.ts noteOwnerChanged).
  useEvent('org-threads:changed', (data) => {
    const d = data as { taskId?: string; kind?: string } | null;
    if (!on || d?.taskId !== node || d?.kind !== 'below' || marksOnly(data) || timer.current) return;
    timer.current = setTimeout(() => { timer.current = null; runNowOrWhenShown(`thread-watch:${node}`, load); }, READ_AFTER_MS);
  });
  useEvent('_ws:reconnected', load);
  const list = state.threads;
  // The same array while nothing the bar draws has changed: a press on a card, or news on one he does not watch, draws no key.
  const now = useMemo(() => (on ? barThreads(list ?? [], read) : []), [on, list, read]);
  const threads = useSameByKey(now, useMemo(() => JSON.stringify(now.map((t) => [t.id, t.title, t.watched, t.owner?.task_id])), [now]));
  // One function for as long as the list is up (it runs the latest render's words): every card's eye reads it.
  const update = useLeanCallback((id: string, patch: WatchPatch, of?: string) => {
    if ((list ?? []).some((t) => t.id === id)) { void state.update(id, patch); return; }
    const owner = read.find((t) => t.id === id)?.owner.task_id ?? of;
    if (!owner) return;
    // Drawn at once, as the list's own rows are; the read after the write says what the server kept.
    asks.current += 1;
    writing.current += 1;
    const at = new Date().toISOString();
    setRead(readNow.current.flatMap((t) => (t.id !== id || !t.watched ? [t] : patch.watch === false ? [] : [{ ...t, watched: { ...t.watched, ...(patch.watch_at ? { at: patch.watch_at } : {}), ...(patch.watch_seen ? { seenAt: at } : {}) } }])));
    patchOrgThread(owner, id, patch).catch((err) => log.warn('thread-watch', 'watch write below failed', { threadId: id, owner, error: String(err) })).finally(() => { writing.current -= 1; load(); });
  }, []);
  const key = threads.map((t) => t.id).join('\n');
  const ids = useMemo(() => new Set(key ? key.split('\n') : []), [key]);
  return { threads, ids, update };
}

/**
 * The merges of one node's Threads (experiment threads_organize), as the merges section reads them
 * (ThreadOrganizeMerges.tsx): the merges that can still be undone, newest first. Threads are merged by
 * the agents alone; his one press here is Undo, one call each.
 *
 * The list is the SERVER's (`GET merges`), read again after every call that changes it, so a merge
 * reads with its Undo after a reload too. The page keeps only what an Undo of his said when it did not
 * go (the kept thread now waits on his decision), on that merge, in the server's words.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { fetchOrganizeMerges, organizeServerWords, organizeUnreached, type OrganizeMerged } from '@/api/org-organize';
import { undoOrgThreadChange } from '@/api/org-threads';
import { log } from '@/utils/log';
import { UNREACHED_WORDS } from './thread-write-failure';

/** A pair as the server names it in a call: the thread that went and the one kept. */
export interface Pair { from: string; into: string }

/** One merge as drawn: a call of its own out, and what its last Undo said when it did not go. */
export interface MergeRow { pair: Pair; m: OrganizeMerged; busy?: boolean; why?: string }

export interface MergesState {
  loading: boolean;
  /** Read at least once: a count of it is the server's, not a guess. */
  loaded: boolean;
  error: string | null;
  rows: readonly MergeRow[];
}

const EMPTY: MergesState = { loading: false, loaded: false, error: null, rows: [] };
const lists = new Map<string, MergesState>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const tell = (): void => { for (const fn of [...listeners]) fn(); };

export const pairKey = (p: Pair): string => `${p.from}>${p.into}`;
const stateOf = (node: string): MergesState => lists.get(node) ?? EMPTY;

function put(node: string, next: Partial<MergesState>): void {
  lists.set(node, { ...stateOf(node), ...next });
  tell();
}

function putRow(node: string, key: string, to: Pick<MergeRow, 'busy' | 'why'>): void {
  put(node, { rows: stateOf(node).rows.map((r) => (pairKey(r.pair) === key ? { ...r, ...to } : r)) });
}

/** Tests: forget every list. */
export function resetOrganizeMergesForTests(): void {
  lists.clear();
  tell();
}

/** The rows after a read of the server, in its order. What a merge's last Undo said stays on it while it is still listed. Pure. */
export function mergeRows(was: readonly MergeRow[], merged: readonly OrganizeMerged[]): MergeRow[] {
  const said = new Map(was.map((r) => [pairKey(r.pair), r.why] as const));
  return merged.map((m) => {
    const pair = { from: m.from, into: m.into };
    const why = said.get(pairKey(pair));
    return { pair, m, ...(why ? { why } : {}) };
  });
}

export const MERGES_FAILED_WORDS = 'The merges could not be read.';

async function load(node: string): Promise<void> {
  put(node, { loading: true, error: null });
  try {
    const merged = await fetchOrganizeMerges(node);
    put(node, { loading: false, loaded: true, rows: mergeRows(stateOf(node).rows, merged) });
  } catch (err) {
    log.warn('org-threads', 'organize merges not read', { taskId: node, error: err instanceof Error ? err.message : String(err) });
    put(node, { loading: false, error: organizeUnreached(err) ? 'The merges could not be read: Walnut could not reach the server.' : organizeServerWords(err) ?? MERGES_FAILED_WORDS });
  }
}

/** His Undo of one merge: two threads again. A refusal is said on its row, which stays. */
async function undoMerge(node: string, key: string): Promise<void> {
  const row = stateOf(node).rows.find((r) => pairKey(r.pair) === key);
  if (!row || row.busy) return;
  putRow(node, key, { busy: true, why: undefined });
  try {
    // The card's own door (ThreadUndoLine.tsx), on the merged thread's record: it goes whatever became of the kept one.
    await undoOrgThreadChange(node, row.pair.from, { kind: 'merge', at: row.m.at, thread: row.pair.from });
    put(node, { rows: stateOf(node).rows.filter((r) => pairKey(r.pair) !== key) });
    await load(node);
  } catch (err) {
    log.warn('org-threads', 'organize merge not undone', { taskId: node, from: row.pair.from, into: row.pair.into, error: err instanceof Error ? err.message : String(err) });
    putRow(node, key, { busy: false, why: organizeUnreached(err) ? UNREACHED_WORDS : organizeServerWords(err) ?? 'Not undone. Try again.' });
  }
}

export interface OrganizeMergesHandle extends MergesState {
  load: () => void;
  undo: (key: string) => void;
}

/** Built at module level (hooks/useLeanCallback.ts says why): its calls keep the node's id, never the render that asked for them. */
function mergesHandle(s: MergesState, node: string): OrganizeMergesHandle {
  return { ...s, load: () => void load(node), undo: (key) => void undoMerge(node, key) };
}

export function useOrganizeMerges(node: string): OrganizeMergesHandle {
  const s = useSyncExternalStore(subscribe, () => lists.get(node) ?? EMPTY);
  return useMemo(() => mergesHandle(s, node), [s, node]);
}

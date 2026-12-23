/**
 * The merges of one node's Threads (experiment threads_organize), as the merges section reads them
 * (ThreadOrganizeMerges.tsx): the pairs proposed, then the merges he applied that can still be split
 * back. Nothing merges here without his press: Apply, Skip and Split back are each one call, and
 * Apply all is his Apply on each pair still listed, one at a time.
 *
 * Both lists are the SERVER's (`GET merges`), read again after every call that changes them, so a
 * merge he applied reads "Merged" with "Split back" after a reload too and none is kept from an
 * earlier run. The page keeps only what a call of his said when it did not go: a refusal (the
 * thread now waits on his decision, a card changed since) is said on that pair in the server's
 * words, the pair stays, and Apply all leaves it out until he presses its own Apply.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { applyOrganizeMerge, fetchOrganizeMerges, organizeServerWords, organizeUnreached, skipOrganizeMerge, splitBackOrganizeMerge, type MergeProposal, type OrganizeMergeList, type OrganizeMerged } from '@/api/org-organize';
import { log } from '@/utils/log';
import { UNREACHED_WORDS } from './thread-write-failure';

/** A pair as the server names it in a call: the thread that goes (or went) and the one kept. */
export interface Pair { from: string; into: string }

/** One pair as drawn: proposed (with how sure and why) or merged (with Split back), a call of its own out, and what its last call said when it did not go. */
export type MergeRow =
  | { status: 'proposed'; pair: Pair; p: MergeProposal; busy?: boolean; why?: string; /** Its last Apply did not go: Apply all leaves it out. */ refused?: boolean }
  | { status: 'merged'; pair: Pair; m: OrganizeMerged; busy?: boolean; why?: string };

export interface MergesState { loading: boolean; /** The server's list was read at least once. */ loaded: boolean; error: string | null; rows: MergeRow[]; all: boolean; /** The pairs he split back here since the last run started (their keys): what the run's result says of them, never what is listed. */ split: string[] }

const EMPTY: MergesState = { loading: false, loaded: false, error: null, rows: [], all: false, split: [] };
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

function putRow(node: string, key: string, to: Partial<Pick<MergeRow, 'busy' | 'why'>> & { refused?: boolean }): void {
  put(node, { rows: stateOf(node).rows.map((r) => (pairKey(r.pair) === key ? ({ ...r, ...to } as MergeRow) : r)) });
}

/** Tests: forget every list. */
export function resetOrganizeMergesForTests(): void {
  lists.clear();
  tell();
}

/**
 * The rows after a read of the server: its proposals, then its merges, newest first as it lists
 * them. What a pair's last call said stays on it while the pair is still listed the same way. Pure.
 */
export function mergeRows(was: readonly MergeRow[], list: OrganizeMergeList): MergeRow[] {
  const said = new Map(was.filter((r) => r.why).map((r) => [`${r.status}:${pairKey(r.pair)}`, r] as const));
  const kept = (status: MergeRow['status'], pair: Pair): { why?: string; refused?: boolean } => {
    const r = said.get(`${status}:${pairKey(pair)}`);
    return r ? { why: r.why!, ...(r.status === 'proposed' && r.refused ? { refused: true } : {}) } : {};
  };
  return [
    ...list.proposals.map((p): MergeRow => { const pair = { from: p.from.id, into: p.into.id }; return { status: 'proposed', pair, p, ...kept('proposed', pair) }; }),
    ...list.merged.map((m): MergeRow => { const pair = { from: m.from, into: m.into }; return { status: 'merged', pair, m, ...kept('merged', pair) }; }),
  ];
}

/** How many pairs are proposed, how many "Apply all" would apply (not the ones just refused), and how many are merged. Pure. */
export function mergeCounts(rows: readonly MergeRow[]): { proposed: number; applies: number; merged: number } {
  const proposed = rows.filter((r) => r.status === 'proposed');
  return { proposed: proposed.length, applies: proposed.filter((r) => r.status === 'proposed' && !r.refused).length, merged: rows.length - proposed.length };
}

export const MERGES_FAILED_WORDS = 'The merges could not be read.';
const failed = (err: unknown, fallback: string): string => (organizeUnreached(err) ? UNREACHED_WORDS : organizeServerWords(err) ?? fallback);

async function load(node: string): Promise<void> {
  put(node, { loading: true, error: null });
  try {
    const list = await fetchOrganizeMerges(node);
    put(node, { loading: false, loaded: true, rows: mergeRows(stateOf(node).rows, list) });
  } catch (err) {
    log.warn('org-threads', 'organize merges not read', { taskId: node, error: err instanceof Error ? err.message : String(err) });
    put(node, { loading: false, error: organizeUnreached(err) ? 'The merges could not be read: Walnut could not reach the server.' : organizeServerWords(err) ?? MERGES_FAILED_WORDS });
  }
}

/** A new run starts: the pairs split back before it are no part of its result. */
export function forgetOrganizeSplits(node: string): void {
  if (lists.get(node)?.split.length) put(node, { split: [] });
}

/** Read the node's merges again when the page holds them (a list never opened is not read for nothing). */
export function rereadOrganizeMerges(node: string): void {
  if (lists.get(node)?.loaded) void load(node);
}

const rowOf = (node: string, key: string, status: MergeRow['status']): MergeRow | undefined => stateOf(node).rows.find((r) => r.status === status && pairKey(r.pair) === key);

/** His Apply on one pair. True: merged. A refusal is said on the pair, which stays. */
async function apply(node: string, key: string): Promise<boolean> {
  const row = rowOf(node, key, 'proposed');
  if (!row || row.busy) return false;
  putRow(node, key, { busy: true, why: undefined, refused: false });
  try {
    await applyOrganizeMerge(node, row.pair.from, row.pair.into);
    // Merged again: no longer a pair he split back.
    put(node, { split: stateOf(node).split.filter((k) => k !== key) });
    putRow(node, key, { busy: false });
    // The server lists it among its merges now, with Split back.
    await load(node);
    return true;
  } catch (err) {
    log.warn('org-threads', 'organize merge not applied', { taskId: node, from: row.pair.from, into: row.pair.into, error: err instanceof Error ? err.message : String(err) });
    putRow(node, key, { busy: false, why: failed(err, 'Not merged. Try again.'), refused: true });
    return false;
  }
}

async function skip(node: string, key: string): Promise<void> {
  const row = rowOf(node, key, 'proposed');
  if (!row || row.busy) return;
  putRow(node, key, { busy: true, why: undefined });
  try {
    await skipOrganizeMerge(node, row.pair.from, row.pair.into);
    const gone = rowOf(node, key, 'proposed');
    put(node, { rows: stateOf(node).rows.filter((r) => r !== gone) });
  } catch (err) {
    log.warn('org-threads', 'organize merge not skipped', { taskId: node, from: row.pair.from, into: row.pair.into, error: err instanceof Error ? err.message : String(err) });
    putRow(node, key, { busy: false, why: failed(err, 'Not skipped. Try again.') });
  }
}

async function splitBack(node: string, key: string): Promise<void> {
  const row = rowOf(node, key, 'merged');
  if (!row || row.busy) return;
  putRow(node, key, { busy: true, why: undefined });
  try {
    await splitBackOrganizeMerge(node, row.pair.from, row.pair.into);
    // Two threads again: the server's list says so, and whether it proposes the pair anew.
    const gone = rowOf(node, key, 'merged');
    put(node, { rows: stateOf(node).rows.filter((r) => r !== gone), split: [...stateOf(node).split.filter((k) => k !== key), key] });
    await load(node);
  } catch (err) {
    log.warn('org-threads', 'organize merge not split back', { taskId: node, from: row.pair.from, into: row.pair.into, error: err instanceof Error ? err.message : String(err) });
    putRow(node, key, { busy: false, why: failed(err, 'Not split back. Try again.') });
  }
}

/** His Apply on every pair still listed that was not just refused, one at a time: a refused one stays with its words and the rest go on. */
async function applyAll(node: string): Promise<void> {
  if (stateOf(node).all) return;
  put(node, { all: true });
  try {
    const keys = stateOf(node).rows.filter((r) => r.status === 'proposed' && !r.refused).map((r) => pairKey(r.pair));
    for (const key of keys) await apply(node, key);
  } finally {
    put(node, { all: false });
  }
}

export interface OrganizeMergesHandle extends MergesState {
  load: () => void;
  apply: (key: string) => void;
  skip: (key: string) => void;
  splitBack: (key: string) => void;
  applyAll: () => void;
}

/** Built at module level (hooks/useLeanCallback.ts says why): its calls keep the node's id, never the render that asked for them. */
function mergesHandle(s: MergesState, node: string): OrganizeMergesHandle {
  return {
    ...s,
    load: () => void load(node),
    apply: (key) => void apply(node, key),
    skip: (key) => void skip(node, key),
    splitBack: (key) => void splitBack(node, key),
    applyAll: () => void applyAll(node),
  };
}

export function useOrganizeMerges(node: string): OrganizeMergesHandle {
  const s = useSyncExternalStore(subscribe, () => lists.get(node) ?? EMPTY);
  return useMemo(() => mergesHandle(s, node), [s, node]);
}

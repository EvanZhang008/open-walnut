/**
 * Which of the questions that wait on him a node still has to check, and which it reported checked. A question named
 * once and then never again is a question nobody checks: on 2026-12-30 a lead got 73 in one note, handled a few, and
 * the rest came in no later note. So a question comes back until the node says it opened it
 * (POST /api/v1/org/nodes/:id/asks-checked, by the code on its line), a part of them in each note: the new ones first,
 * then the ones named longest ago, each at most once a day: one its task still has to change waits for that task. What is
 * no longer asked leaves by itself.
 *
 * A report is taken only for a question whose card (or task) the node read since the note that named it: on 2026-12-31
 * five were reported 4 to 11 seconds after their note, from memory, and a card changes between two notes. The read is a
 * fact the server sees (openedByCaller, on the routes thread_get and task_get read), so it is kept, never asked of the node.
 */
import type { Asking } from './day-words.js';
import { readReflectionState, updateReflectionState, type ReflectionState } from './state.js';

/** Questions one note names: what a node can open and check in one turn. The rest are counted, and come next. */
export const ASKS_PER_NOTE = 15;
const CODE_LENGTH = 8;
/** A question comes again this long after a note named it: once a day, whichever hour that note went. */
export const ASK_AGAIN_MS = 20 * 3600_000;

/** A question with the hash it is remembered by (its whole key), and the code its line shows. */
export type KeyedAsking = Asking & { hash: string };
export const askCode = (hash: string): string => hash.slice(0, CODE_LENGTH);

/** When a note last named each. A release before asksChecked asked no report, so what it named counts as not named. Pure. */
export const namedBefore = (state: ReflectionState): Record<string, string> => (state.asksChecked && state.askedTold) || {};

/** The questions this note names, and how many more nobody checked. Pure. */
export function asksToCheck(open: readonly KeyedAsking[], state: ReflectionState, nowMs: number): { now: Array<KeyedAsking & { again: boolean }>; later: number } {
  const before = namedBefore(state);
  const told = (a: KeyedAsking): string => before[a.hash] ?? '';
  const left = open.filter((a) => !state.asksChecked?.[a.hash] && !(nowMs - Date.parse(told(a)) < ASK_AGAIN_MS)).sort((a, b) => told(a).localeCompare(told(b)));
  const now = left.slice(0, ASKS_PER_NOTE).map((a) => ({ ...a, again: !!told(a) }));
  return { now, later: left.length - now.length };
}

/** Where a question stands: the task that asks, and the card it is on. */
export interface AskPlace { task: string; card?: string }
export const placeOf = (a: Pick<Asking, 'id' | 'card'>): AskPlace => ({ task: a.id, ...(a.card ? { card: a.card } : {}) });
/** The call that reads it. A card on another task names that task: a private one opens no other way. */
const readCall = (p: AskPlace, nodeId: string): string => (p.card ? `thread_get ${JSON.stringify({ id: p.card, ...(p.task !== nodeId ? { task: p.task } : {}) })}` : `task_get ${JSON.stringify({ id: p.task })}`);

/** Reads still being written down: a report that follows its read at once waits for them. */
const writing = new Set<Promise<unknown>>();

/** The task `readerOf` finds read a card or a task (its whole id) at `atMs`: kept for the questions a note named there. */
export function noteOpened(readerOf: () => Promise<string | null>, place: string, atMs: number): Promise<void> {
  const run = (async () => {
    const nodeId = await readerOf();
    if (!nodeId) return;
    const names = (s: ReflectionState): string[] => Object.entries(s.askedAt ?? {})
      .filter(([h, where]) => (where.card ?? where.task) === place && !openedSince(s, h)).map(([h]) => h);
    // Nearly every read is of something no note named: only the first one after a note writes.
    if (!names(await readReflectionState(nodeId)).length) return;
    const at = new Date(atMs).toISOString();
    await updateReflectionState(nodeId, (s) => { s.askedOpened = { ...s.askedOpened, ...Object.fromEntries(names(s).map((h) => [h, at])) }; });
  })();
  writing.add(run);
  return run.finally(() => { writing.delete(run); });
}

/** Whether the node read it after the note that last named it. One an older release named has no place kept: taken as read. */
const openedSince = (s: ReflectionState, hash: string): boolean => !s.askedAt?.[hash] || (s.askedOpened?.[hash] ?? '') >= (s.askedTold?.[hash] ?? '');

export interface AsksReport { checked: string[]; unknown: string[]; not_opened?: Array<{ code: string; read: string }>; next?: string }

/**
 * The node opened these and found them right, or put them right. `unknown`: codes no note of this node named.
 * `not_opened`: not taken, with the read each still needs.
 */
export async function markAsksChecked(nodeId: string, codes: readonly string[], nowMs: number): Promise<AsksReport> {
  await Promise.allSettled([...writing]);
  const state = await readReflectionState(nodeId);
  const known = Object.keys(state.askedTold ?? {});
  const hashes = new Map(codes.map((c) => [c, known.filter((k) => askCode(k) === c)]));
  const unopened = new Map(codes.flatMap((c) => { const h = hashes.get(c)!.find((k) => !openedSince(state, k)); return h ? [[c, state.askedAt![h]!] as const] : []; }));
  const checked = codes.filter((c) => hashes.get(c)!.length && !unopened.has(c));
  if (checked.length) {
    const at = new Date(nowMs).toISOString();
    await updateReflectionState(nodeId, (s) => { s.asksChecked = { ...s.asksChecked, ...Object.fromEntries(checked.flatMap((c) => hashes.get(c)!.map((h) => [h, at]))) }; });
  }
  return {
    checked, unknown: codes.filter((c) => !hashes.get(c)!.length),
    ...(unopened.size ? {
      not_opened: [...unopened].map(([code, place]) => ({ code, read: readCall(place, nodeId) })),
      next: 'Those in not_opened were not taken: you have not read them since the note named them, and they may have changed. Read each with the call beside it, judge it as it stands now, then report its code again.',
    } : {}),
  };
}

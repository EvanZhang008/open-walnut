/**
 * Which of the questions that wait on him a node still has to check, and which it reported checked. A question named
 * once and then never again is a question nobody checks: on 2026-12-30 a lead got 73 in one note, handled a few, and
 * the rest came in no later note. So a question comes back until the node says it opened it
 * (POST /api/v1/org/nodes/:id/asks-checked, by the code on its line), a part of them in each note: the new ones first,
 * then the ones named longest ago, each at most once a day: one its task still has to change waits for that task. What is
 * no longer asked leaves by itself.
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

/** The node opened these and found them right, or put them right. `unknown`: codes no note of this node named. */
export async function markAsksChecked(nodeId: string, codes: readonly string[], nowMs: number): Promise<{ checked: string[]; unknown: string[] }> {
  const known = Object.keys((await readReflectionState(nodeId)).askedTold ?? {});
  const hashes = new Map(codes.map((c) => [c, known.filter((k) => askCode(k) === c)]));
  const checked = codes.filter((c) => hashes.get(c)!.length);
  if (checked.length) {
    const at = new Date(nowMs).toISOString();
    await updateReflectionState(nodeId, (s) => { s.asksChecked = { ...s.asksChecked, ...Object.fromEntries(checked.flatMap((c) => hashes.get(c)!.map((h) => [h, at]))) }; });
  }
  return { checked, unknown: codes.filter((c) => !hashes.get(c)!.length) };
}

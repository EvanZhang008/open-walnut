/**
 * Two kinds of finished thread, by the node's own word (2026-11-30, the user, paraphrased: one still
 * needs him to review or verify the result; the other only tells him it is finished, matters less,
 * belongs in a group folded by default, and is acknowledged by itself after about a day).
 *
 *   answered  the result is in and he has something to read or verify: in his sight with its answer,
 *             never closed by a clock (only the settled rule, thread-settle.ts, closes it unclicked);
 *   done      finished, nothing for him to look at: the node's status line said `done` on his own
 *             request (sessions/status-threads.ts patchForLine). Stored as answered with `doneAt`,
 *             no new state an older release would not know. It stops counting as waiting for him
 *             (thread-groups.ts: its own group, never in FOR_HIM_GROUPS), and closes by itself
 *             DONE_DAY_MS after its newest answer when he did nothing (thread-settle.ts doneDayFile).
 *             His message in it, or any later answer, makes it the ordinary kind again.
 *
 * Two switches: `threads_close_settled` (it stops counting, and its clock) and `threads_done_group`
 * (the look: its folded group, and Done's tag reading "To review"). Each side hands its own reader of
 * them in (setDoneKindRead): the server's switch sync, the web's experiment flags. Pure and web-safe.
 */
import type { ViewThread } from './thread-view.js';

/** How long a done thread waits for him after its newest answer before it closes by itself. */
export const DONE_DAY_MS = 24 * 3600_000;

export interface DoneKindSwitches { counts: boolean; group: boolean }
let read: () => DoneKindSwitches = () => ({ counts: false, group: false });

/** Where the switches are read: the server (thread-settle.ts) and the web (done-kind-switch.ts) each hand theirs in. */
export function setDoneKindRead(fn: () => DoneKindSwitches): void { read = fn; }
/** A done thread is its own kind: out of every count, and on its clock. */
export const doneKindCounts = (): boolean => read().counts;
/** A done thread is drawn in its own folded group, and Done's tag reads "To review". */
export const doneGroupShown = (): boolean => read().counts && read().group;

type DoneShape = Pick<ViewThread, 'messages' | 'replyAt' | 'doneAt'> & { state: string; closed?: unknown };

/** The node said done on it, and nothing came since (no word of his, no newer summary). Pure. */
export function doneKind(t: DoneShape): boolean {
  const at = t.doneAt;
  if (!at || t.closed || t.state !== 'answered') return false;
  return !t.messages.some((m) => m.at > at) && !(t.replyAt && t.replyAt > at);
}

/** Its newest answer: an answer under his message, its summary, or the done line itself. Pure. */
export function newestAnswerOf(t: DoneShape): string {
  return [t.doneAt, t.replyAt, ...t.messages.map((m) => m.answer?.at)].filter((x): x is string => !!x).sort().pop() ?? '';
}

/** A done thread whose newest answer is DONE_DAY_MS old. Pure. */
export function doneDayPassed(t: DoneShape, now: number): boolean {
  return doneKind(t) && now - Date.parse(newestAnswerOf(t)) >= DONE_DAY_MS;
}

/**
 * A session's waiting is a snooze (2026-12-24, the user: wait and snooze are the same, a session and a
 * person both use it, and when it runs out the session is told to look again). So a thread a session leaves
 * waiting (pending) always has a time: the one it gave (thread_update `snooze`, a card line's `until`), the
 * one that still runs, or a default. At that time the session is woken (thread-snooze-wake.ts), so nothing
 * waits with nobody to look at it.
 *
 * THE one place that says which times are a default (ThreadSnoozed.byDefault) and what one is worth. A time
 * nobody chose costs its session a turn and says nothing of when the work can go on (2026-12-25), so:
 *  - it goes on until something changes (his message, words for him, work on it, a time that was chosen): each
 *    wake, a chosen time's too, leaves the next one on the thread, a longer one (WAIT_STEPS), so a session with nothing new writes
 *    nothing, and a thread it left without a word is not forgotten;
 *  - the defaults of one session end together, at the earliest of them: one wake, not one each, and none waits past
 *    its time (at the latest of them, new ones coming all day held the old ones for ever);
 *  - a task that is parked (WAITING) has a clock or a trigger of its own that brings it back: its defaults take
 *    that time (`clock`) and wake nobody, so the park stays (thread-wait-settle.ts);
 *  - its task complete, or stopped by him, it ends in silence, and no other task is ever woken for it. Only when its
 *    session failed or is gone does the card say so: he does not know that yet.
 * A snooze of his is his: no write of a session changes one that still runs (threads-model.ts hisSnoozeRuns).
 *
 * Asked by the store for every write that is a session's own word (threads-store.ts: a thread_create or
 * thread_update of its own, a card line, a line of its status answer), whatever door it came through. Not a
 * wait of the session's: a write of Walnut's own that sets a thread aside, one that waits while another task
 * asks him, the card Walnut opened for the task's own question while it holds it (it waits on him), one folded under a new decision, one whose work the node says goes on (placed so since his Acknowledge, and he wrote nothing since: isKnown). Whatever else left a
 * thread waiting with no time (one from before this rule, his Acknowledge of the news on it), the step of the
 * snoozes finds it and gives it one (waitsUntimed, thread-wait-settle.ts), so none is ever without.
 */
import { holdsItsAsk } from './held-marks.js';
import { isKnown, placedSinceAck } from './thread-known.js';
import { snoozeDueAt } from './thread-snooze-due.js';
import { threadStatus, type Status5Thread } from './thread-status5.js';
import { newsSince } from './thread-view.js';
import type { OrgThread, ThreadPatch, ThreadSnoozed, ThreadWriter } from './threads-model.js';

/** How many hours a default lasts: the first, and each one after a wake of which nothing came. It ends at a week, for one woken every day for ever costs a turn a day and says nothing. */
export const WAIT_STEPS = [4, 12, 24, 72, 168] as const;
const HOUR_MS = 60 * 60_000;
/** How long the `n`th default in a row lasts. */
export const defaultWaitHours = (n: number): number => WAIT_STEPS[Math.min(Math.max(n, 1), WAIT_STEPS.length) - 1]!;
export const defaultWaitMs = (n: number): number => defaultWaitHours(n) * HOUR_MS;
/** The same as the session is told it: the wake of an earlier one looks at this one too. */
export const defaultWaitWords = (n: number): string => { const h = defaultWaitHours(n); return `at most ${h > 24 ? `${h / 24} days` : `${h} h`}`; };

/** The time `t`'s snooze still has to run at `nowMs`, or null: none, over, or ended by news. Pure. */
export function waitRuns(t: OrgThread, nowMs: number): string | null {
  const due = snoozeDueAt(t);
  return due !== null && !t.snoozed!.ended && due > nowMs ? t.snoozed!.until : null;
}

/** The node says work goes on on `t`: its state, or its place for one he acknowledged. Pure. */
const workGoesOn = (t: OrgThread): boolean => t.state === 'working' || (isKnown(t) && placedSinceAck(t)?.to === 'working');

/** `t` waits, and the wait is its session's: not one where another task asks him or whose own first post is the question he has yet to answer, folded under a new decision, or whose work the node says goes on. Pure. */
const itsWait = (t: OrgThread): boolean =>
  t.state === 'pending' && !t.closed && !t.movedTo && !t.mergedInto && !t.askOwner && !holdsItsAsk(t) && !workGoesOn(t);

/** `t` reads as waiting, on his page and by its node's word, with no time to come: none was set, or it ended. What he has not read keeps it his, so it is not yet waiting. Pure. */
export function waitsUntimed(t: OrgThread): boolean {
  if (!itsWait(t) || (t.snoozed && snoozeDueAt(t) !== null)) return false;
  return threadStatus(t as unknown as Status5Thread, 0) === 'wait';
}

/** The session `by`'s default on `t` that has yet to end, or undefined. Pure. */
export function defaultWaitOf(t: OrgThread, by?: ThreadWriter): ThreadSnoozed | undefined {
  const s = t.snoozed;
  return s?.byDefault && !s.ended && (!by || s.by === by) && snoozeDueAt(t) !== null ? s : undefined;
}

/**
 * What waiting `t` goes on with when its time came and the session `by` is woken at `nowMs`: a longer default after a
 * default, the first one after a time a session chose, so a wake left without a word is not the last. None after a
 * snooze of his, whose end puts the card back in Needs you, nor once it is closed, no longer waits, or something came. Pure.
 */
export function nextWait(t: OrgThread, by: ThreadWriter, nowMs: number): ThreadSnoozed | undefined {
  const s = t.snoozed;
  if (!s || s.by === 'human' || !itsWait(t) || newsSince(t, s)) return undefined;
  const n = Math.min((s.byDefault ?? 0) + 1, WAIT_STEPS.length);
  return { until: new Date(nowMs + defaultWaitMs(n)).toISOString(), at: new Date(nowMs).toISOString(), by, byDefault: n };
}

/** The first time nobody chose, for the session `by`, from `nowMs`. */
export const firstWait = (by: ThreadWriter, nowMs: number): ThreadSnoozed => ({ until: new Date(nowMs + defaultWaitMs(1)).toISOString(), at: new Date(nowMs).toISOString(), by, byDefault: 1 });

/** What the store knows of a write beside its result: the thread before it, and whether it has words for him. */
export interface WaitWrite { was?: OrgThread | undefined; fresh?: boolean }

/**
 * `t` as a session's write at `at` leaves it. Waiting, it has a time. Back at work after a wait of the session's own,
 * that wait is over, else his page reads Snoozed while the work goes on. Itself when neither. Pure.
 */
export function withWaitTime(t: OrgThread, by: ThreadWriter, at: string, { was, fresh = false }: WaitWrite = {}): OrgThread {
  if (!by.startsWith('task:') || t.closed || t.movedTo || t.mergedInto) return t;
  if (was?.state === 'pending' && workGoesOn(t) && t.snoozed?.by === by && t.snoozed.at === was.snoozed?.at) {
    const { snoozed: _over, ...atWork } = t;
    return atWork;
  }
  if (!itsWait(t)) return t;
  const running = waitRuns(t, Date.parse(at));
  // One that runs stays, but a long default with words for him now is a short one again.
  if (running && !(fresh && t.snoozed!.by === by && (t.snoozed!.byDefault ?? 0) > 1)) return t;
  const s = t.snoozed;
  const n = !fresh && s?.byDefault && s.by === by && !newsSince(t, s) ? s.byDefault : 1;
  return { ...t, snoozed: { until: new Date(Date.parse(at) + defaultWaitMs(n)).toISOString(), at, by, byDefault: n } };
}

/** What the call that left `t` waiting with no time is answered (`patch`: what it asked), or none. Pure. */
export function waitNote(t: OrgThread, patch: Pick<ThreadPatch, 'snooze'>, by: ThreadWriter): string | undefined {
  if (patch.snooze?.trim() || !t.snoozed?.byDefault || t.closed || t.snoozed.by !== by || t.snoozed.at !== t.updatedAt) return undefined;
  return `No time given: you are woken in ${defaultWaitWords(t.snoozed.byDefault)} to look at it again, or when your task's own wait ends if it is parked. Give snooze ("2d") to choose the time.`;
}

/**
 * When the snoozes of every node's threads end, kept in memory: what a write of a node's threads
 * (threads-store.ts mutateThreads) tells the timer (thread-recheck.ts startThreadRecheck), so a session is
 * woken at that time (thread-snooze-wake.ts) and not at the next pass. The threads' own files stay the record.
 */
import { movedAway, parseSnoozeUntil, SNOOZE_MIN_MS, type OrgThread, type ThreadsFile } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { newsSince } from './thread-view.js';

/** A wake recorded as on its way and not confirmed (a failed send, a restart before it) is tried again after this. */
export const SNOOZE_RETRY_MS = 10 * 60_000;

/** When there is something to do for the snooze on `t` (ms), or null: none set, ended early, or dealt with. Pure. */
export function snoozeDueAt(t: OrgThread): number | null {
  const s = t.snoozed;
  if (!s || t.closed || movedAway(t) || mergedAway(t) || newsSince(t, s.at)) return null;
  const until = Date.parse(s.until);
  if (!Number.isFinite(until)) return null;
  if (!s.ended) return until;
  return s.ended.pending ? Math.max(until, Date.parse(s.ended.at) + SNOOZE_RETRY_MS) : null;
}

/** node -> the soonest time one of its snoozes needs this. */
const ends = new Map<string, number>();
/** node -> who set its snoozes that still have to end, each with the soonest end. */
const setters = new Map<string, ReadonlyMap<string, number>>();
/** No step has anything to do before this, whatever is due (holdSnoozes). */
let heldUntil = 0;
let sooner: (() => void) | null = null;

/** What `file` still holds to do, kept by node: called on every write of a node's threads, and on the first read. */
export function noteSnoozes(node: string, file: Pick<ThreadsFile, 'threads'>): void {
  const by = new Map<string, number>();
  for (const t of file.threads) {
    const at = snoozeDueAt(t);
    if (at !== null) by.set(t.snoozed!.by, Math.min(at, by.get(t.snoozed!.by) ?? at));
  }
  if (by.size) setters.set(node, by); else setters.delete(node);
  const due = file.threads.reduce<number | null>((min, t) => { const at = snoozeDueAt(t); return at !== null && (min === null || at < min) ? at : min; }, null);
  if (due === null) { ends.delete(node); return; }
  if (ends.get(node) === due) return;
  ends.set(node, due);
  sooner?.();
}

/** The soonest time a pass has something to do here, or null. */
export const nextSnoozeEnd = (): number | null => (ends.size ? Math.max(heldUntil, Math.min(...ends.values())) : null);
/** Called when a write set a time: the pass plans its next run again. */
export function onSnoozeSet(fn: (() => void) | null): void { sooner = fn; }

/**
 * When the soonest snooze that wakes this task ends (ISO), one it set on a thread or the user's on a thread it
 * holds, while the timer that wakes it then runs here; null for none: a clock of its own, as a parked task's (user-status.ts carrierOf).
 */
export function snoozeWakesTask(taskId: string): string | null {
  if (!sooner) return null;
  const soonest = Math.min(...[...setters].flatMap(([node, by]) => [by.get(`task:${taskId}`) ?? Infinity, node === taskId ? by.get('human') ?? Infinity : Infinity]));
  return Number.isFinite(soonest) ? new Date(soonest).toISOString() : null;
}

/** The nodes with something due at `nowMs`. */
export const snoozesDueAt = (nowMs: number): string[] => (nowMs < heldUntil ? [] : [...ends].filter(([, at]) => at <= nowMs).map(([node]) => node));

/** Nothing more is due before `until`: a step started as many sessions as one step may (thread-snooze-wake.ts), and the rest are not a crowd. */
export function holdSnoozes(until: number): void { heldUntil = until; }

/** `node` could not be dealt with now: looked at again after `ms`. */
export function putOffSnooze(node: string, nowMs: number, ms = SNOOZE_RETRY_MS): void { ends.set(node, nowMs + ms); }
/** What is due at `nowMs` and cannot be dealt with now is looked at again after SNOOZE_RETRY_MS, never at once: a run must not spin. */
export function putOffSnoozes(nowMs = Date.now()): void {
  for (const node of snoozesDueAt(nowMs)) putOffSnooze(node, nowMs);
}

/** What the session is told when the store made its snooze longer than it `asked` (threads-model.ts SNOOZE_MIN_MS), or none. Pure. */
export function snoozeRaisedNote(t: OrgThread, asked: string | undefined, by: string): string | undefined {
  if (!asked?.trim() || by === 'human' || t.snoozed?.by !== by) return undefined;
  const s = t.snoozed;
  return Date.parse(parseSnoozeUntil(asked, s.at)) < Date.parse(s.until)
    ? `A snooze you set lasts at least ${SNOOZE_MIN_MS / 60_000} minutes, for each one is a turn of yours: you are woken at ${s.until}.` : undefined;
}

/** For tests: forget the times of this process. */
export function _resetSnoozesForTesting(): void { ends.clear(); setters.clear(); heldUntil = 0; sooner = null; }

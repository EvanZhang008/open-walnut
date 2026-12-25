/**
 * When the snoozes of every node's threads end, kept in memory: what a write of a node's threads
 * (threads-store.ts mutateThreads) tells the timer (thread-recheck.ts startThreadRecheck), so a session is
 * woken at that time (thread-snooze-wake.ts) and not at the next pass. The threads' own files stay the record.
 */
import { hisSnoozeRuns, movedAway, parseSnoozeUntil, SNOOZE_MIN_MS, type OrgThread, type ThreadsFile } from './threads-model.js';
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
/** node -> the tasks whose sessions left a thread of it waiting with no time (thread-wait-time.ts), each with those threads' times. */
const defaults = new Map<string, ReadonlyMap<string, string>>();
/** task -> when its defaults are to be looked at together (thread-wait-settle.ts). */
const unsettled = new Map<string, number>();
/** No step has anything to do before this, whatever is due (holdSnoozes). */
let heldUntil = 0;
let sooner: (() => void) | null = null;

/** What `file` still holds to do, kept by node: called on every write of a node's threads, and on the first read. */
export function noteSnoozes(node: string, file: Pick<ThreadsFile, 'threads'>): void {
  noteDefaults(node, file);
  const by = new Map<string, number>();
  for (const t of file.threads) {
    const at = snoozeDueAt(t);
    // A default that took its parked task's own clock wakes nobody (thread-wait-settle.ts).
    if (at !== null && !t.snoozed!.clock) by.set(t.snoozed!.by, Math.min(at, by.get(t.snoozed!.by) ?? at));
  }
  if (by.size) setters.set(node, by); else setters.delete(node);
  const due = file.threads.reduce<number | null>((min, t) => { const at = snoozeDueAt(t); return at !== null && (min === null || at < min) ? at : min; }, null);
  if (due === null) { ends.delete(node); return; }
  if (ends.get(node) === due) return;
  ends.set(node, due);
  sooner?.();
}

/** The defaults of `node`, by the task that left them; a task whose defaults changed has them looked at together. */
function noteDefaults(node: string, file: Pick<ThreadsFile, 'threads'>): void {
  const now = new Map<string, string>();
  for (const t of file.threads) {
    const s = t.snoozed;
    if (!s?.byDefault || s.ended || !s.by.startsWith('task:') || snoozeDueAt(t) === null) continue;
    const task = s.by.slice(5);
    now.set(task, `${now.get(task) ?? ''} ${t.id}@${s.until}${s.clock ? 'c' : ''}`);
  }
  const was = defaults.get(node);
  if (now.size) defaults.set(node, now); else defaults.delete(node);
  for (const [task, is] of now) if (was?.get(task) !== is) unsettle(task, 0);
}
/** The nodes that hold a default of `taskId`. */
export const defaultNodes = (taskId: string): string[] => [...defaults].filter(([, by]) => by.has(taskId)).map(([node]) => node);
/** `taskId`'s defaults are looked at together at `at` (ms). */
export function unsettle(taskId: string, at: number): void {
  if (unsettled.has(taskId) && unsettled.get(taskId)! <= at) return;
  unsettled.set(taskId, at);
  sooner?.();
}
/** The tasks whose defaults are to be looked at by `nowMs`: those asked for, and those with one due. Taken once. */
export function takeUnsettled(nowMs: number): string[] {
  const due = [...unsettled].filter(([, at]) => at <= nowMs).map(([task]) => task);
  for (const task of due) unsettled.delete(task);
  if (nowMs >= heldUntil) for (const node of snoozesDueAt(nowMs)) for (const task of defaults.get(node)?.keys() ?? []) if (!due.includes(task)) due.push(task);
  return due;
}

/** The soonest time a pass has something to do here, or null. */
export const nextSnoozeEnd = (): number | null => {
  const all = [...(ends.size ? [Math.max(heldUntil, Math.min(...ends.values()))] : []), ...unsettled.values()];
  return all.length ? Math.min(...all) : null;
};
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
  for (const [task, at] of unsettled) if (at <= nowMs) unsettled.set(task, nowMs + SNOOZE_RETRY_MS);
}

/** What the session is told when the store made its snooze longer than it `asked` (threads-model.ts SNOOZE_MIN_MS), or none. Pure. */
export function snoozeRaisedNote(t: OrgThread, asked: string | undefined, by: string): string | undefined {
  if (!asked?.trim() || by === 'human' || t.snoozed?.by !== by) return undefined;
  const s = t.snoozed;
  return Date.parse(parseSnoozeUntil(asked, s.at)) < Date.parse(s.until)
    ? `A snooze you set lasts at least ${SNOOZE_MIN_MS / 60_000} minutes, for each one is a turn of yours: you are woken at ${s.until}.` : undefined;
}

/** What the session is told when the thread it gave a time is one he put aside himself, whose time stands (threads-model.ts hisSnoozeRuns), or none. Pure. */
export function hisSnoozeNote(t: OrgThread, asked: string | undefined, by: string): string | undefined {
  if (asked === undefined || by === 'human' || !hisSnoozeRuns(t, t.updatedAt)) return undefined;
  return `He put this thread aside himself until ${t.snoozed!.until}: that stands, and you are woken then.`;
}

/** For tests: forget the times of this process. */
export function _resetSnoozesForTesting(): void { ends.clear(); setters.clear(); defaults.clear(); unsettled.clear(); heldUntil = 0; sooner = null; }

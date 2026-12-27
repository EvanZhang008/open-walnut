/**
 * When the snoozes of every node's threads end, kept in memory: what a write of a node's threads
 * (threads-store.ts mutateThreads) tells the timer (thread-recheck.ts startThreadRecheck), so a session is
 * woken at that time (thread-snooze-wake.ts) and not at the next pass. The threads' own files stay the record.
 */
import { hisSnoozeRuns, parseSnoozeUntil, SNOOZE_MIN_MS, type OrgThread, type ThreadsFile } from './threads-model.js';
import { SNOOZE_RETRY_MS, snoozeDueAt } from './thread-snooze-due.js';
import { waitsUntimed } from './thread-wait-time.js';

export { SNOOZE_RETRY_MS, snoozeDueAt };

/** node -> the soonest time one of its snoozes needs this. */
const ends = new Map<string, number>();
/** node -> who set its snoozes that still have to end, each with the soonest end. */
const setters = new Map<string, ReadonlyMap<string, number>>();
/** node -> the tasks with a time nobody chose there, or (the node itself) a waiting thread with none yet (thread-wait-time.ts), each with those threads' times. */
const defaults = new Map<string, ReadonlyMap<string, string>>();
/** task -> when its defaults are to be looked at together (thread-wait-settle.ts). */
const unsettled = new Map<string, number>();
/**
 * No step has anything to do in this time, whatever is due (holdSnoozes). By both its ends: a clock set back
 * leaves it, or the wakes would stop until the clock is there again (2026-12-25). It begins as long before the
 * step as it lasts after it, so a clock put right by a second or two leaves the steps apart.
 */
let held = { from: 0, until: 0 };
const heldAt = (nowMs: number): boolean => nowMs >= held.from && nowMs < held.until;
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
    if (waitsUntimed(t)) { now.set(node, `${now.get(node) ?? ''} ${t.id}@${UNTIMED}`); continue; }
    if (!s?.byDefault || s.ended || !s.by.startsWith('task:') || snoozeDueAt(t) === null) continue;
    const task = s.by.slice(5);
    now.set(task, `${now.get(task) ?? ''} ${t.id}@${s.until}${s.clock ? 'c' : ''}`);
  }
  const was = defaults.get(node);
  if (now.size) defaults.set(node, now); else defaults.delete(node);
  for (const [task, is] of now) if (was?.get(task) !== is) unsettle(task, 0);
  for (const task of was?.keys() ?? []) if (!now.has(task) && !defaultNodes(task).length) unsettled.delete(task);
}
const UNTIMED = 'none';
/** The nodes with a waiting thread that has no time yet: each pass has them looked at again, for one whose session could not be woken may be back (thread-recheck.ts). */
export const untimedNodes = (): string[] => [...defaults].filter(([node, by]) => by.get(node)?.includes(`@${UNTIMED}`)).map(([node]) => node);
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
  for (const node of snoozesDueAt(nowMs)) for (const task of defaults.get(node)?.keys() ?? []) if (!due.includes(task)) due.push(task);
  return due;
}

/** The soonest time a pass has something to do here, or null. */
export const nextSnoozeEnd = (): number | null => {
  const all = [...(ends.size ? [Math.max(heldAt(Date.now()) ? held.until : 0, Math.min(...ends.values()))] : []), ...unsettled.values()];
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
export const snoozesDueAt = (nowMs: number): string[] => (heldAt(nowMs) ? [] : [...ends].filter(([, at]) => at <= nowMs).map(([node]) => node));

/** Nothing more is due for `ms` after `nowMs`: a step started as many sessions as one step may (thread-snooze-wake.ts), and the rest are not a crowd. */
export function holdSnoozes(nowMs: number, ms: number): void { held = { from: nowMs - ms, until: nowMs + ms }; }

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

/** What the session is told when the thread it gave a time is one he put aside himself, whose time stands (threads-model.ts hisSnoozeRuns), or none (one this write set on his words has its own: snooze-said.ts). Pure. */
export function hisSnoozeNote(t: OrgThread, asked: string | undefined, by: string): string | undefined {
  if (asked === undefined || by === 'human' || !hisSnoozeRuns(t, t.updatedAt) || (t.snoozed!.wordsAt && t.snoozed!.at === t.updatedAt)) return undefined;
  return `He put this thread aside himself until ${t.snoozed!.until}: that stands, and you are woken then.`;
}

/** For tests: forget the times of this process. */
export function _resetSnoozesForTesting(): void { ends.clear(); setters.clear(); defaults.clear(); unsettled.clear(); held = { from: 0, until: 0 }; sooner = null; }

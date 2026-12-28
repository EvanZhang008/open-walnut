/**
 * When a card of a Threads list may keep what it drew: one thread's update draws that thread's
 * card, never the other cards of the list (2026-12-16, the user: typing in a full-screen panel
 * whose Threads pane held about 60 threads was "very lagg"; measured: every reply an agent filed
 * on ONE thread drew all 49 cards of the pane in one commit, 2,420 components, long tasks of 200
 * to 550 ms, keys typed meanwhile stalled).
 *
 * Every prop of ThreadItem has its rule below (`ITEM_PROPS`, checked by the compiler and by
 * tests/web/thread-pane-one-card-draws.test.ts): most by identity; the few the list makes anew on
 * every update by what the card reads of them:
 *   all     the whole list: the card reads only the thread it follows (its title), its parent line
 *           (ThreadParentLine linesOf) and the approvals of its work (ThreadApprovals); while any
 *           approval is in the store, the card draws with every draw of the list, as before
 *   now     the list's clock (Date.now() at each update, and at each minute): by what it does to the
 *           times this card's own thread and its tasks hold, so a minute draws a card that says "5m ago"
 *           and keeps one that still says "3h ago" (2026-12-28: each minute drew every card of the list)
 *   shared  the answers shared by several threads: by its members
 *   t       the thread's row by identity, less the list's own mark on it (`left`, thread-left.ts: he acted on it): which list
 *           it stands in reads the mark, no card draws it, and it comes and goes around every press of his
 *   foldPlace  two booleans made anew per draw: by their values
 *   owner   the node's task, replaced on every status write of it (its thread counts move with every
 *           reply): by its fields, its status by the actions a held ask reads; a card holding its
 *           task's ask, by identity
 *   tasks   the tasks the list's threads name, a new array at every write of one of them: by the ones
 *           this card's own thread names (2026-12-28: agents write their tasks' status lines all the
 *           time, and each drew every card and the reply field in it, half a second of the page); the
 *           node's own, which every thread names, by the owner's rule
 *   working the tasks of its own at work now: by their ids
 * `state` is the list's one cards' state (cards-state.ts), the same object across updates.
 */
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { approvalsSnapshot } from '@/components/approvals/approvals-store';
import { experimentalOn } from '@/hooks/useExperimental';
import { sameJson } from '@/utils/same-json';
import { timeAgo } from '@/utils/time';
import { threadTaskIds } from '@open-walnut/thread-groups';
import { taskNamed, threadTaskWords } from './thread-tasks';
import { linesOf } from './ThreadParentLine';
import type { ThreadItem } from './OrgThreads';

type ItemProps = Parameters<typeof ThreadItem>[0];
type Same<K extends keyof ItemProps> = (a: ItemProps[K], b: ItemProps[K], prev: ItemProps, next: ItemProps) => boolean;

const same = <T,>(a: T, b: T): boolean => Object.is(a, b);

/** The same minute of the clock. */
export const sameMinute = (a: number, b: number): boolean => Math.floor(a / 60_000) === Math.floor(b / 60_000);

const TIME = /^\d{4}-\d\d-\d\d/;
const timesHeld = new WeakMap<object, readonly string[]>();
/** Every time a record holds, at any depth. */
function timesOf(record: object): readonly string[] {
  let times = timesHeld.get(record);
  if (!times) {
    const found = new Set<string>();
    const walk = (x: unknown): void => {
      if (typeof x === 'string') { if (x.length <= 35 && TIME.test(x) && Number.isFinite(Date.parse(x))) found.add(x); }
      else if (x && typeof x === 'object') for (const v of Object.values(x)) walk(v);
    };
    walk(record);
    timesHeld.set(record, (times = [...found]));
  }
  return times;
}
/** A time still to come is read by the minute from this long before it: a deadline is told a day ahead (thread-view.ts NEEDS_QUIET_MS). */
const NEAR_MS = 25 * 3600_000;
/** The step and the reach of the limits a card's rules count from a time: 30 minutes to a late reply, a day to the archive, a day and 30 minutes to an ask gone quiet. */
const LIMIT_STEP_MS = 30 * 60_000, LIMIT_REACH_MS = 48 * 3600_000;
/** What the clock makes of one time: its age in words, and the limits it has passed. */
function clockReads(at: string, now: number): string | number {
  const age = now - Date.parse(at);
  if (age < 0) return age < -NEAR_MS ? 'ahead' : Math.floor(now / 60_000);
  return age < LIMIT_REACH_MS ? `${timeAgo(at, { now })} ${Math.floor(age / LIMIT_STEP_MS)}` : timeAgo(at, { now });
}
const dayOf = (now: number): string => new Date(now).toDateString();
/** The clock moved nothing this card draws: no age, no limit, and not the day ("today", "yesterday"). */
function sameClock(a: number, b: number, _prev: ItemProps, next: ItemProps): boolean {
  if (sameMinute(a, b)) return true;
  // The node's own ask is drawn from the task's record, whose times the thread does not hold.
  if (next.t.heldAsk || dayOf(a) !== dayOf(b)) return false;
  const ids = statusTasks(next.t);
  return [next.t, ...next.tasks.filter((x) => ids.has(x.id))].every((x) => timesOf(x).every((at) => clockReads(at, a) === clockReads(at, b)));
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/** What a card reads of the whole list besides its own thread (see the header). */
function sameReads(a: readonly OrgThread[], b: readonly OrgThread[], prev: ItemProps, next: ItemProps): boolean {
  // An approval in the store: drawn again with the list, as before. Not by identity: a card kept since
  // an earlier list (memo compares with the last list given, not the one it drew) would place a new
  // approval by that older list.
  const { items, done } = approvalsSnapshot();
  if (items.size || Object.keys(done).length) return false;
  if (a === b) return true;
  const id = next.t.id;
  if (prev.t.follows !== next.t.follows) return false;
  if (next.t.follows && a.find((x) => x.id === next.t.follows)?.title !== b.find((x) => x.id === next.t.follows)?.title) return false;
  if (!experimentalOn('threads_layers')) return true;
  return sameJson(linesOf(a).get(id), linesOf(b).get(id));
}

/** The node's task as the card reads it: every field but the times its session's turns move, its status only by its actions (heldItem). */
const ownerKeys = new WeakMap<Task, string>();
function ownerKey(t: Task): string {
  let k = ownerKeys.get(t);
  if (k === undefined) {
    const { user_status: status, updated_at: _at, last_session_update: _turn, session_status: _session, ...rest } = t as Task & { updated_at?: unknown; last_session_update?: unknown; session_status?: unknown };
    k = JSON.stringify([rest, status?.actions ?? null]);
    ownerKeys.set(t, k);
  }
  return k;
}
function sameOwner(a: Task | undefined, b: Task | undefined, _prev: ItemProps, next: ItemProps): boolean {
  if (a === b) return true;
  if (!a || !b || next.t.heldAsk) return false;
  return ownerKey(a) === ownerKey(b);
}

/** The tasks that differ between two lists the store handed the list, old and new, by id: worked out once for all its cards. */
type Moved = ReadonlyArray<readonly [Task | undefined, Task | undefined]>;
let lastMoved: { a: readonly Task[]; b: readonly Task[]; moved: Moved } | null = null;
function movedTasks(a: readonly Task[], b: readonly Task[]): Moved {
  if (lastMoved?.a === a && lastMoved.b === b) return lastMoved.moved;
  const was = new Map(a.map((t) => [t.id, t])), is = new Map(b.map((t) => [t.id, t]));
  const moved = [...new Set([...was.keys(), ...is.keys()])].filter((id) => was.get(id) !== is.get(id)).map((id) => [was.get(id), is.get(id)] as const);
  lastMoved = { a, b, moved };
  return moved;
}
const wordSets = new WeakMap<OrgThread, ReadonlySet<string>>();
function namesTask(t: OrgThread, task: Task | undefined): boolean {
  if (!task) return false;
  let words = wordSets.get(t);
  if (!words) wordSets.set(t, (words = threadTaskWords([t])));
  return taskNamed(task, words);
}
/** The tasks whose status a card says: those its thread is with, those it waits on, and those an answer handed his question to. */
function statusTasks(t: OrgThread): ReadonlySet<string> {
  return new Set([...threadTaskIds(t), ...(t.awaits?.tasks ?? []).map((x) => x.id), ...(t.messages ?? []).flatMap((m) => m.answer?.handedTo ?? [])]);
}
function sameTasks(a: readonly Task[], b: readonly Task[], prev: ItemProps, next: ItemProps): boolean {
  if (a === b) return true;
  return movedTasks(a, b).every(([was, is]) => {
    // The node itself is named by every thread (who wrote it); where the card says its status, it is as any other task.
    const own = was && is && next.owner?.id === is.id && !statusTasks(next.t).has(is.id);
    return own ? sameOwner(was, is, prev, next) : !namesTask(next.t, was) && !namesTask(next.t, is);
  });
}

const sameFold = (a: ItemProps['foldPlace'], b: ItemProps['foldPlace']): boolean =>
  a === b || (!!a && !!b && a.triage === b.triage && a.approval === b.approval && a.stay === b.stay);

/** The same row, or the same but for the list's mark that he acted on it (every other part by identity: ack-stay-draw.ts drawnRow keeps them). */
function sameRow(a: OrgThread, b: OrgThread): boolean {
  if (a === b) return true;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof OrgThread>) if (k !== 'left' && !Object.is(a[k], b[k])) return false;
  return true;
}

/** Each prop's rule: a prop added to ThreadItem without one fails to compile here. */
export const ITEM_PROPS: { [K in keyof Required<ItemProps>]: Same<K> } = {
  t: sameRow, all: sameReads, shared: sameSet, tasks: sameTasks, working: (a, b) => a === b || (!!a && !!b && sameSet(a, b)), state: same, onFollowUp: same, name: same, now: sameClock,
  snoozed: same, owner: sameOwner, focused: same, listed: same, onReadWhole: same, copy: same, foldable: same,
  askSlot: same, compact: same, foldPlace: sameFold, inList: same,
};

/** ThreadItem's memo comparator: true when the card would draw the same. */
export function sameItemProps(prev: ItemProps, next: ItemProps): boolean {
  for (const k of new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof ItemProps>) {
    const rule = ITEM_PROPS[k] as Same<typeof k> | undefined;
    if (!(rule ?? same)(prev[k] as never, next[k] as never, prev, next)) return false;
  }
  return true;
}

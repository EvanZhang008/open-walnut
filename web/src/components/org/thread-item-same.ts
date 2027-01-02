/**
 * When a card of a Threads list may keep what it drew: one thread's update draws that thread's
 * card, never the other cards of the list. A reply filed on ONE thread must not draw every card of
 * a long pane in one commit: that makes thousands of components draw in one long task, and keys
 * typed meanwhile stall.
 *
 * Every prop of ThreadItem has its rule below (`ITEM_PROPS`, checked by the compiler and by
 * tests/web/thread-pane-one-card-draws.test.ts): most by identity; the few the list makes anew on
 * every update by what the card reads of them:
 *   all     the whole list: the card reads only the thread it follows (its title), its parent line
 *           (ThreadParentLine linesOf) and the approvals of its work (ThreadApprovals): a card that shows
 *           one draws with every change of the list, any other does not
 *   now     the list's clock (Date.now() at each update, and at each minute): by what the card's own rules
 *           make of it (card-clock.tsx clockRules), never by the times its record holds: with dozens of
 *           messages one of those passes some step nearly every minute, which would draw much of the list each minute
 *   shared  the answers shared by several threads: by its members
 *   t       the thread's row by identity, less the list's own mark on it (`left`, thread-left.ts: the user acted on it): which list
 *           it stands in reads the mark, no card draws it, and it comes and goes around every press of the user's
 *   foldPlace  two booleans made anew per draw: by their values
 *   owner   the node's task, replaced on every write of it (its thread counts move with every reply, its phase
 *           and its read mark at each turn's end): by the fields a card reads of it (OWNER_READS), its status
 *           by the actions a held ask reads; a card holding its task's ask, by identity
 *   tasks   the tasks the list's threads name, a new array at every write of one of them: by the ones
 *           this card's own thread names (agents write their tasks' status lines all the time, and
 *           by identity each write would draw every card and the reply field in it); the
 *           node's own, which every thread names, by the owner's rule
 *   working the tasks of its own at work now: by their ids
 * `state` is the list's one cards' state (cards-state.ts), the same object across updates.
 */
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { approvalsSnapshot } from '@/components/approvals/approvals-store';
import { approvalsOn } from '@/components/approvals/thread-approvals';
import { experimentalOn } from '@/hooks/useExperimental';
import { sameJson } from '@/utils/same-json';
import { backingNode, threadTaskIds } from '@open-walnut/thread-groups';
import { clockRules, type RuleReads } from './card-clock';
import { taskNamed, threadTaskWords } from './thread-tasks';
import { linesOf } from './ThreadParentLine';
import type { ThreadItem } from './OrgThreads';

type ItemProps = Parameters<typeof ThreadItem>[0];
type Same<K extends keyof ItemProps> = (a: ItemProps[K], b: ItemProps[K], prev: ItemProps, next: ItemProps) => boolean;

const same = <T,>(a: T, b: T): boolean => Object.is(a, b);

/** The same minute of the clock. */
export const sameMinute = (a: number, b: number): boolean => Math.floor(a / 60_000) === Math.floor(b / 60_000);

const dayOf = (now: number): string => new Date(now).toDateString();
interface RulesAt extends RuleReads { now: number; says: string }
/** What each row's rules said lately, by the row (an update is a new one). */
const rulesKept = new WeakMap<OrgThread, RulesAt[]>();
/**
 * The card's rules at `now`, kept with its row: a card kept over many minutes is asked again at every draw of the list, two
 * or three of them a click, and working the rules out anew for every card each time is slow. `lately`: any answer of that minute
 * will do, for the list draws again at each next one; else at that very time, for a card drawn a moment before a limit has it to come.
 */
function rulesAt({ t, listed = true, owner, shared: all, working: own }: ItemProps, now: number, lately = false): string {
  const node = backingNode(owner), shared = t.owner ? undefined : all, working = own ?? undefined;
  const kept = rulesKept.get(t) ?? [];
  const known = kept.find((k) => (lately ? k.now <= now && sameMinute(k.now, now) : k.now === now) && k.listed === listed && k.node === node && sameSets(k.shared, shared) && sameSets(k.working, working));
  if (known) return known.says;
  const says = clockRules(t, { listed, node, shared, working }, now);
  // Two times a card, and a thread may stand on the page twice (Watching, the search).
  rulesKept.set(t, [{ now, listed, node, shared, working, says }, ...kept].slice(0, 6));
  return says;
}
const sameSets = (a: ReadonlySet<string> | undefined, b: ReadonlySet<string> | undefined): boolean => a === b || (!!a && !!b && sameSet(a, b));

/** The clock moved nothing this card draws: none of its rules (card-clock.tsx clockRules), and not the day ("today", "yesterday"). Its ages, and the line that says what is late, draw themselves. */
function sameClock(a: number, b: number, _prev: ItemProps, next: ItemProps): boolean {
  return sameMinute(a, b) || (dayOf(a) === dayOf(b) && rulesAt(next, a) === rulesAt(next, b, true));
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

function hasApproval({ t, all, tasks }: ItemProps): boolean {
  const { items, done } = approvalsSnapshot();
  return approvalsOn(t, all, [...items.values(), ...Object.values(done)], tasks).length > 0;
}

/** What a card reads of the whole list besides its own thread (see the header). */
function sameReads(a: readonly OrgThread[], b: readonly OrgThread[], prev: ItemProps, next: ItemProps): boolean {
  // An approval it shows, or would now: placed among all the threads and tasks, so any change of either draws it. One that comes
  // later is placed again then: the list draws for it, and `prev` is what the card drew with (React's memo keeps those props).
  if ((a !== b || prev.tasks !== next.tasks) && (hasApproval(prev) || hasApproval(next))) return false;
  if (a === b) return true;
  const id = next.t.id;
  if (prev.t.follows !== next.t.follows) return false;
  if (next.t.follows && a.find((x) => x.id === next.t.follows)?.title !== b.find((x) => x.id === next.t.follows)?.title) return false;
  if (!experimentalOn('threads_layers')) return true;
  return sameJson(linesOf(a).get(id), linesOf(b).get(id));
}

/**
 * What a card reads of the node's task, field by field: who it is, its sessions, its place in the org and the task above it
 * (what an approval waits under), with its status's `actions` below. A field a card starts to read is added here, or the
 * card keeps what it drew when that field changes. Named by what is read, never by what to leave out: each turn's end
 * writes the task's phase, which no card says of the node, and all 42 cards of a list drew twice for it (2026-12-31).
 * A card that says a task's status is with that task, waits on it or had a question handed to it, the node included,
 * and goes by the whole task (sameTasks). tests/web/thread-owner-reads.test.ts holds the cards' source and draws to this.
 */
export const OWNER_READS = ['id', 'title', 'org_role', 'parent_task_id', 'session_id', 'exec_session_id', 'plan_session_id', 'session_ids'] as const satisfies ReadonlyArray<keyof Task>;
const ownerKeys = new WeakMap<Task, string>();
function ownerKey(t: Task): string {
  let k = ownerKeys.get(t);
  if (k === undefined) ownerKeys.set(t, (k = JSON.stringify([...OWNER_READS.map((f) => t[f]), t.user_status?.actions])));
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
/** The tasks whose status a card says: those its thread is with, those it waits on, and those an answer handed the user's question to. */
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

/** The same row, or the same but for the list's mark that the user acted on it (every other part by identity: ack-stay-draw.ts drawnRow keeps them). */
function sameRow(a: OrgThread, b: OrgThread): boolean {
  if (a === b) return true;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof OrgThread>) if (k !== 'left' && !Object.is(a[k], b[k])) return false;
  return true;
}

/** Each prop's rule: a prop added to ThreadItem without one fails to compile here. */
export const ITEM_PROPS: { [K in keyof Required<ItemProps>]: Same<K> } = {
  t: sameRow, all: sameReads, shared: sameSet, tasks: sameTasks, working: (a, b) => a === b || (!!a && !!b && sameSet(a, b)), state: same, onFollowUp: same, name: same, now: sameClock,
  snoozed: same, owner: sameOwner, focused: same, listed: same, onReadWhole: same, copy: same, foldable: same, stands: same,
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

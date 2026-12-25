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
 *   now     the list's clock (Date.now() at each update): the card's time words read minutes, so the
 *           same minute is the same clock (the list's own minute clock redraws them at the minute)
 *   shared  the answers shared by several threads: by its members
 *   t       the thread's row by identity, less the list's own mark on it (`left`, thread-left.ts: he acted on it): which list
 *           it stands in reads the mark, no card draws it, and it comes and goes around every press of his
 *   foldPlace  two booleans made anew per draw: by their values
 *   owner   the node's task, replaced on every status write of it (its thread counts move with every
 *           reply): by its fields, its status by the actions a held ask reads; a card holding its
 *           task's ask, by identity
 * `state` is the list's one cards' state (cards-state.ts), the same object across updates.
 */
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { approvalsSnapshot } from '@/components/approvals/approvals-store';
import { experimentalOn } from '@/hooks/useExperimental';
import { sameJson } from '@/utils/same-json';
import { linesOf } from './ThreadParentLine';
import type { ThreadItem } from './OrgThreads';

type ItemProps = Parameters<typeof ThreadItem>[0];
type Same<K extends keyof ItemProps> = (a: ItemProps[K], b: ItemProps[K], prev: ItemProps, next: ItemProps) => boolean;

const same = <T,>(a: T, b: T): boolean => Object.is(a, b);

/** The same minute of the clock. */
export const sameMinute = (a: number, b: number): boolean => Math.floor(a / 60_000) === Math.floor(b / 60_000);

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
  const walnutOn = experimentalOn('threads_layers_auto');
  return sameJson(linesOf(a, walnutOn).get(id), linesOf(b, walnutOn).get(id));
}

/** The node's task as the card reads it: every field, its status only by its actions (heldItem). */
const ownerKeys = new WeakMap<Task, string>();
function ownerKey(t: Task): string {
  let k = ownerKeys.get(t);
  if (k === undefined) {
    const { user_status: status, updated_at: _at, ...rest } = t as Task & { updated_at?: unknown };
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
  t: sameRow, all: sameReads, shared: sameSet, tasks: same, state: same, onFollowUp: same, name: same, now: sameMinute,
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

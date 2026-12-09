/**
 * When a thread entered the group it is drawn in (experiment threads_feed_stable): the order of a
 * Threads list's groups. Inside a group a card keeps its place; one that enters it goes last; an
 * update to a card that stays (new words, an answer, a rewrite) never moves it. The order comes
 * from the data, so it survives a reload and is the same on every client (the web, the phone).
 *
 * The one rule: for a thread whose group has not changed, `entered.at` never changes, across reads,
 * a task's status updates, restarts and hosts. The stored stamp (`entered: { group, at }`) is the
 * only source of the time:
 *  - every write stamps it (threads-store.ts mutateThreads, the one place a threads file is
 *    written: stampEntered below), with the same inputs the read uses (entryWhyIn: the node's own
 *    threads, the tasks he reads as Working, the backing node: thread-group-fields.ts entryInputsFor);
 *  - a read whose group differs from the stamp (a move with no write: a task starting or stopping,
 *    an ask answered elsewhere, the triage clock, a snooze ending, the archive clock) serves the
 *    moment of that move from data that never moves afterwards (the clocks' own times), else the
 *    moment the read first saw it, and settles it into the store once (thread-entry-read.ts), so the
 *    stamp then names the group and the time stays put by construction.
 * A thread of a task below drawn on a node's list is held the same way on that list: its group and
 * time there are kept on the thread, per list (`enteredOn[<node>]`, belowEntry), and stored once by the
 * node's read when its group there changes, never taken from a value that moves with its own writes.
 * Clients order by what a read served (inEntryOrder), never working it out again. Pure.
 */
import { ARCHIVE_AFTER_MS, awaitsPlacing, legacyEnteredAt, threadGroupWhy, TRIAGE_MAX_MS, type GroupedThread, type GroupWhy, type ThreadGroup } from './thread-groups.js';
import { changedForHimAt, listedForHim, nodeShared } from './thread-view.js';
import type { WorkingTasks } from './thread-at-work.js';

/** The group a thread was in when its entry was last stamped, and since when. */
export interface ThreadEntered { group: ThreadGroup; at: string }

/**
 * The stored fields (threads-model.ts OrgThread). `entered`: on its own node's list; absent on threads
 * written before it (legacyEnteredAt). `enteredOn`: on the list of each node above that draws it (a
 * thread of a task below there), by that node's id, written by that node's read (thread-entry-read.ts)
 * and dropped once that list no longer draws it.
 */
export interface ThreadEnteredFields { entered?: ThreadEntered; enteredOn?: Record<string, ThreadEntered> }

/** What a read draws a group by beyond the threads themselves: the tasks he reads as Working, and the node that backs its own threads. */
export interface EntryInputs { working?: WorkingTasks; backing?: string }

export type Stamped = GroupedThread & Parameters<typeof changedForHimAt>[0] & {
  id: string; updatedAt: string; entered?: ThreadEntered; enteredOn?: Record<string, ThreadEntered>;
  forNow?: string; replyAt?: string; messages?: ReadonlyArray<{ answer?: { at: string } }>;
};

/** Each thread's group as a read with `inputs` draws it, judged over `threads` (a node's own stored threads). Pure. */
export function entryWhyIn<T extends GroupedThread & { id: string }>(threads: readonly T[], now: number, inputs: EntryInputs = {}): (t: T) => GroupWhy {
  const listed = new Set<unknown>(listedForHim(threads, now));
  const shared = nodeShared(threads);
  return (t) => threadGroupWhy(t, listed.has(t), now, inputs.working, inputs.backing, shared);
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * When `t` entered group `g`: never stamped, legacyEnteredAt (today's order, ahead of every stamp);
 * stamped in `g`, the stamp's time, or the end of Pending triage's clock once that ran out with no
 * write that placed it; stamped in another group (a move with no write), the moment of that move
 * where the data fixes it (the archive clock, a snooze's end), else `flip`: the write's time for
 * the stamp, the read's time for a read that settles it into the store (a thread's own stamp, or a
 * list's record of a thread of a task below: belowEntry). Never a task's status time, never a time that
 * moves with the thread's own writes. Pure.
 */
export function entryAt(t: Stamped, g: ThreadGroup, now: number, flip: string): string {
  const e = t.entered;
  if (!e) return legacyEnteredAt(t);
  if (e.group === g) {
    const ends = awaitsPlacing(t) ? Date.parse(t.forNow!) + TRIAGE_MAX_MS : NaN;
    return ends <= now && iso(ends) > e.at ? iso(ends) : e.at;
  }
  const closedAt = t.closed?.at ? Date.parse(t.closed.at) : NaN;
  if (g === 'archived' && Number.isFinite(closedAt)) return maxOf(e.at, iso(closedAt + ARCHIVE_AFTER_MS));
  const until = t.snoozed?.until;
  if (until && until > e.at && Date.parse(until) <= now) return until;
  return maxOf(e.at, flip);
}

const maxOf = (...xs: string[]): string => xs.reduce((m, x) => (x > m ? x : m), '');

/** The entry a read serves for `t` (its group by `why`), `flip` as entryAt takes it. */
export function servedEntry(t: Stamped, why: GroupWhy, now: number, flip: string): ThreadEntered {
  return { group: why.group, at: entryAt(t, why.group, now, flip) };
}

/**
 * The entry of `t`, a thread of a task below, on node `viewer`'s list, `g` its group there: by its
 * record for that list (entryAt, the record as the stamp); with none yet, by its own node's stamp, which
 * that read then stores as the record. `flip` as entryAt takes it (the read's time). Pure.
 */
export function belowEntry(t: Stamped, viewer: string, g: ThreadGroup, now: number, flip: string): ThreadEntered {
  const rec = t.enteredOn?.[viewer];
  return { group: g, at: entryAt(rec ? { ...t, entered: rec } : t, g, now, flip) };
}

export const sameEntry = (a: ThreadEntered | undefined, b: ThreadEntered | undefined): boolean =>
  (!a && !b) || (!!a && !!b && a.group === b.group && a.at === b.at);

/**
 * `next` with each thread's `entered` brought up to date against `cur` (the file before the write):
 * a thread new to this file (a cross-node move in too, whatever entry it brought), one this write
 * moved to another group, or one this write placed out of Pending triage entered now; one whose
 * group moved earlier with no write gets entryAt's time for that move (the clocks', else now: this
 * write is the first to store it); one never stamped, the time a read already serves it by. Threads
 * whose stamp still names their group are left as they are. `inputs`: the read's (entryInputsFor),
 * so a write and a read agree on every group. Pure.
 */
export function stampEntered<F extends { threads: T[] }, T extends Stamped>(cur: { threads: readonly T[] }, next: F, now: number = Date.now(), inputs: EntryInputs = {}): F {
  const was = new Map(cur.threads.map((t) => [t.id, t] as const));
  const before = entryWhyIn(cur.threads, now, inputs);
  const after = entryWhyIn(next.threads, now, inputs);
  const at0 = iso(now);
  let changed = false;
  const threads = next.threads.map((t) => {
    const g = after(t).group;
    const prev = was.get(t.id);
    // Placed out of Pending triage by this write: it enters its group now; once triage's clock had
    // already drawn it there, it keeps the time it entered by that clock (entryAt).
    const waited = !!prev && awaitsPlacing(prev) && !awaitsPlacing(t);
    const placed = waited && Date.parse(prev.forNow!) + TRIAGE_MAX_MS > now;
    if (prev && !waited && t.entered?.group === g) return t;
    const at = !prev || placed || before(prev).group !== g ? at0 : entryAt(prev, g, now, at0);
    if (t.entered?.group === g && t.entered.at === at) return t;
    changed = true;
    return { ...t, entered: { group: g, at } };
  });
  return changed ? { ...next, threads } : next;
}

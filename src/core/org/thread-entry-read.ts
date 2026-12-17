/**
 * The entry (`entered`) a list read serves for each thread drawn on node `taskId`'s list,
 * threads_feed_stable on (thread-entered.ts): the group the read draws it in, with the inputs the
 * store stamps by (thread-group-fields.ts entryInputsFor), and when it entered it. One rule for every
 * thread on the list: its key never changes while its group on THAT list is unchanged, across its own
 * writes, reloads, restarts and hosts; when the group changes it lands last, the move's time stored once.
 *
 *  - The node's own threads are judged over its stored file, by their own stamp (`entered`).
 *  - A thread of a task below drawn here is held by its record for this list, kept on the thread in
 *    its own node's file (`enteredOn[taskId]`, thread-entered.ts belowEntry): one per list that draws
 *    it, so each node above keeps its own place; dropped by this read once the list no longer draws it
 *    (every node below it reads: `below.owners`).
 *
 * Where what a read serves differs from what is stored (a move with no write, a first read), the read
 * settles it once: under the lock of the file it is written to, only on a thread whose stored entry is
 * still the one this read saw (a write in between wins), with a sweep's change event as
 * settleHandedHolds sends (the pages read again and get the same entries; nothing he sees changes),
 * all inside the route's one deadline, never throwing; past the deadline the route answers from what
 * it worked out (the writes still land, with the same times). After that what is stored names the
 * group, so the time never moves again. A version whose entries could not be stored is not tried
 * again until it changes, and is served what was served then (the settleHandedHolds pattern,
 * thread-handed-settle.ts).
 */
import { withDeadline } from '../../lib/with-deadline.js';
import { belowEntry, entryWhyIn, sameEntry, servedEntry, type EntryInputs, type Stamped, type ThreadEntered } from './thread-entered.js';
import { entryInputsFor } from './thread-group-fields.js';
import { threadGroupWhy } from './thread-groups.js';

/** How long a read waits for its entries to be stored before it answers with what it worked out. */
export const ENTRY_SETTLE_MS = 800;

/** A thread of a task below as a list draws it: its own node is `owner.task_id`. */
export type BelowRow = Stamped & { owner: { task_id: string } };

/** What a read draws beyond the node's own file: the threads of tasks below, how each is listed, and every node below it reads. */
export interface BelowRead {
  rows: readonly BelowRow[];
  listed: (t: BelowRow) => boolean;
  /** Every node whose threads this list may draw (a record for it on one no longer drawn is dropped). */
  owners: readonly string[];
}

export interface EntryRead {
  /** A thread of the node's own file, by id; undefined for any other. */
  own(id: string): ThreadEntered | undefined;
  /** A thread of a task below this read drew (`below.rows`), by id (a handed thread's id may also name the node's own pointer: ask this one for a row below); else worked out from its record, not stored. */
  other(t: Stamped, listed: boolean): ThreadEntered;
}

type Store = typeof import('./threads-store.js');
/** One entry to store: what the read saw stored, and what it stores (null: the record goes). */
type Diff = { saw: ThreadEntered | undefined; to: ThreadEntered | null };
/** Where a file keeps a thread's entry for this list: the thread's own stamp, or its record for list `viewer`. */
type Slot = { get: (t: Stamped) => ThreadEntered | undefined; put: <T extends Stamped>(t: T, e: ThreadEntered | null) => T };

const OWN: Slot = { get: (t) => t.entered, put: (t, e) => ({ ...t, entered: e ?? undefined }) };
function recordFor(viewer: string): Slot {
  return {
    get: (t) => t.enteredOn?.[viewer],
    put: (t, e) => {
      const { [viewer]: _gone, ...rest } = t.enteredOn ?? {};
      const enteredOn = e ? { ...rest, [viewer]: e } : rest;
      const next = { ...t, enteredOn };
      if (!Object.keys(enteredOn).length) delete (next as { enteredOn?: unknown }).enteredOn;
      return next;
    },
  };
}

/**
 * A node whose entries could not be stored at a version: that version, and the entries the read
 * served then (own and below), served again while it stands, never tried twice.
 */
const failed = new Map<string, { version: string; own: Map<string, ThreadEntered>; below: Map<string, ThreadEntered> }>();
const FAILED_MAX = 2000;

function serve(threads: readonly Stamped[], now: number, inputs: EntryInputs): Map<string, ThreadEntered> {
  const why = entryWhyIn(threads, now, inputs);
  const flip = new Date(now).toISOString();
  return new Map(threads.map((t) => [t.id, servedEntry(t, why(t), now, flip)] as const));
}

/** Stores `diffs` in node `node`'s file, at `slot`, on the threads whose entry there is still the one read. True when the write went down. */
export async function settleEntries(store: Store, node: string, diffs: ReadonlyMap<string, Diff>, slot: Slot = OWN): Promise<boolean> {
  try {
    await store.writeThreadsFor(node, (cur) => {
      let changed = false;
      const threads = cur.threads.map((t) => {
        const d = diffs.get(t.id);
        const at = d ? slot.get(t) : undefined;
        if (!d || !sameEntry(at, d.saw) || (d.to ? sameEntry(at, d.to) : !at)) return t;
        changed = true;
        return slot.put(t, d.to);
      });
      return { file: changed ? { ...cur, threads } : cur, out: null, ...(changed ? { changed: { kind: 'swept' as const } } : {}) };
      // Entry stamps are Walnut's bookkeeping: a chat-only thread keeps its mark (thread-chat-only-write.ts).
    }, { keepsChatOnly: true });
    return true;
  } catch {
    return false;
  }
}

/** The stored state the entries were worked out from (never the read's own times, which differ each read). */
const versionOf = (node: string, diffs: ReadonlyMap<string, Diff>) => [...diffs].map(([id, d]) => `${node}/${id}:${d.saw?.group ?? ''}@${d.saw?.at ?? ''}>${d.to?.group ?? '-'}`).join('|');

/** The entries of one read of node `taskId`'s list (`now` its clock): its own and its threads below, settled first. */
export async function readEntries(taskId: string, now: number, opts: { below?: BelowRead; deadlineMs?: number } = {}): Promise<EntryRead> {
  const store: Store = await import('./threads-store.js');
  const inputs = await entryInputsFor(taskId);
  const flip = new Date(now).toISOString();
  const file = await store.readThreads(taskId).catch(() => null);
  let served = serve(file?.threads ?? [], now, inputs);
  const writes = new Map<string, Map<string, Diff>>();
  const add = (node: string, id: string, d: Diff) => { const m = writes.get(node) ?? new Map<string, Diff>(); m.set(id, d); writes.set(node, m); };
  for (const t of file?.threads ?? []) { const to = served.get(t.id)!; if (!sameEntry(t.entered, to)) add(taskId, t.id, { saw: t.entered, to }); }
  // The threads of tasks below: each by its record for this list; a record of one no longer drawn goes.
  const below = opts.below;
  const rec = recordFor(taskId);
  const belowServed = new Map<string, ThreadEntered>();
  const groupOf = (t: BelowRow) => threadGroupWhy(t, below!.listed(t), now, inputs.working, inputs.backing).group;
  if (below) {
    const drawn = new Set<string>();
    for (const t of below.rows) {
      drawn.add(t.id);
      const to = belowEntry(t, taskId, groupOf(t), now, flip);
      belowServed.set(t.id, to);
      if (!sameEntry(rec.get(t), to)) add(t.owner.task_id, t.id, { saw: rec.get(t), to });
    }
    // Every node below at once (each parse is shared per version): one wait, not one per node.
    const nodes = [...new Set([...below.owners, ...below.rows.map((t) => t.owner.task_id)])].filter((node) => node !== taskId);
    const files = await Promise.all(nodes.map((node) => store.readThreads(node).catch(() => null)));
    nodes.forEach((node, i) => {
      for (const t of files[i]?.threads ?? []) if (!drawn.has(t.id) && rec.get(t)) add(node, t.id, { saw: rec.get(t), to: null });
    });
  }
  if (writes.size) {
    const version = [...writes].map(([node, d]) => versionOf(node, d)).join('#');
    const before = failed.get(taskId);
    if (before?.version === version) {
      // A thread handed on keeps one id on both lists (the node's pointer, the task's record): two maps.
      for (const [id, e] of before.own) if (served.has(id)) served.set(id, e);
      for (const [id, e] of before.below) if (belowServed.has(id)) belowServed.set(id, e);
    } else if (await withDeadline(Promise.all([...writes].map(([node, d]) => settleEntries(store, node, d, node === taskId ? OWN : rec))).then((ok) => ok.every(Boolean)), opts.deadlineMs ?? ENTRY_SETTLE_MS, () => false)) {
      failed.delete(taskId);
      // What the stores hold now (a read at the same time may have stored its own moment first).
      if (writes.has(taskId)) served = serve((await store.readThreads(taskId).catch(() => file))?.threads ?? [], now, inputs);
      for (const node of writes.keys()) {
        if (node === taskId || !below) continue;
        const stored = new Map(((await store.readThreads(node).catch(() => null))?.threads ?? []).map((t) => [t.id, t] as const));
        for (const t of below.rows) {
          const kept = t.owner.task_id === node ? rec.get(stored.get(t.id) ?? t) : undefined;
          if (kept && kept.group === belowServed.get(t.id)?.group) belowServed.set(t.id, kept);
        }
      }
    } else {
      failed.delete(taskId);
      failed.set(taskId, { version, own: served, below: belowServed });
      while (failed.size > FAILED_MAX) failed.delete(failed.keys().next().value!);
    }
  }
  return {
    own: (id) => served.get(id),
    other: (t, listed) => belowServed.get(t.id) ?? belowEntry(t, taskId, threadGroupWhy(t, listed, now, inputs.working, inputs.backing).group, now, flip),
  };
}

/** Tests only: forget the versions that could not be stored. */
export function _resetEntryReadForTesting(): void {
  failed.clear();
}

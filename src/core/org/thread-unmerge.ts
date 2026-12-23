/**
 * A merge taken back (Organize's Split back): the thread a merge merged away is a thread again, under
 * its own id, and the thread it went into gives back what the merge brought in. Before (2026-12-23,
 * QA): the messages went out into a NEW thread, so the card that came back had another id and no
 * summary, and the closed record of the merged one stayed in Closed beside it, two cards of one title.
 *
 * One rule, in one pure step (unmergeThread), so the caller writes it once under the node's lock:
 *  - the messages the merge brought in (`mergedFrom`) leave the kept thread, as they are now (an
 *    answer or a read mark they got since goes with them), each with the merge's own marks off and
 *    the ones it carried before the merge back on;
 *  - the merged thread's record becomes the live thread again, in its place: what the merge kept on
 *    the record (thread-merged-record.ts MergeKept `from`: its summary and latest line, its first
 *    post, its state, its read marks, its numbers) with those messages. A record of a merge made
 *    before the record kept that gives back its id, title, state and messages; its summary went
 *    into the kept thread's words at the merge and is not taken out of them: the node's next write
 *    gives the thread a summary again. With no record left (swept after its week), the thread is
 *    made new under the same id from its messages;
 *  - the kept thread gets each field the merge changed back as it was, only while that field still
 *    reads as the merge left it (MergeKept `into`): a summary, a state or a watch written since
 *    stays. The ids the merge put under it (`was`) go back with the merged thread, and so do the
 *    marks of the turns that wrote it (`turnWrites`) the kept thread did not hold before;
 *  - the threads that hung under the merged one hang under it again;
 *  - a later merge into the same kept thread whose record remembers this merge's value as "before"
 *    remembers the value before this merge instead, so two merges are taken back in either order.
 * Message numbers are the write layer's (thread-message-numbers.ts: a message that comes home takes
 * its own number back). Pure.
 */
import { keptSig, mergedAway, type KeptField, type MergeKept } from './thread-merged-record.js';
import { branchesAfterUnmerge } from './thread-layers.js';
import { fallbackTitle, ThreadError, threadIdNow, withoutMessages, type OrgThread, type ThreadMessage, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { turnWriteKey, type TurnWrite } from './turn-write-mark.js';

export interface Unmerged { file: ThreadsFile; thread: OrgThread; messages: string[]; into: string }

export interface UnmergeOptions {
  /** The merged thread's title where no record of it is left (the Organize record's). */
  title?: string;
  lang?: Parameters<typeof fallbackTitle>[1];
}

type Fields = Record<string, unknown>;

/** `t` with each field of `kept` that still reads as the merge left it given its value before. Pure. */
function withFieldsBack(t: OrgThread, kept: Record<string, KeptField>): OrgThread {
  const next = { ...t } as unknown as Fields;
  for (const [k, f] of Object.entries(kept)) {
    if (k === 'turnWrites' || keptSig(next[k]) !== f.left) continue;
    if (f.was === undefined) delete next[k]; else next[k] = f.was;
  }
  return next as unknown as OrgThread;
}

/**
 * `cur` with the merge of `fromId` into `intoRaw` taken back (the header). Null: the kept thread holds
 * no message of that merge. Throws ThreadError for a kept thread that is not on the file, or one the
 * merge's messages are all it holds: then nothing of it stands. Pure.
 */
export function unmergeThread(cur: ThreadsFile, intoRaw: string, fromId: string, by: ThreadWriter, at: string, opts: UnmergeOptions = {}): Unmerged | null {
  const intoId = threadIdNow(cur, intoRaw);
  const into = cur.threads.find((t) => t.id === intoId);
  if (!into || intoId === fromId) throw new ThreadError('no_thread', 404, 'The thread to split back out of is not on this node.');
  const going = into.messages.filter((m) => m.mergedFrom === fromId);
  if (!going.length) return null;
  const record = cur.threads.find((t) => t.id === fromId && mergedAway(t) && !t.mergedInto!.task);
  // A thread that lives here under that id again (never written by Walnut): the messages join it.
  const live = cur.threads.find((t) => t.id === fromId && !t.closed && !t.mergedInto && !t.movedTo);
  const kept: MergeKept | undefined = live ? undefined : record?.mergeKept;
  const mergedAt = record?.mergedInto?.at;

  const back = going.map((m): ThreadMessage => {
    const { mergedFrom: _from, arrivedAt, ...rest } = m;
    // The arrival time the merge gave it goes; one it had before, or got since, stays.
    return { ...rest, ...(arrivedAt && arrivedAt !== mergedAt ? { arrivedAt } : {}), ...(kept?.marks?.[m.id] ?? {}) };
  });
  const first = back[0]!;
  // The ids merged into it before go back with it: the ones it held, or those whose record still names it.
  const pointsHere = (id: string) => cur.threads.some((t) => t.id === id && mergedAway(t) && t.mergedInto!.id === fromId);
  const own = new Set(kept ? kept.from.was ?? [] : (into.was ?? []).filter(pointsHere));
  const base: OrgThread = live
    ?? (kept ? { ...kept.from, messages: [] }
      : record ? {
        id: fromId, title: record.title, state: record.state, messages: [], createdAt: record.createdAt, updatedAt: at, by,
        // A title its first message does not give was given to it: it stays when messages come and go.
        ...(record.title !== fallbackTitle(first.text, opts.lang) ? { titled: true } : {}),
        ...(record.apart ? { apart: record.apart } : {}),
        ...(own.size ? { was: [...own] } : {}),
      } : {
        id: fromId, title: opts.title || fallbackTitle(first.text, opts.lang), state: 'new', messages: [], createdAt: first.at, updatedAt: at, by,
        ...(opts.title ? { titled: true } : {}), splitOut: at,
      });
  // The marks of the turns that wrote it, as its record holds them now.
  const marks = record?.turnWrites ?? base.turnWrites;
  const thread: OrgThread = {
    ...base, messages: [...base.messages, ...back].sort((a, b) => a.at.localeCompare(b.at)), updatedAt: at, by,
    ...(marks?.length ? { turnWrites: marks } : {}),
  };

  let next = withoutMessages(into, new Set(going.map((m) => m.id)), by, at);
  // Its id, and the ids that went back with it, name the kept thread no longer (threadIdNow).
  const was = (next.was ?? []).filter((id) => id !== fromId && !own.has(id));
  const wasBy = Object.fromEntries(Object.entries(next.wasBy ?? {}).filter(([id]) => was.includes(id)));
  const { was: _w, wasBy: _b, ...rest } = next;
  next = { ...rest, ...(was.length ? { was } : {}), ...(Object.keys(wasBy).length ? { wasBy } : {}) };
  if (kept) {
    next = withFieldsBack(next, kept.into);
    // The turns that wrote the merged thread wrote this one only through the merge: the marks it did not hold before go.
    const before = kept.into.turnWrites;
    if (before && next.turnWrites?.length) {
      const [had, theirs] = [new Set((Array.isArray(before.was) ? before.was as TurnWrite[] : []).map(turnWriteKey)), new Set((marks ?? []).map(turnWriteKey))];
      const left = next.turnWrites.filter((w) => had.has(turnWriteKey(w)) || !theirs.has(turnWriteKey(w)));
      const { turnWrites: _t, ...others } = next;
      next = { ...others, ...(left.length ? { turnWrites: left } : {}) };
    }
  }
  const placed = cur.threads.flatMap((t): OrgThread[] => {
    if (t.id === intoId) return [next];
    if (t.id === fromId) return t === (live ?? record) ? [thread] : [];
    // A later merge into the same thread that remembers this merge's value as its "before": the value before this one.
    if (kept && t.mergeKept && mergedAway(t) && t.mergedInto!.id === intoId) {
      let changed = false;
      const theirs: Record<string, KeptField> = { ...t.mergeKept.into };
      for (const [k, mine] of Object.entries(kept.into)) {
        const f = theirs[k];
        if (!f || keptSig(f.was) !== mine.left) continue;
        theirs[k] = { ...(mine.was !== undefined ? { was: mine.was } : {}), left: f.left };
        changed = true;
      }
      if (changed) return [{ ...t, mergeKept: { ...t.mergeKept, into: theirs } }];
    }
    return [t];
  });
  if (!record && !live) placed.push(thread);
  // What hung under the merged thread hangs under it again (thread-layers.ts), one level deep.
  const threads = branchesAfterUnmerge(placed, fromId, intoId, new Set(kept?.branches ?? []));
  return { file: { ...cur, threads }, thread: threads.find((t) => t.id === fromId) ?? thread, messages: going.map((m) => m.id), into: intoId };
}

/**
 * What a reply written with `covers` says again, he does not read twice (2026-12-24, the user's lead: one
 * matter written three times stood on the card three times). The writer named the newest reply its own holds
 * (thread-keep-one.ts coversRefusal checked it under the lock); every reply up to it is stored handled by the
 * node's word (`acted.how` "done"), with the time of the reply that holds it (`in`), and the older read marks
 * of the same words move with it (thread-sweep-batch.ts readOlder). Its words stay on the thread, one press
 * away. Never touched: the reply that holds them, his decisions, a reply he put aside until later. Pure.
 */
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { Edit } from './thread-requests-edit.js';
import { isTold, type ThreadReply } from './thread-requests.js';
import { descriptionOf, splitEarlier } from './thread-reply-view.js';
import { readOlder } from './thread-sweep-batch.js';
import { sweepUnseen } from './thread-sweep.js';
import { says } from './thread-text-stands.js';
import { nodeShared } from './thread-view.js';

/** One write's `covers`: the thread, and the time of the newest reply its reply holds. */
export interface Covers { thread: string; upTo: string }

type Snoozable = { snoozed?: { until: string } };

function coveredOn(t: OrgThread, upTo: string, at: string, shared: ReadonlySet<string>): OrgThread {
  if (t.closed || t.movedTo || t.mergedInto) return t;
  const e = new Edit(t);
  const until = Date.parse(upTo), now = Date.parse(at);
  const aside = (x: Snoozable | undefined): boolean => !!x?.snoozed && Date.parse(x.snoozed.until) > now;
  const all = e.keys().flatMap((k) => e.head(k)?.replies() ?? []);
  const newest = (of: readonly ThreadReply[]): ThreadReply | undefined => of.reduce<ThreadReply | undefined>((a, r) => (!a || r.at >= a.at ? r : a), undefined);
  // The reply that holds them is known by its words: filed into an older reply it adds to, it keeps that one's time.
  const summary = splitEarlier(descriptionOf(t) ?? '').head;
  const holder = newest(all.filter((r) => says(r.text, summary))) ?? newest(all.filter((r) => !r.acted && !isTold(r) && Date.parse(r.at) > until));
  // A thread not numbered yet has no replies: its read marks alone say what he has to read.
  if (!holder && all.length) return t;
  const goes = (r: ThreadReply): boolean => r !== holder && !r.acted && r.kind !== 'ask' && Date.parse(r.at) <= until && !aside(r as Snoozable);
  if (holder) {
    const acted = { at, how: 'done' as const, in: holder.at };
    for (const key of e.keys()) {
      const head = e.head(key)!;
      const replies = head.replies();
      if (replies.some(goes)) head.set({ replies: replies.map((r) => (goes(r) ? { ...r, acted } : r)) });
    }
  }
  const held = new Set([...(aside(t.opener as Snoozable | undefined) ? ['opener'] : []), ...t.messages.filter((m) => ((m as { replies?: Snoozable[] }).replies ?? []).some(aside)).map((m) => m.id)]);
  // The summary is the reply that holds them, whatever its time.
  const marks = sweepUnseen(e.t, now, shared).filter((u) => u.id !== 'description' && !held.has(u.id) && Date.parse(u.at) <= until);
  return marks.length ? readOlder(e.t, marks, at, shared) : e.changed ? e.t : t;
}

/** `file` with what `c`'s reply holds no longer his to read. */
export function withCovered(file: ThreadsFile, c: Covers, at: string): ThreadsFile {
  const t = file.threads.find((x) => x.id === c.thread);
  const next = t && coveredOn(t, c.upTo, at, nodeShared(file.threads));
  return !next || next === t ? file : { ...file, threads: file.threads.map((x) => (x === t ? next : x)) };
}

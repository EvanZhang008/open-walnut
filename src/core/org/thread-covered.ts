/**
 * What a reply written with `covers` says again, he does not read twice (2026-12-24, the user's lead: one
 * matter written three times stood on the card three times). The writer named the newest reply its own holds
 * (thread-keep-one.ts coversRefusal checked it under the lock); every reply up to it is stored handled by the
 * node's word (`acted.how` "done"), with the time of the reply that holds it (`in`), and the older read marks
 * of the same words move with it (thread-sweep-batch.ts readOlder). Its words stay on the thread, one press
 * away. Never touched: the reply that holds them, his decisions, a reply he put aside until later. Pure.
 *
 * The words above a decision line say the decision its own turn already asked by thread_update (withSaidByAsk): that
 * reply alone is held by the question, whose words and choices stay the op's (reply-card-op.ts).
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

function coveredOn(t: OrgThread, upTo: string, at: string, shared: ReadonlySet<string>, only = false): OrgThread {
  if (t.closed || t.movedTo || t.mergedInto) return t;
  const e = new Edit(t);
  const until = Date.parse(upTo), now = Date.parse(at);
  // `only`: the reply said at that very time, and none before it.
  const meant = (x: { at: string }): boolean => (only ? Date.parse(x.at) === until : Date.parse(x.at) <= until);
  const aside = (x: Snoozable | undefined): boolean => !!x?.snoozed && Date.parse(x.snoozed.until) > now;
  const all = e.keys().flatMap((k) => e.head(k)?.replies() ?? []);
  const newest = (of: readonly ThreadReply[]): ThreadReply | undefined => of.reduce<ThreadReply | undefined>((a, r) => (!a || r.at >= a.at ? r : a), undefined);
  // The reply that holds them is known by its words: filed into an older reply it adds to, it keeps that one's time.
  const summary = splitEarlier(descriptionOf(t) ?? '').head;
  const holder = only ? newest(all.filter((r) => r.kind === 'ask' && !r.acted)) : newest(all.filter((r) => says(r.text, summary))) ?? newest(all.filter((r) => !r.acted && !isTold(r) && Date.parse(r.at) > until));
  // A thread not numbered yet has no replies: its read marks alone say what he has to read.
  if (!holder && all.length) return t;
  const goes = (r: ThreadReply): boolean => r !== holder && !r.acted && r.kind !== 'ask' && meant(r) && !aside(r as Snoozable);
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
  const marks = sweepUnseen(e.t, now, shared).filter((u) => u.id !== 'description' && !held.has(u.id) && meant(u));
  return marks.length ? readOlder(e.t, marks, at, shared) : e.changed ? e.t : t;
}

function onThread(file: ThreadsFile, id: string, of: (t: OrgThread) => OrgThread): ThreadsFile {
  const t = file.threads.find((x) => x.id === id), next = t && of(t);
  return !next || next === t ? file : { ...file, threads: file.threads.map((x) => (x === t ? next : x)) };
}

/** `file` with what `c`'s reply holds no longer his to read. */
export const withCovered = (file: ThreadsFile, c: Covers, at: string): ThreadsFile =>
  onThread(file, c.thread, (t) => coveredOn(t, c.upTo, at, nodeShared(file.threads)));

/** `file` with the reply said at `x.at` held by the question that waits on its thread; none waits there: as it is. */
export const withSaidByAsk = (file: ThreadsFile, x: { thread: string; at: string }, at: string): ThreadsFile =>
  onThread(file, x.thread, (t) => (t.state === 'needs' ? coveredOn(t, x.at, at, nodeShared(file.threads), true) : t));

/** Each reply `said` names (its thread, its time) held by the question that waits there, on `taskId`'s threads. */
export async function writeSaidByAsk(taskId: string, said: ReadonlyArray<{ thread: string; at: string }>): Promise<void> {
  if (!said.length) return;
  const at = new Date().toISOString();
  await (await import('./threads-store.js')).writeThreadsFor(taskId, (cur) => {
    const file = said.reduce((f, x) => withSaidByAsk(f, x, at), cur);
    return { file, out: undefined, ...(file === cur ? {} : { changed: { kind: 'swept' as const } }) };
  });
}

/**
 * A thread's row with the server's record of it laid over (useOrgThreads.ts heardOn, keptOpen). Pure.
 *
 * A record leaves out what the server deleted. A spread of it over the listed row keeps the row's
 * old value of such a field, so the card drew it until the next read (review round 1b, S3: the
 * server clears `latest` on a state move that gives none, and a card kept its old grey line). The
 * fields the server deletes as it writes are taken from the record alone: the summary, its writer
 * and time, the latest line and the reply's part kept with it (threads-model.ts setReply drops them
 * with the old words; tests/web/thread-row-merge.test.ts reads its list from there). The rest of the row stays
 * under the record, so what the list projects onto it (its owner, can_answer_now) is kept. The page
 * never drops a latest line of its own accord: it goes when the server's record or read drops it.
 */
import type { OrgThread } from '@/api/org-threads';
import { keepEqual } from '@/utils/keep-equal';
import { sameJson } from '@/utils/same-json';
import { newestChangeFirst, sortedThreads } from '../../../../src/core/org/thread-order';

/** Fields the server deletes on a write: with a record, each comes from the record or not at all. */
export const RECORD_OWNS = [
  'reply', 'replyAt', 'reply_by', 'reply_sid', 'reply_host', 'last', 'whichMessage',
  'replyIs', 'replyWhole', 'replyEarlier', 'replyKey', 'reportSaid', 'latest', 'latest_at', 'latestSaid',
] as const satisfies readonly (keyof OrgThread)[];

/** `row` with the server's `saved` record over it; the fields the record owns only as it has them. */
export function withRecord(row: OrgThread, saved: OrgThread): OrgThread {
  const out: OrgThread = { ...row, ...saved };
  for (const k of RECORD_OWNS) if (!(k in saved)) delete out[k];
  return out;
}

/**
 * `rows` with one of them answered by the server, in the order its next read brings them: the node's own threads
 * (sortedThreads), then those of tasks below, newest change first (newestChangeFirst), and last the results it carries as they were. The very list when nothing moves.
 */
export function inServedOrder(rows: readonly OrgThread[]): OrgThread[] {
  const own = sortedThreads(rows.filter((t) => !t.owner)), below = rows.filter((t) => !!t.owner);
  const out = [...own, ...newestChangeFirst(below.filter((t) => !t.carries)), ...below.filter((t) => !!t.carries)];
  return out.every((t, i) => t === rows[i]) ? rows as OrgThread[] : out;
}

/** A row a read brought, by the row the list kept for it: both read only, so what they say of each other holds. */
const keptFor = new WeakMap<OrgThread, OrgThread>();
const rowKey = (t: OrgThread): string => `${t.owner?.task_id ?? ''}/${t.id}`;

/**
 * The rows `next` of a read, each thread that did not change as the object `prev` has of it (keepEqual); `prev`
 * itself when none did. A row the reader hands back again (api/org-threads.ts brings only what changed) is not
 * compared again: the list held there and the list drawn are two sets of objects once a whole answer came, and
 * every read compared all of them, word by word (2026-12-28, a 5 MB list: 20 ms a read).
 */
export function takeRows(prev: OrgThread[], next: readonly OrgThread[]): OrgThread[] {
  const had = new Map<string, OrgThread>();
  for (const t of prev) { const k = rowKey(t); if (!had.has(k)) had.set(k, t); }
  const out = next.map((t) => {
    const was = had.get(rowKey(t));
    if (!was || was === t || keptFor.get(t) === was) return was ?? t;
    const kept = keepEqual(was, t);
    keptFor.set(t, kept);
    return kept;
  });
  return out.length === prev.length && out.every((t, i) => t === prev[i]) ? prev : out;
}

/** The same JSON (sameJson), read only of the rows that are not one object: never the whole list for one thread that changed. */
export function sameRows(a: readonly OrgThread[] | null, b: readonly OrgThread[]): boolean {
  return a === b || (!!a && a.length === b.length && a.every((t, i) => t === b[i] || sameJson(t, b[i])));
}

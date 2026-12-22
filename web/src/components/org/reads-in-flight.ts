/**
 * The reads, and the Snoozes of one message, of a node's cards still on their way to the server (useOrgThreads.ts update): a card can
 * have several out at once (the Threads sweep's Enter reads every box of a decision's card in one
 * press; two quick presses of his). The list keeps one pending patch per card, drawn over the last
 * read: while reads are out it is all of them as one (thread-card-ack.ts bothReads), and as each
 * ends it is the ones still out, whatever order the server answers in. One pending patch replaced by
 * the next drew the first box unread again until the next read (2026-12-19 review), and a message he
 * had just put aside back (2026-12-24 review). "Reads" here are both.
 */
import type { OrgThreadPatch } from '@/api/org-threads';
import { bothReads, readsOnly } from './thread-card-ack';

/** Per card: the reads out, in the order sent, and the one patch drawn for them. */
export type ReadsInFlight = Map<string, { out: OrgThreadPatch[]; shown: OrgThreadPatch }>;

/** A patch that only puts messages aside or brings them back. */
const snoozesOnly = (p: OrgThreadPatch): boolean => !!p.snooze_replies?.length && Object.keys(p).every((k) => k === 'snooze_replies');

/** All of them as one: the replies they read, and of each message put aside or brought back his last word. */
function merged(out: readonly OrgThreadPatch[]): OrgThreadPatch {
  if (out.length === 1) return out[0]!;
  const reads = out.filter(readsOnly);
  const put = new Map(out.flatMap((p) => p.snooze_replies ?? []).map((x) => [x.id, x]));
  return { ...(reads.length ? reads.reduce((a, p) => bothReads(a, p)!) : {}), ...(put.size ? { snooze_replies: [...put.values()] } : {}) };
}

/** `patch` goes out for card `id`: the patch to draw for every read of it out now, or null when `patch` does more than that. */
export function readGoesOut(reads: ReadsInFlight, id: string, patch: OrgThreadPatch): OrgThreadPatch | null {
  if (!readsOnly(patch) && !snoozesOnly(patch)) return null;
  const out = [...(reads.get(id)?.out ?? []), patch];
  const shown = merged(out);
  reads.set(id, { out, shown });
  return shown;
}

/** The patch drawn for card `id`'s reads out now, if any. */
export const readsShown = (reads: ReadsInFlight, id: string): OrgThreadPatch | undefined => reads.get(id)?.shown;

/**
 * `patch`, one of card `id`'s reads, ended (answered or refused): what was drawn for the reads out
 * until now (`was`), and for the ones still out (`rest`, null when none). Null when it was no read out.
 */
export function readEnded(reads: ReadsInFlight, id: string, patch: OrgThreadPatch): { was: OrgThreadPatch; rest: OrgThreadPatch | null } | null {
  const at = reads.get(id);
  if (!at || !at.out.includes(patch)) return null;
  const out = at.out.filter((p) => p !== patch);
  if (!out.length) { reads.delete(id); return { was: at.shown, rest: null }; }
  const rest = merged(out);
  reads.set(id, { out, shown: rest });
  return { was: at.shown, rest };
}

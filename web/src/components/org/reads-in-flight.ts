/**
 * The reads of a node's cards still on their way to the server (useOrgThreads.ts update): a card can
 * have several out at once (the Threads sweep's Enter reads every box of a decision's card in one
 * press; two quick presses of his). The list keeps one pending patch per card, drawn over the last
 * read: while reads are out it is all of them as one (thread-card-ack.ts bothReads), and as each
 * ends it is the ones still out, whatever order the server answers in. One pending patch replaced by
 * the next drew the first box unread again until the next read (2026-12-19 review).
 */
import type { OrgThreadPatch } from '@/api/org-threads';
import { bothReads, readsOnly } from './thread-card-ack';

/** Per card: the reads out, in the order sent, and the one patch drawn for them. */
export type ReadsInFlight = Map<string, { out: OrgThreadPatch[]; shown: OrgThreadPatch }>;

const merged = (out: readonly OrgThreadPatch[]): OrgThreadPatch => out.slice(1).reduce((a, p) => bothReads(a, p) ?? p, out[0]!);

/** `patch` goes out for card `id`: the patch to draw for every read of it out now, or null when `patch` does more than read replies. */
export function readGoesOut(reads: ReadsInFlight, id: string, patch: OrgThreadPatch): OrgThreadPatch | null {
  if (!readsOnly(patch)) return null;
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

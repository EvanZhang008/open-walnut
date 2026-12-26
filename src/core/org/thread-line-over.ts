/**
 * The thread's one line (`latest`) while a question waited is often that question ("Pick a day for the van"), and it stayed
 * under the title once he had picked the day (2026-12-26). So the page says what he chose in its place until the node writes
 * the next (web thread-tldr.ts headTldrOf). Over is only a line written while a question waited that he has answered since: at
 * or after it was asked, before he decided. One from before the question says what the thread is, one from after says what is
 * now, and one whose time is not known stands. The store removes none of them. Pure.
 */
import { answeredByHim, type ThreadReply } from './thread-requests.js';

interface Asked { opener?: { text?: string; replies?: unknown }; messages?: readonly { text?: string; replies?: unknown }[] }
type Decided = ThreadReply & { acted: NonNullable<ThreadReply['acted']> };

/** The questions of the thread he answered, by a choice or in his words. */
const decidedOf = (t: Asked): Decided[] => [t.opener, ...(t.messages ?? [])]
  .flatMap((m) => (Array.isArray(m?.replies) ? (m.replies as ThreadReply[]) : []))
  .filter((r): r is Decided => r.kind === 'ask' && !!r.acted && answeredByHim(r));

/** The one of them he answered last. */
export const lastDecided = (t: Asked): Decided | undefined =>
  decidedOf(t).reduce<Decided | undefined>((last, r) => (last && last.acted.at >= r.acted.at ? last : r), undefined);

/** The thread's line was written while a question waited that he has answered since. */
export function lineOver(t: Asked & { latest?: string; latest_at?: string; latestSaid?: string }): boolean {
  const said = t.latest_at ?? t.latestSaid;
  return !!t.latest && !!said && decidedOf(t).some((r) => said >= r.at && said < r.acted.at);
}

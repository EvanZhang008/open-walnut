/**
 * The thread's one line (`latest`) while a question waits is often that question ("Pick a color for the shed"), and it would
 * be out of date under the title once the user has answered. So the page says what was chosen in its place until the node writes
 * the next (web thread-tldr.ts headTldrOf). Over is only a line written while a question waited that is answered since: at
 * or after it was asked, before the user decided. One from before the question says what the thread is, one from after says what
 * is now, and one whose time is not known stands. The store removes none of them. Pure.
 */
import { answeredByHim, type ThreadReply } from './thread-requests.js';

interface Asked { opener?: { text?: string; replies?: unknown }; messages?: readonly { text?: string; replies?: unknown }[] }
/**
 * The user's last answer, by its time, when the page knows its message never reached the agent, and what is said in its place.
 * Until it arrives nothing is decided: no line says what was chosen, since "Chose green" would contradict a card that says "Not delivered".
 * Set by the page on the thread as it draws it (web undelivered-answers.tsx useLostMarked), never stored.
 */
export interface LostAnswer { at: string; word: string }
export interface MayBeLost { lost?: LostAnswer }
export const isLost = (t: object, r: { kind?: string; acted?: { at?: string } }): boolean =>
  !!(t as MayBeLost).lost && r.kind === 'ask' && r.acted?.at === (t as MayBeLost).lost!.at;

type Decided = ThreadReply & { acted: NonNullable<ThreadReply['acted']> };

/** The questions of the thread the user answered, by a choice or in free text, whose answer is not known to be lost. */
const decidedOf = (t: Asked): Decided[] => [t.opener, ...(t.messages ?? [])]
  .flatMap((m) => (Array.isArray(m?.replies) ? (m.replies as ThreadReply[]) : []))
  .filter((r): r is Decided => r.kind === 'ask' && !!r.acted && answeredByHim(r) && !isLost(t, r));

/** The one of them the user answered last. */
export const lastDecided = (t: Asked): Decided | undefined =>
  decidedOf(t).reduce<Decided | undefined>((last, r) => (last && last.acted.at >= r.acted.at ? last : r), undefined);

/** The thread's line was written while a question waited that the user has answered since. */
export function lineOver(t: Asked & { latest?: string; latest_at?: string; latestSaid?: string }): boolean {
  const said = t.latest_at ?? t.latestSaid;
  return !!t.latest && !!said && decidedOf(t).some((r) => said >= r.at && said < r.acted.at);
}

/**
 * threads_explicit_open: every thread's label is whole (2026-12-21, the user): a description (what the
 * thread is, as a task's: thread-rules.ts DESCRIPTION_RULE) and a TL;DR that fits his card whole (one
 * Walnut cut at write shows a sentence ending in an ellipsis). On one lead 16 of 22 open threads had no
 * description, though the prompt asked for one. Said by the server, never held: nothing on a thread is
 * refused for its label, so every door writes what it was given and says what is still to fix:
 *  - the answer of a write that leaves a gap carries `to_fix` (`labelNote`): thread_create on every door
 *    (from chat, and from mail, task, letter, trigger or node: the route POST /tasks/:id/threads/open,
 *    which the op calls) for a description missing, or a TL;DR cut;
 *    thread_update (PATCH) for a TL;DR it gave that was cut; the user's own writes are never told;
 *  - a card line's decision="new" carries the old thread's description onto the new decision
 *    (reply-card-decision.ts openNewDecision); a line that leaves a gap is written and told nothing:
 *    the list below marks it;
 *  - the open-thread list marks each own thread with a gap, one mark for both (`labelMark`), at most
 *    LABEL_MARKS_MAX of them, and asks for each in one line (threads-held.ts), until it is whole.
 * It looks at what is there and what was cut, never at the words.
 */
import { LATEST_MAX } from '../../lib/thread-latest.js';
import type { OrgThread } from './threads-model.js';

/** What goes in a description, said the same way by every door that asks for one. */
export const DESCRIPTION_WHAT = 'as a task\'s: a line on what is to be done, on what and why, one on what done looks like; no status';
/** The same, as the thread ops' schemas name the field (short: a schema loads with every op list, tests/core/org/thread-op-size.test.ts). */
export const DESCRIPTION_FIELD = 'The matter and why; done when';

/** The call that writes a description on thread `id`. */
export const describeCall = (id = '<id>'): string => `thread_update {"id":"${id}","description":"<${DESCRIPTION_WHAT}>"}`;
/** The call that writes a TL;DR that fits on thread `id`. */
export const shortTldrCall = (id = '<id>'): string => `thread_update {"id":"${id}","tldr":"<one line within ${LATEST_MAX} characters>"}`;

/** A thread's words as a door has them (any may be missing). `latest`: its TL;DR as stored. */
export interface LabelInput { title?: string | undefined; tldr?: string | undefined; description?: string | undefined; latest?: string | undefined; latestCut?: boolean | undefined }

/** The two gaps a label can have. */
export type LabelGap = 'description' | 'tldr';

/** A thread with no description: none, or no letter or digit in it. Pure. */
export const noDescription = (t: { description?: string | undefined }): boolean => !/[\p{L}\p{N}]/u.test(t.description ?? '');

/**
 * A stored TL;DR Walnut cut to fit his card at write: as recorded then (`latestCut`, thread-latest-write.ts
 * applyLatest). A line from before that record counts as cut only when it ends in the ellipsis Walnut's
 * cut adds (lib/thread-latest.ts cutToWidth), never on three dots a writer typed. Pure.
 */
export const tldrCut = (latest: string | undefined, latestCut?: boolean): boolean => !!latest && (latestCut ?? latest.trimEnd().endsWith('\u2026'));

/** The gaps of a stored thread's label: a description missing, or a TL;DR that was cut. Pure. */
export function labelGaps(t: Pick<OrgThread, 'title' | 'description' | 'latest' | 'latestCut'>): LabelGap[] {
  return [
    ...(noDescription(t) ? ['description' as const] : []),
    ...(tldrCut(t.latest, t.latestCut) ? ['tldr' as const] : []),
  ];
}

/** The one mark of the open-thread list for a row with gaps, or ''. Pure. */
export const labelMark = (gaps: readonly LabelGap[]): string => (gaps.length ? `[fix: ${gaps.join(', ')}]` : '');

/**
 * What the answer of a write on thread `id` says is still to fix, with the call for each, or null when
 * nothing is: its description (`describe`: this write opened it, so a missing one is said)
 * and its TL;DR as stored (`latest`) when it was cut. Pure.
 */
export function labelNote(id: string, input: LabelInput, describe = true): string | null {
  const parts = [
    ...(describe && noDescription(input) ? [`no description yet: ${describeCall(id)}`] : []),
    ...(tldrCut(input.latest, input.latestCut) ? [`its tldr was cut to fit his card: ${shortTldrCall(id)}`] : []),
  ];
  return parts.length ? `${id}: ${parts.join('; ')}.` : null;
}

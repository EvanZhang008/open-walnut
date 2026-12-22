/**
 * threads_explicit_open: every thread's label is whole (2026-12-21, the user): a description (one or two
 * sentences of what he asked and why, never reply content) and a TL;DR that fits his card whole (one
 * Walnut cut at write shows a sentence ending in an ellipsis). On one lead 16 of 22 open threads had no
 * description, though the prompt asked for one. Said by the server, never held: nothing on a thread is
 * refused for its label, so every door writes what it was given and says what is still to fix:
 *  - the answer of a write that leaves a gap carries `to_fix` (`labelNote`): thread_create on every door
 *    (from chat, and from mail, task, letter, trigger or node: the route POST /tasks/:id/threads/open,
 *    which the op calls) for a description missing or only repeating its title or TL;DR, or a TL;DR cut;
 *    thread_update (PATCH) for a TL;DR it gave that was cut; the user's own writes are never told;
 *  - a card line's decision="new" carries the old thread's description onto the new decision
 *    (reply-card-decision.ts openNewDecision); a line's latest= that was cut is told already
 *    (reply-card-told.ts `latest`), and a line on a thread with no description is written and told so
 *    (`undescribedNow`, reply-card-told.ts `described`);
 *  - the open-thread list marks each own thread with a gap, one mark for both (`labelMark`), at most
 *    LABEL_MARKS_MAX of them, and asks for each in one line (threads-held.ts), until it is whole.
 * It reads words, not meaning, as the TL;DR check does (thread-tldr-check.ts tldrTerms).
 */
import { explicitOpenNow } from './thread-agent-files-switch.js';
import { freshTerms, tldrTerms } from './thread-tldr-check.js';
import { LATEST_MAX } from '../../lib/thread-latest.js';
import type { OrgThread } from './threads-model.js';

/** What goes in a description, said the same way by every door that asks for one. */
export const DESCRIPTION_WHAT = 'what he asked and why, in a sentence or two';
/** The same, as the thread ops' schemas name the field (short: a schema loads with every op list, tests/core/org/thread-op-size.test.ts). */
export const DESCRIPTION_FIELD = 'His ask and why';

/** The call that writes a description on thread `id`. */
export const describeCall = (id = '<id>'): string => `thread_update {"id":"${id}","description":"<${DESCRIPTION_WHAT}>"}`;
/** The call that writes a TL;DR that fits on thread `id`. */
export const shortTldrCall = (id = '<id>'): string => `thread_update {"id":"${id}","tldr":"<one line within ${LATEST_MAX} characters>"}`;

/** A thread's words as a door has them (any may be missing). `latest`: its TL;DR as stored. */
export interface LabelInput { title?: string | undefined; tldr?: string | undefined; description?: string | undefined; latest?: string | undefined; latestCut?: boolean | undefined }

/** The two gaps a label can have. */
export type LabelGap = 'description' | 'tldr';

/**
 * Why `description` is no description of a thread titled `title` with TL;DR `tldr`, or null: `missing`
 * (none, or no word in it), `repeats` (every word of it is the title's or the TL;DR's; a CJK pair counts
 * as new only when one of its characters is in neither). Pure.
 */
export function descriptionMiss(input: LabelInput): 'missing' | 'repeats' | null {
  const said = tldrTerms(input.description ?? '');
  if (!said.size) return 'missing';
  return freshTerms(said, `${input.title ?? ''}\n${input.tldr ?? input.latest ?? ''}`).length ? null : 'repeats';
}

/**
 * A stored TL;DR Walnut cut to fit his card at write: as recorded then (`latestCut`, thread-latest-write.ts
 * applyLatest). A line from before that record counts as cut only when it ends in the ellipsis Walnut's
 * cut adds (lib/thread-latest.ts cutToWidth), never on three dots a writer typed. Pure.
 */
export const tldrCut = (latest: string | undefined, latestCut?: boolean): boolean => !!latest && (latestCut ?? latest.trimEnd().endsWith('\u2026'));

/** The gaps of a stored thread's label: a description missing (as descriptionMiss reads it, so the list and the note agree), or a TL;DR that was cut. Pure. */
export function labelGaps(t: Pick<OrgThread, 'title' | 'description' | 'latest' | 'latestCut'>): LabelGap[] {
  return [
    ...(descriptionMiss({ title: t.title, description: t.description, latest: t.latest }) === 'missing' ? ['description' as const] : []),
    ...(tldrCut(t.latest, t.latestCut) ? ['tldr' as const] : []),
  ];
}

/** The one mark of the open-thread list for a row with gaps, or ''. Pure. */
export const labelMark = (gaps: readonly LabelGap[]): string => (gaps.length ? `[fix: ${gaps.join(', ')}]` : '');

/**
 * What the answer of a write on thread `id` says is still to fix, with the call for each, or null when
 * nothing is: its description (`describe`: this write opened it, so a missing or repeating one is said)
 * and its TL;DR as stored (`latest`) when it was cut. Pure.
 */
export function labelNote(id: string, input: LabelInput, describe = true): string | null {
  const miss = describe ? descriptionMiss(input) : null;
  const parts = [
    ...(miss ? [`${miss === 'missing' ? 'no description yet' : 'its description only repeats its title or tldr'}: ${describeCall(id)}`] : []),
    ...(tldrCut(input.latest, input.latestCut) ? [`its tldr was cut to fit his card: ${shortTldrCall(id)}`] : []),
  ];
  return parts.length ? `${id}: ${parts.join('; ')}.` : null;
}

/** Of `ids`, the own open threads in `threads` with no description, in that order. Pure. */
export function undescribedOf(threads: readonly Pick<OrgThread, 'id' | 'title' | 'description' | 'latest' | 'latestCut' | 'closed' | 'movedTo'>[], ids: readonly string[]): string[] {
  const by = new Map(threads.map((t) => [t.id, t]));
  return [...new Set(ids)].filter((id) => { const t = by.get(id); return !!t && !t.closed && !t.movedTo && labelGaps(t).includes('description'); });
}

/** The turn end's read: of the threads its lines wrote on `taskId`, those with no description, with threads_explicit_open on ([] off, or on any error). Never throws. */
export async function undescribedNow(taskId: string, ids: readonly string[]): Promise<string[]> {
  if (!ids.length || !explicitOpenNow()) return [];
  try {
    const { readThreads } = await import('./threads-store.js');
    return undescribedOf((await readThreads(taskId)).threads, ids);
  } catch {
    return [];
  }
}

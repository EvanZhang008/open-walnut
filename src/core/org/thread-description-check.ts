/**
 * threads_explicit_open: every thread a node opens has a description: one or two sentences of what he
 * asked and why, never reply content (2026-12-21: on one lead 16 of 22 open threads had none, though
 * the prompt asked for one). Said by the server, never held: the user (2026-12-21) wants nothing on a
 * thread refused, so every door writes what it was given and says what is missing:
 *  - every door of thread_create (from chat, and from mail, task, letter, trigger or node: the route
 *    POST /tasks/:id/threads/open, which the op calls) opens the thread, and its answer carries
 *    `description_missing` when it has none or one whose words are only its title's and TL;DR's
 *    (`descriptionNote`); the user's own opens are never told;
 *  - a card line's decision="new" carries the old thread's description onto the new decision
 *    (reply-card-decision.ts openNewDecision);
 *  - a thread that has none (opened before this, by an older build, or by thread_file and thread_split)
 *    is marked on the open-thread list, which asks for each (threads-held.ts);
 *  - a card line that writes such a thread is written all the same, and its receipt says so
 *    (`undescribedNow`, reply-card-told.ts `described`).
 * It reads words, not meaning, as the TL;DR check does (thread-tldr-check.ts tldrTerms).
 */
import { explicitOpenNow } from './thread-agent-files-switch.js';
import { tldrTerms } from './thread-tldr-check.js';
import type { OrgThread } from './threads-model.js';

/** What goes in a description, said the same way by every door that asks for one. */
export const DESCRIPTION_WHAT = 'one or two sentences of what he asked and why, never the reply';

/** The call that writes one on thread `id`. */
export const describeCall = (id = '<id>'): string => `thread_update {"id":"${id}","description":"<${DESCRIPTION_WHAT}>"}`;

/** A new thread's words as a door has them (any may be missing). */
export interface DescribedInput { title?: string | undefined; tldr?: string | undefined; description?: string | undefined }

/** The CJK range thread-tldr-check.ts reads pairs of. */
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;

/**
 * Why `description` is no description of a thread titled `title` with TL;DR `tldr`, or null: `missing`
 * (none, or no word in it), `repeats` (every word of it is the title's or the TL;DR's; a CJK pair counts
 * as new only when one of its characters is in neither). Pure.
 */
export function descriptionMiss(input: DescribedInput): 'missing' | 'repeats' | null {
  const said = tldrTerms(input.description ?? '');
  if (!said.size) return 'missing';
  const known = new Set([...tldrTerms(input.title ?? ''), ...tldrTerms(input.tldr ?? '')]);
  const knownChars = new Set([...`${input.title ?? ''}${input.tldr ?? ''}`].filter((ch) => CJK.test(ch)));
  const isNew = (w: string): boolean => !known.has(w) && (!CJK.test(w) || [...w].some((ch) => !knownChars.has(ch)));
  return [...said].some(isNew) ? null : 'repeats';
}

/** What the answer of a new thread `id` says of its description: missing, or only its title and TL;DR again, and the call that writes one; null when it has one. Pure. */
export function descriptionNote(id: string, input: DescribedInput): string | null {
  const miss = descriptionMiss(input);
  if (!miss) return null;
  return `${id} ${miss === 'missing' ? 'has no description yet' : 'has a description that only repeats its title or tldr'}: ${describeCall(id)}.`;
}

/** Of `ids`, the own open threads in `threads` with no description, in that order. Pure. */
export function undescribedOf(threads: readonly Pick<OrgThread, 'id' | 'description' | 'closed' | 'movedTo'>[], ids: readonly string[]): string[] {
  const by = new Map(threads.map((t) => [t.id, t]));
  return [...new Set(ids)].filter((id) => { const t = by.get(id); return !!t && !t.closed && !t.movedTo && !t.description?.trim(); });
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

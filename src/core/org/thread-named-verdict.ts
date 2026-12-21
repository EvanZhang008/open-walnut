/**
 * What a writer task may do with a thread it names in `supersedes` (thread-supersede.ts), read
 * without that module: the merge's refusal names a supersedes write only where this verdict is
 * replace (thread-merge-way.ts). Pure.
 */
import { staysAside } from './thread-held-ask.js';
import type { OrgThread, ThreadWriter } from './threads-model.js';
import { heldWhy, type HeldWhy } from './thread-ended.js';

/** The writer's own task id, or null for the user and an untracked agent. */
export function writerTask(by: ThreadWriter): string | null {
  return by.startsWith('task:') ? by.slice(5) : null;
}

/** Why a named thread is not taken off: he asked about it and has not said he wants to decide (`aside`: thread-held-ask.ts), or something of his is on it. */
export type NamedRefusedWhy = 'aside' | HeldWhy;

/** What a thread named in `supersedes`, beyond the writer's own asks, comes to (namedVerdict). */
export type NamedVerdict = { verdict: 'replace' | 'nothing' } | { verdict: 'refuse'; why: NamedRefusedWhy };

/**
 * What still holds a named card for him. Two things do not: his watch or snooze (the card steps
 * aside open and stays in his Watching, setAsideNamed; on his data of 2026-11-25 the very card that
 * showed the bug was one he watched), and the writer's own pointer (a card its lead pointed at the
 * writer's question is the writer's to replace). Pure.
 */
export function namedHeldWhy(t: OrgThread, writer: string, now: number): HeldWhy | null {
  const pointer = !t.reportAsk && !(t as { heldAsk?: unknown }).heldAsk && t.askOwner?.task === writer;
  return heldWhy(t, now, new Set<HeldWhy>(pointer ? ['watch', 'ask'] : ['watch']));
}

/**
 * What the writer task may do with a thread it names as replaced, whichever node holds it (2026-12-21:
 * another node's card steps aside too; the new card asks the decision). Pure.
 *   nothing  it asks him nothing now (closed, moved, or not in needs and showing no task's own
 *            question): a retry names it again;
 *   refuse   something of his is on it (thread-ended.ts heldWhy: a word of his unanswered, a reply on
 *            its way, a letter, a Board choice, a task's own question shown through it): hiding it
 *            would hide what he never answered (a review, 2026-11-25);
 *   replace  it waits on him, and nothing of his holds it.
 * A card holding a task's question reads needs whatever state it stores (thread-report-ask.ts
 * withHeldAsk), so its stored state does not make it "nothing".
 */
export function namedVerdict(t: OrgThread, writer: string, now: number = Date.now()): NamedVerdict {
  if (t.closed || t.movedTo) return { verdict: 'nothing' };
  const showsAsk = !!t.reportAsk || !!(t as { heldAsk?: unknown }).heldAsk;
  if (t.state !== 'needs' && !t.askAfterAnswer && !showsAsk) return { verdict: 'nothing' };
  // He asked about it and has not said he wants to decide: another card never puts it before him (thread-held-ask.ts).
  if (staysAside(t)) return { verdict: 'refuse', why: 'aside' };
  const held = namedHeldWhy(t, writer, now);
  return held ? { verdict: 'refuse', why: held } : { verdict: 'replace' };
}

/**
 * What a writer task may do with a thread it names in `supersedes` (thread-supersede.ts), read
 * without that module: the merge's refusal names a supersedes write only where this verdict is
 * replace (thread-merge-way.ts). Pure.
 */
import type { OrgThread, ThreadWriter } from './threads-model.js';
import { heldWhy, type HeldWhy } from './thread-ended.js';
import { asksDecision } from './undecided.js';

/** The writer's own task id, or null for the user and an untracked agent. */
export function writerTask(by: ThreadWriter): string | null {
  return by.startsWith('task:') ? by.slice(5) : null;
}

/** Why a named thread is not taken off: something of the user's is on it. */
export type NamedRefusedWhy = HeldWhy;

/** What a thread named in `supersedes`, beyond the writer's own asks, comes to (namedVerdict). */
export type NamedVerdict = { verdict: 'replace' | 'nothing' } | { verdict: 'refuse'; why: NamedRefusedWhy };

/**
 * What still holds a named card for the user. Two things do not: a watch or snooze (the card steps
 * aside open and stays in Watching, setAsideNamed, so a watched card can be replaced without being
 * lost), and the writer's own pointer (a card its lead pointed at the writer's question is the
 * writer's to replace). Pure.
 */
export function namedHeldWhy(t: OrgThread, writer: string, now: number): HeldWhy | null {
  const pointer = !t.reportAsk && !(t as { heldAsk?: unknown }).heldAsk && t.askOwner?.task === writer;
  return heldWhy(t, now, new Set<HeldWhy>(pointer ? ['watch', 'ask'] : ['watch']));
}

/**
 * What the writer task may do with a thread it names as replaced, whichever node holds it (another
 * node's card steps aside too, because the new card asks the decision). Pure.
 *   nothing  it asks the user nothing now (closed, moved, or not in needs and showing no task's own
 *            question): a retry names it again;
 *   refuse   something of the user's is on it (thread-ended.ts heldWhy: an unanswered user message, a
 *            reply on its way, a letter, a Board choice, a task's own question shown through it):
 *            hiding it would hide something still unanswered;
 *   replace  it waits on the user, and nothing of the user's holds it.
 * A card holding a task's question reads needs whatever state it stores (thread-report-ask.ts
 * withHeldAsk), so its stored state does not make it "nothing".
 */
export function namedVerdict(t: OrgThread, writer: string, now: number = Date.now()): NamedVerdict {
  if (t.closed || t.movedTo) return { verdict: 'nothing' };
  const showsAsk = !!t.reportAsk || !!(t as { heldAsk?: unknown }).heldAsk;
  if (!asksDecision(t) && !showsAsk) return { verdict: 'nothing' };
  const held = namedHeldWhy(t, writer, now);
  return held ? { verdict: 'refuse', why: held } : { verdict: 'replace' };
}

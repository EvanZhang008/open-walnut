/**
 * The rules a merge Walnut proposes or makes must meet (the Organize key's merge action,
 * organize/merge.action.ts): which cards may become one now (pairRefusal, sightRefusal, each refusal
 * a named reason, thread-dup-words.ts), whether a merge loses nothing of his (losesNothing), the kept
 * card's state after it (keepState), and how a node takes his messages back out (splitBackWords).
 */
import { log } from '../../logging/index.js';
import { cardView, shownToHim, snoozedNow } from './thread-view.js';
import { mergeThreads, threadIdNow, type OrgThread, type ThreadsFile, type ThreadState } from './threads-model.js';
import { descriptionOf, earlierNoteOf } from './thread-reply-view.js';
import { withoutEarlier } from './thread-one-matter.js';
import { isOpen, notItsWords } from './thread-audit-rules.js';
import type { DupReason } from './thread-dup-words.js';
import { heldResult } from './thread-words-over.js';
import { waitsForAnswer } from './thread-answer-facts.js';

/**
 * Why one card may not be merged by Walnut now, or null. Pure but for the each-question switch.
 * A card split off as its own matter (`splitOut`: he, the node or a check took its message out) is
 * never put back by Walnut: it has a new id the verdicts do not know, so the next pass would judge it
 * the same again and merge it back, in a loop (review 2026-11-29).
 */
export function cardRefusal(t: OrgThread, now: number): DupReason | null {
  if (!isOpen(t)) return 'not_open';
  // Folded under a new decision (threads_decision_one_card): it joins only that card, by itself.
  if (t.foldedUnder) return 'folded';
  if (t.splitOut) return 'split_out';
  if (t.state === 'needs') return 'needs';
  if (snoozedNow(t, now)) return 'snoozed';
  if (notItsWords(t)) return 'not_its_words';
  return null;
}

/** Why the pair may not be merged by Walnut now (the first card's reason first), or null when it may. */
export function pairRefusal(a: OrgThread, b: OrgThread, now: number): DupReason | null {
  return cardRefusal(a, now) ?? cardRefusal(b, now);
}

/**
 * A card he sees now (it holds a result he has not reacted to) never goes under one that is out of
 * his sight: the kept card stays as it was, so the result would leave his Threads until that card's
 * node writes again (2026-11-30, the switch's first day in real use: an answered card went under a
 * waiting one and his unread answer went with it). The node is told instead, and merges with a
 * summary that carries both. `from` moves, `into` stays (repeatFinding's direction).
 */
export function sightRefusal(from: OrgThread, into: OrgThread, now: number): DupReason | null {
  if (shownToHim(from, undefined, now) && !shownToHim(into, undefined, now)) return 'seen_into_unseen';
  return null;
}

/**
 * The merge loses nothing of his: the moving card asks him nothing
 * (no decision, no choices, no letter: cardRefusal holds those), every word of his there has its
 * answer, and the merged card, with the moving card's summary carried (MergeOptions.carry), still
 * shows him every summary and every unread answer either card showed; thread_split takes a message
 * back out. A merge that would cut a summary short, or read an unread answer as known, does not.
 * `across`: the two cards are on two nodes. That merge never loses nothing by this rule: it takes his
 * words off the node he wrote them to, onto a card whose node never answered them, and the judge's
 * `same` alone is the only read that it is one matter (2026-12-03: a new complaint at a lead, answered
 * there with a hand-off, went by this rule onto an older shipped card of a task below about another
 * part; in a replay of the two reads the judge said SAME 21 times in 35 and the second read, never
 * asked, KEEP 20 times in 20). The second read may still merge it. Pure.
 */
export function losesNothing(from: OrgThread, into: OrgThread, now: number, across: boolean): boolean {
  if (across) return false;
  if (from.state === 'needs' || from.options?.length || notItsWords(from) || from.messages.some((m) => waitsForAnswer(from, m))) return false;
  const at = new Date(now).toISOString();
  let merged: OrgThread;
  try {
    merged = mergeThreads({ taskId: '', threads: [from, into] } as unknown as ThreadsFile, from.id, into.id, 'agent', at, { carry: true }).thread;
  } catch {
    return false;
  }
  const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  // Whole: what does not fit in one summary is kept beside it (thread-merge-carry.ts), and drawn.
  const shownNow = flat([merged.reply, descriptionOf(merged), earlierNoteOf(merged)].filter(Boolean).join('\n'));
  for (const t of [from, into]) {
    // A card a status line's words went above a result he has not read: those words and that result (thread-words-over.ts).
    for (const own of [flat(withoutEarlier(descriptionOf(t) ?? '')), flat(heldResult(t))]) if (own && !shownNow.includes(own)) return false;
  }
  const unreadOf = (t: OrgThread) => cardView(t).unread.flatMap((x) => (x.answer ? [`${x.answer.at}\n${x.answer.text}`] : []));
  const after = new Set(unreadOf(merged));
  return [...unreadOf(from), ...unreadOf(into)].every((k) => after.has(k));
}

const SPLIT_IDS_MAX = 3;

/** How the node takes his messages back out of `into` after a merge Walnut made (thread-followup-joins.ts, thread-for-now.ts): the split of the first, the ids of the rest. Pure. */
export function splitBackWords(into: string, messageIds: readonly string[]): string {
  const ids = messageIds.slice(0, SPLIT_IDS_MAX);
  return ids.length
    ? ` If they are two matters, thread_split {"id":"${into}","message":"${ids[0]}"} takes his message back out${ids.length > 1 ? ` (also ${ids.slice(1).join(', ')})` : ''}.`
    : ' If they are two matters, thread_split takes a message back out.';
}

/**
 * The kept card's state as it was when every moved message had its answer: a merge reads his words
 * as the node's turn (threads-model.ts mergeThreads), which would take an answered card out of his
 * sight for words already answered. Never throws.
 */
export async function keepState(holder: string, intoId: string, kept: { state: ThreadState; answered: boolean }): Promise<void> {
  if (!kept.answered || (kept.state !== 'answered' && kept.state !== 'pending')) return;
  try {
    const { writeThreadsFor } = await import('./threads-store.js');
    await writeThreadsFor(holder, (cur) => {
      const id = threadIdNow(cur, intoId);
      const t = cur.threads.find((x) => x.id === id && isOpen(x));
      if (!t || t.state !== 'working' || t.messages.some((m) => waitsForAnswer(t, m))) return { file: cur, out: undefined };
      return { file: { ...cur, threads: cur.threads.map((x) => (x === t ? { ...t, state: kept.state } : x)) }, out: undefined, changed: { kind: 'updated', threadId: id } };
    });
  } catch (err) {
    log.task.warn('thread audit: the merged card\'s state was not kept', { taskId: holder, threadId: intoId, error: err instanceof Error ? err.message : String(err) });
  }
}

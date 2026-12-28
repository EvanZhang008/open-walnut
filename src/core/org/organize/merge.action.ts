/**
 * Organize, "Merge threads on one subject": the open cards of each agent that has two or more, for it
 * to say whether two of them are one subject and make them one card (thread_update merge_into). The
 * whole list goes, no pairs picked by likeness: which are one is the agent's to judge.
 *
 * Not asked about: a card that waits on his decision (guards.ts decisionHold), one he put aside
 * (snoozed), and one split off as a matter of its own.
 *
 * mergedPairs lists the merges of a node an Undo still takes back, whoever made them.
 */
import { snoozedNow } from '../thread-view.js';
import type { ThreadsFile } from '../threads-model.js';
import { changeRecords, undoableChanges } from '../thread-undoable.js';
import { decisionHold } from './guards.js';
import { NEVER_ALWAYS, type OrganizeAction } from './types.js';

export const MERGE_PROMPT_DEFAULT = [
  'Do two of the cards below tell him one subject twice? Make those one card, and only those.',
  'Separate matters of one product, or two steps he follows apart, stay two cards.',
].join(' ');

/** A merge as the panel lists it: `from` went into `into` at `at`; `title` is the moved thread's, `intoTitle` the kept one's. */
export interface MergedPair { from: string; into: string; title: string; intoTitle: string; at: string }

/** How many merges a list answers. */
export const MERGED_LIST_MAX = 20;

/**
 * The merges of the node's threads an Undo still takes back, newest first: the closed records whose own
 * `undoable` names the merge (thread-undoable.ts), so this list, the card and the Undo read one rule. A
 * chat message placed on a card is no merge of two cards, so it is not listed. Pure.
 */
export function mergedPairs(file: Pick<ThreadsFile, 'threads'>, now: number): MergedPair[] {
  const records = changeRecords(file.threads);
  return file.threads.flatMap((t): MergedPair[] => {
    if (!t.mergedInto || t.mergeKept?.from.forNow || t.mergeKept?.from.chatOnly) return [];
    return undoableChanges(t, records, { now, layers: false }).map((c) => ({ from: t.id, into: t.mergedInto!.id, title: c.title, intoTitle: records.byId.get(t.mergedInto!.id)!.title, at: c.at }));
  }).sort((x, y) => y.at.localeCompare(x.at)).slice(0, MERGED_LIST_MAX);
}

export const mergeAction: OrganizeAction = {
  id: 'merge',
  name: 'Merge threads on one subject',
  line: 'Ask each agent whether two of its open cards are one subject. Each merge has its own Undo.',
  promptDefault: MERGE_PROMPT_DEFAULT,
  how: 'Call: thread_update {"id":"<the card that goes>","merge_into":"<the card that stays>","left_open":"<what is still open on it, or none>"}.',
  never: [...NEVER_ALWAYS, 'Not asked about: a card that waits on your decision, or one you put aside.'],
  min: 2,
  whole: true,
  cards(file, ctx) {
    return file.threads.filter((t) => !t.closed && !t.movedTo && !t.splitOut && !snoozedNow(t, ctx.now) && !decisionHold(t, file, ctx));
  },
};

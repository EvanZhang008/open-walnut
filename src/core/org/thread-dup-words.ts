/**
 * The words for every pair of cards the thread check judged (thread-audit.ts): what nominated the
 * pair, what came of it, and why Walnut left it as two cards. ONE table, read by the record's API
 * (thread-dup-record.ts: GET /api/v1/tasks/:id/threads/duplicates, op thread_audit) and by the
 * notes to the node (thread-audit-rules.ts findingLine, thread-audit-merge.ts), so what he reads and
 * what the node reads say the same. A new source or reason fails
 * tests/core/org/thread-dup-words-guard.test.ts until it has words here. Pure, no imports.
 */

/** What nominated a pair for the judge, best first: a pair found two ways keeps the better one. */
export const DUP_SOURCES = ['named', 'meaning', 'words', 'task'] as const;
export type DupSource = typeof DUP_SOURCES[number];

/** What came of a judged pair: one card now, told to the node (it decides), or left as two cards. */
export const DUP_HOWS = ['merged', 'told', 'left'] as const;
export type DupHow = typeof DUP_HOWS[number];

/** Why Walnut did not make a judged pair one card itself. */
export const DUP_REASONS = [
  'judged_different', 'judged_unsure', 'not_told', 'not_open', 'needs', 'snoozed', 'his_question', 'not_its_words',
  'second_keep', 'second_unread', 'across_tasks', 'refused',
] as const;
export type DupReason = typeof DUP_REASONS[number];

export const DUP_WORDS: {
  sources: Record<DupSource, string>;
  how: Record<DupHow, string>;
  reasons: Record<DupReason, string>;
} = {
  sources: {
    named: 'one card names the other',
    meaning: 'a small model read the cards as possibly one matter',
    words: 'their titles share telling words',
    task: 'both name the same task',
  },
  how: {
    merged: 'made one card',
    told: 'told to the agent that keeps them, which decides',
    left: 'left as two cards',
  },
  reasons: {
    judged_different: 'the judge read two separate matters',
    judged_unsure: 'the judge was not sure they are one matter',
    not_told: 'not told to the agent yet',
    not_open: 'a card of the pair is no longer open',
    needs: 'a card waits on your answer',
    snoozed: 'a card is put aside until later',
    his_question: 'your question there still waits for its answer',
    not_its_words: 'a card holds a letter, a Board choice or a task\'s own ask',
    second_keep: 'a second read said you would lose something as one card',
    second_unread: 'the second read gave no answer yet',
    across_tasks: 'the cards are on two tasks the merge cannot reach between',
    refused: 'the merge was refused',
  },
};

/** The words of a reason, with the refusal's own first sentence when there is one. */
export function reasonWords(code: DupReason, detail?: string): string {
  const base = DUP_WORDS.reasons[code];
  return detail ? `${base}: ${detail}` : base;
}

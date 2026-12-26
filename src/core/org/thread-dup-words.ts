/**
 * The words for every pair of cards Walnut judged: what nominated the pair, what came of it, and why
 * Walnut left it as two cards. ONE table, read by the Organize key's merge action
 * (organize/merge.action.ts), the pair rules (thread-audit-rules.ts) and the store's normalize
 * (thread-audit-store.ts). A new source or reason fails tests/core/org/thread-dup-words-guard.test.ts
 * until it has words here. Pure; it imports one module that imports nothing.
 */
import { joinWords } from './thread-agent-files-switch.js';

/** What nominated a pair for the judge, best first: a pair found two ways keeps the better one. */
/** `made` comes only from older rows (the check of a card being made, removed 2026-12-26). */
export const DUP_SOURCES = ['named', 'meaning', 'words', 'task', 'made'] as const;
export type DupSource = typeof DUP_SOURCES[number];

/** What came of a judged pair: one card now, told to the node (it decides), or left as two cards. `merged` and `told` come only from older rows (the thread check, removed). */
export const DUP_HOWS = ['merged', 'told', 'left'] as const;
export type DupHow = typeof DUP_HOWS[number];

/** Why Walnut did not make a judged pair one card itself. Some come only from older rows of the removed thread check (tests/core/org/thread-dup-words-guard.test.ts OLDER_ROWS). */
export const DUP_REASONS = [
  'judged_different', 'judged_unsure', 'not_told', 'not_open', 'needs', 'snoozed', 'his_question', 'not_its_words',
  'second_keep', 'second_unread', 'across_tasks', 'refused', 'split_out', 'seen_into_unseen', 'kept_apart', 'one_layer',
  'his_words',
] as const;
export type DupReason = typeof DUP_REASONS[number];

/** Why Walnut left a pair as two cards, in the words he reads (the Organize key's refusal). */
export const DUP_WORDS: { reasons: Record<DupReason, string> } = {
  reasons: {
    judged_different: 'Walnut\'s check read two separate matters',
    judged_unsure: 'Walnut\'s check was not sure they are one matter',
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
    split_out: 'a card was split off as its own matter (by you, the agent or a check), so Walnut never puts it back',
    seen_into_unseen: 'a card you see would go under one that is out of your sight',
    kept_apart: 'the agent opened it apart on purpose, saying why',
    one_layer: 'one card is a row of the other, or both are rows of one card: two questions of one matter',
    his_words: 'the card that would move holds your words, and only the agent files those',
  },
};

/** The words of a reason, with the refusal's own first sentence when there is one. */
export function reasonWords(code: DupReason, detail?: string): string {
  const base = DUP_WORDS.reasons[code];
  return detail ? `${base}: ${detail}` : base;
}

/** A card as a refusal names it: its id and title, and its task when it is not the node's own. */
export interface NamedCard { id: string; title: string; taskId?: string; taskTitle?: string }

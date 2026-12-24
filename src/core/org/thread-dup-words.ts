/**
 * The words for every pair of cards Walnut judged: what nominated the pair, what came of it, and why
 * Walnut left it as two cards. ONE table, read by the Organize key's merge action
 * (organize/merge.action.ts), the pair rules (thread-audit-rules.ts) and the store's normalize
 * (thread-audit-store.ts). A new source or reason fails tests/core/org/thread-dup-words-guard.test.ts
 * until it has words here. Pure; it imports one module that imports nothing.
 */
import { joinWords } from './thread-agent-files-switch.js';

/** What nominated a pair for the judge, best first: a pair found two ways keeps the better one. */
/** `made`: checked when the card was made (thread-one-matter-check.ts, experiment threads_card_check). */
export const DUP_SOURCES = ['named', 'meaning', 'words', 'task', 'made'] as const;
export type DupSource = typeof DUP_SOURCES[number];

/** What came of a judged pair: one card now, told to the node (it decides), or left as two cards. `merged` and `told` come only from older rows (the thread check, removed). */
export const DUP_HOWS = ['merged', 'told', 'left'] as const;
export type DupHow = typeof DUP_HOWS[number];

/** Why Walnut did not make a judged pair one card itself. Some come only from older rows of the removed thread check (tests/core/org/thread-dup-words-guard.test.ts OLDER_ROWS). */
export const DUP_REASONS = [
  'judged_different', 'judged_unsure', 'not_told', 'not_open', 'needs', 'snoozed', 'his_question', 'not_its_words',
  'second_keep', 'second_unread', 'across_tasks', 'refused', 'split_out', 'seen_into_unseen', 'kept_apart', 'folded', 'one_layer',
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
    folded: 'one card waits out of your sight to join the decision its answer is shown on',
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

/** The refusal's reason when the check gave none (the agent reads it, never the user). */
const CHECK_NO_REASON = 'one matter';

const quoted = (s: string): string => JSON.stringify(s.length > 60 ? `${s.slice(0, 57)}...` : s);

/**
 * thread_create refused because an open card holds its matter (experiment threads_card_check,
 * thread-one-matter-check.ts): which card, the check's reason, the one call that writes it there
 * (a decision is asked on that card), and the way to open it apart anyway. The call named never
 * loses his unread result there: a decision keeps it under the new question, and an answered
 * summary over one he has not read keeps it under the new one (threads-model.ts updateThread). A
 * card that asked him a decision before, and that he wrote on since, takes no new one
 * (thread-return.ts) and is never named here for a decision (thread-one-matter.ts takesNewCard).
 * The agent reads it.
 */
export function sameMatterWords(c: NamedCard, why: string, decision: boolean, under = false): string {
  const task = c.taskId ? `"task":"${c.taskId}",` : '';
  const where = c.taskId ? ` on ${c.taskTitle ? quoted(c.taskTitle) : 'task'} (${c.taskId})` : '';
  const call = decision
    ? `thread_update {${task}"id":"${c.id}","state":"needs","ask":"...","reply":"<what he decides and your pick>","options":[...],"user_kind":"...","user_kind_why":"..."} `
      + '(its earlier result stays under the new question)'
    : `thread_update {${task}"id":"${c.id}","state":"answered","reply":"<the result, latest first>"} (a result there he has not read stays under yours)`;
  // threads_layers (`under`): another question of that card's matter hangs under it, on this node only (a branch is node-local).
  const branch = under && !c.taskId ? ` If it is a separate question of it (a second decision or piece of work), send it again with branch_of "${c.id}" and separate_reason saying which question.` : '';
  return `Not opened: ${c.id} ${quoted(c.title)}${where} is already the card of this matter (Walnut's check: ${why || CHECK_NO_REASON}). `
    + `Write it there instead: ${call}.${branch} If it is another matter, send this thread_create again with separate_reason saying how it differs (10+ characters).`;
}

/**
 * A status answer's new subject opened as its own card although the check read it as an open
 * card's matter (thread-one-matter-check.ts sortByMatter): the answer has no caller to refuse, and
 * a wrong "same" must cost him nothing, so Walnut opens it as given and tells the node which card
 * it read as the same, and how to merge the two itself. The agent reads it.
 */
export function sameMatterOpenedWords(made: { id: string; title: string }, c: NamedCard, why: string, under = false): string {
  const where = c.taskId ? ` on ${c.taskTitle ? quoted(c.taskTitle) : 'task'} (${c.taskId})` : '';
  const head = `Your new subject ${made.id} ${quoted(made.title)} is open as its own card; Walnut's check read it as the matter of ${c.id} ${quoted(c.title)}${where} (${why || CHECK_NO_REASON}). `;
  // threads_layers (`under`): a branch is node-local, so only for a card on this node.
  if (under && !c.taskId) return `${head}Serves its work (how a part works, a why, an objection): ${joinWords(made.id, c.id, true)}. A separate question of it (a second decision or piece of work): thread_update {"id":"${made.id}","branch_of":"${c.id}"}. Another matter: leave both.`;
  return `${head}If it is that matter, merge them: ${joinWords(made.id, c.id, true)}. If it is another matter, leave both.`;
}

/**
 * The parts of a choice card every door accepts (src/core/org/ask-choice.ts): buttons, each saying what its
 * tap starts, or one line on the card saying what happens after the pick and who does it. A fixture that
 * hands the user a card asking a choice builds those parts here, so a tighter check is met in one place;
 * tests/core/org/choice-card-fixtures.test.ts runs these parts through every door.
 */

/** One line on a card saying what follows the pick and who does it. */
export const AFTER_PICK = 'Once you pick, I do it and tell you when it is done.'

export interface ChoiceShape { label: string; detail: string; recommended?: true }

const STAYS = /^(?:no\b|not\b|wait\b|skip\b|keep\b|leave\b|stay\b|later\b|don't\b|do not\b)/i

/** A thread's options: each label with the line of what its tap starts; the first is the pick, marked recommended. */
export function choiceOptions(...labels: string[]): ChoiceShape[] {
  const all = labels.length ? labels : ['Do it today', 'Not now']
  return all.map((label, i) => ({
    label,
    detail: STAYS.test(label) ? 'I change nothing and leave it as it is' : `I do "${label}" and tell you when it is done`,
    ...(i === 0 ? { recommended: true as const } : {}),
  }))
}

/** A task report's ask_options (task_report_set, PUT /api/v1/tasks/:id/report): ids o1, o2, ... */
export function reportAskOptions(...labels: string[]): Array<ChoiceShape & { id: string }> {
  return choiceOptions(...labels).map((o, i) => ({ id: `o${i + 1}`, ...o }))
}

/** A card's words with the line saying what follows the pick. */
export function withAfterPick(text: string): string {
  return `${text.trimEnd()} ${AFTER_PICK}`
}

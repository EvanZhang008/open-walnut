/**
 * The choices a person picks from with one click, as every writer hands them in: a report's
 * ask_options (sessions/report-set.ts) and a thread's options (org/threads-model.ts). One reader, so
 * a choice reads the same wherever it is shown. Choices a writer lists are offered as options to
 * click, since a summary that only names them in prose leaves nothing but Acknowledge to press.
 *
 * Each entry is a label, or { id?, label, detail?, recommended? }: a label of 1 to 80 characters, an
 * id of letters, digits, `_` or `-` (else `o1`, `o2`...), unique; a line of detail, cut to 200 (one
 * that is no string is dropped: a report's ask_options took none before and never failed on it). How
 * many a choice takes is choiceCountHolds (user-status.ts: 1 to ASK_OPTIONS_MAX). Pure.
 */
import { buttonsIn, type ButtonsSaid } from './pressed-button.js';
import { ASK_OPTIONS_MAX, ASK_OPTIONS_MIN, choiceCountHolds, type AskOption } from './user-status.js';

export const ASK_OPTION_LABEL_MAX = 80;
export const ASK_OPTION_DETAIL_MAX = 200;

export class AskOptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AskOptionsError';
  }
}

/** The options of `raw` (absent or null: none), checked, the asker's pick first (ids keep the written order); `field` names them in an error. Throws AskOptionsError. */
export function readAskOptions(raw: unknown, field: string): AskOption[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AskOptionsError(`${field} is a list of options`);
  const options = raw.map((o: unknown, i: number): AskOption => {
    const obj = typeof o === 'string' ? { label: o } : (o ?? {}) as Record<string, unknown>;
    const label = typeof obj.label === 'string' ? obj.label.replace(/\s+/g, ' ').trim() : '';
    if (!label || label.length > ASK_OPTION_LABEL_MAX) throw new AskOptionsError(`each ${field} entry has a label of 1 to ${ASK_OPTION_LABEL_MAX} characters`);
    const id = typeof obj.id === 'string' && /^[\w-]{1,40}$/.test(obj.id) ? obj.id : `o${i + 1}`;
    const detail = typeof obj.detail === 'string' ? obj.detail.replace(/\s+/g, ' ').trim().slice(0, ASK_OPTION_DETAIL_MAX) : '';
    return { id, label, ...(detail ? { detail } : {}), ...(obj.recommended === true ? { recommended: true } : {}) };
  });
  // One id given twice names neither: all are numbered anew.
  return recommendedFirst(new Set(options.map((o) => o.id)).size === options.length ? options : options.map((o, i) => ({ ...o, id: `o${i + 1}` })));
}

/** A choice offers ASK_OPTIONS_MIN to ASK_OPTIONS_MAX options. Throws AskOptionsError. */
export function checkChoiceCount(options: readonly AskOption[], field: string): void {
  if (!choiceCountHolds(options.length)) throw new AskOptionsError(`${field} takes ${ASK_OPTIONS_MIN} to ${ASK_OPTIONS_MAX} options`);
}

/** The recommended ones first, each group in the writer's order. Pure. */
export function recommendedFirst<T extends { recommended?: boolean }>(options: readonly T[]): T[] {
  return [...options.filter((o) => o.recommended), ...options.filter((o) => !o.recommended)];
}

/** Stored options read back leniently (a hand edit, an older build): the valid shape, else none. Pure. */
export function storedOptions(raw: unknown): AskOption[] | undefined {
  try {
    const list = readAskOptions(raw, 'options');
    return choiceCountHolds(list.length) ? list : undefined;
  } catch {
    return undefined;
  }
}

const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();

/**
 * The option an answer's words name (its value or its label, case-blind, spaces folded), if any: a
 * Board choice's, a letter's, and a thread decision's (thread-requests-write.ts: an answer that names an
 * option is that choice, never a new request). Pure.
 */
export function optionNamedBy(text: string, options: ReadonlyArray<{ value: string; label: string }>): string | undefined {
  const t = oneLine(text).toLowerCase();
  if (!t) return undefined;
  return options.find((o) => o.value.toLowerCase() === t || oneLine(o.label).toLowerCase() === t)?.value;
}

/** An answer that chose (choiceIn). `asTyped`: the label in other letters than the button's own, which a press never sends. */
export type Chosen = ButtonsSaid & { asTyped?: true };
/**
 * The buttons his answer to a question is. `pressed`: the send names what he pressed, so his words open with it, or with each of those
 * ticked together. Any other send chose one option only where its whole words are that label (optionNamedBy): "No, Oak", and "Oak" over a
 * line of his own, are sentences of his. THE test of whether an answer chose: what tells the choice and what tells that none was made
 * (sessions/report-asks-now.ts) both ask it, so no answer is told as both. Pure.
 */
export function choiceIn(text: string, labels: readonly string[], how: { card?: boolean; pressed?: boolean } = {}): Chosen | null {
  if (how.pressed) return buttonsIn(text, labels, { ...(how.card ? { card: true } : {}), several: true });
  const named = optionNamedBy(text, labels.map((label) => ({ value: label, label })));
  return named === undefined ? null : { picked: [named], ...(labels.includes(text.trim()) ? {} : { asTyped: true }) };
}

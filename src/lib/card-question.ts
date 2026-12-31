/**
 * What a decision line asks is what its fields say, one rule for every reader of a line, the turn's end and the web alike:
 * its ask="...", else its `latest` or `title` (card-tag.ts), which name no question of their own. Its words are never read for one
 *: "**Why oak?** It lasts." asks nothing. Pure, no imports of the store: the web reads it too.
 */
import type { CardTag } from './card-tag-types.js';

/** A choice's label without the mark that says it is the pick, "Oak (recommended)". Pure. */
export const unmarked = (label: string): string => label.replace(/\s*\(recommended\)\s*/gi, ' ').trim();

/**
 * The labels of one question's choices as they are stored: the pick's mark off each, but where the mark alone tells two
 * apart. THE one reading for every place that compares a question's labels: an agent writes the mark again each time, a
 * stored label has none (2026-12-27: the same choices, marked, read as other ones, and the question he had was gone). Pure.
 */
export const plainLabels = (labels: readonly string[]): string[] => {
  const all = labels.map((l) => l.replace(/\s+/g, ' ').trim());
  return all.map((l) => { const plain = unmarked(l); return !plain || all.some((x) => x !== l && x === plain) ? l : plain; });
};

/**
 * The choices of a line's options="...": split on ";" (a full-width one too), the recommended one first. A choice marked the
 * status answer's way, "Oak (recommended)", is that one: the mark comes off its label and it goes first (2026-11-25, a live
 * session: his button read "Raised bed (recommended)", marked twice). A card's stored labels are compared with a line's by
 * reading them here too (core/org/reply-card-asks.ts). Pure.
 */
export function choicesRead(text: string): string[] {
  const all = text.split(/[;\uff1b]/u).map((o) => ({ label: unmarked(o), best: /\(recommended\)/i.test(o) })).filter((o) => o.label);
  const best = all.findIndex((o) => o.best);
  return (best > 0 ? [all[best]!, ...all.slice(0, best), ...all.slice(best + 1)] : all).map((o) => o.label);
}

/** A decision line with no ask= of its own: the fact its reading kept (card-tag.ts), never a likeness of its texts. Pure. */
export const namesNoQuestion = (c: Pick<CardTag, 'noAsk'>): boolean => !!c.noAsk;

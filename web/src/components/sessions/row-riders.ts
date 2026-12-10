/**
 * Walnut's notes on either side of a person's words (history-walnut-riders.ts), remembered by
 * text: the history walk asks them of every person's row on every pass of a chat, on every
 * stream frame. The answers are frozen: every caller reads the same one, and none may change it.
 */
import { splitLeadingRiders, splitRiders, type RiderSplit } from '@open-walnut/history-walnut-riders';
import type { SessionEnvelope } from '@open-walnut/history-session-envelope';
import { BoundedCache } from '../../../../src/lib/bounded-cache';

/** The head every rider starts with (history-walnut-riders.ts TAG_HEAD): a row without it has none. */
const TAG_HEAD = '<walnut-message ';

function rememberedByText<T extends object>(fn: (text: string) => T): (text: string) => T {
  const cache = new BoundedCache<T>(2_000, 2_000_000);
  return (text) => {
    const hit = cache.get(text);
    if (hit) return hit;
    const value = Object.freeze(fn(text));
    cache.set(text, value);
    return value;
  };
}

const NONE: readonly SessionEnvelope[] = Object.freeze([]);
const leadingOf = rememberedByText((text) => ({ split: splitLeadingRiders(text) }));
const trailingOf = rememberedByText((text): readonly SessionEnvelope[] => {
  const trailing = splitRiders(text)?.trailing;
  return trailing && trailing.length > 0 ? trailing : NONE;
});

/** splitLeadingRiders, remembered by text (read-only). */
export function leadingRidersOf(text: string): Readonly<RiderSplit> | null {
  if (!text || !text.startsWith(TAG_HEAD)) return null;
  return leadingOf(text).split;
}

/** The riders after the person's words (splitRiders' `trailing`), remembered by text (read-only). */
export function trailingRidersOf(text: string): readonly SessionEnvelope[] {
  if (!text || !text.includes(TAG_HEAD)) return NONE;
  return trailingOf(text);
}

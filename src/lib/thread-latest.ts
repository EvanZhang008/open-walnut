/**
 * A thread card's second title (experiment threads_reply_is_card): one short line under the subject
 * that says what is newest on it. The session writes it (a card line's `latest`); with none the card
 * shows the first sentence of its description, cut the same way. Width is counted as the card lays
 * text out: a wide character (CJK, kana, Hangul, a fullwidth form, an emoji) counts 2, every other
 * character 1, so a line at the cap fits the same room in every language.
 *
 * Pure and shared with the web client: no node import, no server state.
 */

/** The most width units a latest line holds (its prefix such as "Result:" included). */
export const LATEST_MAX = 60;

const ELLIPSIS = '\u2026';

/** East Asian Wide and Fullwidth ranges, plus emoji: each counts 2 units. */
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u;

/** The width of one character (a code point). */
function unitsOf(ch: string): number {
  return WIDE.test(ch) ? 2 : 1;
}

/** The width of a text in units: a wide character 2, any other 1. Pure. */
export function widthUnits(text: string): number {
  let n = 0;
  for (const ch of text) n += unitsOf(ch);
  return n;
}

/** The text on one line: its runs of white space as one space, trimmed. Pure. */
export function oneLineOf(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/**
 * The text cut to at most `max` units, an ellipsis (1 unit) at its end when cut. Never splits a
 * character; backs off to a space when one is near, so a word is not cut in two. Pure.
 */
export function cutToWidth(text: string, max: number = LATEST_MAX): string {
  const line = oneLineOf(text);
  if (widthUnits(line) <= max) return line;
  let used = 0;
  let head = '';
  for (const ch of line) {
    const w = unitsOf(ch);
    if (used + w > max - 1) break;
    head += ch;
    used += w;
  }
  const space = head.lastIndexOf(' ');
  if (space > head.length * 0.6) head = head.slice(0, space);
  return `${head.replace(/[\s,;:.\u3001\u3002\uff0c\uff1b\uff1a]+$/u, '')}${ELLIPSIS}`;
}

/** Whether a latest line is within the cap. Pure. */
export function latestFits(text: string, max: number = LATEST_MAX): boolean {
  return widthUnits(oneLineOf(text)) <= max;
}

/**
 * The first sentence of a description as a latest line: markdown marks off, the first line that
 * holds words (a table row, a fence or a heading mark gives way to the next prose line), up to its
 * first sentence end, cut to `max` units. '' when it holds no words. Pure.
 */
export function firstSentenceLatest(description: string | undefined, max: number = LATEST_MAX): string {
  const lines = (description ?? '').split('\n');
  let inFence = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (/^(```|~~~)/u.test(l)) { inFence = !inFence; continue; }
    if (inFence || !l || /^\|/u.test(l) || /^[-*_]{3,}$/u.test(l)) continue;
    const plain = l.replace(/^#{1,6}\s+|^>\s*|^[-*+]\s+|^\d+[.)]\s+/u, '').replace(/\*\*|__|`/gu, '').replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1').trim();
    if (!plain) continue;
    const end = /[.!?](?=\s|$)|[\u3002\uff01\uff1f]/u.exec(plain);
    return cutToWidth(end ? plain.slice(0, end.index + 1) : plain, max);
  }
  return '';
}

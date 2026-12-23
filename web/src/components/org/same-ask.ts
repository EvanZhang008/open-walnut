/**
 * Whether the words of a chat card asked the decision its thread waits with now, so they may give way to
 * the thread's own newer words for it (ThreadDecisionOnly.tsx). Either tells: the thread filed the decision
 * with the card's own turn, or both open with the same words down to their first question (a decision handed
 * to him again is filed anew: 2026-12-23, his own data, the same ask filed three times in an hour). Anything
 * else is another ask, and its words stay. Pure.
 */
const plain = (s: string): string => s.replace(/[*_`#>]+/gu, '').replace(/\s+/gu, ' ').trim();
const opening = (s: string): string => /^[^?\uFF1F]*[?\uFF1F]/u.exec(plain(s))?.[0] ?? '';

/** The turn's lines are stored a moment after its last words. */
const FILING_MS = 60_000;

export function sameAsk(card: { words: string; at?: string | undefined }, now: { words: string; at?: string | undefined }): boolean {
  const lag = Date.parse(now.at ?? '') - Date.parse(card.at ?? '');
  return Math.abs(lag) <= FILING_MS || (!!opening(card.words) && opening(card.words) === opening(now.words));
}

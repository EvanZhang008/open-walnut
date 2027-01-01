/**
 * Words with the lines of two cards right below them, nothing between: one answer, then a line for each of two cards. By place they
 * would be both lines' (card-tag.ts partRanges), and the same answer stood under a question it does not answer, with nobody told.
 * Whose they are is read off the lines' shape, never off the words:
 *  - a line that says itself no answer stands there (still owed, an emoji, a close on his words) has no claim on them, nor one further down
 *    whose card has words of its own: others in the message, or the question its decision line asks;
 *  - of those left, the only card has them; else the nearest, where its line alone says that an answer goes with it (done, or a decision);
 *  - else nobody can tell: they are no card's, and the session is told (core/org/reply-card-earlier.ts wordsToTell).
 * What stands beside a merge line is read as one with it (card-merge-line.ts). Pure.
 */
import type { CardTag } from './card-tag-types.js';

/** Words that are no card's, for the lines of `threads` all stand right below them. */
export interface SharedWords { text: string; threads: string[] }

/** One run of spans below the same words (`from`: the first): the one whose card has them (`to`), those whose card does not, and the cards that claim them where none has. */
export interface SharedRun { from: number; to?: number; without: number[]; threads?: string[] }

const saysNone = (c: CardTag): boolean => !!c.owed || !!c.emoji || (c.state === 'done' && !!c.words);
const takes = (c: CardTag): boolean => c.state === 'answered' || c.state === 'done' || c.state === 'needs';

/** `own` (by span, card-tag.ts partRanges): whether words stand right above it. `line`: the card line a span holds, if it is read as one. Pure. */
export function sharedRuns(own: readonly boolean[], line: (n: number) => CardTag | undefined): SharedRun[] {
  const runs: number[][] = [];
  own.forEach((o, n) => { if (o) runs.push([n]); else runs.at(-1)?.push(n); });
  const worded = new Set(own.flatMap((o, n) => (o ? line(n)?.thread ?? [] : [])));
  return runs.flatMap((spans) => {
    const lines = spans.flatMap((n) => { const c = line(n); return c ? [{ n, c }] : []; });
    if (!lines.some((x) => x.c.thread !== lines[0]!.c.thread) || lines.some((x) => x.c.merge)) return [];
    // Of two lines of one card here the first is read (card-merge-line.ts plainLineRead).
    const cards = lines.map((x) => x.c).filter((c, i, all) => all.findIndex((y) => y.thread === c.thread) === i);
    const claims = cards.filter((c, i) => !saysNone(c) && (!i || (!worded.has(c.thread) && !c.ask?.trim())));
    const has = claims.length === 1 || (claims.length && takes(claims[0]!) && !claims.slice(1).some(takes)) ? claims[0]!.thread : undefined;
    const to = lines.find((x) => x.c.thread === has)?.n;
    return [{ from: spans[0]!, ...(to !== undefined ? { to } : {}), without: lines.filter((x) => x.c.thread !== has).map((x) => x.n), ...(!has && claims.length ? { threads: claims.map((c) => c.thread) } : {}) }];
  });
}

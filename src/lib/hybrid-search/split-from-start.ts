/**
 * The splitter until 2026-12-24: chunks packed greedily from the start of the text.
 *
 * Kept for one read only. A vector row below the slot base that carries no key of its passage
 * (doc_vec.pkey: rows of a build before 2026-12-14, or a copy's import) is named by its position, and
 * that position is one THIS splitter gave (chunk.ts passagesFromStart, vector-reuse.ts). Read through
 * the splitter of today it would name another text, and its vector would land there. So this file never
 * changes: tests/core/search-v2-passage-policy-ratchet.test.ts pins what it makes.
 */

import {
  budgetedEnd, charCounts, PASSAGE_MAX_CHARS, PASSAGE_TOKEN_BUDGET, tokensOf, type CharCounts,
} from './passage-budget.js';

/**
 * Split `text` into budget-sized chunks, paragraph-first. NEVER clips: the
 * concatenation of the result contains every non-whitespace character of the
 * input, which is what makes COVER provable.
 */
export function splitFromStart(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  // charCounts(current), kept as paragraphs join it. Estimating the joined text
  // again for every paragraph was quadratic in the paragraph count: a 63.9k-char
  // note of 3-char paragraphs took about 250 ms per split on a loaded machine,
  // and a changed upsert of a doc with vectors splits on the host thread
  // (vector-reuse.ts). The joiner adds two non-CJK characters, and the estimate
  // of a join is the estimate of its summed counts.
  let counts: CharCounts = { cjk: 0, other: 0 };
  const flush = (): void => {
    if (current) chunks.push(current);
    current = '';
    counts = { cjk: 0, other: 0 };
  };
  for (const para of text.split(/\n{2,}/)) {
    if (!para.trim()) continue;
    const paraCounts = charCounts(para);
    // A paragraph past the budget splits hard: transcripts and tool output
    // contain unbroken walls with no paragraph boundary to use.
    if (tokensOf(paraCounts) > PASSAGE_TOKEN_BUDGET || para.length > PASSAGE_MAX_CHARS) {
      flush();
      let at = 0;
      while (at < para.length) {
        const end = budgetedEnd(para, at, PASSAGE_TOKEN_BUDGET, PASSAGE_MAX_CHARS);
        // Guard against a zero-width step on a pathological budget.
        const stop = end > at ? end : Math.min(para.length, at + 1);
        chunks.push(para.slice(at, stop));
        at = stop;
      }
      continue;
    }
    if (!current) {
      current = para;
      counts = paraCounts;
      continue;
    }
    const joined: CharCounts = { cjk: counts.cjk + paraCounts.cjk, other: counts.other + 2 + paraCounts.other };
    if (tokensOf(joined) > PASSAGE_TOKEN_BUDGET || current.length + 2 + para.length > PASSAGE_MAX_CHARS) {
      flush();
      current = para;
      counts = paraCounts;
    } else {
      current = `${current}\n\n${para}`;
      counts = joined;
    }
  }
  flush();
  return chunks;
}


/**
 * Content words of a text and how many of one text's are in another: the reflection's measure of whether a rewrite
 * is drawn from its source (guidance-merge.ts, guidance-compact.ts, guidance-align.ts, step-gate.ts). A leaf: it
 * imports nothing, so any reflection module may use it.
 */

/** A text's content words: Latin words of 4+ letters and digits, and CJK character pairs. Pure. */
export function contentTokens(text: string): Set<string> {
  const out = new Set<string>();
  const t = text.normalize('NFKC').toLowerCase();
  for (const w of t.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const cjk = w.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu) ?? [];
    for (const run of cjk) {
      if (run.length === 1) out.add(run);
      for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
    }
    for (const latin of w.split(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/u)) if (latin.length >= 4) out.add(latin);
  }
  return out;
}

/** The share of `of`'s content words that `inText` has (1 when `of` has none). Pure. */
export function kept(of: string, inText: string): number {
  const a = contentTokens(of);
  if (!a.size) return 1;
  const b = contentTokens(inText);
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / a.size;
}

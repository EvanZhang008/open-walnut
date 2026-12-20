/**
 * A readable version of a request of his, as it is kept on a request's head (RequestFields.readable).
 * Walnut wrote one while the experiment threads_request_readable was on (design note 27, 2026-12-08);
 * it was retired on 2026-12-20 (RETIRED_THREADS_EXPERIMENTS): nothing showed the version once the
 * request view went, and each one was a model call. Nothing writes one now; those already written
 * stay on the requests as data, kept through every write, read by nothing.
 *
 * numbersKept, the mechanical check it ran on a draft, stays for the requests layer
 * (thread-requests-replies.ts restatedAnswer).
 */

/** The readable version kept on a request's head (RequestFields.readable). */
export interface ReadableVersion {
  title: string;
  summary: string;
  /** The language it is written in, as the setting names it ("Chinese"), else "his own". */
  lang: string;
  at: string;
  /** A mark of the words it was made from (a hash of them): it was made again when the words changed. */
  of: string;
}

/**
 * The numbers of his words and of the rewrite are the same (digit groups, leading zeros folded, read
 * both ways: none lost, none added). "9:30" and "9点30" hold the same groups. A number written out
 * in words ("twelve", a CJK numeral) is the model check's. False refusals are safe: nothing is stored.
 */
export function numbersKept(text: string, rewrite: string): boolean {
  const nums = (s: string) => new Set((s.match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, '')));
  const a = nums(text);
  const b = nums(rewrite);
  return a.size === b.size && [...a].every((n) => b.has(n));
}

/**
 * The causes a node's combined words give that no reply on the thread gave (thread_compact `text`). The
 * route checks them against the replies themselves, so the readback hook leaves this op's causes to it
 * (lib/user-text-ops.ts `factsChecked`). Pure.
 *
 * What the check reads, from QA on made-up threads (2026-12-18, 80 combined answers):
 * - a cause with no "because" ("for two reasons: dry soil and aphids", "The cause was ...", "Cause: ...")
 *   is a cause too;
 * - a cause the replies gave, followed in its sentence by something else ("because its filter was clogged
 *   with leaves, and I cleaned the filter") is theirs: only its own clause is read, word by word, not the
 *   rest of the sentence as one string;
 * - "due to" before a verb is a date ("due to arrive on 9 May"), not a cause.
 */

/** "due to" before one of these is when something happens, not why. */
const SCHEDULE_VERBS = 'be|arrive|start|begin|end|finish|land|ship|launch|open|close|expire|run|go|come|complete|release|return|leave|happen|reach|meet|renew|get|take|deliver|appear|resume|restart|report|stop'
const EN = (w: string): string => `(?<![\\p{L}\\p{N}])(?:${w})(?![\\p{L}\\p{N}])`
/** Words with the cause after them; Chinese yin wei, you yu, dao zhi, yuan yin. */
const CAUSE_AFTER = new RegExp(
  `${EN(`because(?: of)?|due to(?! (?:${SCHEDULE_VERBS})(?![\\p{L}]))|caused by|owing to|as a result of|root cause|causes?|reasons?`)}|\u56e0\u4e3a|\u7531\u4e8e|\u5bfc\u81f4|\u539f\u56e0`,
  'giu',
)
/** Words with the cause before them ("the filter clogged, which is why it stopped"). */
const CAUSE_BEFORE = new RegExp(EN(`(?:that|this|which)(?: is|'s|\u2019s) why|hence`), 'giu')
/** The cause words that are nouns, and what comes between one and the cause it names. */
const NOUN_MARK = /^(?:root cause|causes?|reasons?)$/iu
const COPULA = /^[^,;\uff0c\uff1b]*?(?:(?<![\p{L}])(?:was|is|were|are)(?![\p{L}])|[:\uff1a])/iu
/** Where a cause's own clause ends. */
const CLAUSE_END = /[,:;\uff0c\uff1a\uff1b]|(?<![\p{L}])(?:but|so|then|while|whereas|and then|and I|and we|and it was)(?![\p{L}])/iu
/** A cause said to be not known names none. */
const NOT_KNOWN = /(?<![\p{L}])(?:not (?:yet )?known|unknown|unclear|not clear|not sure|not checked|still open|to be found)(?![\p{L}])|\u4e0d\u77e5\u9053|\u672a\u77e5|\u4e0d\u6e05\u695a/iu
const STOP = new Set(('a an the its it it\'s is was were are be been being of to in on at by for with and or that this these those his her their our my your from as which who what had has have not no two three '
  + 'there here into out up one some any all both also just then than very').split(' '))
const CJK = /[\u3400-\u9fff]/u

const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/^'+|'+$/g, ''))
  .filter((w) => w.length >= 3 && !STOP.has(w) && !CJK.test(w))
/** Two words are one when they share their first letters (clog, clogged; aphid, aphids). */
const same = (a: string, b: string): boolean => { const n = Math.min(a.length, b.length, 5); return n >= 3 && a.slice(0, n) === b.slice(0, n) }
const bigrams = (s: string): string[] => { const c = [...s].filter((ch) => CJK.test(ch)); return c.slice(1).map((ch, i) => c[i] + ch) }

/** Whether the replies say what one clause says: every word of it but one in four, and most of its Chinese. */
function replyGave(clause: string, replyWords: string[], replyText: string): boolean {
  const w = words(clause)
  const missing = w.filter((x) => !replyWords.some((r) => same(x, r))).length
  const g = bigrams(clause)
  const cjkMissing = g.filter((b) => !replyText.includes(b)).length
  return missing <= Math.floor(w.length / 4) && cjkMissing <= Math.floor(g.length * 0.3)
}
const hasContent = (clause: string): boolean => words(clause).length > 0 || bigrams(clause).length > 0

/**
 * Each cause in `text` (its word and its own clause, as written) that no reply or the title gave. A
 * sentence's cause is read from its word to the end of that clause, or, for "which is why", from the
 * clause before it.
 */
export function causesNoReplyGave(text: string, parts: ReadonlyArray<{ text: string }>, extra: readonly string[] = []): string[] {
  const sources = [...parts.map((p) => p.text), ...extra]
  const replyWords = sources.flatMap(words)
  const replyText = sources.join('\n')
  const out: string[] = []
  for (const sentence of text.split(/[.!?\n\u3002\uff01\uff1f]+/)) {
    for (const m of sentence.matchAll(CAUSE_AFTER)) {
      const after = m.index! + m[0].length
      let lead = /^[\s:\uff1a,\uff0c-]*/u.exec(sentence.slice(after))![0].length
      // "the cause of the cold: X", "the reason it stopped was X": the cause is X.
      const cop = NOUN_MARK.test(m[0]) && !/[:\uff1a]/u.test(sentence.slice(after, after + lead)) ? COPULA.exec(sentence.slice(after + lead)) : null
      if (cop) lead += cop[0].length + /^[\s]*/u.exec(sentence.slice(after + lead + cop[0].length))![0].length
      const rest = sentence.slice(after + lead)
      const end = CLAUSE_END.exec(rest)
      const clause = end ? rest.slice(0, end.index) : rest
      if (!hasContent(clause) || NOT_KNOWN.test(clause)) continue
      if (!replyGave(clause, replyWords, replyText)) out.push(sentence.slice(m.index!, after + lead + clause.length).trim())
    }
    for (const m of sentence.matchAll(CAUSE_BEFORE)) {
      const before = sentence.slice(0, m.index!).replace(/[\s,;:\uff0c\uff1b\uff1a-]+$/u, '')
      const clause = before.split(/[,;:\uff0c\uff1b\uff1a]/).pop() ?? ''
      if (!hasContent(clause) || NOT_KNOWN.test(clause)) continue
      if (!replyGave(clause, replyWords, replyText)) out.push(sentence.slice(before.length - clause.length, m.index! + m[0].length).trim())
    }
  }
  return [...new Set(out)]
}

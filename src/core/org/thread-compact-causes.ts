/**
 * The causes a node's combined words give that no reply on the thread gave (thread_compact `text`). The
 * route checks them against the replies themselves, so the readback hook leaves this op's causes to it
 * (lib/user-text-ops.ts `factsChecked`). Pure.
 *
 * A sentence gives a cause when it has one of CAUSE_MARK or one of the readback hook's own cause words
 * (readback-kinds.ts CAUSE_CLAIM: one list for both checks); then each word of the cause must be the
 * replies' (or the title's), as a word with the same stem. What it reads, from QA on made-up threads
 * (2026-12-18, 80 combined answers) and its review:
 * - a cause with no "because" ("for two reasons: dry soil and aphids", "Cause: ...", "the culprit was") is one;
 * - a cause the replies gave, then something the node did ("because its filter was clogged with leaves,
 *   and I cleaned the filter"), is theirs: what it did after is not read as the cause;
 * - a list of causes is read to its end (commas, "and", list items under "Causes:"), so a made one in it is caught;
 * - "that is why", "led to", "caused the" and dao zhi (Chinese "led to") have their cause before them, in their
 *   sentence or, at its start, in the one before;
 * - "due to" before a verb of when ("due to arrive on 9 May"), "no reason to", "for that reason" and a cause
 *   said to be not known name none.
 * It reads words, not meaning: a cause the replies gave, told the wrong way round, passes.
 */
import { CAUSE_CLAIM, CAUSE_NOT_KNOWN } from '../../lib/readback-kinds.js'

const B = (w: string): string => `(?<![\\p{L}\\p{N}])(?:${w})(?![\\p{L}\\p{N}-])`
/** "due to" before one of these, then a time or the end, is when something happens, not why. */
const WHEN_VERBS = 'be|arrive|start|begin|end|finish|land|ship|launch|open|close|expire|run|go|come|complete|release|return|leave|happen|reach|meet|renew|get|take|deliver|appear|resume|restart|report|stop|bloom|flower|ripen|sprout|hatch|depart|fly|sail|move|change|turn'
const WHEN_AFTER = '(?:\\s+(?:on|in|at|by|next|this|tomorrow|today|tonight|soon|later|before|after|around|within|early|late|again)(?![\\p{L}])|\\s*(?:[.,;!?]|$))'
/** Words that name no cause: a date, "no reason to", "for that reason" (what follows is a result), a cause denied. */
const NO_CAUSE = new RegExp([
  `${B('due to')}\\s+(?:${WHEN_VERBS})${WHEN_AFTER}`,
  B('(?:no|any) (?:reason|cause)s? (?:to|for|why)'), B('for (?:that|this|the same) reason'), B('not because(?: of)?'),
].join('|'), 'giu')
/** Cause words with the cause after them: because, due to, reason(s), cause(s) as a thing, culprit. */
const AFTER = 'because(?: of)?|due to|caused by|owing to|as a result of|triggered by|stems? from|boils down to|root cause|culprit|'
  + '(?:the|a|an|its|one|main|real|likely|probable|usual|common|two|three|their|his|her) causes?|causes?(?=\\s*[:\uff1a])|reasons?|the (?:problem|issue) (?:was|is)'
/** With the cause before them: "that is why", "led to", "caused the"; dao zhi, yin qi, zao cheng, yin fa. */
const BEFORE = '(?:that|this|which)(?: is|\'s|\u2019s) why|hence|led to|leads to|resulted in|results in|caused(?! by)|causes(?= (?:the|a|an|it|its|this|that|them)(?![\\p{L}]))'
/** yin wei, you yu, yuan yin, gen yin, zhi suo yi (the cause after them). */
const CAUSE_MARK = new RegExp(`${B(AFTER)}|(?<before>${B(BEFORE)}|\u5bfc\u81f4|\u5f15\u8d77|\u9020\u6210|\u5f15\u53d1)|\u56e0\u4e3a|\u7531\u4e8e|\u539f\u56e0|\u6839\u56e0|\u4e4b\u6240\u4ee5`, 'giu')
/** The cause words that name a thing, with what comes between one and the cause it names: "the reason it stopped was Y". */
const NAMING = /(?:causes?|reasons?|culprit)$/iu
const NAMES = /^[^,;\uff0c\uff1b]*?(?:(?<![\p{L}])(?:was|is|were|are)(?![\p{L}])|[:\uff1a])/iu
const HOOK_CAUSE = new RegExp(CAUSE_CLAIM, 'iu')
const NOT_KNOWN = new RegExp(`${CAUSE_NOT_KNOWN}|${B('still (?:being )?(?:checked|looked into|open)|to be found|not found yet')}|\u8fd8\u5728\u67e5|\u5f85\u67e5`, 'iu')
/** What the node did after the cause, in the same sentence: not part of it. */
const OWN_STEP = /,?\s+(?:and|but|so|then)\s+(?:I|we|now|then)(?![\p{L}])|;|\uff1b|\uff0c(?=\u6211|\u5df2|\u73b0\u5728)/u

const STOP = new Set(('a an the its it it\'s is was were are be been being of to in on at by for with and or that this these those his her their our my your from as which who what had has have no two three '
  + 'there here into out up one some any all both also just then than very not now so too still '
  + 'reply replies said says say second first third earlier later latest newest last update').split(' '))
const CJK = /[\u3400-\u9fff]/u
/** CJK characters that carry no fact: le, de, bei, shi, zai, ye, he, jiu, you, ba, guo, de, de, zhe. */
const CJK_LIGHT = new Set([...'\u4e86\u7684\u88ab\u662f\u5728\u4e5f\u548c\u5c31\u6709\u628a\u8fc7\u5f97\u5730\u7740'])

const words = (s: string): string[] => s.split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/^'+|'+$/g, ''))
  .filter((w) => !CJK.test(w) && (w.length >= 3 || /^[A-Z0-9]{2}$/.test(w))).map((w) => w.toLowerCase()).filter((w) => !STOP.has(w))
/** A word's stem: its common English endings off (dried, dry; leaves, leaf; clogged, clog). */
const stem = (w: string): string => w.replace(/(?:ies|ied)$/, 'y').replace(/ves$/, 'f').replace(/(?:ing|ed|es|s|ly|ness)$/, '').replace(/(.)\1$/, '$1')
const same = (a: string, b: string): boolean => { const x = stem(a), y = stem(b); const n = Math.min(x.length, y.length, 5); return x === y || (n >= 3 && x.slice(0, n) === y.slice(0, n)) }
const cjkChars = (s: string): string[] => [...s].filter((ch) => CJK.test(ch) && !CJK_LIGHT.has(ch))
const hasWords = (s: string): boolean => words(s).length > 0 || cjkChars(s).length > 0

/** The words of a cause no reply or title has: English word by word; Chinese by character, most of them. */
function notGiven(cause: string, sourceWords: string[], sourceText: string): string[] {
  const missing = words(cause).filter((w) => !sourceWords.some((r) => same(w, r)))
  const chars = cjkChars(cause)
  const cjkMissing = chars.filter((ch) => !sourceText.includes(ch))
  return [...new Set(missing), ...(cjkMissing.length > Math.floor(chars.length * 0.3) ? [cjkMissing.join('')] : [])]
}

/** List items under a line that ends with ":" join that line, so "Causes:" reads its items. */
const joinLists = (text: string): string => text.replace(/[:\uff1a][ \t]*\n((?:[ \t]*(?:[-*\u2022]|\d+[.)])[ \t]+[^\n]*(?:\n|$))+)/gu,
  (_m, items: string) => ': ' + items.split('\n').map((l) => l.replace(/^[ \t]*(?:[-*\u2022]|\d+[.)])[ \t]+/u, '').trim()).filter(Boolean).join(', ') + '.\n')

/**
 * Each cause in `text` that no reply or `extra` (the title) gave, as written, with the words no reply has:
 * `because the fuse blew (no reply says: fuse, blew)`.
 */
export function causesNoReplyGave(text: string, parts: ReadonlyArray<{ text: string }>, extra: readonly string[] = []): string[] {
  const sources = [...parts.map((p) => p.text), ...extra]
  const sourceWords = sources.flatMap(words)
  const sourceText = sources.join('\n')
  const out: string[] = []
  const sentences = joinLists(text).split(/(?<![A-Z][a-z]?)[.!?]+(?=\s|$)|\n+|[\u3002\uff01\uff1f]+/u)
  sentences.forEach((raw, k) => {
    const sentence = raw.replace(NO_CAUSE, (m) => ' '.repeat(m.length))
    if (!sentence.trim() || NOT_KNOWN.test(sentence)) return
    const told = (cause: string, shown: string): void => {
      const miss = notGiven(cause, sourceWords, sourceText)
      if (miss.length) out.push(`${shown.trim()} (no reply says: ${miss.join(', ')})`)
    }
    const marks = [...sentence.matchAll(CAUSE_MARK)]
    for (const m of marks) {
      const at = m.index!
      if (m.groups?.before) {
        // Its cause is before it, in this sentence, or (at its start) in the one before.
        const before = sentence.slice(0, at).replace(/[\s,;:\uff0c\uff1b\uff1a-]+$/u, '')
        const cause = hasWords(before) ? before : (sentences[k - 1] ?? '')
        if (hasWords(cause)) told(cause, hasWords(before) ? `${before.trim()} ${m[0]}` : `${cause.trim()}. ${m[0]}`)
        continue
      }
      let rest = sentence.slice(at + m[0].length)
      const lead = /^[\s:\uff1a,\uff0c-]*/u.exec(rest)![0]
      rest = rest.slice(lead.length)
      const named = NAMING.test(m[0]) && !/[:\uff1a]/u.test(lead) ? NAMES.exec(rest) : null
      if (named) rest = rest.slice(named[0].length)
      const end = OWN_STEP.exec(rest)
      const cause = end ? rest.slice(0, end.index) : rest
      if (!hasWords(cause)) continue
      told(cause, sentence.slice(at, sentence.length - rest.length + cause.length))
    }
    // A cause word of the hook's that none of these reads ("is to blame", "most likely"): the whole sentence is the cause.
    if (!marks.length && HOOK_CAUSE.test(sentence.toLowerCase())) told(sentence, sentence)
  })
  return [...new Set(out)]
}

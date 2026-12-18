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
/** "due to" before one of these, then a time or the end, is when something happens, not why; "due to be fitted" too. */
const WHEN_VERBS = 'arrive|start|begin|end|finish|land|ship|launch|open|close|expire|run|go|come|complete|release|return|leave|happen|reach|meet|renew|get|take|deliver|appear|resume|restart|report|stop|bloom|flower|ripen|sprout|hatch|depart|fly|sail|move|change|turn|be'
const WHEN_AFTER = '(?:\\s+(?:on|in|at|by|next|this|tomorrow|today|tonight|soon|later|before|after|around|within|early|late|again)(?![\\p{L}])|\\s*(?:[.,;!?]|$))'
/** Words that name no cause: a date, "no reason to", a cause denied, a problem said to be over. */
const NO_CAUSE = new RegExp([
  `${B('due to')}\\s+(?:${WHEN_VERBS})${WHEN_AFTER}`, `${B('due to be')}\\s+\\p{L}+(?:ed|en)(?![\\p{L}])`,
  B('(?:no|any) (?:reason|cause)s? (?:to|for|why)'), B('not because(?: of)?'), B('(?:what|which) (?:is|was|are|were) causing'),
  B('the (?:problem|issue) (?:is|was) (?:now )?(?:resolved|fixed|solved|closed|gone|over|done|back)'),
].join('|'), 'giu')
/** Cause words with the cause after them: because, due to, reason(s), cause(s) as a thing, culprit, "Why it stopped:". */
const AFTER = 'because(?: of)?|due to|caused by|owing to|thanks to|as a result of|(?:is |was )?the result of|explained by|triggered by|stems? from|boils down to|root cause|culprit|'
  + '(?<!(?:fix|fixes|count|number|figures?|data|idea|quote|value|text|words?|money|order|parts?) )(?:comes?|came) from(?! (?:(?:the |a |an |our |his |her |their )?(?:log|logs|file|files|report|page|doc|docs|list|table|sheet|email|mail|message|note|notes|reply|replies|thread|link|repo|config|ticket|card|team|vendor|store|shop)(?![\\p{L}])))|died (?:from|of)|killed by|blamed on|brought (?:on|about) by|'
  + '(?:the|a|an|its|one|main|real|likely|probable|usual|common|two|three|their|his|her) causes?|causes?(?=\\s*[:\uff1a])|reasons?|'
  + 'the (?:problem|issue) (?:was|is)|problem(?=\\s*[:\uff1a])|why [^:\uff1a\\n]{1,40}(?=[:\uff1a])'
/** With the cause before them: "that is (probably) why", "for this reason", "led to", "caused the", ", so"; suo yi, dao zhi, yin qi, zao cheng, yin fa. */
const BEFORE = '(?:that|this|which)(?: is|\'s|\u2019s)(?: (?:probably|likely|maybe|partly|mostly|exactly|precisely|also))? why|for (?:that|this|the same) reason|hence|led to|leads to|resulted in|results in|'
  + 'caused(?! by)|causes(?= (?:the|a|an|it|its|this|that|them)(?![\\p{L}]))|(?<!(?:what|which) (?:is |was |are |were )?)causing|brought (?:out|on|about)(?! by)|(?<=,\\s*)so(?! (?:I|we)(?![\\p{L}]))'
/** yin wei, you yu, yuan yin, gen yin, zhi suo yi (the cause after them). */
const CAUSE_MARK = new RegExp(`${B(AFTER)}|(?<before>${B(BEFORE)}|\u6240\u4ee5|\u5bfc\u81f4|\u5f15\u8d77|\u9020\u6210|\u5f15\u53d1)|\u56e0\u4e3a|\u7531\u4e8e|\u539f\u56e0|\u6839\u56e0|\u4e4b\u6240\u4ee5`, 'giu')
/** The cause words that name a thing, with what comes between one and the cause it names: "the reason it stopped was Y". */
const NAMING = /(?:causes?|reasons?|culprit)$/iu
const NAMES = /^[^,;\uff0c\uff1b]*?(?:(?<![\p{L}])(?:was|is|were|are)(?![\p{L}])|[:\uff1a])/iu
const HOOK_CAUSE = new RegExp(CAUSE_CLAIM, 'iu')
/** Said not known, right at the cause (its first clause): "the cause is not known yet"; a hedge elsewhere in the sentence is no such word. */
const NOT_KNOWN = new RegExp(`${CAUSE_NOT_KNOWN}|${B('still (?:being )?(?:checked|looked into|open)|to be found|not found yet')}|\u8fd8\u5728\u67e5|\u5f85\u67e5`, 'iu')
/** What the node did, or whose words these are, after the cause in its sentence: not part of it ("and cleaning the filter fixed it" too). */
const DID = 'cleaned|fixed|replaced|restarted|ordered|sent|checked|merged|removed|added|set|put|moved|ran|cleared|reset|asked|told|watered|sprayed|opened|closed|turned|started|stopped|bought|fitted'
const OWN_STEP = new RegExp(`,?\\s+(?:and|but|so|then)\\s+(?:(?:I|we)\\s+(?:${DID})|now|then)(?![\\p{L}])|,?\\s+as\\s+[\\p{L}\\s]{1,30}?(?:noted|said|found|wrote|reported|mentioned)(?![\\p{L}])|,\\s*which\\s+(?!is why)|,\\s+and\\s+\\p{L}+ing(?![\\p{L}])[^,;.]*?(?<![\\p{L}])(?:fixed|solved|cleared|helped|worked)(?![\\p{L}])|,?\\s+and\\s+(?:that|this|it)\\s+(?:fixed|solved|cleared)(?![\\p{L}])|[;\uff1b]\\s*(?=(?:it|I|we|he|she|they|now)(?![\\p{L}]))|\uff0c(?=\u6211|\u5df2|\u73b0\u5728)`, 'u')
/** A cause that is no list ends at a semicolon, unless the next clause adds to it ("another", "also", a cause word). */
const CLAUSE_END = /[;\uff1b]/u
const ADDS = /(?<![\p{L}])(?:another|also|too|plus|as well|second|other)(?![\p{L}])|\u8fd8\u6709|\u53e6\u5916|\u4e5f/iu
/** A list of causes reads past semicolons: "for two reasons: a; b". */
const LIST_MARK = /(?:reasons|causes)$/iu

const STOP = new Set(('a an the its it it\'s is was were are be been being of to in on at by for with and or that this these those his her their our my your from as which who what had has have no two three '
  + 'there here into out up one some any all both also just then than very not now so too still about after before over under again more most less only same other each every such much many well back '
  + 'including include includes like namely especially mainly mostly partly probably likely '
  + 'reply replies said says say second first third earlier later latest newest last update').split(' '))
const CJK = /[\u3400-\u9fff]/u
/** CJK characters that carry no fact: le, de, bei, shi, zai, ye, he, jiu, you, ba, guo, de, de, zhe. */
const CJK_LIGHT = new Set([...'\u4e86\u7684\u88ab\u662f\u5728\u4e5f\u548c\u5c31\u6709\u628a\u8fc7\u5f97\u5730\u7740'])

const words = (s: string): string[] => s.split(/[^\p{L}\p{N}']+/u).map((w) => w.replace(/^'+|'+$/g, ''))
  .filter((w) => !CJK.test(w) && (w.length >= 3 || /^[A-Z0-9]{2}$/.test(w))).map((w) => w.toLowerCase()).filter((w) => !STOP.has(w))
/** A word's stem: its common English endings off (dried, dry; leaves, leaf; clogged, clog). */
const stem = (w: string): string => w.replace(/(?:ies|ied)$/, 'y').replace(/ves$/, 'f').replace(/(?:ing|ed|es|s|ly|ness)$/, '').replace(/(.{4,})en$/, '$1').replace(/(.)\1$/, '$1')
/** A source's stems, and the first six letters of its long ones (filter, filtration): a word is the replies' when its stem is one of them. */
function stemsOf(sourceWords: string[]): { stems: Set<string>; heads: Set<string> } {
  const stems = new Set(sourceWords.map(stem))
  return { stems, heads: new Set([...stems].filter((x) => x.length >= 6).map((x) => x.slice(0, 6))) }
}
const given = (w: string, src: { stems: Set<string>; heads: Set<string> }): boolean => { const x = stem(w); return src.stems.has(x) || (x.length >= 6 && src.heads.has(x.slice(0, 6))) }
const cjkChars = (s: string): string[] => [...s].filter((ch) => CJK.test(ch) && !CJK_LIGHT.has(ch))
const hasWords = (s: string): boolean => words(s).length > 0 || cjkChars(s).length > 0

/** The words of a cause no reply or title has: English word by word; Chinese by character, most of them. */
function notGiven(cause: string, src: { stems: Set<string>; heads: Set<string> }, sourceText: string): string[] {
  const missing = words(cause).filter((w) => !given(w, src))
  const chars = cjkChars(cause)
  const cjkMissing = chars.filter((ch) => !sourceText.includes(ch))
  return [...new Set(missing), ...(cjkMissing.length > Math.floor(chars.length * 0.3) ? [cjkMissing.join('')] : [])]
}

const ITEM = /^[ \t]*(?:[-*+\u2022]|\d+[.)])[ \t]+/u
/** List items under a line that ends with ":" (or "were", "are"; bold or not, a blank line between) join that line, so "Causes:" reads its items. */
function joinLists(text: string): string {
  const lines = text.replace(/\*\*|__/g, '').split('\n')
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/(?:[:\uff1a]|(?<![\p{L}])(?:were|are))[ \t]*$/iu.test(line)) {
      let j = i + 1
      while (j < lines.length && !lines[j]!.trim()) j++
      const items: string[] = []
      while (j < lines.length && ITEM.test(lines[j]!)) items.push(lines[j++]!.replace(ITEM, '').trim())
      if (items.length) { out.push(`${line.replace(/[ \t]+$/, '')}${/[:\uff1a]$/u.test(line.trim()) ? '' : ':'} ${items.join(', ')}.`); i = j - 1; continue }
    }
    out.push(line)
  }
  return out.join('\n')
}
/** Its sentences; a dot after a short form (e.g., Mr, St) ends none. */
const sentencesOf = (text: string): string[] => joinLists(text)
  .replace(/(?<![\p{L}])(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|St|No)\./giu, (m) => m.replace(/\./g, '\u2024'))
  .split(/[.!?]+(?=\s|$)|\n+|[\u3002\uff01\uff1f]+/u)

/** Whether a sentence gives a cause at all, by a word of CAUSE_MARK or of the hook's. */
function givesCause(raw: string): boolean {
  const sentence = raw.replace(NO_CAUSE, (m) => ' '.repeat(m.length))
  const found = CAUSE_MARK.test(sentence)
  CAUSE_MARK.lastIndex = 0
  return found || HOOK_CAUSE.test(sentence.toLowerCase())
}
/** In a reply, a verb that tells what did a harm is a cause too ("the frost killed the beans", "found the filter clogged"). */
const HARM_VERB = /(?<![\p{L}])(?:killed|broke|blew|burned|burnt|flooded|clogged|blocked|damaged|ruined|froze|frozen|chewed|tripped|crashed|cracked|leaked|ate|eaten|rotted|wilted|scorched)(?![\p{L}])/iu
/** A reply sentence that opens with "That is why" or "So" gives the one before it as its cause. */
const OPENS_BEFORE = /^\s*(?:(?:that|this)(?: is|'s|\u2019s)(?: \p{L}+)? why|hence|so|for (?:that|this) reason)(?![\p{L}])|^\s*\u6240\u4ee5/iu
/** The replies' sentences that give a cause, with the one before each that opens with "That is why". */
function causeSentencesOf(sources: readonly string[]): string[] {
  // All replies in their order: "That is why" may open the reply after the one with its cause.
  const ss = sources.flatMap(sentencesOf).filter((x) => x.trim())
  return ss.flatMap((x, i) => (givesCause(x) || HARM_VERB.test(x) ? [x, ...(OPENS_BEFORE.test(x) && i > 0 ? [ss[i - 1]!] : [])] : []))
}

/**
 * Each cause in `text` that no reply or `extra` (the title) gave, as written, with the words no reply has:
 * `because the fuse blew (no reply says: fuse, blew)`.
 */
export function causesNoReplyGave(text: string, parts: ReadonlyArray<{ text: string }>, extra: readonly string[] = []): string[] {
  const sources = [...parts.map((p) => p.text), ...extra]
  const src = stemsOf(sources.flatMap(words))
  const sourceText = sources.join('\n')
  // The replies' own sentences that give a cause: a cause of the node's must share a word with one of them, so
  // facts the replies gave are not tied into a cause they never gave (2026-12-18 QA: "the slugs come from the
  // rain" out of a reply on holes, one on rain and one on slugs, none of them saying why).
  const causeSentences = causeSentencesOf(sources)
  const causeSrc = stemsOf(causeSentences.flatMap(words))
  const causeText = causeSentences.join('\n')
  const out: string[] = []
  const sentences = sentencesOf(text)
  sentences.forEach((raw, k) => {
    const sentence = raw.replace(NO_CAUSE, (m) => ' '.repeat(m.length))
    if (!sentence.trim()) return
    const told = (cause: string, shown: string): void => {
      const miss = notGiven(cause, src, sourceText)
      if (miss.length) out.push(`${shown.trim()} (no reply says: ${miss.join(', ')})`)
      else if (!words(cause).some((w) => given(w, causeSrc)) && !cjkChars(cause).some((ch) => causeText.includes(ch))) out.push(`${shown.trim()} (no reply gives it as a cause)`)
    }
    const marks = [...sentence.matchAll(CAUSE_MARK)]
    marks.forEach((m, i) => {
      const at = m.index!
      // Where a thing came from, or what a person brought out, is no cause: "came from Sam", "Sam brought out the hose".
      if (/^(?:comes?|came) from$/iu.test(m[0]) && /^\s+\p{Lu}/u.test(sentence.slice(at + m[0].length))) return
      if (/^brought/iu.test(m[0]) && /(?:^|\s)\p{Lu}\p{Ll}+\s+$/u.test(sentence.slice(0, at)) && !/^\s*(?:The|A|An|This|That|Its)\s+$/u.test(sentence.slice(0, at))) return
      const next = marks[i + 1]?.index ?? sentence.length
      if (m.groups?.before) {
        // Its cause is before it, in this sentence (and the one before when this one opens with only a few words).
        const before = sentence.slice(marks[i - 1] ? marks[i - 1]!.index! + marks[i - 1]![0].length : 0, at).replace(/[\s,;:\uff0c\uff1b\uff1a-]+$/u, '')
        const prev = words(before).length < 3 && !cjkChars(before).length ? (sentences[k - 1] ?? '') : ''
        const cause = `${prev} ${before}`
        if (hasWords(cause) && !NOT_KNOWN.test(cause)) told(cause, `${prev.trim() ? prev.trim() + '. ' : ''}${before.trim() ? before.trim() + ' ' : ''}${m[0]}`)
        return
      }
      let rest = sentence.slice(at + m[0].length, next)
      const lead = /^[\s:\uff1a,\uff0c-]*/u.exec(rest)![0]
      rest = rest.slice(lead.length)
      const named = NAMING.test(m[0]) && !/[:\uff1a]/u.test(lead) ? NAMES.exec(rest) : null
      if (named) rest = rest.slice(named[0].length)
      const own = OWN_STEP.exec(rest)
      const listed = LIST_MARK.test(m[0]) || /[:\uff1a]/u.test(lead)
      let clauseAt = rest.length
      if (!listed) {
        // Past each semicolon only while the next clause adds to the cause.
        let at = 0
        for (const part of rest.split(CLAUSE_END)) {
          if (at > 0 && !ADDS.test(part) && !givesCause(part)) { clauseAt = at - 1; break }
          at += part.length + 1
        }
      }
      const endAt = Math.min(own ? own.index : rest.length, clauseAt)
      const cause = rest.slice(0, endAt)
      if (!hasWords(cause) || NOT_KNOWN.test(cause.split(/[,;\uff0c\uff1b]/u)[0]!)) return
      const from = at + m[0].length + lead.length + (named ? named[0].length : 0)
      told(cause, sentence.slice(at, from + cause.length))
    })
    // A cause word of the hook's that none of these reads ("is to blame", "most likely"): its clause is the cause.
    for (const part of sentence.split(CLAUSE_END)) {
      if (!CAUSE_MARK.test(part) && HOOK_CAUSE.test(part.toLowerCase()) && !NOT_KNOWN.test(part)) told(part, part)
      CAUSE_MARK.lastIndex = 0
    }
  })
  return [...new Set(out)]
}

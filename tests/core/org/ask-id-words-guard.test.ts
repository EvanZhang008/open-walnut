/**
 * Every writer of a card's decision id says how it decides (src/core/org/ask-id-words.ts
 * ASK_ID_WRITERS). 2026-12-15: a card line given another question's decision id because their words
 * looked alike (card-decision.ts cardDecision) made a merge read two decisions as one, and one
 * was gone. An id given by likeness carries a mark (`askIdByWords`) the merge reads as no match.
 *
 * Read from the source: every write of `askId`, `askIdByWords` or `askOwner` as an object key or an
 * assignment, and every call of markThreadDecision or withAskId, in src/. Each sits in a function
 * the registry lists (a card's writer, with how it decides) or that NOT_CARD lists (a reply record,
 * a log line: no card's id). A writer added later with no row fails; a row of `words` whose function
 * never sets the mark fails; a write of the mark outside a listed writer fails; a row that names
 * no writer any more fails. The scanner is shown failing on planted writers below.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASK_ID_WRITERS } from '../../../src/core/org/ask-id-words.js'
import { sitesIn, sourceFiles, type Site } from '../../helpers/source-sites.js'

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../../../src')

/** Places that write an `askId` of something that is no card: each with why. */
const NOT_CARD: Readonly<Record<string, string>> = {
  'web/routes/org-threads-v1.ts#post /tasks/:id/threads': 'his reply names the ask his card showed (ThreadReply answers)',
  'core/sessions/turn-end-ask.ts#admitTurnEndAsk': 'a log line',
  'core/sessions/hold-box.ts#answerOnCard': 'his reply from the box of a held thing names the ask its card shows, by the id the hold stored',
  'core/sessions/ask-answer.ts#decisionOfAsk': 'an answer to a task\'s ask names it',
  'core/sessions/session-send-core.ts#performSessionSend': 'the question of the task an answer is for, as its sender named it',
  'core/sessions/ask-withdraw.ts#withdrawAskAnswer': 'the record of an answer taken back keeps the id that answer had',
  'ask-named-again.ts#reportNow': 'an answer given in his place goes by the id of the question his task says it is',
  'thread-reply.ts#replyOnThread': 'his answer from an older page goes by the id the question has now',
  'thread-requests-replies.ts#askOf': 'a request\'s reply event names the ask it shows',
  'thread-requests-replies.ts#sameAskRenamed': 'a request\'s reply that asks the card\'s own decision follows its id',
  'thread-requests.ts#derivedOf': 'a request\'s reply view names the ask it shows',
  'thread-requests.ts#mergedReplies': 'a first post a merge filed as a reply names the question it was written with',
  'thread-requests-write.ts#openAsks': 'a request\'s open ask names the card\'s id',
  'thread-requests-write.ts#numberRequests': 'a reaction names the ask it answers',
  'thread-requests-write.ts#fileHeldAsk': 'the reply that keeps the question his pick answered names it, as its place did',
  'thread-repick.ts#validRepick': 'a pick he changed names the decision it was made on, as stored',
  'asked-answer.ts#answeredWith': 'a pick he changed in the chat names the decision it was made on',
  'thread-repick.ts#repickBy': 'a pick he changed names the decision it was made on',
  'pressed-question.ts#chosenInBox': 'his message names the question of the box he chose in, beside the card\'s own (OnQuestion)',
  'pressed-question.ts#repickedBy': 'a pick he changed from an older page names the decision it was made on',
  'threads-model.ts#fileMessage': 'his message names the question his send says it answers (OnQuestion)',
  'thread-capture.ts#prepareThreadCapture': 'his press on a card of a task below carries the question it names, for that card to file with it',
  'core/approvals/led-state.ts#journalLedAskState': 'an approval\'s journal row',
}

/**
 * What reads whether two questions of one card are one with no id on a side (the same words exactly, since the likeness of words is
 * gone): a function using one of them and writing an id never stores it as certain by itself. needsThreadOf matches by an id too.
 */
const WORDS_ONLY = /\b(askedInWords|asksItsOwnAgain|cardDecision)\(/
/** Words that decide by equal words: a function using one of them and storing an id for certain asks hadByAnother, so the id reaches one card only (2026-12-28). */
const EQUAL_WORDS = /\b(sameDecisionExactly|lineExactly|needsThreadOf|decisionOn|stampSaidDecision)\(/
const WRITE = /[{,(]\s*(askId|askIdByWords|askOwner)\s*:(?!\s*(string|ThreadAskOwner)\b)|\.(askId|askIdByWords|askOwner)\s*=(?!=)|\b(markThreadDecision|withAskId)\(/
/** The writes of a card's decision id in one file's source, each with its enclosing declaration. Pure. */
export function writersIn(rel: string, source: string): Site[] {
  // The declarations of these functions are no writes.
  return sitesIn(rel, source, (code, l) => WRITE.test(l) && !/^(export\s+)?(async\s+)?function\s+(markThreadDecision|withAskId)\(/.test(code))
}

/** What is wrong with these sites against the registry. Pure. */
export function problems(sites: readonly Site[], registry: typeof ASK_ID_WRITERS, notCard: Readonly<Record<string, string>>): string[] {
  const out: string[] = []
  for (const s of sites) {
    const row = registry[s.key]
    if (!row) {
      if (notCard[s.key]) {
        if (/askIdByWords|markThreadDecision\(|withAskId\(/.test(s.text)) out.push(`${s.key}:${s.line} is listed as no card's id but writes a card's: ${s.text}`)
        continue
      }
      out.push(`${s.key}:${s.line} writes a card's decision id and is not in ASK_ID_WRITERS (src/core/org/ask-id-words.ts): say how it decides, and set the mark when by words: ${s.text}`)
      continue
    }
    if (row.how === 'words' && !/'words'|askIdByWords/.test(s.body)) out.push(`${s.key} gives an id by words and never sets the mark: ${s.text}`)
    // A call that names how in a function deciding by likeness never says certain by itself.
    if (/markThreadDecision\(|withAskId\(/.test(s.text) && /'certain'/.test(s.text) && WORDS_ONLY.test(s.body)) out.push(`${s.key}:${s.line} decides by likeness and stores the id as certain: ${s.text}`)
    if (/markThreadDecision\(|withAskId\(/.test(s.text) && /'certain'/.test(s.text) && EQUAL_WORDS.test(s.body) && !/\bhadByAnother\(/.test(s.body)) out.push(`${s.key}:${s.line} gives an id by equal words and never asks whether another card had it (card-decision.ts hadByAnother): ${s.text}`)
  }
  const found = new Set(sites.map((s) => s.key))
  for (const k of Object.keys(registry)) if (!found.has(k)) out.push(`ASK_ID_WRITERS lists ${k}, which writes no card's decision id now`)
  for (const k of Object.keys(notCard)) if (!found.has(k)) out.push(`NOT_CARD lists ${k}, which writes no askId now`)
  return out
}

const relOf = (p: string) => path.relative(path.join(SRC, 'core/org'), p).startsWith('..') ? path.relative(SRC, p) : path.relative(path.join(SRC, 'core/org'), p)

describe('every writer of a card\'s decision id, read from the source', () => {
  const sites = sourceFiles(SRC).filter((p) => !p.endsWith(path.join('core', 'org', 'ask-id-words.ts'))).flatMap((p) => writersIn(relOf(p), readFileSync(p, 'utf8')))

  it('finds the writers it knows', () => {
    expect(sites.length).toBeGreaterThan(10)
    expect(sites.some((s) => s.key === 'reply-card-decision.ts#applyNeedsCard')).toBe(true)
  })

  it('each is listed with how it decides, and one by words sets the mark', () => {
    expect(problems(sites, ASK_ID_WRITERS, NOT_CARD)).toEqual([])
  })
})

describe('the scanner, on planted writers', () => {
  const planted = (body: string) => writersIn('planted.ts', `import x from 'y'\n\nexport function plantedGive(t, other) {\n${body}\n}\n`)

  it('a new writer giving another card\'s id by likeness, with no row, fails', () => {
    const sites = planted("  if (askedInWords(a, b)) return { ...t, askId: other.askId };")
    expect(sites.map((s) => s.key)).toEqual(['planted.ts#plantedGive'])
    expect(problems(sites, ASK_ID_WRITERS, NOT_CARD).join('\n')).toMatch(/planted\.ts#plantedGive:\d+ writes a card's decision id and is not in ASK_ID_WRITERS/)
  })

  it('a row of words whose function never sets the mark fails', () => {
    const sites = planted("  if (askedInWords(a, b)) return { ...t, askId: other.askId };")
    const registry = { ...ASK_ID_WRITERS, 'planted.ts#plantedGive': { how: 'words' as const, why: 'planted' } }
    expect(problems(sites, registry, NOT_CARD).join('\n')).toMatch(/planted\.ts#plantedGive gives an id by words and never sets the mark/)
  })

  it('a call deciding by likeness that stores the id as certain fails, and the same call with words passes', () => {
    const registry = { ...ASK_ID_WRITERS, 'planted.ts#plantedGive': { how: 'carries' as const, why: 'planted' } }
    for (const how of ['asksItsOwnAgain(t, c)', 'askedInWords(a, b)', 'cardDecision(before, c, report).id']) {
      const bad = planted(`  if (${how}) await markThreadDecision(task, t.id, id, 'certain');`)
      expect(problems(bad, registry, NOT_CARD).join('\n'), how).toMatch(/decides by likeness and stores the id as certain/)
      const good = planted(`  if (${how}) await markThreadDecision(task, t.id, id, 'words');`)
      expect(problems(good, registry, NOT_CARD).filter((p) => p.includes('planted'))).toEqual([])
    }
    // needsThreadOf matches an id or the same words exactly: no likeness (it was until 2026-12-15), but one card only may get the id.
    const twice = planted("  if (needsThreadOf(threads, ask)) await markThreadDecision(task, t.id, id, 'certain');")
    expect(problems(twice, registry, NOT_CARD).join('\n')).toMatch(/plantedGive:\d+ gives an id by equal words and never asks whether another card had it/)
    const exact = planted("  if (needsThreadOf(threads, ask) && !hadByAnother(threads, id, t.id)) await markThreadDecision(task, t.id, id, 'certain');")
    expect(problems(exact, registry, NOT_CARD).filter((p) => p.includes('planted'))).toEqual([])
  })
})

/**
 * Every reader of a card's raw decision id is listed with why it may read it so
 * (src/core/org/ask-id-words.ts ASK_ID_READERS). 2026-12-15: with threads_reply_tag on, a card line
 * asking "Which day should the hedge be trimmed?" was given the decision id of the task's own
 * "Which day should the apple trees be pruned?" (both Monday or Tuesday) because their words looked
 * alike, and the screen then read the shared id, and the words, as one decision: the task's ask
 * stopped asking and Needs you counted one. A card is one decision with another place only by
 * holdsDecisionId, which reads the id through certainAskId; every other read of `.askId` is about
 * the card itself (its replies, its pop-up row, its stamp) or about something that is no card.
 *
 * Read from the source: every `.askId` that is not assigned, in src/ and web/src, outside
 * ask-id-words.ts. Each sits in a function the registry lists. A reader added later with no row
 * fails, and so does a row that names no reader any more. The scanner is shown failing on a planted
 * reader below.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASK_ID_READERS } from '../../../src/core/org/ask-id-words.js'
import { sitesIn, sourceFiles, type Site } from '../../helpers/source-sites.js'

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '../../..')

/**
 * A read of `askId`, never its assignment: `.askId`, `['askId']`, or a destructuring
 * (`const { askId } = t`, `const { askId: _id, ...rest } = t`). Review 2026-12-15: the dot alone let
 * the other two through.
 */
const READ = /\.askId\b(?!\s*=(?!=))|\[\s*['"`]askId['"`]\s*\](?!\s*=(?!=))|\b(?:const|let|var)\s*\{[^}]*\baskId\b[^}]*\}\s*=(?!=)/

/**
 * How many lines read the raw id in each listed function, where more than one: a new read inside a
 * function already listed (a second compare with another place's id) changes its count and fails.
 */
const READS: Readonly<Record<string, number>> = {
  'src/core/org/ask-threads.ts#repliedSinceAsk': 1,
  'src/core/org/thread-requests-write.ts#keepAnswered': 1,
  'src/core/org/thread-merged-untold.ts#mergedQuestions': 3,
  'src/core/org/ack-of-answered.ts#acksAnswered': 3,
  'web/src/components/org/thread-card-answer.tsx#useThreadChoice': 2,
  'src/core/org/ask-named-again.ts#underId': 5,
  'src/core/org/ask-named-again.ts#placedBack': 2,
  // The question the card's own place asks now is not one left open.
  'src/core/org/thread-requests-write.ts#keepDecisions': 3,
  'src/core/org/request-records.ts#placeLess': 2,
  'src/core/org/thread-pressed.ts#pressOf': 2,
  'src/core/org/thread-ask-ids.ts#askIdGiven': 5,
  'src/core/org/thread-requests-replies.ts#besideAsked': 3,
  'src/core/sessions/settled-asks.ts#decisionHolds': 2,
  'src/core/org/ask-words.ts#itsMessage': 2,
  'src/core/org/ask-words.ts#oneQuestion': 3,
  'web/src/components/org/answered-there-stay.ts#nameOf': 1,
  'web/src/components/org/kept-question.ts#boxesAsking': 2,
  'src/core/org/choice-reads.ts#decisionMessage': 2,
  'src/core/org/undecided-write.ts#keepUndecided': 2,
  'src/core/org/undecided-write.ts#askSameOnce': 3,
  'src/core/org/asked-answer.ts#waitingOnCard': 2,
  'src/core/org/thread-missed.ts#asksUnsaid': 3,
  'src/core/org/thread-missed.ts#missedOn': 3,
  'src/core/org/asked-answer.ts#chatAnswered': 2,
  'src/core/org/card-pointer.ts#answersPointed': 8,
  'src/core/org/card-pointer.ts#pointedOn': 2,
  'src/core/sessions/ask-answer.ts#prepareAskAnswer': 3,
  'src/core/org/kept-served.ts#asQuestion': 3,
  'src/core/org/kept-served.ts#servedAsking': 2,
  'src/core/org/kept-served.ts#askedUnder': 2,
  'src/core/org/same-question.ts#placeOf': 2,
  'src/core/org/same-question.ts#spokeOf': 2,
  'src/core/org/pressed-question.ts#chosenInBox': 2,
  'src/core/org/unnamed-answer.ts#addedTo': 1,
  'src/core/org/pressed-question.ts#idOverPlace': 1,
  'src/core/org/pressed-question.ts#questionsOf': 3,
  'src/core/org/thread-repick.ts#changedPicks': 2,
  'web/src/components/org/answer-held.ts#askedByOther': 2,
  'web/src/components/org/kept-question.ts#askedAs': 3,
  'web/src/components/org/kept-question.ts#askingsOf': 2,
  'web/src/components/org/news-later.ts#readOn': 4,
  'web/src/components/org/sent-in-place.ts#canBe': 2,
  // The question its own reply asks, and every earlier reply of that one id on the card.
  'web/src/components/org/light-request.ts#askedAt': 2,
  'src/core/approvals/led-mirrors.ts#readLedAskState': 3,
  'src/core/org/report-said.ts#worded': 3,
  // The card's own question before the write and after it.
  'src/core/org/report-said.ts#settleReport': 2,
  'src/core/org/thread-one-shape-once.ts#saidOnce': 2,
  'src/core/org/thread-one-shape-steps.ts#askedTime': 2,
  'src/core/org/split-ask-id.ts#splitAskId': 2,
  'src/core/org/thread-popup-rules.ts#keepThreadDecisions': 2,
  'src/core/org/thread-popup-rules.ts#stampAskIds': 7,
  'src/core/org/undecided.ts#oneWaiting': 1,
  'src/core/org/thread-requests-replies.ts#ownWaitsOn': 2,
  'src/core/org/thread-requests-replies.ts#staysBeside': 2,
  // The card's own question by its message, and another one of the card's in the same words.
  'src/core/org/threads-store.ts#askedAgainAs': 5,
  'src/core/org/thread-return.ts#pickUnheard': 2,
  // Whether the card's own question waited under its id before this write.
  'src/core/org/card-decision.ts#cardDecision': 2,
  'src/core/org/thread-requests-replies.ts#fileReplies': 2,
  'src/core/org/undecided-write.ts#endReplaced': 2,
  // Whether the merge of this write called it one with the question the card asks, and whether it waits under its id.
  'src/core/org/undecided-write.ts#leaveWaiting': 2,
  'src/core/org/asked-answer.ts#othersAskNote': 2,
  'src/core/org/reply-card-asks.ts#opPutIt': 1,
  'src/core/org/reply-card-asks.ts#namesSame': 1,
  'src/core/org/reply-card-asks.ts#saysSame': 1,
  'src/core/org/thread-questions-lost.ts#askedIn': 2,
  'src/core/org/thread-questions-lost.ts#questionsLost': 5,
  'src/core/org/thread-reply.ts#replyThere': 5,
  'src/core/org/thread-answer-replaced.ts#draftReplaced': 2,
  'src/core/org/ask-earlier.ts#earlierAsksOf': 3,
  'src/core/org/thread-requests-replies.ts#askedHere': 4,
  'src/core/org/thread-requests-replies.ts#putsAgain': 2,
  'src/core/org/undecided.ts#ofItem': 2,
  'src/core/org/reply-card-decision.ts#upAlready': 1,
  'src/core/org/ask-alike.ts#putTwice': 2,
  'src/core/org/thread-requests-replies.ts#sameAskRenamed': 3,
  'src/core/org/thread-requests.ts#postReplies': 3,
  'src/core/org/thread-requests.ts#mergedReplies': 3,
  'src/core/org/thread-status5.ts#statusItemsOf': 2,
  'src/core/org/thread-take-back.ts#sameAsking': 2,
  'src/core/org/thread-take-back.ts#decisionBack': 2,
  'web/src/components/org/pick-undo.tsx#fieldOfAsk': 2,
  'web/src/components/org/request-decided.ts#choseOn': 3,
  'src/core/org/thread-repick.ts#pickOf': 2,
  'src/core/org/thread-repick.ts#pickNow': 3,
  'src/core/org/thread-repick.ts#repickAt': 2,
  'src/core/org/thread-requests-write.ts#actOnAsk': 3,
  'src/core/org/thread-requests-write.ts#openAsks': 3,
  'src/core/org/thread-requests-write.ts#placeReactions': 2,
}

/** The reads of a raw `askId` in one file's source. Pure. */
export function readersIn(rel: string, source: string): Site[] {
  return sitesIn(rel, source, (code) => READ.test(code))
}

/** What is wrong with these sites against the registry. Pure. */
export function readerProblems(sites: readonly Site[], registry: typeof ASK_ID_READERS, reads: Readonly<Record<string, number>> = READS): string[] {
  const out: string[] = []
  for (const s of sites) {
    if (registry[s.key]) continue
    out.push(`${s.key}:${s.line} reads a raw askId and is not in ASK_ID_READERS (src/core/org/ask-id-words.ts): to match a card with another place's decision use holdsDecisionId (or certainAskId), else list it with why: ${s.text}`)
  }
  const counts = new Map<string, number>()
  for (const s of sites) counts.set(s.key, (counts.get(s.key) ?? 0) + 1)
  for (const [k, n] of counts) {
    if (!registry[k]) continue
    const want = reads[k] ?? 1
    if (n !== want) out.push(`${k} reads a raw askId on ${n} lines, ${want} known: a new read in a listed function matches nothing with another place (holdsDecisionId); count it in READS only if it reads the card's own id`)
  }
  const found = new Set(sites.map((s) => s.key))
  for (const k of Object.keys(registry)) if (!found.has(k)) out.push(`ASK_ID_READERS lists ${k}, which reads no askId now`)
  return out
}

describe('every reader of a card\'s raw decision id, read from the source', () => {
  const files = [...sourceFiles(path.join(ROOT, 'src')), ...sourceFiles(path.join(ROOT, 'web', 'src'))]
    .filter((p) => !p.endsWith(path.join('core', 'org', 'ask-id-words.ts')))
  const sites = files.flatMap((p) => readersIn(path.relative(ROOT, p), readFileSync(p, 'utf8')))

  it('finds the readers it knows, scanning both trees', () => {
    expect(sites.length).toBeGreaterThan(20)
    expect(sites.some((s) => s.key === 'src/core/org/thread-reply.ts#replyThere')).toBe(true)
    // web/src is scanned too; it holds no reader since the request view's DecisionCard was retired (2026-12-20).
    expect(files.some((p) => p.includes(`${path.sep}web${path.sep}src${path.sep}`))).toBe(true)
  })

  it('each is listed with why it reads the raw id, each listed function with its count of reads', () => {
    expect(readerProblems(sites, ASK_ID_READERS)).toEqual([])
    for (const k of Object.keys(READS)) expect(ASK_ID_READERS[k], k).toBeDefined()
  })

  it('the rules that make a card one decision with another place read no raw id', () => {
    for (const key of ['src/core/org/card-decision.ts#needsThreadOf', 'src/core/org/card-decision.ts#threadDecisionsOf', 'src/core/org/thread-holds.ts#HELD_BY_THREAD']) {
      expect(sites.filter((s) => s.key === key)).toEqual([])
      expect(ASK_ID_READERS[key]).toBeUndefined()
    }
  })
})

describe('the scanner, on planted readers', () => {
  const planted = (body: string) => readersIn('src/planted.ts', `import x from 'y'\n\nexport function plantedHolder(threads, ask) {\n${body}\n}\n`)

  it('a new reader matching a card with another place by its raw id, with no row, fails', () => {
    const sites = planted('  return threads.find((t) => t.state === \'needs\' && t.askId === ask.id) ?? null')
    expect(sites.map((s) => s.key)).toEqual(['src/planted.ts#plantedHolder'])
    expect(readerProblems(sites, ASK_ID_READERS).join('\n')).toMatch(/src\/planted\.ts#plantedHolder:\d+ reads a raw askId and is not in ASK_ID_READERS/)
  })

  it('the same match through holdsDecisionId is no raw read; an assignment is no read either', () => {
    expect(planted('  return threads.find((t) => holdsDecisionId(t, ask.id)) ?? null')).toEqual([])
    expect(planted('  t.askId = ask.id')).toEqual([])
    expect(planted('  if (t.askId == ask.id) return t').map((s) => s.key)).toEqual(['src/planted.ts#plantedHolder'])
  })

  it('a destructured or bracketed read is a read too (review 2026-12-15)', () => {
    expect(planted('  const { askId } = t\n  return askId === ask.id').map((s) => s.key)).toEqual(['src/planted.ts#plantedHolder'])
    expect(planted("  return t['askId'] === ask.id").map((s) => s.key)).toEqual(['src/planted.ts#plantedHolder'])
    expect(planted("  t['askId'] = ask.id")).toEqual([])
  })

  it('a new raw compare inside a function already listed fails by its count', () => {
    const key = 'src/core/org/card-decision.ts#cardDecision'
    const one = readersIn('src/core/org/card-decision.ts', 'export function cardDecision(before, mem) {\n  if (before.askId) return before.askId\n}\n')
    expect(readerProblems(one, { [key]: ASK_ID_READERS[key] }, {})).toEqual([])
    const more = readersIn('src/core/org/card-decision.ts', 'export function cardDecision(before, mem) {\n  if (before.askId) return before.askId\n  if (before && mem && before.askId === mem.id) return { id: mem.id, how: "certain" }\n}\n')
    expect(readerProblems(more, { [key]: ASK_ID_READERS[key] }, {}).join('\n')).toMatch(/cardDecision reads a raw askId on 2 lines, 1 known/)
  })

  it('a row that names no reader any more fails', () => {
    expect(readerProblems([], { 'src/gone.ts#gone': { how: 'own', why: 'planted' } }, {})).toEqual(['ASK_ID_READERS lists src/gone.ts#gone, which reads no askId now'])
  })
})

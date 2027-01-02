/**
 * The class of 2026-12-16 (a close refused "his question has no answer yet" or "waits on his
 * decision" on a thread thread_get read as answered with 0 unanswered): every refusal that says his
 * question has no answer, or that the thread waits on his decision, decides it by the one rule its
 * read uses (src/core/org/thread-owed.ts, which asks thread-status5.ts unansweredOf, and thread-one-matter.ts waitsOnHisDecision under it).
 *
 * Enumerated from the source: a new file that builds such a refusal by hand fails here until it goes
 * through the rule, or is listed with the other question it answers.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const RULE = 'src/core/org/thread-owed.ts'
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) return srcFiles(rel)
    return /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [rel] : []
  })
}
const FILES = srcFiles('src')

/** A function's body, from its declaration to the next top-level declaration. */
function body(f: string, name: string): string {
  const src = code(read(f))
  const start = src.indexOf(`function ${name}(`)
  expect(start, `${f} ${name}`).toBeGreaterThanOrEqual(0)
  const next = src.slice(start + 1).search(/\n(?:export )?(?:async )?function |\nexport const |\nconst /)
  return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next)
}

/** "No answer" refusals that ask another question: is there an answer of the node's to acknowledge (never whether the thread may close). */
const NO_ANSWER_ELSEWHERE: Record<string, { n: number; why: string }> = {
  'src/core/org/thread-answer-ack.ts': { n: 2, why: 'answerMark: the message named has no answer, or only bare holding words, to acknowledge' },
  'src/core/org/threads-store.ts': { n: 3, why: 'his own press on an owed card with nothing to acknowledge (owedAckKeepsCard), ack_replies naming none unread, and a press that names a decision by its own name (pressRefused)' },
}

/**
 * Text that says a thread waits on his decision outside the rule, each with how it decides it. The
 * read's own words, a prompt's words, and the joins that decide by waitsOnHisDecision
 * (thread-one-matter.ts and the reads under it).
 */
const DECISION_WORDS_ELSEWHERE: Record<string, string> = {
  'src/core/org/thread-group-why.ts': 'the read\'s own words for the Needs you group (state needs)',
  'src/core/org/thread-one-matter.ts': 'joinRefusal: waitsOnHisDecision, the join\'s rule (may his words go into the card), never a close',
}

describe('one rule for "his question has no answer" and "waits on his decision"', () => {
  it('every no_answer refusal is built by the rule, or listed with the other question it answers', () => {
    const found: Record<string, number> = {}
    for (const f of FILES) {
      if (f === RULE) continue
      const n = [...code(read(f)).matchAll(/ThreadError\('no_answer'|code: 'no_answer', status/g)].length
      if (n) found[f] = n
    }
    expect(found, 'a new no_answer refusal: build it with thread-owed.ts questionRefusal, or list it with why it is another question')
      .toEqual(Object.fromEntries(Object.entries(NO_ANSWER_ELSEWHERE).map(([f, v]) => [f, v.n])))
  })

  it('every text that says a thread waits on his decision is the rule\'s, or listed with how it decides it', () => {
    const found = FILES.filter((f) => f !== RULE && /waits on his decision/.test(code(read(f))))
    expect(found.sort(), 'a new refusal naming his decision: use thread-owed.ts decisionRefusal, or list it').toEqual(Object.keys(DECISION_WORDS_ELSEWHERE).sort())
  })

  it('the close doors ask the rule, never the card or a task\'s pointer', () => {
    const finished = body('src/core/org/thread-node-close.ts', 'finishedCloseRefusal')
    expect(finished).toMatch(/\bowedRefusal\(/)
    expect(code(read('src/core/org/threads-model.ts'))).toMatch(/\bfinishedCloseRefusal\(cur, nodeWhy\)/)
    expect(finished).not.toMatch(/askOwner|\b(?:owesHim|heldOpen|cardView)\(/)
    // The rule's decision is the read's Needs you (state needs, its options; a held item only while it
    // holds him there: held-marks.ts holdsHeld), never the join's own waitsOnHisDecision.
    expect(code(read(RULE))).toMatch(/import \{ holdsHeld, liveHeld \} from '\.\/held-marks\.js'/)
    expect(code(read(RULE))).not.toMatch(/\bwaitsOnHisDecision\b/)
  })

  it('the reads count with the rule', () => {
    for (const f of ['src/ops/org-threads.ts', 'src/ops/org-answer-shapes.ts']) expect(code(read(f)), f).toMatch(/\bunansweredCount\(/)
  })
})

/**
 * 2026-12-16 (second): a summary rewritten after his held question left it "with no answer yet",
 * because the rule asked the reminder's whole-thread reading (answered-since.ts heldOwed: no status
 * line's summary, no later message anywhere) instead of the card's stale mark for that message.
 */
const COUNT_WORDS = /with no answer yet|\bunanswered: /
/** Code that says "unanswered" of something other than a count of his questions, each with what it is. */
const NOT_A_COUNT: Record<string, string> = {
  'src/core/org/thread-view.ts': 'the overdue clock: his last message has its reply (thread-reply-standing.ts replyStanding)',
  'src/core/org/thread-recheck.ts': 'the overdue clock again, for the message the card reads as open (thread-reminded.ts waitsOnNode)',
  'src/core/org/thread-reply-standing.ts': 'ReplyStanding.unanswered: his last message has its reply',
  'src/core/org/thread-one-shape.ts': 'the count of messages the card\'s own status reads as waiting for an answer (thread-status5.ts statusItemsOf, `owed`), the same before and after the one change of older threads',
  'src/core/org/thread-one-shape-steps.ts': 'that same count, less those a list by name ended the wait of (thread-answered-list.ts)',
  'src/core/org/thread-swept-back.ts': 'the same count of a card put back, and which cards they are: their messages by the status rule (unansweredOf)',
}
const COUNTERS = [...new Set([...['src/ops', 'src/core/org', 'src/web/routes'].flatMap(srcFiles).filter((f) => f !== RULE && COUNT_WORDS.test(code(read(f)))), ...Object.keys(NOT_A_COUNT)])].sort()

describe('a count of his questions with no answer is the rule\'s', () => {
  it.each(COUNTERS)('%s counts with unansweredCount, or is listed with what else it says', (f) => {
    expect(COUNT_WORDS.test(code(read(f))), `${f} is listed but says no such words any more: take it off NOT_A_COUNT`).toBe(true)
    if (NOT_A_COUNT[f]) return
    expect(code(read(f)), `${f} counts his unanswered messages by hand: count them with thread-owed.ts unansweredCount`).toMatch(/\bunansweredCount\(/)
  })

  /** The one judge, and who asks it (2026-12-26: a card that said nobody waits was refused its close by a second one, which read the old answer fields). */
  const JUDGE = 'src/core/org/thread-status5.ts'
  const ASKS_IT: Record<string, string> = {
    'src/core/org/thread-owed.ts': 'the refusals of a node\'s close and an agent\'s count',
    'src/core/org/thread-answer-ack.ts': 'owesHim: whether his own press closes the card',
    'src/core/sessions/settled-asks.ts': 'standing, putAwayByHim and requestOverByHim: a message of his the judge lists comes back whole after a compaction, never as a line',
    'src/core/sessions/dir-listing.ts': 'another thing by the same name: folders whose listing got no answer',
    'src/core/org/unnamed-answer.ts': 'unnamedAnswer: which of his Requests wait, for an answer that names none',
    'src/core/org/held-thread-model.ts': 'settleHeldThread: the end of a letter or a Board choice closes no card that owes him an answer',
    'src/core/org/thread-return.ts': 'owedSinceAsk: his words since a decision have their answer before the node asks again',
    'src/core/org/thread-reminded.ts': 'waitsOnNode: the threads\' reminder names no message the status calls answered (2026-12-26: it did, and the node answered it a second time)',
    'src/core/org/request-records.ts': 'recordsNow: which of his messages an older card says wait, as its Requests are first kept',
    'src/core/org/thread-step-check.ts': 'standsOf: the check of every step, that the same questions of his are owed an answer after it',
    'src/core/org/thread-swept-back.ts': 'waitsOn: which cards that come back hold a message of his nobody answered, and when he wrote it: a list in the report',
    'src/core/org/thread-summary-said.ts': 'seesOwed: the check of a step, that the same questions of his are owed an answer after it',
    'src/core/org/threads-model.ts': 'mergeThreads: two cards made one never read done while a question of his on either waits',
    'src/core/org/message-reactions.ts': 'withReactions: an emoji that settled none of his messages still waiting is told, never taken as their answer',
  }

  it('the refusals and the counts keep no judgement of their own: they ask the status rule', () => {
    expect(FILES.filter((f) => f !== JUDGE && /\bunansweredOf\(/.test(code(read(f)))).sort()).toEqual(Object.keys(ASKS_IT).sort())
    for (const f of [RULE, 'src/core/org/thread-return.ts', 'src/core/org/thread-recheck.ts']) {
      expect(code(read(f)), f).not.toMatch(/\b(?:heldOpen|heldOwed|waitsForAnswer|answeredUpTo|answeredSince|summaryAnswers|pastHeld|outdatesSummary|replyStanding|hisLastUnanswered|stillWaits)\(/)
    }
    expect(body('src/core/org/thread-answer-ack.ts', 'owesHim')).not.toMatch(/\b(?:asks|waiting|heldOpen|cardView)\b/)
  })

  it('a summary no reply records is read by the status rule alone', () => {
    expect(FILES.filter((f) => /(?<!function )\bsummaryAnswers\(/.test(code(read(f))))).toEqual([JUDGE])
  })

  it('the stale mark and the per-message reading are one test', () => {
    const src = code(read('src/core/org/thread-reply-standing.ts'))
    expect(src).toMatch(/summaryBehind = !!reached && outdates\(/)
    expect(body('src/core/org/thread-reply-standing.ts', 'outdatesSummary')).toMatch(/\boutdates\(summaryReplyAt\(t\), reachedAt\(m\)\)/)
  })
})

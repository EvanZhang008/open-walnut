/**
 * The class of 2026-12-16 (a close refused "his question has no answer yet" or "waits on his
 * decision" on a thread thread_get read as answered with 0 unanswered): every refusal that says his
 * question has no answer, or that the thread waits on his decision, decides it by the one rule its
 * read uses (src/core/org/thread-owed.ts, and thread-one-matter.ts waitsOnHisDecision under it).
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
  'src/core/org/thread-answer-ack.ts': { n: 2, why: 'ackAnswerOn: the message named has no answer, or only bare holding words, to acknowledge' },
  'src/core/org/threads-store.ts': { n: 2, why: 'his own press on an owed card with nothing to acknowledge (owedAckKeepsCard), and ack_replies naming none unread' },
}

/**
 * Text that says a thread waits on his decision outside the rule, each with how it decides it. The
 * read's own words, a prompt's words, and the joins and card lines that decide by waitsOnHisDecision
 * or by a card line's state (reply-card*.ts, which this guard does not own).
 */
const DECISION_WORDS_ELSEWHERE: Record<string, string> = {
  'src/core/org/thread-group-why.ts': 'the read\'s own words for the Needs you group (state needs)',
  'src/core/org/thread-one-matter.ts': 'joinRefusal and fileRefusal: waitsOnHisDecision, the join\'s rule (may his words go into the card), never a close',
  'src/core/org/thread-join-later.ts': 'joinLaterWords: said only after joinRefusal refused by waitsOnHisDecision',
  'src/core/org/thread-under.ts': 'a candidate\'s label: waitsOnHisDecision',
  'src/core/org/thread-layers-auto-rules.ts': 'a model prompt\'s words about a thread in needs, no refusal',
  'src/core/org/reply-card-told.ts': 'a card line refused for a thread in needs (reply-card.ts), no close',
  'src/core/org/reply-card-stop.ts': 'a state line refused for a thread in needs, no close',
  'src/core/org/thread-named-verdict.ts': 'waitsElsewhereWords: another node\'s card line or supersedes refused while that card waits on his decision (card-line-below.ts belowRefusal by openNotWaiting, namedVerdict by needs), never a close',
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
    for (const f of ['src/core/org/threads-model.ts']) {
      for (const fn of ['checkClose', 'refuseOwedKnownClose']) {
        const b = body(f, fn)
        expect(b, `${fn} asks the rule`).toMatch(/\bquestionRefusal\(/)
        expect(b, `${fn} decides no answer by hand`).not.toMatch(/\b(?:owesHim|heldOwed|heldOpen|cardView)\(/)
      }
    }
    expect(finished).not.toMatch(/askOwner|\b(?:owesHim|heldOpen|cardView)\(/)
    // The rule's decision is the read's Needs you (state needs, its options; a held item only while it
    // holds him there: held-marks.ts holdsHeld), never the join's stricter waitsOnHisDecision, which
    // with threads_join_later off counts a letter he answered long ago and would refuse that close for good.
    expect(code(read(RULE))).toMatch(/import \{ holdsHeld, liveHeld \} from '\.\/held-marks\.js'/)
    expect(code(read(RULE))).not.toMatch(/\bwaitsOnHisDecision\b/)
  })

  it('the reads count with the rule', () => {
    for (const f of ['src/ops/org-threads.ts', 'src/ops/org-answer-shapes.ts']) expect(code(read(f)), f).toMatch(/\bowedQuestions\(/)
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
  'src/core/org/thread-reply-standing.ts': 'ReplyStanding.unanswered: his last message has its reply',
  'src/core/org/thread-node-close.ts': 'a prompt\'s words about closing, no count',
}
const COUNTERS = [...new Set([...['src/ops', 'src/core/org', 'src/web/routes'].flatMap(srcFiles).filter((f) => f !== RULE && COUNT_WORDS.test(code(read(f)))), ...Object.keys(NOT_A_COUNT)])].sort()

describe('a count of his questions with no answer is the rule\'s', () => {
  it.each(COUNTERS)('%s counts with owedQuestions, or is listed with what else it says', (f) => {
    expect(COUNT_WORDS.test(code(read(f))), `${f} is listed but says no such words any more: take it off NOT_A_COUNT`).toBe(true)
    if (NOT_A_COUNT[f]) return
    expect(code(read(f)), `${f} counts his unanswered messages by hand: count them with thread-owed.ts owedQuestions`).toMatch(/\bowedQuestions\(/)
  })

  it.each([
    ['the summary is read by the card\'s stale mark for that message', /\boutdatesSummary\(/, true],
    ['past his holding words by the one rule answered-since keeps', /\bpastHeld\(/, true],
    ['never the reminder\'s whole-thread reading', /\b(?:heldOwed|answeredSince|owesNothingSince)\(/, false],
    ['never the summary time compared by hand', /\bsummaryRepliedAt\b|\breplyStanding\(/, false],
  ] as Array<[string, RegExp, boolean]>)('the rule: %s', (_what, re, has) => {
    expect(re.test(code(read(RULE)))).toBe(has)
  })

  it('the stale mark and the per-message reading are one test', () => {
    const src = code(read('src/core/org/thread-reply-standing.ts'))
    expect(src).toMatch(/summaryBehind = !!reached && outdates\(/)
    expect(body('src/core/org/thread-reply-standing.ts', 'outdatesSummary')).toMatch(/\boutdates\(summaryReplyAt\(t\), reachedAt\(m\)\)/)
  })
})

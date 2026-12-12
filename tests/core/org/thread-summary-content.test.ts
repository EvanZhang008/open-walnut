/**
 * A thread summary that only points at an answer given elsewhere is refused (org/thread-summary-content.ts).
 * The first case is the card the user showed on 2026-11-23 ("the stand-up summary for yesterday and
 * today was given to you"); the rest are the same class in other words, and summaries that carry
 * the answer, which must pass. Chinese test data is written with \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { onlyHoldsWork, summaryPointsElsewhere } from '../../../src/core/org/thread-summary-content.js'

// "\u6628\u5929\u548c\u4eca\u5929\u7684\u7ad9\u4f1a\u603b\u7ed3\u5df2\u7ed9\u4f60\u3002": "the stand-up summary for yesterday and today was given to you."
const HIS_CARD = '\u6628\u5929\u548c\u4eca\u5929\u7684\u7ad9\u4f1a\u603b\u7ed3\u5df2\u7ed9\u4f60\u3002'

describe('a summary that only says it was given elsewhere', () => {
  it.each([
    ['the card he showed', HIS_CARD],
    ['"already told you where the task is"', '\u5df2\u544a\u8bc9\u4f60\u90a3\u4e2a\u4efb\u52a1\u5728\u54ea'],
    ['"see the chat"', '\u89c1\u804a\u5929'],
    ['"answered in the chat"', '\u5df2\u5728\u804a\u5929\u91cc\u56de\u590d'],
    ['"stand-up summary: sent to you"', '\u7ad9\u4f1a\u603b\u7ed3\uff1a\u5df2\u53d1\u7ed9\u4f60'],
    ['English: told you where, not where', 'Told you where the cluster update task is.'],
    // The shape of a card the user reported (invented garden data): the dot of a version split the
    // clause, and the question word came last.
    ['Chinese: told you where two tasks are, a version inside', '\u5df2\u544a\u8bc9\u4f60 Seed \u8ba2\u5355\u548c Pump 2.14 \u66f4\u6362\u8fd9\u4e24\u4e2a\u4efb\u52a1\u5728\u54ea'],
    ['English: told you where, a version inside', 'Told you where the seed order and the pump 2.14 swap tasks are.'],
    ['English: answered in chat', 'Answered in the chat.'],
    ['English: see above', 'See above.'],
    ['English: bare answered', 'Answered'],
  ])('is refused: %s', (_name, summary) => {
    expect(summaryPointsElsewhere(summary)).toMatch(/write the answer itself/)
  })
})

describe('a summary that carries the answer', () => {
  it.each([
    ['names the task and its progress', 'The cluster update work is task "Cluster version upgrade": us-west-2 done, eu-west-1 next, about 2 days left.'],
    ['a pointer plus the content', 'Answered in the chat: the cluster update task is "Cluster version upgrade", 3 of 5 regions done.'],
    ['Chinese with content', '\u96c6\u7fa4\u5347\u7ea7\u4efb\u52a1\u662f\u300cCluster version upgrade\u300d\uff0c\u5df2\u5b8c\u6210 3 \u4e2a\u533a\u57df\uff0c\u8fd8\u5269 2 \u4e2a'],
    ['a pointer with a proof path', 'Sent you the video: /tmp/proof/strip-fold.mp4'],
    ['a pointer with a letter id', 'Told you in lt-abc123.'],
    ['a status word only, no pointer', 'Deploy done.'],
    ['a bare status with what it means', 'Done; live on prod, check the card'],
    ['a pointer beside a short fact', 'Sent you the fix, live on prod'],
    ['reported to you, and what', 'Reported to you that the migration lost 12 rows on Monday'],
    ['a colleague was told', 'Passed the review to them and they approved it'],
    ['release notes went to them', 'The fix shipped and I sent them the release notes'],
    ['the team was told what you must do', 'Told the team you need to approve the budget'],
    ['Chinese: deadlines on the three tasks given to you', '\u5df2\u7ecf\u7ed9\u4f60\u7684\u4e09\u4e2a\u4efb\u52a1\u90fd\u52a0\u4e0a\u4e86\u622a\u6b62\u65e5\u671f'],
    ['Chinese: mailed him, waiting on him', '\u5df2\u7ecf\u7ed9\u4ed6\u53d1\u4e86\u90ae\u4ef6\uff0c\u7b49\u4ed6\u56de\u590d'],
    ['Chinese: the CR sent to you is merged', '\u5df2\u53d1\u7ed9\u4f60\u5ba1\u7684 CR \u5df2\u5408\u5e76'],
    ['Chinese: told you when, and the time itself', '\u5df2\u544a\u8bc9\u4f60\u4ec0\u4e48\u65f6\u5019\u4e0a\u7ebf\uff1a\u660e\u5929 10:30'],
    ['English: told you when, and the time itself', 'Told you when it ships: tomorrow 10:30'],
    ['a version and a time stay one clause', 'Version 1.35 is live in 3 regions since 10:30'],
    ['empty', ''],
  ])('passes: %s', (_name, summary) => {
    expect(summaryPointsElsewhere(summary)).toBeNull()
  })
})

// 2026-12-12, production: an answered line under only these words (working on it, will reply later) made them the card's description.
const HELD_ZH = '\u6b63\u5728\u5904\u7406\uff0c\u7a0d\u540e\u56de\u590d\u3002'

describe('words that only hold the work (onlyHoldsWork)', () => {
  it.each([
    ['the production words (Chinese: working on it, will reply later)', HELD_ZH],
    ['Chinese: received, checking, will tell you when there is a result', '\u6536\u5230\uff0c\u6b63\u5728\u6392\u67e5\u4e2d\uff0c\u6709\u7ed3\u679c\u540e\u544a\u8bc9\u4f60\u3002'],
    ['Chinese: in progress', '\u5904\u7406\u4e2d'],
    ['Chinese: please wait', '\u8bf7\u7a0d\u7b49'],
    ['Chinese: will give you the result later', '\u7a0d\u540e\u518d\u7ed9\u4f60\u7ed3\u679c\u3002'],
    ['English: on it, will report back shortly', 'On it, will report back shortly.'],
    ['English: two sentences', "I'm on it. I'll get back to you once it's done."],
    ['English: joined by and', 'Working on it now and will let you know.'],
    ['English: an acknowledgement beside', 'Got it, checking now.'],
    ['English: in bold', '**On it**, more soon.'],
  ])('holds only: %s', (_name, text) => {
    expect(onlyHoldsWork(text)).toBe(true)
  })

  it.each([
    ['Chinese: two bins ordered, delivered Friday', '\u4e24\u4e2a 300 \u5347\u5806\u80a5\u7bb1\u5df2\u4e0b\u5355\uff0c\u5468\u4e94\u9001\u5230\u3002'],
    ['Chinese: merged, production on the new build', '\u5df2\u5408\u5e76\uff0c\u7ebf\u4e0a\u5df2\u662f\u65b0\u7248\u672c\u3002'],
    ['Chinese: working on it, and a result beside', '\u6b63\u5728\u5904\u7406\uff0c\u6d4b\u8bd5\u5168\u90e8\u901a\u8fc7\u3002'],
    ['Chinese: an acknowledgement alone', '\u597d\u7684'],
    ['English: a thing being checked is named', 'On it, checking sizes.'],
    ['English: a result', 'Two 300 l compost bins ordered for the north bed'],
    ['English: done', 'Done.'],
    ['English: a pointer (another rule reads it)', 'See my reply above.'],
    ['English: with a proof', 'On it: see /tmp/garden/log.txt'],
    ['empty', ''],
  ])('says more: %s', (_name, text) => {
    expect(onlyHoldsWork(text)).toBe(false)
  })
})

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

// Every input of review r1's probes (2026-12-12), as read after its fixes: it's working = a result (B1),
// hao le / mei wen ti le = done (M1), later-not-now = a decision (m1), and the holding replies it missed (m2).
describe('review r1 probes (onlyHoldsWork)', () => {
  it.each([
    ["in progress", "in progress"],
    ["On it, will report back.", "On it, will report back."],
    ["Working on it.", "Working on it."],
    ["On it", "On it"],
    ["Looking into it now.", "Looking into it now."],
    ["Checking.", "Checking."],
    ["Will reply shortly.", "Will reply shortly."],
    ["Got it, on it.", "Got it, on it."],
    ["I'll get back to you with the results.", "I'll get back to you with the results."],
    ["Hold on.", "Hold on."],
    ["One moment.", "One moment."],
    ["More soon.", "More soon."],
    ["Investigating...", "Investigating..."],
    ["On it - will update you shortly.", "On it - will update you shortly."],
    ["I'll let you know once done.", "I'll let you know once done."],
    ["Will report back when CI finishes.", "Will report back when CI finishes."],
    ["Working on it and will report back when the build is done.", "Working on it and will report back when the build is done."],
    ["Sure, I'll take a look.", "Sure, I'll take a look."],
    ["Let me check.", "Let me check."],
    ["Looking into this now, will update.", "Looking into this now, will update."],
    ["I'm on it, give me a few minutes.", "I'm on it, give me a few minutes."],
    ["Will update once I know more.", "Will update once I know more."],
    ["Stand by.", "Stand by."],
    ["Chinese: I am doing it", "\u6211\u5728\u505a"],
    ["Chinese: I am looking", "\u6211\u5728\u770b"],
    ["Chinese: being handled", "\u5728\u5904\u7406\u7684"],
    ["Chinese: will reply right away", "\u9a6c\u4e0a\u56de"],
    ["Chinese: will notify you when done", "\u5b8c\u6210\u540e\u901a\u77e5\u4f60"],
    ["Chinese: working on it, will reply later", "\u6b63\u5728\u5904\u7406\uff0c\u7a0d\u540e\u56de\u590d"],
    ["Chinese: received, working on it", "\u6536\u5230\uff0c\u6b63\u5728\u5904\u7406"],
    ["Chinese: in progress", "\u5904\u7406\u4e2d"],
    ["Chinese: let me take a look", "\u6211\u6765\u770b\u4e00\u4e0b"],
    ["Chinese: I will take a look", "\u6211\u770b\u4e00\u4e0b"],
    ["Chinese: one moment", "\u7a0d\u7b49"],
    ["Chinese: results later", "\u7a0d\u540e\u7ed9\u4f60\u7ed3\u679c"],
    ["Chinese: checking, will tell you the result", "\u6b63\u5728\u67e5\uff0c\u6709\u7ed3\u679c\u544a\u8bc9\u4f60"],
    ["Chinese: ok, handling it right away", "\u597d\u7684\uff0c\u6211\u9a6c\u4e0a\u5904\u7406"],
    ["Chinese: investigating...", "\u6b63\u5728\u6392\u67e5\u4e2d\u2026\u2026"],
    ["Chinese: checking it", "\u5728\u67e5\u4e86"],
    ["Chinese: tests still running", "\u8fd8\u5728\u8dd1\u6d4b\u8bd5"],
    ["Chinese: tests still running, will tell you when done", "\u6d4b\u8bd5\u8fd8\u5728\u8dd1\uff0c\u8dd1\u5b8c\u544a\u8bc9\u4f60"],
    ["Chinese: received, let me look first", "\u6536\u5230\uff0c\u6211\u5148\u770b\u770b"],
    ["Chinese: will tell you once done", "\u5f04\u5b8c\u544a\u8bc9\u4f60"],
    ["Chinese: will report later", "\u7a0d\u540e\u6c47\u62a5"],
    ["Chinese: going to check right now", "\u6211\u8fd9\u5c31\u53bb\u67e5"],
    ["Still in progress.", "Still in progress."],
    ["Received, handling it.", "Received, handling it."],
    ["Chinese: received, will reply right away", "\u6536\u5230\u4e86\uff0c\u9a6c\u4e0a\u56de"],
    ["Chinese: understood, handling it", "\u4e86\u89e3\uff0c\u5728\u5904\u7406"],
    ["Checking", "Checking"],
    ["now working on it", "now working on it"],
    ["Working on it now.", "Working on it now."],
    ["We're working on it.", "We're working on it."],
    ["Now in progress", "Now in progress"],
  ])('holds only: %s', (_name, text) => {
    expect(onlyHoldsWork(text)).toBe(true)
  })

  it.each([
    ["done, tests pass", "done, tests pass"],
    ["Fixed.", "Fixed."],
    ["fixed", "fixed"],
    ["landed abc123", "landed abc123"],
    ["It works now.", "It works now."],
    ["It's working now.", "It's working now."],
    ["it's working", "it's working"],
    ["This is working now.", "This is working now."],
    ["Working now.", "Working now."],
    ["Working!", "Working!"],
    ["It is working.", "It is working."],
    ["OK, the build passes now.", "OK, the build passes now."],
    ["OK. Landed.", "OK. Landed."],
    ["Done. Will report back when CI finishes.", "Done. Will report back when CI finishes."],
    ["Fixed; will report back once CI is green.", "Fixed; will report back once CI is green."],
    ["Should I also update the docs?", "Should I also update the docs?"],
    ["Got it. Do you want me to land it?", "Got it. Do you want me to land it?"],
    ["Checked: no regressions.", "Checked: no regressions."],
    ["Checking done, all green.", "Checking done, all green."],
    ["Already working on main.", "Already working on main."],
    ["it's already working", "it's already working"],
    ["Still working on Linux too.", "Still working on Linux too."],
    ["Now working.", "Now working."],
    ["Handled it.", "Handled it."],
    ["Investigated: root cause is the lock.", "Investigated: root cause is the lock."],
    ["Will do.", "Will do."],
    ["OK", "OK"],
    ["Sure.", "Sure."],
    ["Thanks!", "Thanks!"],
    ["No.", "No."],
    ["Yes", "Yes"],
    ["Not yet", "Not yet"],
    ["Nope, still broken", "Nope, still broken"],
    ["Still in progress on CI, code is merged.", "Still in progress on CI, code is merged."],
    ["Working on it, CI is red on one test.", "Working on it, CI is red on one test."],
    ["The fix is in progress.", "The fix is in progress."],
    ["On it, checking the logs.", "On it, checking the logs."],
    ["Chinese: fixed", "\u5df2\u4fee\u597d"],
    ["Chinese: live", "\u5df2\u4e0a\u7ebf"],
    ["Chinese: all tests pass", "\u6d4b\u8bd5\u5168\u8fc7"],
    ["Chinese: it works now", "\u6ca1\u95ee\u9898\u4e86"],
    ["Chinese: no problem", "\u6ca1\u95ee\u9898"],
    ["Chinese: received, fixed", "\u6536\u5230\uff0c\u5df2\u4fee\u597d\u3002"],
    ["Chinese: ok, merged", "\u597d\u7684\uff0c\u5df2\u7ecf\u5408\u5e76\u4e86\u3002"],
    ["Chinese: fixed, goes live later", "\u5df2\u4fee\u590d\uff0c\u7a0d\u540e\u4e0a\u7ebf\u3002"],
    ["Chinese: fixed, will tell you once CI finishes", "\u5df2\u4fee\u590d\uff0cCI \u8dd1\u5b8c\u540e\u544a\u8bc9\u4f60\u3002"],
    ["Chinese: goes live later", "\u7a0d\u540e\u4e0a\u7ebf"],
    ["Chinese: should the docs change too?", "\u8981\u4e0d\u8981\u4e5f\u6539\u6587\u6863\uff1f"],
    ["Chinese: fixed, will sync the docs later", "\u4fee\u597d\u4e86\uff0c\u6211\u4e4b\u540e\u518d\u540c\u6b65\u6587\u6863"],
    ["Chinese: done", "\u597d\u4e86"],
    ["Chinese: that works (ke yi le)", "\u53ef\u4ee5\u4e86"],
    ["Chinese: done (gao ding)", "\u641e\u5b9a"],
    ["Chinese: done (gao ding le)", "\u641e\u5b9a\u4e86"],
    ["Chinese: complete", "\u5b8c\u6210"],
    ["Chinese: ok", "\u597d\u7684"],
    ["Chinese: received", "\u6536\u5230"],
    ["Chinese: yes", "\u662f\u7684"],
    ["Chinese: no need", "\u4e0d\u7528"],
    ["Chinese: here", "\u5728"],
    ["Chinese: go on", "\u7ee7\u7eed"],
    ["Chinese: later, not now", "\u4e4b\u540e\u518d\u8bf4"],
    ["Chinese: not doing this now, later", "\u8fd9\u4e2a\u5148\u4e0d\u505a\uff0c\u4e4b\u540e\u518d\u8bf4"],
    ["Chinese: not now (hui tou)", "\u56de\u5934\u518d\u8bf4"],
    ["Chinese: confirmed", "\u786e\u8ba4\u4e86"],
    ["Chinese: confirmed (yi)", "\u5df2\u786e\u8ba4"],
    ["Chinese: looking, it is the lock", "\u5728\u770b\u4e86\uff0c\u662f\u9501\u7684\u95ee\u9898"],
    ["Chinese: going live", "\u6b63\u5728\u4e0a\u7ebf"],
    ["Chinese: deploying, code merged", "\u6b63\u5728\u90e8\u7f72\uff0c\u4ee3\u7801\u5df2\u5408\u5e76"],
    ["Chinese: finished", "\u505a\u5b8c\u4e86"],
    ["Chinese: looked", "\u770b\u4e86"],
    ["Chinese: doing it right away", "\u8fd9\u5c31\u505a"],
    ["Chinese: will say in a moment", "\u4e00\u4f1a\u513f\u8bf4"],
    ["Chinese: updated", "\u66f4\u65b0\u4e86"],
    ["Chinese: updated (yi)", "\u5df2\u66f4\u65b0"],
    ["Chinese: ok, I say", "\u597d\uff0c\u6211\u8bf4"],
    ["Chinese: I said it", "\u6211\u8bf4\u4e86"],
    ["Chinese: it works now, will sync later", "\u6ca1\u95ee\u9898\u4e86\uff0c\u6211\u7a0d\u540e\u540c\u6b65"],
    ["Chinese: done, details later", "\u597d\u4e86\uff0c\u7a0d\u540e\u544a\u8bc9\u4f60\u7ed3\u679c"],
    ["Chinese: done, will sync later", "\u597d\u4e86\uff0c\u6211\u4e4b\u540e\u518d\u540c\u6b65"],
    ["Chinese: ok then, will report later", "\u597d\u7684\u4e86\uff0c\u7a0d\u540e\u6c47\u62a5"],
    ["OK now, will report back.", "OK now, will report back."],
    ["OK now. More soon.", "OK now. More soon."],
    ["Sure, it's working.", "Sure, it's working."],
    ["Done? Not yet, still working.", "Done? Not yet, still working."],
    ["Chinese: that works now, sync later", "\u53ef\u4ee5\u4e86\uff0c\u7a0d\u540e\u540c\u6b65"],
    ["It's checking now", "It's checking now"],
    ["I'm working.", "I'm working."],
  ])('says more: %s', (_name, text) => {
    expect(onlyHoldsWork(text)).toBe(false)
  })
})

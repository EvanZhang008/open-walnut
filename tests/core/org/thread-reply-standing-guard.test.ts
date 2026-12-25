/**
 * The class of the 2026-11-30 report (a working thread whose node answered his follow-ups by its
 * summary alone was read as "his last message has no reply" for hours): every reader that decides
 * whether a message of his on a thread has its reply asks ONE rule,
 * src/core/org/thread-reply-standing.ts (replyStanding and the functions over it).
 *
 * Enumerated from the source: a new file that decides it by hand (counts messages with no filed
 * answer, compares a filed answer with his last message, or finds his last message itself), or that
 * reads the overdue verdict's `unanswered` without taking it from threadOverdue, fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const RULE = 'src/core/org/thread-reply-standing.ts'
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')

function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : srcFiles(rel)
    return /\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [rel] : []
  })
}
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
const FILES = [...srcFiles('src'), ...srcFiles('web/src')]

/** Ways to decide "no reply" by hand: each belongs to the rule alone. */
const BY_HAND: Array<{ what: string; re: RegExp }> = [
  { what: 'counts messages with no filed answer', re: /\.filter\(\(?\w+\)?\s*=>\s*!\w+\.answer\)\.length/ },
  { what: 'compares a filed answer with his last message', re: /\.answer\.at\s*>\s*lastHis\b|\blastHis\w*\s*<\s*\w+\.answer\.at/ },
  { what: 'finds his last message itself', re: /messages\.reduce\(\((\w+),\s*(\w+)\)\s*=>\s*\(\2\.at\s*>\s*\1\s*\?\s*\2\.at\s*:\s*\1\),\s*''\)/ },
]

/**
 * Every place that decides something from whether a message has its own filed answer
 * (`.some/.filter/.find((m) => !m.answer`, `.every((m) => !!m.answer`): each goes through the rule,
 * or asks another question than "has his last message a reply", said here, with what holding words
 * (threads_reply_is_card: an answer that only held the work) are to it. A new one fails until listed.
 */
const OWN_ANSWER = [/\.(?:some|filter|find)\(\(?(\w+)\)?\s*=>\s*!\1\.answer\b/, /\.every\(\(?(\w+)\)?\s*=>\s*!!\1\.answer\b/]
const OWN_ANSWER_READERS: Record<string, string> = {
  'src/core/org/thread-view.ts': 'cardView `waiting`: through the rule (his words after replyStanding\'s repliedAt; with the reply option after its summaryRepliedAt, a filed answer read by his messages\' order); holding words wait with the reply option while the thread owes them (heldOpen)',
  'src/core/org/thread-answers.ts': 'which messages still wait for their answer to be read from the node\'s chat (filing, not the verdict); holding words are a part, which the chat\'s whole reply never replaces',
  'src/core/org/turn-queued.ts': 'whether a thread may hold a message still in a session\'s queue (a filed answer, holding words included, means the CLI took it), so the queues are read at all; not the verdict',
}

/**
 * Every reader that asks whether his word is still owed with holding words read as no answer,
 * whatever the thread's state (thread-answer-facts.ts heldOpen, waitsForAnswer: review round 2, M3;
 * round 3, M3). Holding words never count as the answer in any of these. Every other reader of a
 * message's answer in the thread code is found from the source, by function, in
 * held-answer-readers-guard.test.ts.
 */
const HELD_READERS: Record<string, string> = {
  'src/core/org/thread-answer-facts.ts': 'the one fact (waitsForAnswer over heldOpen)',
  'src/core/org/thread-view.ts': 'cardView (waiting and unread) and threadOverdue (the holding reminder, on an answered card too)',
  'src/core/org/thread-return.ts': 'owedSinceAsk: a question he asked since a decision, on holding words, is owed its answer before the node asks there again (threads_answer_before_ask)',
  'src/core/org/thread-owed.ts': 'owedQuestions: a question on holding words (heldOpen) no summary written after it answers (summaryAnswers) is owed, for the read\'s unanswered count and every refusal of a close that names his question',
  'src/core/org/thread-settle.ts': 'waitsOnHim: a question on holding words keeps the card from the settled rule (unanswered)',
  'src/core/org/thread-ended.ts': 'hisWordOpen: his word is open, so the settle rule (waitsOnHim) and the close keep the card',
  'src/core/org/ask-threads.ts': 'endedAskThread: an ask thread with a word of his still owed is not over',
  'src/core/org/threads-model.ts': 'ackReaction: a split source with a word still owed is not finished',
  'src/core/org/organize/merge.action.ts': 'applyMerge: the kept card gets its state back (keepState) only when every moved message has its answer; a word still owed is no finished one',
  'src/core/org/thread-audit-merge.ts': 'losesNothing and keepState: a card with a word still owed is no finished one',
  'src/core/org/thread-home.ts': 'putBack: an answered thread that gets a message back which waits, holding words read as waiting, works again',
  'src/core/org/thread-kept-fields.ts': 'takeStepOff: the state a thread had before a change comes back only when no message a later one brought waits',
  'src/core/org/thread-unmerge.ts': 'settledSince: a thread a merge taken back brings back is answered only when none of his messages on it waits, holding words read as waiting',
  'src/core/org/thread-question.ts': 'mergedState: his question with only holding words still waits',
  'src/ops/org-answer-shapes.ts': 'thread_get says `interim` while the answer is still owed (whatever the state)',
  'src/core/org/still-waits.ts': 'stillWaits and toldWaits: what he is told still waits starts from what the record still owes',
  'src/core/sessions/status-thread-line.ts': 'answerInReply: a status answer does not mark answered a thread whose newest message of his that asks (asksAnswer) still waits',
  'src/core/org/thread-done-kind.ts': 'doneKind and owesAnswer: a card with a question still owed never reads finished',
  'src/core/org/thread-handed-on.ts': 'waitingMessageIds: a hand-off covers the messages of his still owed their answer',
  'src/core/org/reply-part.ts': 'turnMessages: with no turn start known, his newest message counts only while it is still owed',
  'src/core/org/reply-part-answers.ts': 'heldBackAnswers: a refused line\'s words go under a message of his still owed its answer',
  'web/src/components/org/ack-stay-draw.ts': 'withoutOwed (greyedLive): on a card held by his choice or reply, his words filed since stay out while still owed their answer (holding words are no answer), since the field\'s place shows them; a real answer draws them',
  'web/src/components/org/thread-pressed.ts': 'unreadBeforeNumbers: after his press on one box, an answer he has not read keeps the card live in place; a message still owed its answer is no unread answer',
  'web/src/components/org/thread-fold-default.ts': 'inTurn and nodeChanged: a card stays open and keeps its room while a message of his is still owed its answer in the record (holding words are no answer); they move no card and tell him nothing',
  'src/core/org/thread-handed-result.ts': 'heldAsks and withResultOf: only the requests of holding words still owed are read and linked',
  'src/core/org/thread-recheck.ts': 'threadRecheckBody and threadsDueRecheck: the reminder quotes only the held questions still owed (heldOwed), and names no thread answered after his last message (owesNothingSince)',
  'src/core/org/thread-wip-left.ts': 'wipLeftDue: the same reminder names a request on "on it" words still owed (heldOwed) once nobody works on it',
  'src/core/org/answered-since.ts': 'heldOwed, owedAnswer and owesNothingSince: holding words still owed, less those the node answered past after his last message',
  'src/core/sessions/user-asks-threads.ts': 'threadWordsOf: an ask whose message on a thread holds only holding words is still owed to the lead\'s note, the Stop hook and the wake, until the node answered the thread after his last message (owedAnswer)',
  'src/core/sessions/status-thread-pick.ts': 'resultDue: a question on a hand-off\'s holding words whose tasks all stopped is owed its result now, so the status question ranks it with his words after a summary',
}

/** The readers of the verdict, each with the call that takes it from the rule. */
const READERS: Record<string, { fn: string; via: RegExp }> = {
  'src/core/org/thread-view.ts': { fn: 'threadOverdue (its unanswered and hisAt; overdueShown, overdueLine, shownToHim read them)', via: /\breplyStanding\(t\)/ },
  'src/core/org/thread-recheck.ts': { fn: 'threadsDueRecheck, threadRecheckBody (the overdue verdict; his message\'s age)', via: /\bthreadOverdue\(/ },
  'src/core/org/reads-nothing.ts': { fn: 'boxAskWaits (his newest question from a box still has no reply: the overdue clock and the Stop summary of a card that stays answered)', via: /\breplyStanding\(\{ \.\.\.t, messages: t\.messages\.map\(\(m\) => \(asksAnswer\(m\)/ },
  'src/core/org/thread-summary-stop.ts': { fn: 'unrepliedThreads (the Stop hold for his message with no reply)', via: /\bhisLastUnanswered\(t\)/ },
  'src/core/sessions/status-thread-pick.ts': { fn: 'needName (behind, overdue)', via: /\bsummaryBehindHim\(t\)/ },
  'src/core/org/thread-capture.ts': { fn: 'the tidy check (summary)', via: /\bsummaryBehindHim\(t\)/ },
  'src/core/org/thread-owed.ts': { fn: 'owedQuestions and summaryAnswers (a summary after his message is its reply: the stale mark per message)', via: /\boutdatesSummary\(t, m\)/ },
  'src/ops/org-threads.ts': { fn: 'thread_get ("with no answer yet", by thread-owed.ts)', via: /\bowedQuestions\(/ },
  'src/ops/org-answer-shapes.ts': { fn: 'threadRow (thread_list\'s unanswered, by thread-owed.ts)', via: /\bowedQuestions\(/ },
  'web/src/components/org/OrgThreads.tsx': { fn: 'the card\'s "No reply" line', via: /\boverdueLine\(/ },
}

describe('one rule for "his last message has no reply"', () => {
  it('no file but the rule decides it by hand', () => {
    const offenders = FILES.filter((f) => f !== RULE).flatMap((f) => {
      const src = code(read(f))
      return BY_HAND.filter((p) => p.re.test(src)).map((p) => `${f}: ${p.what} (use ${RULE})`)
    })
    expect(offenders).toEqual([])
  })

  it('every decision from a message\'s own filed answer goes through the rule or is listed with the question it asks', () => {
    const found = FILES.filter((f) => f !== RULE && OWN_ANSWER.some((re) => re.test(code(read(f)))))
    expect(found.filter((f) => !OWN_ANSWER_READERS[f]), 'a new decision from m.answer alone: route it through thread-reply-standing.ts, or list it with why it is another question').toEqual([])
    expect(Object.keys(OWN_ANSWER_READERS).filter((f) => !found.includes(f)), 'listed but no longer reads it: take it off').toEqual([])
    expect(code(read('src/core/org/thread-view.ts'))).toMatch(/const \{ repliedAt, summaryRepliedAt \} = replyStanding\(t\)/)
  })

  it('every reader of "still owed" with holding words is listed', () => {
    const found = FILES.filter((f) => /\b(?:heldOpen|waitsForAnswer|heldOwed|owedAnswer|owesNothingSince)\(/.test(code(read(f))))
    expect(found.sort()).toEqual(Object.keys(HELD_READERS).sort())
  })

  it('the rule reads a summary written after his message as its reply, and when a message reached its thread', () => {
    const src = code(read(RULE))
    expect(src).toMatch(/const unanswered = !!reached && summaryBehind && !\(answeredAt > reached\)/)
    expect(src).toMatch(/reply_by !== 'human'/)
    expect(src).toMatch(/const r = reachedAt\(m\)/)
  })

  it('every reader of the verdict takes it from the rule', () => {
    for (const [f, r] of Object.entries(READERS)) expect(code(read(f)), `${f} ${r.fn}`).toMatch(r.via)
    const view = code(read('src/core/org/thread-view.ts'))
    const overdue = view.slice(view.indexOf('export function threadOverdue('), view.indexOf('function overdueShown'))
    expect(overdue).toMatch(/unanswered: standing\.unanswered/)
    expect(overdue).not.toMatch(/m\.answer\.at > lastHis/)
  })

  it('every file reading the overdue verdict\'s `unanswered` gets it from threadOverdue, and is listed', () => {
    const readers = FILES.filter((f) => /\b(?:o|overdue|\w+\.overdue)\.unanswered\b/.test(code(read(f))))
    for (const f of readers) expect(code(read(f)), f).toMatch(/\bthreadOverdue\(/)
    expect(readers.filter((f) => !READERS[f]), 'a new reader of overdue.unanswered: list it in READERS').toEqual([])
  })

  it('every file that asks the rule directly is listed as a reader', () => {
    const direct = FILES.filter((f) => f !== RULE && /\b(?:replyStanding|hisLastUnanswered|summaryBehindHim|owedQuestions)\(/.test(code(read(f))))
    expect(direct.filter((f) => !READERS[f]), 'a new reader of the rule: list it in READERS with what it decides').toEqual([])
  })
})

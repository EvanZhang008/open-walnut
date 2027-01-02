/**
 * Guard, the class of review round 3's M3 (threads_reply_is_card): an answer under a message of his
 * may be only holding words ("on it"), which are no answer. A reader that decides something from a
 * message's answer being there (`!m.answer`, `!!m.answer`, `m.answer?.text`, `if (m.answer)`,
 * `m.answer && ...`, a ternary or a `??` on it), in any form and in any loop, is found from the source by the
 * function it is in, never from a list of today's callers. Each one either asks the held fact in the
 * same function (heldOpen, waitsForAnswer, isInterim, mayFillHeld, or the told stillWaits and toldWaits), or is listed below with why
 * holding words are right as "an answer is there" for what it decides (the node said something, a
 * time, a read mark, the stored shape). A new reader fails until it is one or the other.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { asStored } from '../../helpers/as-stored.js'

const ROOT = path.resolve(__dirname, '../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}
/** The code that keeps or draws threads and his messages. */
const THREAD_CODE = /^(src\/core\/org\/|src\/ops\/org-|src\/core\/sessions\/status-|web\/src\/components\/org\/)/
const FILES = [...walk('src'), ...walk('web/src')].filter((f) => THREAD_CODE.test(f))
/** Comments out, line breaks kept. */
const code = (f: string) => asStored(fs.readFileSync(path.join(ROOT, f), 'utf8'))
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ''))
  .replace(/^\s*\/\/.*$/gm, '')

/** A decision from the answer being there, however it is written. */
const PRESENCE = /!!?\w+\.answer\b(?![.?\w])|\w+\.answer\?\.text\b|if \(\w+\.answer\)|\w+\.answer &&|\w+\.answer \?(?!\.)|\w+\.answer\)\s*\?/
/** The held fact, asked in the same function (called, or passed by name: `.find(isInterim)`); answered-since.ts heldOwed and owedAnswer ask it. */
const HELD = /\b(?:heldOpen|waitsForAnswer|isInterim|mayFillHeld|stillWaits|toldWaits|heldOwed|owedAnswer|owedQuestions|questionRefusal)\b/
const DECL = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*=)/
const NEXT_DECL = /^(?:export )?(?:async )?(?:function\s+\w+|const\s+\w+\s*=|interface\b|type\b)/

/** `file > function` of every presence reader, and whether that function asks the held fact. */
function readers(): Map<string, boolean> {
  const out = new Map<string, boolean>()
  for (const f of FILES) {
    const lines = code(f).split('\n')
    lines.forEach((line, i) => {
      if (!PRESENCE.test(line)) return
      let fn = '(top level)', start = 0
      for (let j = i; j >= 0; j--) { const m = DECL.exec(lines[j]!); if (m) { fn = m[1] ?? m[2]!; start = j; break } }
      let end = lines.length
      // The function ends at its closing brace in the first column, or where the next one starts.
      for (let k = i + 1; k < lines.length; k++) if (lines[k]!.startsWith('}')) { end = k + 1; break } else if (NEXT_DECL.test(lines[k]!)) { end = k; break }
      const key = `${f} > ${fn}`
      out.set(key, (out.get(key) ?? false) || HELD.test(lines.slice(start, end).join('\n')))
    })
  }
  return out
}

/** Readers for which holding words are rightly "an answer is there", each with why. */
const NOT_OWED: Record<string, string> = {
  'src/core/org/threads-week.ts > wordsOn': 'whether a write said anything new on an old closed card, holding words too, so that it comes back in sight; it decides nothing about his being owed one',
  'src/core/org/request-place.ts > looseOn': 'when the node last wrote on the card, holding words too, so a message of the turn that is still to be answered is not named as one in no Request; it decides nothing about his being owed one',
  'src/core/org/thread-watch-stamp.ts > said': 'the red dot of a watched thread: every word on the card he has not seen there is news, holding words too; it decides nothing about his being owed one',
  'web/src/components/org/request-each.ts > eachOf': 'which message of his keeps the drawn words in its old place for an answer, holding words too, to ask the thread whether he read them (exchangesOf known); whether that message is over is the server\'s word (Status5.boxes)',
  'src/core/org/message-reactions.ts > withReactions': 'an emoji with no words settles only a message with nothing under it: one with holding words was promised a result, so it stays owed, and one with a full answer has it',
  'src/core/org/reply-card-saw.ts > sawMessage': 'a message with any answer was seen by the node (holding words are proof it read it), unless its CLI took the line after that turn ended (queuedUnread)',
  'src/core/org/merge-message.ts > withMergeSaid': 'which message of his has any words of the node under it, holding words too, so a merge\'s own message stands there and not under one nobody wrote to; it answers nothing and decides nothing about his being owed one',
  'src/core/org/thread-merge-keeps.ts > textsOf': 'every text a card holds, before and after a merge, so a copied one is found; it decides nothing about his being owed one',
  'src/core/org/thread-take-back.ts > decisionBack': 'the same as messagesTakenBack: any answer under his words means they were read, so nothing is put back',
  'src/core/org/thread-take-back.ts > messagesTakenBack': 'whether anything was written under his words: any answer, holding or not, means they were read, so they are never marked taken back',
  'src/core/org/thread-take-back.ts > pickTakenBack': 'whether an earlier pick of his was answered: any answer, holding or not, means it was read, so that pick is never marked taken back',
  'src/core/org/news-ends-snooze.ts > stoodBefore': 'whether a reply filed now says words the card showed already, holding words too, so older words filed late do not end his snooze; it decides nothing about his being owed one',
  'src/core/org/ask-on-reply.ts > replyAskedOn': 'how many messages of his the turn\'s one reply was filed under, holding words too, so a reply that answers several stays a message of its own; it decides nothing about his being owed one',
  'src/core/org/ask-wordings.ts > answersHis': 'whether the words put with a question are also what a message of his was told, holding or not: they then stay a message of their own for him, so nothing he was told is lost',
  'src/core/org/thread-goes-on.ts > saidBy': 'every word of the node before his chat message, holding words too: whether anything was said after the one it reads',
  'src/core/org/thread-done-marks.ts > markOne': 'the card\'s older read marks of words the node said are not for him to read (a done, or handed on), holding words too: it reads those words alone and decides nothing about what is owed',
  'src/core/org/answered-since.ts > pastHeld': 'asked only by answeredSince (for heldOwed and owedAnswer) and summaryAnswers (thread-status5.ts), each after the held fact was asked (heldOpen, waitsForAnswer): here the answer being there only tells a message with nothing filed under it (answered by a summary of the whole thread, owed when the summary\'s write answered other messages) from one with holding words, whose time is then compared',
  'web/src/components/org/thread-pressed.ts > answerUnfiled': 'asked only by unreadBeforeNumbers, which asks waitsForAnswer of the same message: here the answer being there only tells an older message with nothing filed for it from one the status list has',
  'web/src/components/org/ack-stay-draw.ts > withHisWords': 'his act over part of a card: a message of his with any answer filed under it, holding or not, is no words he just typed; it decides nothing about his being answered',
  'src/core/org/organize/outdated.ts > nodeWordsAt': 'when the node last wrote any words on the card, holding words too: any newer word of the node ends the Outdated flag (outdatedHolds); it decides nothing about what is owed to him',
  // The scan names the function above it: the line is ABOVE_REASONS reply_unread's `may`, written after unreadReplyLists.
  'src/core/org/thread-view.ts > unreadReplyLists': 'ABOVE_REASONS reply_unread `may`: a prefilter that can only say no; any answer, holding words too, only sends the thread on to unreadReplyLists, whose unreadReplies asks the held fact through answerForHim',
  'src/core/org/thread-complete-close.ts > newestOn': 'threads_complete_task_closes: reads only when an answer was written, for the quiet day; whether a question is owed (holding words too) is finishedCloseRefusal\'s, which asks heldOpen',
  'src/core/org/choice-card-at.ts > olderUnreadPossible': 'threads_choice_reads_box: a stored-marks check that can only say no; an answer it counts as maybe unread, holding words too, only sends the question on to cardView, which asks the held fact',
  'web/src/components/org/thread-tldr.ts > entryWords': 'the words a card\'s entry rows draw (thread-reply-entries.tsx), holding words too as drawn, so its head line counts only what the card draws (headTldrOf replyWords); it decides nothing owed to him',
  'src/core/org/still-waits.ts > nodeWroteSince': 'the held fact is asked in the same condition (`interim === true`), of the message whose words the summary is then a copy of: only holding words count there',
  'src/core/org/thread-reply-view.ts > summaryIsMessage': 'whether the stored summary is an answer\'s words filed again, holding words too, so the head line under the title never takes it (thread-tldr.ts headTldrOf); it chooses one grey line and decides nothing that is owed',
  'src/core/org/thread-one-wording.ts > answersNow': 'an answer kept on his message, holding words too, is read with the words the reply it was filed as says now; it decides nothing about what is owed to him',
  'src/core/org/thread-status5.ts > unrecordedWords': 'only looks for words of the node under a message with no number yet: held or not, they cannot be named, so the card lists none; no wait is judged here',
  'src/core/org/thread-unrecorded.ts > READING': 'an answer kept on his message that no reply records is a message of the node with a status of its own; holding words told nothing (oldAnswerSays) are read, and it decides nothing about what is owed to him',
  'src/core/org/thread-requests.ts > derivedOf': 'threads_requests: a thread from before numbers read as requests; an answer slot, holding words too, is a reply of the node (its kind says which), as the stored shape keeps it',
  'src/core/org/thread-requests-replies.ts > fileReplies': 'holding words a result line could not place keep the rule\'s kind (answerKind), never the line\'s word: the kind a reply is stored with, which decides nothing of his sight',
  'src/core/org/thread-requests-replies.ts > takeOff': 'the words the line names for other questions now leave the slot of the one they answer no more, known by the words alone, held or not: it waits again',
  'src/core/org/thread-requests-replies.ts > withCardWords': 'the words that stand under another message of his already, holding ones too, so the question does not say them again; it decides nothing about his being owed one',
  'src/core/org/thread-requests-replies.ts > restatedAnswer': 'the words of the exchanges he has read (exchangesOf known, holding words included), so an answer he read is never moved under Earlier; it decides only where a restatement is filed, nothing that is owed',
  'src/core/org/threads-store.ts > barredFor': 'the kept answer whose words a summary reply repeats, holding words too, only to tell that the session said them to him; an answer that holds is refused by its own rule (heldReply), and nothing owed is decided',
  'src/core/org/thread-requests-ack.ts > repliedSeen': 'the old card\'s entry of the very reply he pressed Reply on (filed a moment apart), holding words too: he read that one; ackAnswerOn says whether it can be marked, and nothing owed is decided',
  'src/core/org/thread-requests-write.ts > numberRequests': 'threads_requests: an answer slot already there becomes the request\'s first reply (its kind says holding words), and the same answer joins messages into one request: the stored shape',
  'src/core/org/same-question.ts > requestToBe': 'the page, before his words are filed: whether anything answered the request before them, as numberRequests below asks, so they are drawn where they will be filed',
  'src/core/org/thread-requests-write.ts > withRequests': 'threads_requests: whether an answer was there before this write or came with it, holding words or not: which of the two storing rules files it, nothing of his sight',
  'src/core/org/thread-requests-write.ts > exchangeKeys': 'threads_requests: the messages one answer covers are one box, holding words or not; it only groups them, as exchangesOf does, and decides nothing that is owed',
  'src/core/org/thread-requests-write.ts > answerWritten': 'threads_requests: whether this write put an answer on a message, holding words too: a word of the node on where the thread stands, as the answer slots it files read it',
  'src/core/org/thread-requests-write.ts > reactionOf': 'threads_requests: a message the node answered with anything was taken as a request, so it is no reaction',
  'src/core/org/thread-requests-write.ts > saidIn': 'threads_requests: which box says a reply he acted on; it compares the words shown, holding words or not, and decides nothing on whether they answer him',
  'src/core/org/thread-requests-write.ts > actOnKnown': 'his read mark on an answer goes onto the reply that holds it: a mark he has already, copied; the reading an agent claims for him leaves holding words out by itself (heldReply)',
  'src/core/org/thread-press-replies.ts > pressedReplies': 'which messages have a place the old read marks can name at all, holding words or not; whether they answer him is not its call',
  'src/core/org/thread-merged-words.ts > textsOn': 'every text on a card, holding words too, so that nothing a merge dropped is put beside the same words: only compared',
  'src/core/org/thread-merged-lost.ts > standsNow': 'whether the words of a reply a merge took still stand anywhere on the kept thread, holding words too: a count, nothing is written',
  'src/ops/org-answer-shapes.ts > repliesShownWhole': 'which of his lines this read is the first to show the caller whole: a message with any answer, holding words too, was in front of the session that wrote it',
  'src/ops/org-threads.ts > threadMessageAnswer': 'no message\'s answer: `caller.answer` in thread_get, the op under it, is the room the caller has for what it reads back',
  'src/core/org/thread-requests-replies.ts > placedUnder': 'the step `placed`, by hand: finds the copy of a moved reply\'s words, and a slot that is free for it. Holding words keep their slot: the reply moved there is what answers the message, and it is owed no more',
  'src/core/org/thread-old-reads.ts > withReads': 'puts the marks guessed chose, which asks heldForHisAct, on a message that still has its answer',
  'src/core/org/thread-put-back.ts > ended': 'which messages of a card put back keep an answer with no read mark, a held one too: all on it is over',
  'src/core/org/thread-one-shape-counts.ts > factsOf': 'the lines a card holds before and after a repair step, holding words too, so that none is lost: only compared',
  'src/core/org/thread-swept-find.ts > standsToo': 'which words stand on the install now, holding words too, so that none comes back twice: only compared',
  'src/core/org/thread-swept-back.ts > withoutStanding': 'whether the words kept on a message of a deleted card stand elsewhere, holding words too, so that none is left out: only compared',
  'src/core/org/thread-one-shape.ts > countThread': 'counts the texts a thread stores before and after the change, holding words too, so that none is lost',
  'web/src/components/org/ack-stay-place.ts > answeredWithMark': 'asks only whether an emoji is all that came on his words: any words under them, holding words too, are news on the card and are drawn by themselves',
  'web/src/components/org/ack-stay.ts > newerForHim': 'a card greyed by his choice leaves out his own words filed since while nothing is under them; any words of the node under them, holding words too, are news on the card, as readBase reads it',
  'web/src/components/org/ack-stay.ts > readBase': 'what a greyed card is drawn from leaves out his own new question from a box while nothing is under it; any words of the node under it, holding words too, are news on the card that end the stay',
  'src/core/org/reply-part.ts > owedBefore': 'his newest message is owed a full answer only while it has no answer at all: one under holding words keeps the held rule (mayFillHeld, review round 3 M1/S1), asked by partMessageIds beside it, so holding words are rightly "an answer is there" for this one',
  'src/core/org/reply-queued.ts > queuedOnCards': 'picks whose queues to read for a card another task holds; a message with any answer was read by the node, as sawMessage reads it',
  'src/core/org/reply-queued.ts > answerCount': 'counts the answers of a thread so a pass works it out again once one is filed; it decides nothing itself',
  'src/core/org/reply-queued.ts > notRead': 'as queuedUnread, for one that came after the last line of its card: with any answer it was read by the node',
  'src/core/org/reply-queued.ts > queuedUnread': 'a line it cannot place leaves his messages with no answer unread; one with any answer was read by the node, as sawMessage reads it',
  'src/core/org/reply-queued.ts > sessionsOn': 'picks whose queues a write looks into: a message with any answer was read by the node, so no line of it waits',
  'src/core/org/reply-queued.ts > surelyWaiting': 'as queuedUnread, for the lines certainly waiting: one with any answer was read by the node, unless its CLI took the line after that turn ended',
  'src/core/org/thread-requests-said.ts > fileOldSlot': 'an old answer that stands only in its slot is filed as the reply it is, so a correction can name it; holding words are left where they are (isTold), and it decides nothing about his being owed one',
  'src/core/org/thread-requests-also.ts > asTurnRead': 'a message with any answer was read by the node: holding words are proof of it',
  'src/core/org/thread-answer-ack.ts > legacyReadMarks': 'an old known mark gives read times to the answers it covered; the held fact is asked when reading (ackAnswerOn)',
  'src/core/org/thread-answer-off.ts > carryAnswer': 'one message from two copies keeps the answer either holds, holding marks and all',
  'src/core/org/threads-store.ts > splitThread': 'whether the message an agent took out kept a reply at all, holding words too: the call says when the one it shared stayed behind',
  'src/core/org/thread-answer-off.ts > normalizedAnswerOff': 'the stored shape of a mark that took a reply off',
  'src/core/org/thread-answer-refs.ts > expandAnswerRefs': 'the database reads an answer back whole, holding marks and all',
  'src/core/org/thread-answer-refs.ts > storedMessages': 'the database keeps an answer by reference, holding marks and all',
  'src/core/org/thread-answers.ts > pendingBySession': 'which messages still wait for the chat\'s whole reply to be read: a holding part is a part, which the whole reply never replaces',
  'src/core/org/thread-answers.ts > resolveOnce': 'the same: the chat\'s whole reply is read only for messages with no answer',
  'src/core/org/thread-answers.ts > rowsFromFor': 'how far back the chat is read: only for messages with no answer, as resolveOnce reads them; a holding part is never replaced by the whole reply',
  'src/core/org/thread-answers.ts > messagesReadFrom': 'which messages are matched to rows: one with any answer only holds its own row there, holding words included',
  'src/core/org/thread-capture.ts > threadsTidyOf': 'he reacted to what the node said: holding words are words he could react to',
  'web/src/components/org/sent-on.ts > sentOnSince': 'whether his new message has any reply yet, holding words too: with one, the card is its task\'s doing again, not one he just sent on',
  'src/core/org/thread-reminded.ts > hasWords': 'whether the node wrote anything after his message, holding words too: which sentence the reminder says of a message the status rule already named as waiting (waitsOnNode)',
  'src/core/org/thread-reply-standing.ts > replyStanding': 'the time of the node\'s newest word for "his last message has a reply": cardView and threadOverdue add the held fact beside it',
  'src/core/org/thread-reply-view.ts > mayHaveHost': 'whether some answer was written with the summary, before summaryHost is asked: holding words too, as summaryHost reads them',
  'src/core/org/thread-reply-view.ts > replyDescription': 'the newest words the node said, as the description candidate; cardView keeps a holding part out of the entries',
  'src/core/org/thread-reply-view.ts > saysDescription': 'whether an answer is the description, by the record of the two: cardView has left holding parts out',
  'src/core/org/thread-reply-view.ts > summaryHost': 'which answer the summary is, by its words: holding words too (one reply is one thing); whether a question is owed is not its call',
  'src/core/org/thread-settle-run.ts > newestAnswerAt': 'the time of the newest thing the node said, for the sweep\'s bound',
  'src/core/org/thread-settle.ts > settleVerdict': 'the settled rule reads the exchanges after waitsOnHim, which keeps every card with a held question',
  'src/core/org/thread-view.ts > newsAt': 'the time of the newest thing on the card',
  'src/core/org/thread-view.ts > summaryOwed': 'an answer newer than the summary, for a summary gone stale',
  'src/core/org/thread-view.ts > supersededBySummary': 'whether a summary covers an answer: holding words are words a summary may cover',
  'src/core/org/threads-model.ts > afterAllSaid': 'his message came after everything the node said, holding words included',
  'src/core/org/threads-model.ts > markSeen': 'a read mark on what the node said',
  'src/core/org/threads-model.ts > nodeWordOf': 'the node\'s newest word before a message, for his reaction to it',
  'src/core/org/threads-model.ts > normalizeMessage': 'the stored shape of an answer',
  'src/core/org/thread-open-tags.ts > cleanMessage': 'the stored words of an answer, a raw opening tag taken off on read',
  'src/core/org/thread-settle.ts > actAwaitsReply': 'whether his act has any reply yet, holding words too: its turn ran',
  'src/core/org/thread-settle-run.ts > actsWaitedOut': 'his act with no reply of any kind, holding words too: a card with one settles at its turn end or by its reply (QA r33)',
  'src/core/org/thread-settle-run.ts > touchedSince': 'whether his act has any reply yet, holding words too: its turn ran, so its card settles at that turn end',
  'src/core/org/threads-model.ts > recordReaction': 'read marks on what the node said before his reaction',
  'src/core/org/thread-ack-undo.ts > unreadAgain': 'a card that ended and opens again keeps the read time of each answer he did not bring back, holding words too: a mark kept, whether they answer him is not its call',
  'src/core/org/thread-answer-ack.ts > ackAsMarks': 'his Acknowledge of the whole card, which reads holding words too (exchangesOf beforeAck), as a mark on each answer a merge moves',
  'src/core/org/threads-model.ts > knownAsReceipts': 'an old known mark gives read times to the answers it covered; holding words with real words are left to his own act there (heldForHisAct), and the held fact is asked when reading',
  'src/core/org/threads-model.ts > withoutErrorAnswer': 'an engine error kept as an answer comes off',
  'src/core/org/turn-queued.ts > queuedOnThreads': 'a message with any answer, holding words included, was taken by the CLI: never one its queue holds back nor one he took back unanswered',
  'src/core/org/turn-queued.ts > hasOpenAsk': 'whether a queue can hold one of the thread\'s messages back: one with any answer, holding words included, was taken by the CLI',
  'src/core/sessions/status-threads.ts > answersHeWroteAfter': 'answers he could have read: holding words are words he could read',
  'web/src/components/org/ack-stay-draw.ts > withoutHisWords': 'asks only whether his words filed by his press (a Follow up, his choice) have any answer yet: one that has words on it, holding words included, is news for him, drawn',
  'web/src/components/org/ack-stay-draw.ts > hisActSince': 'asks only whether a message new on the card since the stay has any answer yet: his words with nothing under them are his own act, which ends the stay; any words of the node under them, holding words too, are news read by the rules below',
  'web/src/components/org/ack-stay-draw.ts > boxNews': 'compares a greyed box\'s stored answer at his press and now, for news on that box: holding words that changed are news on it too',
  'src/core/org/thread-card-boxes.ts > historyOf': 'whether an answer there already says the earlier note: holding words that say it say it too',
  'src/core/org/request-groups.ts > hasWords': 'which Request a line of his is drawn in: words of the node filed under it, holding words too, keep it a Request of its own; it says nothing of whether it is answered',
  'web/src/components/org/thread-triage.ts > awaitsTriage': 'the node said something since: the card is no longer pending triage',
}

describe('every reader of a message\'s answer in the thread code asks the held fact or says why it need not', () => {
  it('found from the source, by function', () => {
    const all = readers()
    const plain = [...all].filter(([, held]) => !held).map(([k]) => k).sort()
    expect(plain.filter((k) => !NOT_OWED[k]), 'a new reader of m.answer: ask heldOpen/waitsForAnswer/isInterim there, or list it with why').toEqual([])
    expect(Object.keys(NOT_OWED).filter((k) => !plain.includes(k)), 'listed but no longer a plain reader: take it off').toEqual([])
    // The readers that ask the held fact, found the same way (at least the rule's own readers).
    expect([...all].filter(([, held]) => held).map(([k]) => k)).toEqual(expect.arrayContaining([
      'src/core/org/thread-view.ts > cardView', 'src/core/org/thread-view.ts > overdueBy',
    ]))
    for (const why of Object.values(NOT_OWED)) expect(why.length).toBeGreaterThan(20)
  })

  it('the scan finds a reader however it is written', () => {
    for (const s of ['if (!m.answer) return', 'xs.some((m) => !!m.answer)', 'const t = m.answer?.text', 'if (m.answer) n++', 'm.answer && go()', 'return m.answer ? 1 : 0', 'const w = x.answer ?? x.opener', 'for (const m of ms) if (!m.answer) n++']) expect(PRESENCE.test(s), s).toBe(true)
    for (const s of ['m.answer.at', 'const { answer } = m', 'm.answer?.at']) expect(PRESENCE.test(s), s).toBe(false)
  })
})

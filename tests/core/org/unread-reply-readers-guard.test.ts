/**
 * Guard (threads_reply_is_card, 2026-12-03: a reply with words for him under a working or waiting
 * line was holding words, so every reader kept its card out of his sight): "a reply for him he has
 * not read" is ONE predicate (thread-answer-facts.ts unreadReplyOf, answerForHim; thread-view.ts
 * hasUnreadReply, unreadReplyAbove), and every reader that decides whether a card is in his sight,
 * counted, or has an Acknowledge asks it.
 *
 * Read from the source, never from a list of today's callers alone:
 *  1. Every function in the thread code that reads the holding fact (isInterim, heldOpen, the answer's
 *     own `.interim`, hasOwnAnswer; threads_holding_ack, 2026-12-08: words he can read under a
 *     holding line are readableWords, the predicate answerForHim reads) is found
 *     by the function it is in. Each either asks the predicate in that function, or is listed below
 *     with why its decision is not "is this in his sight" (the node still owes the answer, the
 *     writer, a snooze's end, the drawing of a held row whose key asks it). A new one fails here
 *     until it is one or the other.
 *  2. The readers that decide sight, the count, the group and the keys are named, and each asks it.
 *  3. Every function on the server or the web that decides where a card is drawn or what word it
 *     reads (the group's word or dot, the Acknowledged gate, a task's thread state, v1 `shown` and
 *     `counted`) is found by what it reads, and asks the predicate itself or through a function that
 *     does (found the same way, to a fixed point), or is listed with why (review r1, S4: the Board
 *     chip and the Acknowledged gate decided without it). The Acknowledged gate must ask it directly:
 *     a card that reads its word from the rule can still draw nothing under it (review r1, S1).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}
/** The code that keeps or draws threads and his messages, the v1 thread routes and the pushes (they read answers too). */
const THREAD_CODE = /^(src\/core\/org\/|src\/ops\/org-|src\/core\/sessions\/status-|web\/src\/components\/org\/|src\/web\/routes\/org-threads-v1\.ts$|src\/core\/push\/)/
/** Where a card's place or word is decided: the thread code, its v1 routes, the Board's thread chip, the web's status prediction. */
const DECIDING_CODE = /^(src\/core\/org\/|src\/ops\/org-|src\/core\/sessions\/status-|src\/core\/user-status|src\/web\/routes\/org-threads|web\/src\/components\/org\/|web\/src\/components\/board\/kanban\/|web\/src\/hooks\/status-prediction)/
const FACTS = 'src/core/org/thread-answer-facts.ts'
const SOURCES = [...walk('src'), ...walk('web/src')]
const FILES = SOURCES.filter((f) => THREAD_CODE.test(f) && f !== FACTS)
/** Comments out, each column kept (a comment's end never pulls a brace to the line's start). */
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/^\s*\/\/.*$/gm, '')

/**
 * The holding fact, however it is asked: its helpers, the answer's own field (`.interim`, `['interim']`,
 * or taken out of it, `const { interim } = a`, `{ text, interim: held } = x.answer`), or "a real answer
 * of its own" (threads_holding_ack, 2026-12-08), or the held words still owed (answered-since.ts heldOwed).
 */
const HOLD = /\b(?:isInterim|heldOpen|hasOwnAnswer|heldOwed)\b|\.interim\b|\[\s*['"`]interim['"`]\s*\]|\{\s*(?:\.\.\.)?(?:[\w$]+(?:\s*:\s*[\w$]+)?(?:\s*=\s*[^,}]+)?\s*,\s*)*interim\b(?:\s*:\s*[\w$]+)?(?:\s*=\s*[^,}]+)?\s*(?:,[^}]*)?\}\s*=(?!=)/
const UNREAD = /\b(?:unreadReplyOf|answerForHim|hasUnreadReply|unreadReplyAbove|readableWords)\b/
const DECL = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*[:=])/
const NEXT_DECL = /^(?:export )?(?:async )?(?:function\s+\w+|const\s+\w+\s*[:=]|interface\b|type\b)/

/** `file > function` -> that function's code. */
function functions(f: string): Map<string, string> {
  const lines = code(f).split('\n')
  const out = new Map<string, string>()
  lines.forEach((line, i) => {
    const m = DECL.exec(line)
    if (!m) return
    let end = lines.length
    // It ends at a line that only closes it (a props type's `}) {` is no end), or where the next one starts.
    for (let k = i + 1; k < lines.length; k++) if (/^\}[;)]*\s*$/.test(lines[k]!)) { end = k + 1; break } else if (NEXT_DECL.test(lines[k]!)) { end = k; break }
    out.set(`${f} > ${m[1] ?? m[2]}`, lines.slice(i, end).join('\n'))
  })
  return out
}
const ALL = new Map(FILES.flatMap((f) => [...functions(f)]))
const DECIDING = new Map(SOURCES.filter((f) => DECIDING_CODE.test(f) && f !== FACTS).flatMap((f) => [...functions(f)]))

/** Readers of the holding fact whose decision is not his sight, each with why. */
const NOT_SIGHT: Record<string, string> = {
  'src/core/org/one-reply.ts > oneReplyOf': 'which answers are one reply (exchangesOf joins them): holding words and a result are never one reply; whether the joined exchange is unread for him stays the view\'s (exchangesOf known, unreadReplyOf)',
  'src/web/routes/org-threads-v1.ts > replacedHolds': 'the v1 mark of answers that are history (hold_replaced): a corrected answer that is holding words is left unmarked so the phone keeps its question owed, as heldOpen does; what is unread for him stays the view\'s',
  'src/core/org/thread-requests.ts > answerSays': 'threads_requests storage: the kind a reply is stored with (holding words or the result); what he sees is the request status rule, which reads acts, never this fact',
  'src/core/org/thread-requests.ts > oldAnswerSays': 'the same for a slot stored before replies had numbers: the kind it is stored with, as answerSays',
  'src/core/org/thread-requests-replies.ts > fileReplies': 'threads_reply_said storage: holding words a result line could not place keep the rule\'s kind (answerSays); the kind a reply is stored with, as answerSays',
  'src/core/org/card-face.ts > hisRowsOnCard': 'the card read: the rows of his the card draws (held rows too) are given to the check, which decides nothing of his sight',
  'src/core/org/reply-part.ts > partMessageIds': 'the writer\'s rule (partAnswers) and the live card\'s (liveAnswers): which messages a turn\'s part is filed under',
  'src/core/org/thread-answered-readable.ts > readableOn': 'the answered-with-nothing-to-read rule: holding words are not something to read, so a write may not leave the card answered on them alone; it decides what the card holds, never what is unread for him',
  'src/core/org/thread-return.ts > owedSinceAsk': 'the rule that his words since a decision have their answer before the node asks there again (threads_answer_before_ask): holding words are no answer there; a write check, never what he sees',
  'src/core/org/thread-answer-write.ts > setAnswers': 'the writer: whether a result may fill a held answer',
  'src/core/org/thread-answer-write.ts > whyKept': 'the writer: why fileAnswer kept a message as it was, by fileAnswer\'s own checks, for the store\'s skip log; it decides nothing of his sight',
  'src/core/org/thread-answer-earlier.ts > fullAnswer': 'the owed rule (filing): whether an answer reads on its own, so a full answer is filed under every earlier message of his still owed one; it decides where an answer is filed, never what is unread for him',
  'src/core/org/thread-answer-write.ts > earlierTurnAnswer': 'the writer: whether an answer an earlier turn filed gives way to a part',
  'src/core/org/thread-answer-write.ts > beforeOwnReply': 'the turn\'s end: the node as it stood before the chat\'s read filed this turn\'s own whole reply (holding words stay), read to file its lines, never what he sees',
  'src/core/org/thread-answer-write.ts > sameEndPart': 'the writer: whether one end\'s part is already filed on the thread (holding or not, as it was filed)',
  'src/core/org/thread-answer-write.ts > replacesAnswer': 'the writer: whether a new answer takes a stored one\'s place (holding words give way to a result)',
  'src/core/org/thread-view.ts > exchangesOfNow': 'each exchange\'s read state: holding words filed before threads_holding_ack came on are read (heldBeforeSwitch); unreadReplyOf reads that `known`',
  'src/core/org/thread-answer-ack.ts > ackOwedState': 'the state after his press: Waiting when only a hand-off\'s result is owed, which the press itself already read',
  'src/core/org/thread-card-entries.ts > cardEntriesOf': 'holding words are never an entry: the card draws them as the held row, whose key asks unreadReplyOf',
  'src/core/org/thread-done-kind.ts > doneKind': 'a card that owes an answer never reads finished',
  'src/core/org/thread-done-kind.ts > owesAnswer': 'the node still owes his question its answer',
  'src/core/org/answered-since.ts > heldOwed': 'holding words the node still owes, less those it answered past after his last message: the reminder\'s and the close\'s, never his sight',
  'src/core/org/answered-since.ts > owesNothingSince': 'a thread that owes nothing: the reminder skips it, never his sight',
  'src/core/sessions/status-thread-pick.ts > resultDue': 'the node owes a handed question its result now that its tasks stopped: which threads the status question asks first, never his sight',
  'src/core/org/thread-ended.ts > hisOpenWords': 'his question is still open: owed, so never closed by itself',
  'src/core/org/thread-handed-on.ts > heldAfterHandOff': 'the writer: which replies under his quoted messages a moving hand-off holds (one already holding is left as it is)',
  'src/core/org/thread-handed-result.ts > handedFills': 'the writer: which held questions the result of their request fills',
  'src/core/org/thread-handed-settle.ts > settledFillsOf': 'the writer: which settled held questions a result standing there fills',
  'src/core/org/thread-handed-settle.ts > versionOf': 'the version key of the threads with a hand-off row, read again only when it moved: never his sight',
  'src/core/org/thread-handed-result.ts > heldAsks': 'the writer: which request records a result filed on the node is checked against',
  'src/core/org/thread-handed-result.ts > withResultOf': 'the writer: which held requests a result filed in this turn is the result of',
  'src/core/org/thread-wip-left.ts > wipLeftDue': 'whether the node is told that nobody works on it: what he has not read there is no wip by the status it asks first (status5Of)',
  'src/core/org/thread-recheck.ts > threadRecheckBody': 'the reminder quotes the held words to the node: its clock runs as before',
  'src/core/org/thread-owed.ts > owedQuestions': 'a held question is owed: the read counts it and every close that names his question is refused while it waits, so its unread words stay',
  'src/core/org/thread-settle.ts > waitsOnHim': 'a held question is owed: the settle rule never closes the card, so its unread words stay',
  'src/core/org/thread-view.ts > cardView': 'the held rows (`waiting`): drawn with their own key, which asks unreadReplyOf',
  'src/core/org/thread-view.ts > hasThreadNews': 'a result after his reaction (reopens a card closed by reaction, places an acknowledged one): holding words are no result; his sight of them is shownToHim\'s hasUnreadReply',
  'src/core/org/thread-view.ts > newsSince': 'a snooze ends on news: holding words never end one (a card he snoozed stays snoozed)',
  'src/core/org/thread-hand-quote.ts > quoteSettleDecision': 'a quoted hand-off moves at the turn end unless a whole answer is under his quoted words: holding words never stop it',
  'src/core/org/still-waits.ts > stillWaits': 'whether a result answered past a message (a box foot\'s words, the result_since mark), never what reads as unread',
  'src/core/org/still-waits.ts > nodeWroteSince': 'whether the node wrote anything on the card after his question, read or not, so the card\'s top line does not say the question still waits (thread-view.ts toldOverdue); never what reads as unread',
  'src/core/org/thread-view.ts > overdueBy': 'the reply clock of a held question runs as before (threadOverdue and toldOverdue both read it here)',
  'src/core/org/thread-view.ts > summaryUnreadNow': 'a summary that is holding words is no news of its own; whether he has words to read under them is unreadReplyOf\'s, asked by hasUnreadReply',
  'src/core/org/thread-view.ts > unreactedAnswers': 'the count of results waiting on his reaction, read by the prompt',
  'src/core/org/threads-model.ts > updateThread': 'the writer: a summary fills a held answer',
  'src/ops/org-answer-shapes.ts > messageView': 'the op\'s shape marks holding words as such',
  'web/src/components/org/thread-exchange.tsx > Exchange': 'the conversation draws holding words as holding words',
  'web/src/components/org/thread-card-ack.ts > cardDrawn': 'hands the held rows to the entries, whose key asks unreadReplyOf (the card, OrgThreads.tsx ThreadCard, draws them through it)',
  'web/src/components/org/thread-card-ack.ts > unboxedOffer': 'picks the held rows a card without boxes draws (as ThreadCard hands them); each row\'s key is holdAckDrawn, which asks unreadReplyOf',
}

/** The readers that decide his sight, the count, the group and the keys: each asks the predicate. */
const SIGHT = [
  'src/core/org/thread-view.ts > shownToHim',
  // listedAbove reads it through aboveOn, ABOVE_REASONS (reply_unread) and unreadReplyLists, checked below.
  'src/core/org/thread-view.ts > unreadReplies',
  'src/core/org/thread-view.ts > forHimInList',
  'src/core/org/thread-groups.ts > threadGroupWhy',
  'src/core/org/thread-answer-ack.ts > ackAnswerOn',
  'src/core/org/thread-answer-ack.ts > cardSeenOf',
  'web/src/components/org/thread-card-ack.ts > holdAckDrawn',
  'web/src/components/org/PoppedThreadCard.tsx > PoppedThreadCard',
]

describe('a reply for him he has not read: one predicate, every reader', () => {
  it('every reader of the holding fact asks the predicate, or says why its decision is not his sight', () => {
    const loose: string[] = []
    for (const [key, body] of ALL) {
      if (!HOLD.test(body) || UNREAD.test(body) || NOT_SIGHT[key]) continue
      loose.push(key)
    }
    expect(loose, 'ask unreadReplyOf (thread-answer-facts.ts) or hasUnreadReply (thread-view.ts), or list it in NOT_SIGHT with why').toEqual([])
  })

  it('each reader listed as not deciding sight still reads the holding fact and still exists', () => {
    for (const key of Object.keys(NOT_SIGHT)) {
      expect(ALL.has(key), `${key} is gone: take it off the list`).toBe(true)
      expect(HOLD.test(ALL.get(key)!), `${key} no longer reads the holding fact: take it off the list`).toBe(true)
    }
  })

  it('listedAbove asks it through the one table of reasons (thread-view.ts ABOVE_REASONS reply_unread)', () => {
    const view = code('src/core/org/thread-view.ts')
    expect(ALL.get('src/core/org/thread-view.ts > listedAbove')).toMatch(/\baboveOn\(/)
    expect(/reply_unread:\s*\{[\s\S]*?on:[^\n]*\bunreadReplyLists\(/.test(view), 'ABOVE_REASONS.reply_unread lists by unreadReplyLists').toBe(true)
    expect(ALL.get('src/core/org/thread-view.ts > unreadReplyLists')).toMatch(/\bunreadReplies\(/)
  })

  it('every reader of his sight, the count, the group and the keys asks it', () => {
    for (const key of SIGHT) {
      expect(ALL.has(key), `${key} not found`).toBe(true)
      expect(UNREAD.test(ALL.get(key)!), `${key} decides his sight without the predicate`).toBe(true)
    }
  })

  it('the holding fact is found however it is read, a destructured field too', () => {
    for (const line of ['const { interim } = a', 'const { text, interim: held } = x.answer', 'const { interim = false, at } = answer', "if (a['interim']) return", 'if (x.answer?.interim) go()']) expect(HOLD.test(line), line).toBe(true)
    for (const line of ['type A = { text: string; interim?: boolean }', 'const interimCount = 3', 'if (a == b) {}']) expect(HOLD.test(line), line).toBe(false)
  })

  it('words he can read are one predicate (hasNodeWords, through readableWords): answerForHim asks it, every box\'s time line asks it, and the box row draws no time line of its own', () => {
    const facts = code(FACTS)
    expect(/export function answerForHim[\s\S]*?\n\}/.exec(facts)?.[0]).toMatch(/\breadableWords\(/)
    // threads_holding_ack in force: words of any length are words (2026-12-08, one rule), no measured cut.
    const readable = /export function readableWords[\s\S]*?\n\}/.exec(facts)?.[0]
    expect(readable).toMatch(/\bhasNodeWords\(/)
    expect(readable).not.toMatch(/\bbareHold\(/)
    const model = 'web/src/components/org/thread-card-boxes-model.ts'
    const foot = ALL.get(`${model} > boxFootOf`)
    expect(foot, 'the one helper of a box\'s time line: "No answer yet" only with no words').toMatch(/\bhasNodeWords\(/)
    expect(foot).not.toMatch(/\b(?:readableWords|bareHold)\(/)
    const row = ALL.get('web/src/components/org/thread-card-boxes.tsx > CardBoxRow')!
    expect(row).toMatch(/\bboxFootOf\(/)
    expect(row).not.toMatch(/No answer yet|Still working|Still waiting/)
  })

  it('the predicate is read in one place: no other file reads `part` with `interim` to decide it', () => {
    const own: string[] = []
    for (const f of FILES) if (/\.part\b[^\n]*\.interim\b|\.interim\b[^\n]*\.part\b/.test(code(f)) && /BARE_HOLD|\.length\s*[<>]=?\s*\d{2,}/.test(code(f))) own.push(f)
    expect(own).toEqual([])
  })
})

/** Reading these decides where a card is drawn or what word it reads. */
const PLACE = /\bgroupLabel\(|\bGROUP_DOT\[|\bthreadStateOf\(|^\s*(?:shown|counted):|\bshown_count\b/m
/** Reading these decides whether the card draws what he has acknowledged (the Acknowledged gate). */
const KNOWN_GATE = /\b(?:isKnown|knownHere|inAcknowledged)\(/
/** The word a card drawn for an unread reply keeps (threadGroupWhy's `stands`): reading it is asking the rule. */
const ASKS_DIRECTLY = new RegExp(`${UNREAD.source}|\\.stands\\b`)

/** Every function that asks the predicate, directly or by calling one that does, to a fixed point. */
/** The functions a body calls by name, read once a body: a pattern built for each name on each body took 40 s of CPU. */
const CALLED = new Map<string, readonly string[]>()
function called(body: string): readonly string[] {
  let names = CALLED.get(body)
  if (!names) CALLED.set(body, names = [...new Set([...body.matchAll(/\b(\w+)\(/g)].map((m) => m[1]!))])
  return names
}
function askers(): Set<string> {
  const byName = new Map<string, string[]>()
  for (const [key, body] of DECIDING) { const name = key.split(' > ')[1]!; byName.set(name, [...(byName.get(name) ?? []), body]) }
  const asks = new Set<string>()
  for (const [name, bodies] of byName) if (bodies.some((b) => ASKS_DIRECTLY.test(b))) asks.add(name)
  for (let grew = true; grew;) {
    grew = false
    for (const [name, bodies] of byName) {
      if (asks.has(name)) continue
      if (bodies.some((b) => called(b).some((a) => asks.has(a)))) { asks.add(name); grew = true }
    }
  }
  return asks
}
const ASKERS = askers()
const asksRule = (body: string) => ASKS_DIRECTLY.test(body) || called(body).some((a) => ASKERS.has(a))

/** Deciders of a card's place or word that rightly do not ask the predicate, each with why. */
const NOT_DECIDING: Record<string, string> = {
  'src/core/org/thread-groups.ts > groupLabel': 'the word of a group: its caller names the group (threadGroupWhy, or its `stands`)',
  'web/src/components/org/thread-badge.ts > groupBadge': 'the word and dot of a group: its caller names the group (threadBadge after threadGroupWhy, or a light chat card its own part state)',
  'web/src/components/org/hold-order.ts > usePointerHold': 'the rows held in place under the pointer: its `shown` is its own list, not his sight',
  'web/src/components/org/thread-went.ts > wentOf': 'the words "Moved to <group>" a card the node moved says while it stays: the group it went to, from the groups the list draws',
  'web/src/components/org/OrgThreadsByState.tsx > MoveNote': 'the line "Moved to <group>": the group a card went to, from the groups it is given',
  'web/src/components/org/gone-stay.ts > goneState': 'the state word of a card another\'s write took, by the served status, else the group it was closed or snoozed into',
  'web/src/components/org/gone-stay.ts > goneWords': 'the words of a card another\'s write closed, while it stays greyed: where it went (Done, or Closed while Done is not drawn), by the same doneGroupShown reading the grouping uses (goneGroup)',
  'web/src/components/org/OrgThreadsByState.tsx > OrgThreadsByState': 'the fold heads name the groups of the lists it is given (groupThreads, which asks the rule)',
}
/** Readers of the Acknowledged gate that rightly do not ask it, each with why. */
const NOT_GATE: Record<string, string> = {
  'src/core/org/thread-known.ts > isKnown': 'the Acknowledged fact itself',
  'src/core/org/thread-wait-time.ts > workGoesOn': 'whether a wait of the session gets a time, or ends, not what a card draws: words he has not read keep it his, asked of threadStatus by its reader (waitsUntimed)',
  'src/core/org/thread-requests.ts > openThreadStatus': 'a request status by where the thread stands: his Acknowledge read it (Done) unless the node placed it in Waiting or Working; no card is drawn from it',
  'src/core/org/thread-known.ts > inAcknowledged': 'the Acknowledged fact itself: not placed yet',
  'src/core/org/thread-known.ts > knownStep': 'the step his Acknowledge moves a card along: the writer',
  'src/core/org/thread-known.ts > ackCardLine': 'the card\'s "Acknowledged" line; its card (OrgThreads.tsx ThreadCard) draws it only with no reply after his Acknowledge',
  'src/core/org/thread-groups.ts > stateGroupWhy': 'the group by state alone, under threadGroupWhy, which asks the rule over it',
  'src/core/org/thread-ended.ts > heldWhy': 'why a card stays open: an unread reply keeps it open too',
  'src/core/org/thread-ack.ts > nodePlaced': 'the node placing a card after his Acknowledge: the node\'s move, not what he sees',
  'src/core/org/thread-ack.ts > ackOpenTasks': 'the tasks a card he acknowledged waits on, for the node\'s placing',
  'src/core/org/thread-ack.ts > withAwaits': 'what holds a card he acknowledged, written on it for its line',
  'src/core/org/thread-ack.ts > dueAt': 'when the 10-minute rule places a card he acknowledged',
  'src/core/org/threads-store.ts > patchThread': 'the writer of his and the node\'s moves',
  'src/core/org/threads-model.ts > refuseOwedKnownClose': 'refuses a node\'s close of a card he acknowledged that still owes him an answer: a write check, never what he sees',
  'src/core/org/thread-known.ts > resultOver': 'the fact that a result he acknowledged is over: its readers ask the rule over it (threadGroupWhy, threadStatus: read comes before done)',
  'src/core/org/thread-status5.ts > nodeStands': 'where the work stands when nothing waits on him: threadStatus asks what he has not read first',
  'web/src/components/org/OrgThreads.tsx > knownHere': 'the gate\'s shape; its one caller (ThreadCard) qualifies it by hasUnreadReply',
}

describe('every decider of a card\'s place and word asks the one predicate (review r1, S4)', () => {
  it('found from the source: each asks it, itself or through a function that does, or says why not', () => {
    const loose: string[] = []
    for (const [key, body] of DECIDING) if (PLACE.test(body) && !asksRule(body) && !NOT_DECIDING[key]) loose.push(key)
    expect(loose, 'ask threadGroupWhy / threadBadge (or read `stands`), hasUnreadReply or unreadReplyOf, or list it in NOT_DECIDING with why').toEqual([])
  })

  it('the Acknowledged gate asks it directly: a reply after his Acknowledge is drawn with its own key', () => {
    const loose: string[] = []
    for (const [key, body] of DECIDING) if (KNOWN_GATE.test(body) && !ASKS_DIRECTLY.test(body) && !NOT_GATE[key]) loose.push(key)
    expect(loose, 'ask hasUnreadReply (thread-view.ts) where the Acknowledged fact decides what a card draws, or list it in NOT_GATE with why').toEqual([])
  })

  it('each listed one still exists and still reads what put it on the list', () => {
    for (const [key, why] of Object.entries(NOT_DECIDING)) { expect(DECIDING.has(key), `${key} is gone`).toBe(true); expect(PLACE.test(DECIDING.get(key)!), `${key}: ${why}`).toBe(true) }
    for (const [key, why] of Object.entries(NOT_GATE)) { expect(DECIDING.has(key), `${key} is gone`).toBe(true); expect(KNOWN_GATE.test(DECIDING.get(key)!), `${key}: ${why}`).toBe(true) }
  })

  it('the rule\'s own entry points are found as asking it (so the fixed point is not empty)', () => {
    for (const name of ['threadGroupWhy', 'threadGroupOf', 'groupThreads', 'threadsForHim', 'threadCounts', 'threadBadge', 'threadStateOf', 'shownToHim', 'listedForHim']) expect(ASKERS.has(name), name).toBe(true)
  })
})

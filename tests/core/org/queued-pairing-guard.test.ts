/**
 * Guard, the class: every reader that pairs a node turn's words with his thread messages agrees on
 * which messages the turn took, and asks it per message (src/core/org/reply-queued.ts).
 *
 * The defect (2026-12-05, a replay on the fake CLI): three questions of his on one thread, two typed
 * while the first turn ran. The fence was per thread: the line still queued for the second question
 * fenced the FIRST out too, so the first turn's answer was filed under nothing and the turn's read
 * mark did not move. The next turn had no start, its answer went under the oldest question, and the
 * last two shared the last answer (q1 got a2, q2 and q3 got a3).
 *
 * Read from the source: each pairing function (one that decides which of his messages a turn's words
 * answer, or which ones a turn read) is listed with every place that calls it, and how many times
 * each calls it (review 2026-12-05 round 2, R2-S3: a second call inside a listed function passed);
 * a new caller or call, or a new reader of the threads hint on queue rows, fails until it is placed here. No reader may fence a
 * whole thread for one queued line. The pure rule is checked on three and on five queued questions.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fenceTurn, queuedUnread, unreadComputationsForTesting, type QueuedLine } from '../../../src/core/org/reply-queued.js'
import { inReplyTurn } from '../../../src/core/org/thread-question.js'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'

const ROOT = path.resolve(__dirname, '../../..')

function walkTree(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walkTree(rel, out) } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}

// The tree and each file's code are read once for this file's tests (2026-12-11: every caller list
// walked and re-read all of src/ and web/src/, about 2,000 files, 30 to 47 s in one synchronous stretch).
const walked = new Map<string, string[]>()
const walk = (dir: string): string[] => {
  if (!walked.has(dir)) walked.set(dir, walkTree(dir))
  return [...walked.get(dir)!]
}

/** Comments, imports and re-exports out, line breaks kept, so a line number still names its function. */
const codeOf = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ''))
  .replace(/^\s*\/\/.*$/gm, '')
  // One import or re-export at a time (a file with no semicolons must not lose the code after it).
  .replace(/^(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s*from\s*'[^']*';?/gm, (c) => c.replace(/[^\n]/g, ''))
  .replace(/^(?:import|export)\b[^;\n]*\bfrom\s*'[^']*';?/gm, (c) => c.replace(/[^\n]/g, ''))
const codes = new Map<string, string>()
const code = (f: string): string => {
  let c = codes.get(f)
  if (c === undefined) codes.set(f, (c = codeOf(f)))
  return c
}

const SOURCES = () => [...walk('src'), ...walk('web/src')]

/**
 * `file > function` of every use of `name` outside its own definition, with ` x<n>` when that
 * function calls it more than once (`name(`; a use that only names it, an import or a property,
 * lists the function and counts no call).
 */
function callers(name: string): string[] {
  const n = new Map<string, number>()
  const use = new RegExp(String.raw`\b${name}\b`)
  const call = new RegExp(String.raw`(?<![.\w])${name}\(`, 'g')
  for (const f of SOURCES()) {
    const lines = code(f).split('\n')
    lines.forEach((line, i) => {
      if (!use.test(line) || new RegExp(String.raw`function ${name}\b`).test(line)) return
      let fn = '(top level)'
      for (let j = i; j >= 0; j--) {
        const m = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*=)/.exec(lines[j]!)
        if (m) { fn = m[1] ?? m[2]!; break }
      }
      const key = `${f} > ${fn}`
      n.set(key, (n.get(key) ?? 0) + (line.match(call)?.length ?? 0))
    })
  }
  return [...n].map(([c, k]) => (k > 1 ? `${c} x${k}` : c)).sort()
}

/** Each pairing function, and every place that calls it, with what it pairs. */
const PAIRING: Record<string, Record<string, string>> = {
  turnMessages: {
    'src/core/org/card-line-below.ts > linesForBelow': 'his messages of the turn on a card another task holds, read with sawMessage as the writer\'s own card reads them',
    'src/core/org/reply-card.ts > applyReplyCards': 'his messages of the turn a line with request="#57" is read by, with sawMessage: one still queued is none',
    'src/core/org/reply-card.ts > writeCards x2': 'his messages of the turn that go in one Request, and whether it read a question of his there before its lines are written (readHis), read with sawMessage',
    'src/core/org/reply-card-lines.ts > cardLines': 'the messages a hand-off line answers, read with sawMessage',
    'src/core/org/reply-part-answers.ts > partAnswers': 'the messages a part is filed under, with the saw predicate its caller hands it',
    'src/core/org/reply-part-answers.ts > outsideAnswer': 'the messages the words outside every card are filed under, with the saw predicate its caller hands it (sawMessage)',
    'src/core/org/thread-goes-on.ts > goesOnAsks': 'his chat message of the turn that a seen="yes" rests on, read with sawMessage: one still queued is none',
    'src/core/org/reply-part.ts > hisInTurn': 'whether the turn answered any message of the thread, with its caller\'s saw predicate',
    'src/core/org/reply-part.ts > owedBefore': 'how far the session read (the turn\'s newest message of his it saw), for the messages a full answer also goes under, with its caller\'s saw predicate',
    'src/core/org/reply-part.ts > partMessageIds': 'the messages a part is filed under, with the saw predicate its caller hands it',
    'src/core/org/reply-part.ts > pressesInTurn': 'whether the turn read only choices he pressed, with the saw predicate its caller hands it (sawMessage)',
  },
  // Whether a part fills holding words on its thread (QA r28, 2026-12-13): the store's only, read at the turn's end, when which
  // threads the turn's lines name is known; the live card keeps the fill while it streams (review r1, M2 and M3).
  heldFills: {
    'src/core/org/reply-part-answers.ts > partAnswers': 'the turn\'s end: a part on a thread where the turn answered none of his messages while one still owed an answer waits elsewhere with no line fills no holding words',
  },
  // The one rule of which messages a part goes under, the store's and the live card's (2026-12-10 review 2, F2).
  partMessageIds: {
    'src/core/org/reply-part-answers.ts > partAnswers': 'the messages a part is filed under, with the saw predicate its caller hands it',
    'web/src/components/org/card-live-thread.ts > liveAnswers': 'the messages the words being written go under on the live card, never one the session\'s queue still holds (the thread\'s `queued`)',
  },
  hisInTurn: {
    'src/core/org/reply-card-lines.ts > cardLines': 'whether a line\'s words are a reply to him, read with sawMessage',
  },
  partAnswers: { 'src/core/org/reply-part-answers.ts > filePartAnswers': 'the parts filed as answers, with the saw predicate reply-card.ts hands it (sawMessage)' },
  noteRead: {
    'src/core/org/reply-card.ts > applyReplyCards': 'the read mark the next turn starts after, moved only by messages sawMessage says the turn read',
    // Another function of the same name (a replica's note of a read), not this one.
    'src/providers/host-replica-core.ts > createHostReplica': 'a host replica\'s own noteRead, unrelated to thread messages (same name only)',
  },
  seenUpTo: { 'src/core/org/reply-card-lines.ts > cardLines': 'the newest message a card line saw, read with sawMessage' },
  owedMessage: { 'src/core/org/reply-card-stop.ts > check': 'the message the Stop check owes a line for, skipping his queued lines through queuedUnread' },
  listForQuestion: { 'src/core/sessions/status-thread-question.ts > threadQuestionOf': 'the status question\'s fence, with the queued lines its caller read' },
  // Every message up to the turn's end after the read mark, except the ones `turn.queued` names: his
  // messages still queued when the turn was read (reply-queued.ts fenceTurn; review 2026-12-05, S2).
  inReplyTurn: {
    'src/core/org/reply-queued.ts > fenceTurn': 'the fence itself: names only his queued messages inside the turn\'s window',
    'src/core/org/message-reactions.ts > newestRead': 'the emoji goes on his newest message the fenced turn read (applyReplyCards hands it on), never on one still queued',
    'src/core/org/message-reactions.ts > withReactions': 'only what the fenced turn read is said to ask for nothing more: one still queued waits for its own turn',
    'src/core/org/reply-card-apart.ts > apartRunOf': 'his tangent a line marks apart leaves only with the messages the fenced turn read: one still queued first, and none leaves',
    'src/core/org/reply-card-apart.ts > apartOutOf': 'an untitled kept-apart record names its card only for the fenced turn that read the message that left (review r27 M3)',
    'src/core/org/thread-question.ts > mergedState': 'a merge of a thread all of whose asks this reply answers: never one the fenced turn names as queued',
    'src/core/org/threads-model.ts > mergeThreads': 'a question the merging reply answers waits no more; one still queued waits, so the card stays at work',
    'src/core/org/threads-model.ts > waitingHere': 'a question on the kept card the merging reply answers keeps its time; one still queued reached the merged card at the merge',
    'src/core/org/threads-model.ts > arrived': 'a merged message this reply answered keeps its time: never one still queued',
  },
  replyTurnOf: {
    'src/core/org/reply-card-stop.ts > owedFrom': 'only where the turn owed a line starts (its `after`): the message still queued is left out per message (queuedUnread)',
    'src/core/org/reply-card.ts > applyReplyCards': 'the turn the lines are written for, fenced with the queue it read (fenceTurn)',
    'src/core/org/reply-card.ts > turnEndedWith x2': 'the turn its end hands on (for-now settle, the answered check), each fenced before it is read (fencedTurn x2)',
    'src/web/routes/org-threads-v1.ts > callerTurn': 'a thread_update of the session\'s own turn, fenced (fencedTurn)',
  },
}

/** The readers of the per-message rule. */
const QUEUED_READERS: Record<string, Record<string, string>> = {
  queuedLines: {
    'src/core/org/reply-card-stop.ts > check': 'the Stop check owes no line for a message still queued, and fences its trial merge\'s turn',
    'src/core/org/reply-queued.ts > fencedTurn': 'a turn fenced with the session\'s queue as it is now',
    'src/core/org/reply-card.ts > applyReplyCards': 'what the turn\'s end saw: its lines, its parts and its read mark',
    'src/core/sessions/status-thread-question.ts > threadQuestionFor': 'the status question\'s fence for each thread',
    'src/core/org/turn-queued.ts > queuedOnThreads': 'the live card\'s list of his messages still waiting per session, which the web skips (answeredByLive)',
    'src/core/org/reply-queued.ts > queuedOnCards x2': 'an answer on a card another task holds: the writer\'s queue and those his lines there went to',
    'src/core/org/reply-queued.ts > waitingForWrite': 'the writer\'s queue, for a write whose turn has not handed on what its end saw',
    'src/core/org/card-line-below.ts > linesForBelow': 'the writer\'s queue as its turn\'s end saw it, for its lines on cards another task holds',
    'src/core/org/reply-queued.ts > waitingRowIds': 'the rows not read yet, by id, for a thread_create for his chat (thread-explicit-open.ts): a host\'s held rows through it, and the queue\'s own rows whatever their hint names',
  },
  fenceTurn: {
    'src/core/org/reply-card.ts > applyReplyCards': 'the turn the reply\'s lines and merges are written for',
    'src/core/org/reply-queued.ts > fencedTurn': 'the same, with the queue and threads read now',
  },
  fencedTurn: {
    'src/core/org/reply-card.ts > turnEndedWith x2': 'the for-now settle\'s turn and the turn handed to the answered check',
    'src/web/routes/org-threads-v1.ts > callerTurn': 'a thread_update the node\'s own session makes during its turn',
  },
  queuedUnread: {
    'src/core/org/reply-card-stop.ts > check': 'owedMessage skips his queued lines',
    'src/core/org/reply-card-saw.ts > sawMessage': 'the one predicate every card-line pairing reads',
    'src/core/org/reply-queued.ts > fenceTurn': 'the turn\'s fence names the messages it says, inside the turn\'s window',
    'src/core/sessions/status-thread-question.ts > listForQuestion': 'the newest message the session read, per message',
  },
  // The live card's own reading: only what certainly waits (review 1206 livebox r1, F2); the fence above keeps "unsure waits".
  surelyQueued: {
    'src/core/org/reply-queued.ts > notRead': 'the card as the turn could read it: the unsure stay on it, or its words would go under an older question of his',
    'src/core/org/turn-queued.ts > queuedOnThreads': 'the session\'s lines certainly waiting, the unsure and the fence over every thread left out, for the live card',
  },
  surelyWaiting: {
    'src/core/org/reply-queued.ts > notRead': 'his messages the turn had certainly not read, so no answer of its own stands under them (thread-requests-also.ts asTurnRead)',
    'src/core/org/turn-queued.ts > queuedOnThreads': 'which of a thread\'s messages certainly wait in the queue, per message, for the live card',
  },
  // Whether the CLI took his message's row: the fence's own placement, never a second reading of the queue.
  queueFateOf: {
    'src/core/org/reply-part-answers.ts > heldBackAnswers': 'where the words of a thread read as still queued go: under a message the CLI took, as holding words when unsure, never under one still waiting',
  },
}

/**
 * Every send of his words that goes through the hints (prepareHintedSend, the one door that files
 * them), and how its queue row and its filed message share one id (review 2026-12-05, S1): the row
 * takes the id the message was filed under (`rowId`), the send names its own id for both
 * (`threadKey` = the row's `messageId`), the row is the reply's `delivery.queued`, or nothing is filed.
 * A path where they still differ is said, and read by words.
 */
const SENDS: Record<string, string> = {
  'src/core/hints/hint-send.ts > prepareQueuedHintedSend': 'rowId: sendMessageToSession queues the row under the id its own hint pass filed under',
  'src/core/hints/hint-send.ts > previewNextSendHints': 'a preview of the next message (What it reads): threads false, nothing is filed, never committed',
  'src/web/routes/session-chat.ts > registerSessionChatRpc': 'rowId: the console\'s chat send queues under it',
  'src/web/routes/quick-input-v1.ts > sendToTaskSession': 'rowId: the quick input queues under it',
  'src/web/routes/session-send-v1.ts > postSessionMessage': 'the phone\'s qm- id is both (threadKey and messageId); with none, rowId',
  'src/providers/daemon-connection.ts > BULK_FORWARD_FORBIDDEN': 'the companion relay\'s id is both (threadKey and messageId)',
  'src/core/org/thread-reply.ts > sendRepliesTimed': 'a reply from a card above: its row is the message\'s delivery.queued, matched by id',
  'src/core/org/thread-follow.ts > deliverMovedFollowUp': 'a follow-up moved to another node: its row takes the key it was filed under, unless that key is a chat row\'s id (then read by words)',
  'src/core/sessions/side-thread-manager.ts > framedAsk x2': 'a side thread\'s sends (a new one and a revived one): threads false, nothing is filed',
}

describe('every pairing of a turn\'s words with his messages reads the queue per message', () => {
  for (const [name, list] of Object.entries({ ...PAIRING, ...QUEUED_READERS })) {
    it(`every caller of ${name} is listed, with what it pairs`, () => {
      expect(callers(name)).toEqual(Object.keys(list).sort())
      for (const why of Object.values(list)) expect(why.length).toBeGreaterThan(20)
    })
  }

  it('every send through the hints is listed with how its row and its message share an id', () => {
    expect(callers('prepareHintedSend')).toEqual(Object.keys(SENDS).sort())
    for (const f of ['src/web/routes/session-chat.ts', 'src/web/routes/quick-input-v1.ts', 'src/web/routes/session-send-v1.ts']) expect(code(f), f).toMatch(/messageId: \w+\.rowId/)
    expect(code('src/core/session-message-queue.ts')).toMatch(/id: opts\?\.messageId \?\? outputMode\?\.rowId/)
    // A moved follow-up's row takes its key (R2-S2). A Retry that falls through keeps a fresh id
    // (tests/web/routes/session-send-retry.test.ts) and is read by words, placed only when one message can be it.
    expect(code('src/core/org/thread-follow.ts')).toMatch(/const own = isRowId\(input\.key\) \? \{\} : \{ messageId: input\.key \}/)
  })

  it('the card lines\' pairings all read the one predicate, sawMessage', () => {
    const lines = ['reply-card', 'reply-card-lines'].flatMap((f) => code(`src/core/org/${f}.ts`).split('\n'))
    const calls = lines.filter((l) => /\b(turnMessages|hisInTurn|filePartAnswers|noteRead)\(/.test(l))
    expect(calls.length).toBeGreaterThanOrEqual(4)
    for (const l of calls) expect(l, l.trim()).toMatch(/sawMessage\(t, m, (?:(?:x\.)?saw|readAll)\)/)
    expect(code('src/core/org/reply-card-saw.ts')).toMatch(/const sawMessage = \(t: OrgThread, m: ThreadMessage, saw: ReplySaw\): boolean => !queuedUnread\(t, saw\.queued, m\) && \(!!m\.answer \|\|/)
  })

  // 2026-12-27: the card lines asked the queue, a thread_update and a decision did not, and a line he added while the agent worked read as answered.
  it('every write asks which of his lines still wait in the one write step, so a new door cannot forget it', () => {
    expect(callers('withLinesWaiting')).toEqual(['src/core/org/threads-store.ts > mutateThreads'])
    expect(callers('linesWaitingOn')).toEqual(['src/core/org/reply-queued.ts > waitingForWrite'])
    expect(callers('waitingForWrite')).toEqual(['src/core/org/threads-store.ts > mutateThreads'])
    expect(code('src/core/org/threads-store.ts')).toMatch(/\n  const waitingOn = await [^\n]*waitingForWrite\([^\n]*\n  const stepAll = (?:[^\n]*\n){1,3}[^\n]*waitingOn\(read\.threads\)[^\n]*\n[^\n]*withLinesWaiting\(waiting,/)
    // What files words under a message asks unreadByNode, which knows the queue; none reads a delivery's state for it.
    for (const f of ['thread-requests-replies', 'thread-requests-write', 'thread-requests-also', 'thread-requests-said', 'unnamed-answer', 'ask-on-reply', 'report-said', 'undecided-write']) expect(code(`src/core/org/${f}.ts`), f).not.toMatch(/delivery\?*\.state/)
  })

  it('only reply-queued.ts reads the threads hint off queue rows, and nobody fences a whole thread', () => {
    const hintReaders = SOURCES().filter((f) => { const c = code(f); return /\bgetQueue\(/.test(c) && /kind === 'threads'|\bqueueKeyOf\(/.test(c) })
    expect(hintReaders).toEqual(['src/core/org/reply-queued.ts'])
    // The thread-wide fence it replaced: a set of thread ids with a queued line, asked by thread id.
    const wide = SOURCES().filter((f) => /^src\/core\/(org|sessions)\//.test(f) && /\bqueued\w*\.has\((?:t|thread|x)\.id\)/i.test(code(f)))
    expect(wide).toEqual([])
  })
})

/** One function's code (comments out), from its line to the next top-level function or const. */
function body(file: string, fn: string): string {
  const c = code(file)
  const start = c.search(new RegExp(String.raw`^(?:export )?(?:async )?function ${fn}\b`, 'm'))
  expect(start, `${file} > ${fn}`).toBeGreaterThanOrEqual(0)
  const end = c.slice(start + 1).search(/^(?:export )?(?:async )?function\s|^(?:export )?const\s/m)
  return c.slice(start, end < 0 ? undefined : start + 1 + end)
}

/** Every function that takes or reads the lines a host would hold, and whether it hands them to the host. */
const HOST_LINE_DOORS: Record<string, { hands: boolean; why: string }> = {
  'src/providers/host-judged-send.ts > deliver': { hands: true, why: 'a send to a host-run session: its lines are kept as the host\'s before they leave this queue' },
  'src/providers/host-resume.ts > resumeNow': { hands: true, why: 'a resume on a host: its lines are kept before the start goes, and leave this queue once the host has them' },
  'src/providers/host-handover.ts > parkStartLines': { hands: false, why: 'a start that never ran: its lines park here for a Retry, none goes to the host' },
  'src/providers/host-judged-send.ts > parkWaitingOnGoneFolder': { hands: false, why: 'a host session whose folder is gone: its lines park here, none goes to the host' },
  'src/providers/host-judged-send.ts > releaseLinesAfterHandOver': { hands: false, why: 'only asks whether lines wait for a hand-over that ended; deliver hands them' },
}

/**
 * The same class for a session a host runs and judges (review 2026-12-05, M2): the leader's queue no
 * longer holds the lines it handed, so its ledger does (src/core/org/host-held-lines.ts). Every way a
 * line goes to a host is kept there first, every way it comes back takes it out, the leader's reader
 * merges it, and every turn end that writes card lines reads it as that very end saw it (its trace).
 */
describe('a host-run session: every producer of a turn\'s messages reads the host\'s held lines', () => {
  it('every door to the lines a host would hold is listed; each that hands them keeps them before they leave this queue', () => {
    // The doors: whoever takes or reads those lines (review M2 round 1: by these two, never by how a payload is built).
    const doors = [...new Set([...callers('takeLinesForHost'), ...callers('peekLinesForHost')].map((c) => c.replace(/ x\d+$/, '')))]
      .filter((c) => !c.startsWith('src/core/session-message-queue.ts')).sort()
    expect(doors).toEqual(Object.keys(HOST_LINE_DOORS).sort())
    for (const [door, d] of Object.entries(HOST_LINE_DOORS)) {
      expect(d.why.length, door).toBeGreaterThan(20)
      const [file, fn] = door.split(' > ') as [string, string]
      const b = body(file, fn)
      if (!d.hands) { expect(b, door).not.toMatch(/\bnoteHeldOnHost\(/); continue }
      // Kept before the take (F4: between the take and the ledger neither holds the row) and before the host can start it.
      const kept = b.search(/\bnoteHeldOnHost\(sid, /)
      expect(kept, door).toBeGreaterThan(0)
      expect(kept, door).toBeLessThan(b.search(/(?<![.\w])takeLinesForHost\(sid/))
      for (const after of [/\bnoteLinesHanded\(/, /\bsendToHost\(|startOnHost\w*\(/]) { const i = b.search(after); if (i >= 0) expect(kept, `${door} ${after}`).toBeLessThan(i) }
    }
    const hands = Object.entries(HOST_LINE_DOORS).filter(([, d]) => d.hands).map(([k]) => k)
    expect(callers('noteHeldOnHost').filter((c) => !c.startsWith('src/core/org/host-held-lines.ts')).map((c) => c.replace(/ x\d+$/, ''))).toEqual(hands.sort())
    // Every put-back of a hand-over (its send failed: the rows are in this queue again) forgets them.
    const send = code('src/providers/host-judged-send.ts')
    expect((send.match(/await taken\.putBack\(\)\n\s*(?:\/\/[^\n]*\n\s*)?forgetHeldOnHost\(sid, taken\.lines\.map/g) ?? []).length).toBe((send.match(/taken\.putBack\(\)/g) ?? []).length)
    expect(code('src/providers/host-resume.ts')).toMatch(/const fallBack = async[^\n]*\n(?:[^\n]*\n){0,3}\s*forgetHeldOnHost\(sid, lines\.map/)
  })

  it('every way a session\'s lines come back to this leader leaves the ledger, and only the host\'s word that it started or let go of a line takes it', () => {
    // A session taken back, and a host's held lines handed back (review M2 round 1, can follow 2).
    expect(body('src/providers/host-handover.ts', 'takeStartBack')).toMatch(/\bforgetHostJudged\(sid\)\n\s*(?:\/\/[^\n]*\n\s*)?forgetHostSession\(sid\)/)
    expect(body('src/core/sessions/handed-holds-back.ts', 'askOnce')).toMatch(/await takeIn\([^\n]*\n\s*(?:\/\/[^\n]*\n\s*)?for \(const \[sid, ids\] of Object\.entries\(taken\)\) forgetHeldOnHost\(sid, ids\)/)
    // An engine with a line lifecycle: its delivery is a write into a CLI that may be busy, never the line's start (F2, F3).
    const held = code('src/core/org/host-held-lines.ts')
    expect(held).toMatch(/case EventNames\.SESSION_MESSAGES_DELIVERED: \{[^}]*if \(!engineSaysLines\(d\.sessionId\)\) takeByHost\(/)
    for (const e of ['SESSION_USER_LINE', 'SESSION_QUEUE_LEFT', 'SESSION_QUEUED_CANCELLED']) expect(held).toMatch(new RegExp(String.raw`case EventNames\.${e}:[^]*?takeByHost\(d\.sessionId`))
    // Whether a host's service says its line rows is read only from a report made while it runs (F2).
    expect(code('src/core/session-channel/leader-boot.ts')).toMatch(/if \(view\.phase === 'running'\) held\.noteHostReportsLines\(view\.hostKey, reportSaysLineRows\(view\.server\)\)/)
  })

  it('only the leader\'s reader of queued lines reads the held ones', () => {
    expect(callers('heldOnHost').filter((c) => !c.startsWith('src/core/org/host-held-lines.ts'))).toEqual(['src/core/org/reply-queued.ts > heldLinesOf'])
    expect(callers('heldLinesOf')).toEqual(['src/core/org/reply-queued.ts > queuedLines', 'src/core/org/reply-queued.ts > waitingForWrite'])
  })

  it('the ledger copies at exactly the events whose turn end writes card lines', () => {
    const derive = code('src/core/session-hooks/derive/session.ts').split(/(?=case EventNames\.)/)
    const ends = derive.filter((part) => /hookPoint: 'onTurnComplete'/.test(part)).map((part) => /^case EventNames\.(\w+)/.exec(part)?.[1]).sort()
    expect(ends).toEqual(['SESSION_RESULT', 'SESSION_TURN_SETTLED'])
    const held = code('src/core/org/host-held-lines.ts')
    for (const e of ends) expect(held).toMatch(new RegExp(String.raw`case EventNames\.${e}:`))
  })

  it('every turn end hands its trace on, and every read of that end\'s lines passes it with the end\'s own time', () => {
    const b = code('src/core/session-hooks/builtins.ts')
    const ends = b.match(/\bturnEndedWith\(\{[^\n]*/g) ?? []
    // The withheld end, a late end (session-hooks/builtins.ts, org/turn-end-late.ts) and every other end.
    expect(ends.length).toBe(3)
    for (const e of ends) expect(e).toMatch(/trace: p\.traceId/)
    const card = code('src/core/org/reply-card.ts')
    const turnEnd = card.slice(card.indexOf('export function turnEndedWith('))
    for (const call of turnEnd.match(/\bfencedTurn\([^)]*\)/g) ?? []) expect(call).toMatch(/input\.trace\)$/)
    expect(turnEnd).toMatch(/applyReplyCards\(\{[^\n]*trace: input\.trace/)
    expect(card).toMatch(/queued: await queuedLines\(sessionId, input\.trace !== undefined \? \{ trace: input\.trace, \.\.\.\(input\.endedAt \? \{ endedAt: input\.endedAt \} : \{\}\) \} : \{\}\)/)
    expect(code('src/core/org/reply-queued.ts')).toMatch(/queuedLines\(turn\.sid, trace !== undefined \? \{ trace, endedAt: turn\.upTo \} : \{\}\)/)
  })
})

const at = (s: number) => new Date(Date.UTC(2026, 11, 5, 9, 0, s)).toISOString()
const msg = (id: string, text: string, s: number, more: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, text, at: at(s), via: 'follow-up', sid: 'sess-oven', ...more })
const thread = (messages: ThreadMessage[]): OrgThread => ({ id: 'th-0000000000aa', title: 'Oven plan', state: 'working', messages } as unknown as OrgThread)
const line = (id: string, text: string, s: number, sid = 'sess-oven'): QueuedLine => ({ id, sid, text, at: at(s) })
const unread = (t: OrgThread, lines: QueuedLine[]) => { const q = new Map([[t.id, lines]]); return t.messages.filter((m) => queuedUnread(t, q, m)).map((m) => m.id) }

describe('queuedUnread: the lines still queued are his messages they are, never the whole thread', () => {
  const asks = ['How many loaves?', 'And how many rolls?', 'And is the seeded mix in?', 'Which tray for the rye?', 'When does the oven warm up?']

  it('three questions, two still queued: the first was read', () => {
    const t = thread(asks.slice(0, 3).map((a, i) => msg(`tm-${i + 1}`, a, i)))
    expect(unread(t, [line('row-2', asks[1]!, 1), line('row-3', asks[2]!, 2)])).toEqual(['tm-2', 'tm-3'])
    expect(unread(t, [line('row-3', asks[2]!, 2)])).toEqual(['tm-3'])
    expect(unread(t, [])).toEqual([])
  })

  it('five questions, three still queued: the first two were read', () => {
    const t = thread(asks.map((a, i) => msg(`tm-${i + 1}`, a, i)))
    expect(unread(t, [3, 4, 5].map((n) => line(`row-${n}`, asks[n - 1]!, n - 1)))).toEqual(['tm-3', 'tm-4', 'tm-5'])
  })

  it('by its send id first: the row whose id is a message\'s key is that message, whatever the words', () => {
    const t = thread([msg('tm-1', 'yes', 0, { key: 'qm-a' }), msg('tm-2', 'yes', 1, { key: 'qm-b' })])
    expect(unread(t, [line('qm-a', 'yes', 0)])).toEqual(['tm-1'])
  })

  it('the same words twice with no answer, near the row or far apart: unsure, all with no answer unread', () => {
    const t = thread([msg('tm-1', 'yes', 0), msg('tm-2', 'Bake the rye first?', 1), msg('tm-3', 'yes', 2)])
    expect(unread(t, [line('row-3', 'yes', 2)])).toEqual(['tm-1', 'tm-2', 'tm-3'])
    const apart = thread([msg('tm-1', 'yes', 0), msg('tm-2', 'Bake the rye first?', 1), msg('tm-3', 'yes', 300)])
    expect(unread(apart, [line('row-3', 'yes', 300)])).toEqual(['tm-1', 'tm-2', 'tm-3'])
    // The older one answered: the one left with those words is placed.
    const answered = thread([msg('tm-1', 'yes', 0, { answer: { text: 'Done.', at: at(1) } as ThreadMessage['answer'] }), msg('tm-2', 'Bake the rye first?', 1), msg('tm-3', 'yes', 300)])
    expect(unread(answered, [line('row-3', 'yes', 300)])).toEqual(['tm-3'])
  })

  // Review 2026-12-05 round 3 (probe5): a Retry re-queues Y under a fresh id and time; W, the same
  // words, was delivered near that time and is unanswered. Time alone would pick W and read Y as seen.
  it('a Retry\'s fresh row for an old queued message, a newer delivered one with the same words: the thread stays fenced whole', () => {
    const t = thread([msg('Y', 'go on', 0), msg('W', 'go on', 290)])
    expect(unread(t, [line('qm-fresh', 'go on', 300)])).toEqual(['Y', 'W'])
  })

  it('a message a row names that got its answer meanwhile reads as read; one replaced in place within a pass is read afresh', () => {
    const via = { delivery: { state: 'claimed', at: at(1), queued: 'qm-r' } as ThreadMessage['delivery'] }
    const t = thread([msg('b1', 'y', 2, { ...via, answer: { text: 'ok', at: at(4) } as ThreadMessage['answer'] }), msg('b2', 'w', 3, via)])
    expect(unread(t, [line('qm-r', 'body', 5)])).toEqual(['b2'])
    const s2 = thread([msg('s1', 'p', 1), msg('s2', 'r', 2, { key: 'qm-k' })])
    const pass = new Map([[s2.id, [line('qm-k', 'r', 2)]]])
    const now = () => s2.messages.filter((m) => queuedUnread(s2, pass, m)).map((m) => m.id)
    expect(now()).toEqual(['s2'])
    s2.messages[1] = msg('s2b', 'r', 2, { key: 'qm-other' }); s2.messages[0] = msg('s1', 'p', 1, { key: 'qm-k' })
    expect(now()).toEqual(['s1'])
  })

  it('a single message with the row\'s words, filed near it: still placed', () => {
    const t = thread([msg('q1', 'plan the oven', 0), msg('Y', 'go on', 290)])
    expect(unread(t, [line('qm-fresh', 'go on', 300)])).toEqual(['Y'])
  })

  it('by the row a reply from a card above went under', () => {
    const t = thread([msg('tm-1', 'Bake rye first', 0), msg('tm-2', 'Bake rye first', 1, { delivery: { state: 'claimed', at: at(1), queued: 'qm-reply' } as ThreadMessage['delivery'] })])
    expect(unread(t, [line('qm-reply', 'Bake rye first', 30)])).toEqual(['tm-2'])
  })

  // Review 2026-12-05, M1 (probe cases 1, 3 and 5) and R2-S2 (case b): a match by words never reads a
  // queued message as seen; by words a row is placed only when exactly one message can be it.
  it('a newer message with the same words that went first: unsure, so the queued one stays unread', () => {
    const t = thread([msg('q1', 'plan the oven', 0), msg('Y', 'go on', 10), msg('W', 'go on', 20)])
    expect(unread(t, [line('r-y', 'go on', 10)])).toEqual(['q1', 'Y', 'W'])
    // A row whose time drifted toward the newer one (a re-enqueue): still unsure, never W alone.
    expect(unread(t, [line('r-y', 'go on', 19)])).toEqual(['q1', 'Y', 'W'])
  })

  it('the same words to another session of the task: never the line of this one', () => {
    const t = thread([msg('Y', 'ok', 10), msg('Z', 'ok', 20, { sid: 'sess-other' })])
    expect(unread(t, [line('r-y', 'ok', 10)])).toEqual(['Y'])
    // Only the other session's message has those words: the line is placed on none, so all with no answer stay unread.
    expect(unread(thread([msg('Z', 'ok', 20, { sid: 'sess-other' }), msg('q', 'and the rye?', 21)]), [line('r-y', 'ok', 20)])).toEqual(['Z', 'q'])
  })

  it('two long messages with the same opening, the older queued: the older stays unread', () => {
    const long = 'Weigh the flour for the market loaves and the rolls, then '.repeat(4)
    const t = thread([msg('old', `${long} A`, 0), msg('new', `${long} B`, 10)])
    expect(unread(t, [line('r-old', `${long} A`, 0)])).toEqual(['old', 'new'])
  })

  it('words that match only far from the row in time, or two equally near: unsure, all with no answer unread', () => {
    const far = thread([msg('q1', 'go on', 0), msg('q2', 'which tray?', 400)])
    expect(unread(far, [line('r', 'go on', 300)])).toEqual(['q1', 'q2'])
    const twins = thread([msg('a', 'go on', 10), msg('b', 'go on', 30)])
    expect(unread(twins, [line('r', 'go on', 20)])).toEqual(['a', 'b'])
  })

  it('a thread grown in place, or answered, reads as it is now, within one pass too (review S4)', () => {
    const t = thread([msg('q1', 'a', 0), msg('q2', 'b', 10)])
    const pass = new Map([[t.id, [line('r-3', 'c', 20)]]])
    const now = () => t.messages.filter((m) => queuedUnread(t, pass, m)).map((m) => m.id)
    expect(now()).toEqual(['q1', 'q2'])
    t.messages.push(msg('q3', 'c', 20))
    expect(now()).toEqual(['q3'])
    t.messages.push(msg('q4', 'c', 21))
    expect(now()).toEqual(['q1', 'q2', 'q3', 'q4'])
    t.messages[3]!.answer = { text: 'Done.', at: at(40) } as ThreadMessage['answer']
    expect(now()).toEqual(['q3'])
  })

  // Review 2026-12-05 round 2, R2-M1: thread-reply.ts sendReplies sends his replies of several cards in one row.
  it('one row carrying two of his replies on one thread: both stay unread', () => {
    const via = (qm: string) => ({ delivery: { state: 'claimed', at: at(1), queued: qm } as ThreadMessage['delivery'] })
    const t = thread([msg('q1', 'Bake rye first', 0), msg('m1', 'Rye at six', 10, via('qm-r')), msg('m2', 'And the rolls at seven', 11, via('qm-r'))])
    expect(unread(t, [line('qm-r', 'In thread ...', 12)])).toEqual(['m1', 'm2'])
  })

  it('one row carrying replies on two threads, its hint naming the first: each is fenced on its own thread', () => {
    const via = { delivery: { state: 'claimed', at: at(1), queued: 'qm-r' } as ThreadMessage['delivery'] }
    const a = { ...thread([msg('a1', 'Rye at six', 10, via), msg('a0', 'Which flour?', 2)]), id: 'th-0000000000aa' } as OrgThread
    const b = { ...thread([msg('b0', 'Tray count?', 3, { answer: { text: 'Four.', at: at(4) } as ThreadMessage['answer'] }), msg('b1', 'Use the big tray', 10, via)]), id: 'th-0000000000bb' } as OrgThread
    const q = new Map([[a.id, [line('qm-r', 'In thread ...', 12)]]])
    expect(a.messages.filter((m) => queuedUnread(a, q, m)).map((m) => m.id)).toEqual(['a1'])
    expect(b.messages.filter((m) => queuedUnread(b, q, m)).map((m) => m.id)).toEqual(['b1'])
    expect(fenceTurn({ sid: 'sess-oven', upTo: at(30) }, { threads: [a, b] }, q).queued).toEqual(['a1', 'b1'])
  })

  // Review 2026-12-05 round 2, R2-M2: one pass reads each thread once, however many messages it asks about.
  it('one pass works a thread out once, and again only when it changed', () => {
    const t = thread(Array.from({ length: 200 }, (_, i) => msg(`m-${i}`, `step ${i} of the bake`, i)))
    const pass = new Map([[t.id, Array.from({ length: 20 }, (_, i) => line(`r-${i}`, `step ${180 + i} of the bake`, 180 + i))]])
    const before = unreadComputationsForTesting()
    const ids = t.messages.filter((m) => queuedUnread(t, pass, m)).map((m) => m.id)
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => `m-${180 + i}`))
    for (const m of t.messages) queuedUnread(t, pass, m)
    expect(unreadComputationsForTesting() - before).toBe(1)
    t.messages.push(msg('m-200', 'one more', 200))
    queuedUnread(t, pass, t.messages[0]!)
    expect(unreadComputationsForTesting() - before).toBe(2)
    // A new pass (a new read of the queue) works it out afresh.
    queuedUnread(t, new Map(pass), t.messages[0]!)
    expect(unreadComputationsForTesting() - before).toBe(3)
  })

  it('a line it cannot place: every message with no answer is unread (unsure is unseen)', () => {
    const t = thread([msg('tm-1', asks[0]!, 0, { answer: { text: 'Forty.', at: at(3) } }), msg('tm-2', asks[1]!, 4), msg('tm-3', asks[2]!, 5)])
    expect(unread(t, [line('row-x', 'words he never filed here', 6)])).toEqual(['tm-2', 'tm-3'])
  })
})

describe('fenceTurn: a reply never answers a question still queued (review 2026-12-05, S2)', () => {
  it('names his queued messages on the turn, and inReplyTurn leaves them out', () => {
    const t = thread([msg('tm-1', 'How many loaves?', 0), msg('tm-2', 'And how many rolls?', 5)])
    const turn = { sid: 'sess-oven', upTo: at(30) }
    const fenced = fenceTurn(turn, { threads: [t] }, new Map([[t.id, [line('row-2', 'And how many rolls?', 5)]]]))
    expect(fenced.queued).toEqual(['tm-2'])
    expect(inReplyTurn(t.messages[0]!, fenced)).toBe(true)
    expect(inReplyTurn(t.messages[1]!, fenced)).toBe(false)
    expect(inReplyTurn(t.messages[1]!, turn)).toBe(true)
    expect(fenceTurn(turn, { threads: [t] }, new Map())).toBe(turn)
  })

  it('a line it cannot place names only the messages inside the turn, and past the cap fences the whole turn (R2-S1)', () => {
    const old = Array.from({ length: 250 }, (_, i) => msg(`old-${i}`, `old ask ${i}`, i))
    const t = thread([...old, msg('new-1', 'And the rye?', 600)])
    const turn = { sid: 'sess-oven', after: at(500), upTo: at(700) }
    const fenced = fenceTurn(turn, { threads: [t] }, new Map([[t.id, [line('row-x', 'words he never filed here', 600)]]]))
    expect(fenced.queued).toEqual(['new-1'])
    const wide = thread(Array.from({ length: 250 }, (_, i) => msg(`in-${i}`, `ask ${i}`, 100 + i)))
    const all = fenceTurn({ sid: 'sess-oven', after: at(50), upTo: at(700) }, { threads: [wide] }, new Map([[wide.id, [line('row-x', 'words he never filed here', 600)]]]))
    expect(all.queuedAll).toBe(true)
    expect(all.queued).toBeUndefined()
    expect(inReplyTurn(wide.messages[0]!, all)).toBe(false)
  })
})

/**
 * Guard: every call of a thread writer of the store (each exported writer of
 * src/core/org/threads-store.ts) anywhere in src/ either runs inside writtenByTurn on its own line
 * (`writtenByTurn(<turn>, () => patchThread(...))`, src/core/org/turn-wrote.ts), so a session's turn
 * that writes through it links its reply, or is listed below with why it links nothing. Enumerated
 * from the source: a new writer, a new caller, or one more unwrapped call in a listed file fails here.
 * A wrap elsewhere in the same handler does not count: only the call's own line does, or a thunk on
 * its own line (`const write = () => patchThread(...)`, the shape tests/web/org-thread-text-source.test.ts
 * reads) passed to writtenByTurn by name (`writtenByTurn(<turn>, write)`) after it and before the next
 * thunk of that name. A wrap whose turn is `null` or `undefined` is no wrap.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const STORE = 'src/core/org/threads-store.ts'
/** Exports of the store that write nothing. */
const READERS = new Set(['threadTaskIds', 'threadsPastWeek', 'readThreads', 'threadsVersion', 'withTaskAsks', 'nodeView', 'listThreadNodes', 'threadHolder', 'hasOpenDeliveries', 'askThreadsPlaced', 'prefetchThreadReads', 'storedThreads', 'threadsForCopy', 'threadsFromCopy'])

const INSIDE_CARDS = 'inside: reached only from writeCards or applyNeedsCard, which the turn\'s end and its Stop check run inside writtenByTurn'
const INSIDE_OPEN = 'inside: reached only from POST /threads/open, which runs it inside writtenByTurn'
const INSIDE_LETTER = 'inside: reached only from fileLetterAsThreadUpdate, whose callers (the inbox send route, the relay) run it inside writtenByTurn'
const BOOK = 'quiet: Walnut\'s own bookkeeping (a read, told, buzzed or recheck mark, a delivery, kept quotes or ids): no summary, state or new thread'
const SETTLE = 'quiet: Walnut\'s own settle, close or sweep, never a thread op of a turn'
const MERGE = 'quiet: a merge, which closes a thread and never links'
const MOVE = 'quiet: a move or hand-on, its summary and state unchanged'
const HIS = 'quiet: his own words filed in a thread, not a session\'s reply'
const PLACE = 'quiet: add_tasks or a placement (branch_of, a parent, the thread opened for his message), no summary or state'
const ANSWER = 'quiet: an answer filed under his message: the reply already carries that thread as its own line'
const REPORT = 'quiet: a task\'s report ask, placed by Walnut from the report, never a reply of the chat that keeps it'
const PENDING = 'quiet: a move back to pending, which never links'
const GAP = 'not linked yet: a decision letter\'s or Board choice\'s held thread, written by its own route, not a thread op'

/** `<file> <writer>`: how many calls there run outside writtenByTurn, and why each links nothing. */
const UNWRAPPED: Record<string, [number, string]> = {
  'src/web/routes/org-threads-v1.ts fileThreadMessage': [1, HIS],
  'src/web/routes/org-threads-v1.ts mergeThread': [1, MERGE],
  'src/core/org/thread-elsewhere.ts mergeThread': [1, MERGE],
  'src/core/org/answer-said.ts mergeThread': [1, 'quiet: his chat of this turn put on the card his words answer: his own words, and what the line or the call says there links it'],
  'src/core/org/thread-chat-back.ts writeThreadsFor': [1, 'quiet: his chat line of an earlier turn put on the thread of the line that answers it by number: his own words, and that line links it'],
  'src/core/org/request-titles.ts writeThreadsFor': [1, 'quiet: the title of a Request, by a card line, a call or a line added to an older question: no summary or state'],
  'src/core/org/thread-covered.ts writeThreadsFor': [1, 'quiet: a reply the question after it says again is marked as held by that question: no words, summary or state'],
  'src/core/org/ask-on-reply.ts patchThread': [1, REPORT],
  'src/core/sessions/decision-twins.ts endAnsweredThere': [1, 'quiet: his answer on another card ends the question here: no words of a session\'s'],
  'src/core/boards/choice-threads.ts noteWordsTakenBack': [1, 'quiet: his answer to a Board choice, marked as taken back: no words of a session\'s'],
  'src/core/sessions/decision-twins.ts reopenAnsweredThere': [1, 'quiet: he took that answer back, so the question waits again: no words of a session\'s'],
  'src/core/sessions/decision-twins.ts writeThreadsFor': [1, 'quiet: the task\'s question he closed a card on is kept there as closed by him: no words of a session\'s'],
  'src/core/org/ask-on-reply.ts writeThreadsFor': [1, REPORT],
  'src/core/org/ask-explained.ts writeThreadsFor': [1, REPORT],
  'src/core/org/reply-card-op.ts patchThread': [1, 'quiet: the latest line alone of a card whose decision stays up: no summary or state'],
  'src/core/sessions/status-threads.ts writeOwnThreads': [1, 'quiet: a status answer\'s lines, not a turn\'s chat reply'],
  'src/core/sessions/owed-waits.ts patchThread': [1, PENDING],
  'src/core/org/reply-card-apart.ts splitApartOut': [1, 'quiet: his messages a line marks apart move to a new card before the turn\'s lines; that line\'s own write, inside writtenByTurn, links it'],
  'src/core/push/thread-push.ts markNeedsBuzzed': [1, BOOK],
  'src/core/org/held-threads.ts writeThreadsFor': [1, GAP],
  'src/core/human-inbox/sign-in-card.ts writeThreadsFor': [1, 'quiet: Walnut\'s own sign-in card, never a session\'s reply'],
  'src/core/org/message-needs-line.ts writeThreadsFor': [1, 'quiet: the mark that only a line answers a message of his the turn read and left waiting: no summary, state or words'],
  'src/core/org/message-reactions.ts writeThreadsFor': [1, 'quiet: an emoji on his message and the mark that it asks for nothing: no summary, state or new words, and an emoji alone leaves no reply to link'],
  'src/core/org/turn-wrote.ts writeThreadsFor': [1, 'inside: markTurnLines, reached only from writeCards, which the turn\'s end runs inside writtenByTurn (outside a door it writes nothing)'],
  'src/core/org/thread-explicit-open.ts writeThreadsFor': [1, INSIDE_OPEN],
  'src/core/org/thread-explicit-open.ts mergeThread': [1, INSIDE_OPEN],
  'src/core/org/reply-card-merged.ts mergeThread': [1, MERGE],
  'src/core/org/reply-card.ts patchThread': [1, PLACE],
  'src/core/org/reply-card-until.ts patchThread': [1, 'quiet: the time a snoozed line waits until, alone: the line\'s own write, inside writtenByTurn, links it'],
  'src/core/org/reply-card-until.ts putDefaultWaits': [1, 'quiet: the time Walnut gives a snoozed line that names none, alone: the line\'s own write, inside writtenByTurn, links it'],
  'src/core/org/thread-snooze-wake.ts putDefaultWaits': [1, 'quiet: the next time nobody chose, left by the timer\'s wake: no words, no turn wrote it'],
  'src/core/org/thread-wait-settle.ts putDefaultWaits': [1, 'quiet: moves the end of times nobody chose, on the timer: no words, no turn wrote it'],
  'src/core/org/thread-reply.ts fileThreadMessage': [1, HIS],
  'src/core/org/thread-reply.ts updateReplyDeliveries': [11, BOOK],
  'src/core/org/thread-settle-run.ts writeThreadsFor': [2, SETTLE],
  'src/core/org/thread-complete-close-run.ts writeThreadsFor': [1, SETTLE],
  'src/core/org/thread-follow.ts fileThreadMessage': [1, HIS],
  'src/core/org/thread-follow.ts moveThread': [2, MOVE],
  'src/core/org/thread-report-ask.ts writeThreadsFor': [1, REPORT],
  'src/core/org/thread-report-ask.ts placeTaskAsk': [5, REPORT],
  'src/core/org/ask-beside-ask.ts placeTaskAsk': [1, REPORT],
  'src/core/org/ask-beside-ask.ts patchThread': [2, REPORT],
  'src/core/org/ask-named-again.ts writeThreadsFor': [2, REPORT],
  'src/core/org/ask-named-again.ts patchThread': [2, REPORT],
  'src/core/org/ask-named-again.ts mergeThread': [1, MERGE],
  'src/core/org/ask-beside-ask.ts writeThreadsFor': [1, REPORT],
  'src/core/org/thread-handed-settle.ts setThreadAnswers': [1, SETTLE],
  'src/core/org/thread-handed-settle.ts writeThreadsFor': [1, SETTLE],
  'src/core/org/thread-goes-on.ts writeThreadsFor': [1, 'quiet: read marks alone: the answer his chat words go on from is replied to; the line that says so is written, and linked, by the turn end right after'],
  'src/web/routes/thread-items-v1.ts writeThreadsFor': [1, 'quiet: message fields set by id (thread-message-numbers.ts: a TL;DR, a reply-to, a snooze, the artifacts): no summary, state or new words, so the turn that set them links nothing'],
  'src/web/routes/org-organize-v1.ts patchThread': [1, 'quiet: the Outdated flag alone (organize/outdated.ts): the card neither moves nor reads newer, so the turn that set it links nothing to it'],
  'src/core/org/ask-snooze.ts patchThread': [1, 'quiet: his Snooze of a question from its task\'s row, or its end, on the card that asks it: no summary, state or new words, so a turn that ends one links nothing'],
  'src/core/org/request-apart.ts writeThreadsFor': [1, 'quiet: a question of his taken apart from an earlier one, or joined back: only the pointer between his messages moves, no summary, state or new words'],
  'src/core/org/thread-requests-also.ts writeThreadsFor': [1, 'inside: writeAlso, reached only from writeCards and linesForBelow, which run it inside writtenByTurn; the line itself links the reply'],
  'src/core/org/request-words-write.ts writeThreadsFor': [1, 'quiet: what a card line says of his messages (which repeats another, which builds on it, what each asks): no summary, state or new words; the line itself is written inside writtenByTurn'],
  'src/core/org/thread-compact-run.ts writeThreadsFor': [5, 'quiet: Compact stores one thread\'s compact record, leaves it as the memory of his Undo or of a node\'s apart, or takes that memory off once it is spent or he asks again (compactThread, forgetUndo, undoCompact, keepApart, dropSpentUndos), by Walnut\'s automatic run, his key or a node\'s answer, never a thread op of a turn: no summary, state or new thread'],
  'src/core/org/reply-part-answers.ts setThreadAnswers': [1, ANSWER],
  'src/core/org/thread-reply-follow.ts updateReplyDeliveries': [2, BOOK],
  'src/core/org/thread-handoff-run.ts patchThread': [1, PLACE],
  'src/core/org/reply-card-decision.ts patchThread': [3, INSIDE_CARDS],
  'src/core/org/ask-beside-reply.ts patchThread': [1, INSIDE_CARDS],
  'src/core/org/reply-card-decision.ts writeThreadsFor': [1, 'quiet: names the question of a card the turn\'s own op put up with none; the op, inside writtenByTurn, linked the reply, and no word of the card changes but that question'],
  'src/core/org/reply-card-decision.ts openNodeThreadChecks': [1, INSIDE_CARDS],
  'src/core/org/reply-card-decision.ts openNodeThread': [1, INSIDE_CARDS],
  'src/core/org/thread-ack.ts writeThreadsFor': [1, 'quiet: his Acknowledge, a person\'s write'],
  'src/web/routes/org-threads-sweep-v1.ts writeThreadsFor': [3, 'quiet: the sweep\'s "Acknowledge all before", one reply left on his word (keep-one) and their Undo, read marks only, his own act or one made for him; no words of a turn'],
  'src/core/org/thread-supersede.ts writeThreadsFor': [2, SETTLE],
  'src/core/org/ask-thread-open.ts placeTaskAsk': [1, 'inside: reached from the ask-only branch of POST /threads/open, which runs it inside writtenByTurn'],
  'src/core/org/thread-merged-ids.ts keepMergedIdsOn': [1, BOOK],
  'src/core/org/thread-tasks-done.ts writeThreadsFor': [1, BOOK],
  'src/core/org/thread-parents.ts writeThreadsFor': [2, PLACE],
  'src/core/org/thread-change-undo.ts moveThread': [2, 'quiet: the Undo of a move, or of messages that came from another task: they go back there, no summary or state of a turn'],
  'src/core/org/thread-merge-back.ts moveThread': [1, 'quiet: the Undo of a merge from another task: the thread goes back there as it was'],
  'src/core/org/thread-merge-back.ts writeThreadsFor': [1, 'quiet: the Undo of a merge: the two threads as they were before it, no summary or state of a turn'],
  'src/core/org/thread-change-undo.ts writeThreadsFor': [2, 'quiet: an Undo of a split, a take or a parent, and its words taken into their thread in another task: the threads as they were before it, no summary or state of a turn'],
  'src/core/org/thread-tree-merge.ts mergeThread': [1, MERGE],
  'src/core/org/thread-tree-merge.ts markMergedThere': [1, MERGE],
  'src/core/org/thread-recheck.ts noteThreadsRechecked': [2, BOOK],
  'src/core/org/thread-one-shape-run.ts rewriteThreads': [2, 'quiet: the one change of older threads and its way back, asked for by hand: no turn, no new words'],
  'src/core/org/thread-swept-back.ts rewriteThreads': [2, 'quiet: closed cards of before put back and taken out again, asked for by hand: no turn, no new words'],
  'src/core/org/thread-snooze-wake.ts noteSnoozesEnded': [2, BOOK],
  'src/core/org/thread-snooze-wake.ts patchThread': [1, 'quiet: the timer\'s own message on a card whose snooze ended with no session to go on: no turn wrote it'],
  'src/core/org/thread-back-to-him.ts patchThread': [2, 'quiet: what his snooze\'s end or his Unsnooze makes of the card: no turn wrote it'],
  'src/core/org/thread-capture.ts fileThreadMessage': [3, HIS],
  'src/core/org/thread-capture.ts noteClosesTold': [1, BOOK],
  'src/core/org/thread-capture.ts noteSentToSession': [2, BOOK],
  'src/core/boards/choice-threads.ts noteSentToSession': [1, BOOK],
  'src/core/org/thread-reply.ts noteWordsTakenBack': [2, HIS],
  'src/core/org/thread-pick-back.ts notePickTakenBack': [1, HIS],
  'src/core/org/thread-answers.ts setThreadAnswers': [1, ANSWER],
  'src/core/org/thread-answers.ts markClosedThreads': [1, SETTLE],
  'src/core/org/thread-for-now.ts writeThreadsFor': [2, PLACE],
  'src/core/org/thread-chat-first.ts mergeThread': [1, MERGE],
  'src/core/org/thread-chat-first.ts writeThreadsFor': [2, `${SETTLE}; and joinTurn opens a closed card a line of the turn opens, reached so only from writeCards, inside writtenByTurn: the line itself links the reply`],
  'src/core/org/thread-followup-joins.ts mergeThread': [1, MERGE],
  'src/core/topics/topic-host.ts openNodeThread': [1, 'quiet: a topic host\'s own thread, opened by Walnut'],
  'src/core/topics/topic-host.ts moveThread': [1, MOVE],
  'src/core/human-inbox/letter-to-thread.ts patchThread': [1, INSIDE_LETTER],
  'src/core/human-inbox/letter-to-thread.ts openNodeThread': [1, INSIDE_LETTER],
}

/** The store's writers, from its exports. */
function writers(): string[] {
  const src = fs.readFileSync(path.join(ROOT, STORE), 'utf8')
  return [...src.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]!).filter((n) => !READERS.has(n))
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) sourceFiles(rel, out)
    else if (rel.endsWith('.ts')) out.push(rel)
  }
  return out
}

/** `writtenByTurn(` with a turn that is not a bare `null` or `undefined`. */
const WRAP = String.raw`writtenByTurn\((?!\s*(?:null|undefined)\s*,)`

/** Is the thunk on line `at` passed to writtenByTurn by name after it, before the next thunk of that name? */
function thunkWrapped(lines: readonly string[], at: number, name: string): boolean {
  const again = new RegExp(`^\\s*(?:const|let|var) ${name}\\b`)
  const wrap = new RegExp(`${WRAP}[^\\n]*,\\s*${name}\\)`)
  for (let j = at + 1; j < lines.length && !again.test(lines[j]!); j++) if (wrap.test(lines[j]!)) return true
  return false
}

/** `<file> <writer>` → calls on lines that do not run it inside writtenByTurn. Pure over the texts given. */
function unwrappedCalls(files: ReadonlyArray<{ rel: string; text: string }>, names: readonly string[]): Map<string, number> {
  const res = names.map((w) => ({ w, head: `${w}(`, call: new RegExp(`(?<![\\w$])${w}\\(`), def: new RegExp(`function ${w}\\(`), wrap: new RegExp(`${WRAP}.*=>\\s*(?:[\\w.()' /-]+\\.)?${w}\\(`) }))
  const out = new Map<string, number>()
  for (const { rel, text } of files) {
    if (rel === STORE) continue
    const lines = text.split('\n')
    lines.forEach((line, at) => {
      if (!line.includes('(') || /^\s*(\*|\/\/|import\b)/.test(line)) return
      for (const r of res) {
        if (!line.includes(r.head) || !r.call.test(line) || r.def.test(line) || r.wrap.test(line)) continue
        const thunk = new RegExp(`^\\s*const (\\w+) = \\(\\) => (?:[\\w.]+\\.)?${r.w}\\(`).exec(line)?.[1]
        if (thunk && thunkWrapped(lines, at, thunk)) continue
        out.set(`${rel} ${r.w}`, (out.get(`${rel} ${r.w}`) ?? 0) + 1)
      }
    })
  }
  return out
}

describe('every caller of a thread writer is seen by the link', () => {
  const names = writers()
  const files = sourceFiles('src').map((rel) => ({ rel, text: fs.readFileSync(path.join(ROOT, rel), 'utf8') }))
  const found = unwrappedCalls(files, names)

  it('the store\'s writers are enumerated from its exports', () => {
    for (const w of ['patchThread', 'openNodeThread', 'splitThread', 'fileThreadMessage', 'writeThreadsFor', 'mergeThread']) expect(names).toContain(w)
  })

  it('each call runs inside writtenByTurn on its line, or is listed with why it links nothing', () => {
    for (const [key, n] of found) {
      expect(UNWRAPPED[key], `${key}: run it inside writtenByTurn(<turn>, () => ...) on its own line, or list it here with why it links nothing`).toBeDefined()
      expect(n, `${key}: ${n} calls outside writtenByTurn, ${UNWRAPPED[key]![0]} listed`).toBe(UNWRAPPED[key]![0])
    }
    for (const [key, [, why]] of Object.entries(UNWRAPPED)) {
      expect(found.has(key), `${key} is listed but has no unwrapped call: drop it`).toBe(true)
      expect(why).toMatch(/^(quiet|inside|not linked yet): \S/)
    }
  })

  it('the thread ops\' doors and the inbox update run their writes inside writtenByTurn', () => {
    for (const w of ['patchThread', 'openNodeThread', 'splitThread']) expect(found.has(`src/web/routes/org-threads-v1.ts ${w}`), `org-threads-v1.ts ${w}`).toBe(false)
    // The inbox update: every call of fileLetterAsThreadUpdate runs inside writtenByTurn on its line.
    const letterCalls = files.flatMap(({ rel, text }) => text.split('\n').filter((l) => /\bfileLetterAsThreadUpdate\(/.test(l) && !/function fileLetterAsThreadUpdate\(/.test(l)).map((l) => `${rel}: ${l.trim()}`))
    expect(letterCalls.length).toBeGreaterThanOrEqual(2)
    for (const c of letterCalls) expect(c, c).toMatch(/writtenByTurn\(opTurn\(\{ sid[^}]*\}, 'human_inbox_send'(?:, req\.headers\['x-walnut-op-id'\])?\), \(\) => fileLetterAsThreadUpdate\(/)
  })

  it('an unwrapped call fails it, and a wrap elsewhere in the handler is no wrap', () => {
    const handler = [
      "router.post('/x', async () => {",
      '  const a = await writtenByTurn(turn, () => patchThread(id, t, p, by))',
      '  const b = await patchThread(id, t, p, by)',
      '  await store.openNodeThread(id, input, by)',
      '  const write = () => patchThread(id, t, p, by)',
      '  const lost = () => splitThread(id, t, m, by)',
      '  await writtenByTurn(turn, write)',
      '})',
    ].join('\n')
    const got = unwrappedCalls([{ rel: 'src/web/routes/new-door.ts', text: handler }], names)
    // A thunk passed to writtenByTurn by name is wrapped; one never passed to it is not.
    expect([...got]).toEqual([['src/web/routes/new-door.ts patchThread', 1], ['src/web/routes/new-door.ts openNodeThread', 1], ['src/web/routes/new-door.ts splitThread', 1]])
  })

  it('a thunk counts as wrapped only by a wrap after it and before the next thunk of its name, and never by a null turn', () => {
    const handler = [
      "router.patch('/a', async () => {",
      '  const write = () => patchThread(id, t, p, by)',
      '  await writtenByTurn(opTurn(source, op), write)',
      '})',
      "router.patch('/b', async () => {",
      '  const write = () => patchThread(id, t, p, by)',
      '  await write()',
      '})',
      "router.post('/c', async () => {",
      '  await writtenByTurn(turn, late)',
      '  const late = () => mergeThread(id, t, by)',
      '  const none = () => splitThread(id, t, m, by)',
      '  await writtenByTurn(null, none)',
      '  await writtenByTurn(undefined, () => openNodeThread(id, input, by))',
      '})',
    ].join('\n')
    const got = unwrappedCalls([{ rel: 'src/web/routes/reused-door.ts', text: handler }], names)
    // The first `write` is wrapped; the second, the late one, the null-turn one and the undefined-turn one are not.
    expect(Object.fromEntries(got)).toEqual({
      'src/web/routes/reused-door.ts patchThread': 1,
      'src/web/routes/reused-door.ts mergeThread': 1,
      'src/web/routes/reused-door.ts splitThread': 1,
      'src/web/routes/reused-door.ts openNodeThread': 1,
    })
  })
})

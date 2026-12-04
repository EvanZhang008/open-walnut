/**
 * Work handed on with his own words takes the thread those words are on (experiment
 * threads_hand_quoted; src/core/org/thread-hand-quote.ts quotedThreads). The decision alone, pure:
 * which of the caller's threads a handed text quotes his waiting words from. The routes and the
 * moves are in tests/e2e/thread-hand-quoted.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, mergeThreads, setAnswers, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { QUOTE_MIN_WIDTH, quoteSettleDecision, quoteTokens, quotedThreads } from '../../../src/core/org/thread-hand-quote.js'
import type { HandQuoteMark } from '../../../src/core/org/threads-model.js'
import { awaitingMessages, awaitingThreads } from '../../../src/core/org/thread-handoff.js'

const NODE = 'orchard-quote-node'
const TARGET = 'orchard-quote-task'
const NOW = Date.parse('2026-12-04T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()

const ask = (f: ThreadsFile, text: string, minAgo: number, threadId?: string) => fileMessage(f, { text, via: 'chat', at: at(minAgo), ...(threadId ? { threadId } : {}) })
const patched = (f: ThreadsFile, id: string, patch: Partial<OrgThread>): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
const taken = (f: ThreadsFile, text: string, target = TARGET) => quotedThreads({ threads: f.threads, text, nowMs: NOW, target }).map((t) => t.id)

describe('the text as the rule reads it', () => {
  it('words lower case with their end marks off, quote marks and line edges apart; `>` prefixes, list markers and fenced code gone', () => {
    const words = (text: string) => quoteTokens(text).map((x) => (x.k === 'w' ? x.t : x.k === 'q' ? '"' : '|')).join(' ')
    expect(words('> He wrote:\n>   "Mend the   north fence."')).toBe('| he wrote | " mend the north fence " |')
    expect(words('- \u300cpaint it\u300d, he said')).toBe('| " paint it " he said |')
    expect(words('Log:\n```\nmend the fence\n```\nDone.')).toBe('| log | done |')
    // An apostrophe inside a word stays in it; at a word's edge it is a quote mark.
    expect(words("don't 'mend it'")).toBe("| don't \" mend it \" |")
  })
})

describe('a hand-off that quotes his waiting words takes their thread', () => {
  it('his whole message standing as a quote in the handed text: its thread', () => {
    const a = ask(emptyThreads(NODE), 'Please mend the north fence before the frost.', 3)
    for (const text of [
      'He asked: "Please mend the north fence before the frost." It is yours.',
      'The user wrote \u201cPlease mend the north fence before the frost\u201d, please take it.',
      'He wrote \u300cPlease mend the north fence before the frost\u300d.',
      "He wrote 'please mend the north fence before the frost'. Yours.",
      '> please mend the north fence\n> before the frost\n\nYours now.',
      'His words:\nPlease mend the north fence before the frost\n\nYours now.',
      'His asks:\n- Please mend the north fence before the frost.\n- Something else.',
    ]) expect(taken(a.file, text), text).toEqual([a.thread.id])
  })

  it('a short Chinese sentence of his counts by its width (each character 2)', () => {
    // Six characters, twelve units: "the fence must be raised" in Chinese.
    const words = '\u7bf1\u7b06\u8981\u52a0\u9ad8\u4e86'
    expect(words.length * 2).toBe(QUOTE_MIN_WIDTH)
    const a = ask(emptyThreads(NODE), words, 2)
    expect(taken(a.file, `He wrote: \u300c${words}\u300d. Please do it.`)).toEqual([a.thread.id])
  })

  it('a burst: each thread whose words are quoted goes; one not quoted stays out', () => {
    const a = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 6)
    const b = ask(a.file, 'Is the cider press booked for Saturday?', 5)
    const c = ask(b.file, 'Who waters the young plum trees?', 4)
    expect(new Set([a.thread.id, b.thread.id, c.thread.id]).size).toBe(3)
    expect(taken(c.file, 'He asked two things. "Which apple trees need pruning this week?" and "Is the cider press booked for Saturday?"'))
      .toEqual([b.thread.id, a.thread.id])
  })

  it('his message merged in from another thread counts on the thread it is on now; a message with no `by` is his (older data)', () => {
    const a = ask(emptyThreads(NODE), 'Stake the young plum trees by the gate.', 5)
    const merged = patched(a.file, a.thread.id, { messages: a.thread.messages.map((m) => ({ ...m, mergedFrom: 'th-0123456789ab' })) })
    expect(taken(merged, 'He wrote: "Stake the young plum trees by the gate." Yours.')).toEqual([a.thread.id])
    expect(a.thread.messages[0].delivery).toBeUndefined()
  })
})

describe('nothing is taken unless they are his words, whole, still waiting', () => {
  const base = () => ask(emptyThreads(NODE), 'Please mend the north fence before the frost.', 3)
  const QUOTE = 'He asked: "Please mend the north fence before the frost." It is yours.'

  it('an agent\'s message on the thread is not his', () => {
    const a = base()
    const byAgent = patched(a.file, a.thread.id, { messages: a.thread.messages.map((m) => ({ ...m, delivery: { state: 'delivered', at: at(2), by: 'task:orchard-other' } })) })
    expect(taken(byAgent, QUOTE)).toEqual([])
  })

  it('a session\'s filing of his words (via import, no author kept) is not his own words', () => {
    const a = fileMessage(emptyThreads(NODE), { text: 'Summary for him: replace the shed roof tiles', via: 'import', at: at(3) })
    expect(taken(a.file, 'He wrote: "Summary for him: replace the shed roof tiles". Please do it.')).toEqual([])
    const b = fileMessage(emptyThreads(NODE), { text: 'Summary for him: replace the shed roof tiles', via: 'chat', at: at(3) })
    expect(taken(b.file, 'He wrote: "Summary for him: replace the shed roof tiles". Please do it.')).toEqual([b.thread.id])
  })

  it('a letter\'s answer is not a message the work is handed for', () => {
    const a = base()
    const letter = patched(a.file, a.thread.id, { messages: a.thread.messages.map((m) => ({ ...m, via: 'letter', letter: 'lt-0123456789' })) })
    expect(taken(letter, QUOTE)).toEqual([])
  })

  it('a notice or other words not on his threads take nothing', () => {
    expect(taken(base().file, 'Walnut: the task finished its turn. Please look at the north fence.')).toEqual([])
  })

  it('a short reply never matches alone, even quoted whole', () => {
    // Each narrower than QUOTE_MIN_WIDTH: two Chinese replies ("ok", "fine, go on") count 4 and 10.
    for (const short of ['ok', 'go ahead', 'thanks!', 'sounds good', '\u597d\u7684', '\u53ef\u4ee5\uff0c\u7ee7\u7eed']) {
      const a = ask(emptyThreads(NODE), short, 2)
      expect(taken(a.file, `He said: "${short}" about the north fence before the frost.`), short).toEqual([])
    }
  })

  it('a partial quote is no quote', () => {
    expect(taken(base().file, 'He asked: "Please mend the north fence." It is yours.')).toEqual([])
    expect(taken(base().file, 'He asked: "Please mend the north fence before the frost and paint it." Yours.')).toEqual([])
  })

  it('his words merely inside other text are no quote (2026-12-04 review: four cases that took a thread)', () => {
    // The lead's own sentence for other work holds his short ask.
    const en = ask(emptyThreads(NODE), 'Please check this again', 3)
    expect(taken(en.file, 'New job for you: please check this again after the deploy finishes and report the numbers.')).toEqual([])
    // Six CJK characters ("look at this again") inside a longer CJK sentence: CJK has no word edge.
    const cjk = ask(emptyThreads(NODE), '\u518d\u770b\u4e00\u4e0b\u8fd9\u4e2a', 3)
    expect(taken(cjk.file, '\u8bf7\u518d\u770b\u4e00\u4e0b\u8fd9\u4e2a\u6539\u52a8\u7684\u65e5\u5fd7')).toEqual([])
    // ... and the same six in corner brackets is his quote.
    expect(taken(cjk.file, '\u4ed6\u8bf4\uff1a\u300c\u518d\u770b\u4e00\u4e0b\u8fd9\u4e2a\u300d\u3002')).toEqual([cjk.thread.id])
    // His words in a pasted log: a fenced code block is never a quote, even on a line of their own.
    const log = ask(emptyThreads(NODE), 'Restart the irrigation pump at noon', 3)
    expect(taken(log.file, 'Attaching the log for context:\n```\nrestart the irrigation pump at noon\n12:02 ok\n```\nYour job: fix the gate sensor.')).toEqual([])
    // His words inside a longer paragraph of the lead's.
    expect(taken(log.file, 'Earlier today we said restart the irrigation pump at noon and nobody did, so look at the timer.')).toEqual([])
  })

  it('his words on a closed thread, a moved one, or one answered already take nothing', () => {
    const a = base()
    expect(taken(patched(a.file, a.thread.id, { closed: { at: at(1), how: 'acked', by: 'human' } as OrgThread['closed'] }), QUOTE)).toEqual([])
    expect(taken(patched(a.file, a.thread.id, { movedTo: { task: 'orchard-elsewhere', title: 'Elsewhere', at: at(1), by: 'agent', kind: 'hand' } as OrgThread['movedTo'] }), QUOTE)).toEqual([])
    const answered = setAnswers(a.file, new Map([[a.message.id, { text: 'The fence is mended.', at: at(1) }]])).file
    expect(taken(answered, QUOTE)).toEqual([])
  })

  it('a thread that already lists the target is no hand-off to it', () => {
    const a = base()
    expect(taken(patched(a.file, a.thread.id, { tasks: [TARGET] }), QUOTE)).toEqual([])
    expect(taken(patched(a.file, a.thread.id, { tasks: [TARGET] }), QUOTE, 'orchard-other-task')).toEqual([a.thread.id])
  })
})

describe('awaitingMessages is awaitingThreads with the messages that wait', () => {
  it('the same threads in the same order, each with only its waiting messages', () => {
    const a = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 30)
    const answered = setAnswers(a.file, new Map([[a.message.id, { text: 'Pruned on Tuesday.', at: at(28) }]])).file
    const more = ask(answered, 'And the pear trees by the gate?', 3, a.thread.id)
    const b = ask(more.file, 'Is the cider press booked for Saturday?', 2)
    const rows = awaitingMessages(b.file.threads, NOW)
    expect(rows.map((r) => r.thread.id)).toEqual(awaitingThreads(b.file.threads, NOW).map((t) => t.id))
    expect(rows.map((r) => r.messages.map((m) => m.text))).toEqual([['Is the cider press booked for Saturday?'], ['And the pear trees by the gate?']])
  })
})

describe('at the caller\'s turn end: does a thread listed by quote go on? (quoteSettleDecision)', () => {
  const base = () => ask(emptyThreads(NODE), 'Please mend the north fence before the frost.', 3)
  const mark = (t: OrgThread, task = TARGET): HandQuoteMark => ({ task, at: at(2), messages: [t.messages[0].id] })
  const withState = (t: OrgThread, patch: Partial<OrgThread>): OrgThread => ({ ...t, ...patch })

  it('a holding line, working, waiting, pending or no line at all: it goes to the one task quoted to', () => {
    const { thread } = base()
    for (const state of ['new', 'working', 'pending'] as const) expect(quoteSettleDecision(withState(thread, { state }), [mark(thread)]), state).toEqual({ move: true, task: TARGET })
    const held = withState(thread, { state: 'working', messages: thread.messages.map((m) => ({ ...m, answer: { text: 'On it.', at: at(1), interim: true } })) })
    expect(quoteSettleDecision(held, [mark(thread)])).toEqual({ move: true, task: TARGET })
  })

  it('the turn gave it a result or an ask of its own: it stays', () => {
    const { thread } = base()
    expect(quoteSettleDecision(withState(thread, { state: 'answered' }), [mark(thread)])).toEqual({ move: false, stay: 'answered' })
    expect(quoteSettleDecision(withState(thread, { state: 'working', doneAt: at(1) }), [mark(thread)])).toEqual({ move: false, stay: 'answered' })
    expect(quoteSettleDecision(withState(thread, { state: 'needs' }), [mark(thread)])).toEqual({ move: false, stay: 'asks' })
    // The answered check judged the sender's plain words his answer.
    const judged = withState(thread, { state: 'working', messages: thread.messages.map((m) => ({ ...m, answer: { text: 'The fence is mended.', at: at(1), judged: true as const } })) })
    expect(quoteSettleDecision(judged, [mark(thread)])).toEqual({ move: false, stay: 'answered' })
    // The chat's read of any reply under his message is no verdict: holding words are filed there too.
    const read = withState(thread, { state: 'working', messages: thread.messages.map((m) => ({ ...m, answer: { text: 'Passed to the fence task.', at: at(1) } })) })
    expect(quoteSettleDecision(read, [mark(thread)])).toEqual({ move: true, task: TARGET })
  })

  it('a merge carries the marks of both threads into the one it keeps: the turn end judges it on every task quoted to', () => {
    const one = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 4, undefined)
    const two = fileMessage(one.file, { text: 'Is the orchard ladder back from the neighbour?', via: 'chat', at: at(3), newThreadId: 'th-00000000ab12' })
    const [a, b] = [one.thread.id, two.thread.id]
    const marked = patched(patched(two.file, a, { handQuoted: [mark(one.thread)] }), b, { handQuoted: [mark(two.thread)] })
    const r = mergeThreads(marked, b, a, `task:${NODE}`, at(1), { questionMoves: false })
    expect(r.thread.handQuoted?.map((m) => m.messages[0])).toEqual([one.thread.messages[0].id, two.thread.messages[0].id])
    expect(r.file.threads.find((t) => t.id === b)?.handQuoted).toBeUndefined()
    expect(quoteSettleDecision(r.thread, r.thread.handQuoted!)).toEqual({ move: true, task: TARGET })
    // A mark on the merged-in thread alone goes with it too; one to another task makes two.
    const other = patched(two.file, b, { handQuoted: [mark(two.thread, 'orchard-other-task')] })
    const both = mergeThreads(patched(other, a, { handQuoted: [mark(one.thread)] }), b, a, `task:${NODE}`, at(1), { questionMoves: false }).thread
    expect(quoteSettleDecision(both, both.handQuoted!)).toEqual({ move: false, stay: 'several' })
    expect(mergeThreads(patched(two.file, b, { handQuoted: [mark(two.thread)] }), b, a, `task:${NODE}`, at(1), { questionMoves: false }).thread.handQuoted?.map((m) => m.task)).toEqual([TARGET])
  })

  it('two tasks quoted to: it stays (the caller combines their answers); closed or moved: it stays', () => {
    const { thread } = base()
    expect(quoteSettleDecision(thread, [mark(thread), mark(thread, 'orchard-other-task')])).toEqual({ move: false, stay: 'several' })
    expect(quoteSettleDecision(thread, [mark(thread), mark(thread)])).toEqual({ move: true, task: TARGET })
    expect(quoteSettleDecision(withState(thread, { closed: { at: at(1), how: 'acked', by: 'human' } }), [mark(thread)])).toEqual({ move: false, stay: 'gone' })
    expect(quoteSettleDecision(undefined, [mark(thread)])).toEqual({ move: false, stay: 'gone' })
  })
})

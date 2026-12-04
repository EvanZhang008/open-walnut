/**
 * Work handed on with his own words takes the thread those words are on (experiment
 * threads_hand_quoted; src/core/org/thread-hand-quote.ts quotedThreads). The decision alone, pure:
 * which of the caller's threads a handed text quotes his waiting words from. The routes and the
 * moves are in tests/e2e/thread-hand-quoted.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { QUOTE_MIN_WIDTH, quoteForm, quotedThreads } from '../../../src/core/org/thread-hand-quote.js'
import { awaitingMessages, awaitingThreads } from '../../../src/core/org/thread-handoff.js'

const NODE = 'orchard-quote-node'
const TARGET = 'orchard-quote-task'
const NOW = Date.parse('2026-12-04T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()

const ask = (f: ThreadsFile, text: string, minAgo: number, threadId?: string) => fileMessage(f, { text, via: 'chat', at: at(minAgo), ...(threadId ? { threadId } : {}) })
const patched = (f: ThreadsFile, id: string, patch: Partial<OrgThread>): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
const taken = (f: ThreadsFile, text: string, target = TARGET) => quotedThreads({ threads: f.threads, text, nowMs: NOW, target }).map((t) => t.id)

describe('the text as compared', () => {
  it('quote marks, `>` prefixes, runs of white space and case are no difference', () => {
    expect(quoteForm('> He wrote:\n>   "Mend the   north fence"\n> > before Friday')).toBe('he wrote: mend the north fence before friday')
    // Curly and CJK corner quotes go the same way.
    expect(quoteForm('\u201cMend the fence\u201d and \u300cpaint it\u300d')).toBe('mend the fence and paint it')
  })
})

describe('a hand-off that quotes his waiting words takes their thread', () => {
  it('his whole message in the handed text, quoted in any of the usual ways: its thread', () => {
    const a = ask(emptyThreads(NODE), 'Please mend the north fence before the frost.', 3)
    for (const text of [
      'He asked: "Please mend the north fence before the frost." It is yours.',
      '> please mend the north fence\n> before the frost\n\nYours now.',
      'The user wrote \u201cPlease mend the north fence before the frost\u201d, please take it.',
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

  it('a partial quote is no quote, nor is his message inside a longer word', () => {
    expect(taken(base().file, 'He asked: "Please mend the north fence." It is yours.')).toEqual([])
    const a = ask(emptyThreads(NODE), 'check the gate latch', 2)
    expect(taken(a.file, 'Recheck the gate latches on every row.')).toEqual([])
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

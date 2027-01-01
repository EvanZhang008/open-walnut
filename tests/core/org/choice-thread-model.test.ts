/**
 * A Board choice held by a thread (experiment brief_off, src/core/org/choice-thread-model.ts): one
 * thread per choice whoever syncs it, its options and recommended one kept, a thread that says how
 * its choice ended, a field a hand edit cannot break, and the group rule his Threads and a Board
 * card read (thread-view.ts threadGroupOf / groupThreads / threadStateOf).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { choiceHisWords, choiceOutcome, choiceThreadId, holdsChoice, normalizeThreadChoice, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { settleHeldThread } from '../../../src/core/org/held-thread-model.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { setChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { settleHeldInWords } from '../../../src/core/org/held-his-words.js'
import { openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { stillWaits } from '../../../src/core/org/still-waits.js'
import { emptyThreads, fileMessage, normalizeThreads, THREAD_ID_RE, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { groupThreads, threadGroupOf, threadStateOf } from '../../../src/core/org/thread-groups.js'

const at = (m: number) => new Date(Date.UTC(2026, 10, 20, 9, m)).toISOString()
const NOW = Date.parse(at(30))
const input = (id = 'plant-when') => ({
  choice: {
    board: 'task-lead', id, task: 'task-beds', title: 'Plant the beds this week or next?',
    options: [{ value: 'now', label: 'This week' }, { value: 'later', label: 'Next week' }], recommended: 'later',
  },
  by: 'task:task-lead' as const, at: at(1),
})
const open = (file: ThreadsFile = emptyThreads('task-lead')) => openChoiceThread(file, input())

describe('one thread per Board choice', () => {
  it('opens a needs thread with the title, its options and the recommended one, under an id of the Board and the choice', () => {
    const r = open()
    expect(r.changed).toBe('opened')
    expect(r.thread.id).toBe(choiceThreadId('task-lead', 'plant-when'))
    expect(r.thread.id).toMatch(THREAD_ID_RE)
    expect(r.thread).toMatchObject({
      state: 'needs', title: 'Plant the beds this week or next?', tasks: ['task-beds'],
      choice: { board: 'task-lead', id: 'plant-when', task: 'task-beds', recommended: 'later', options: [{ value: 'now', label: 'This week' }, { value: 'later', label: 'Next week' }] },
    })
    expect(holdsChoice(r.thread)).toBe(true)
  })

  it('run again, it changes nothing; another choice has another thread', () => {
    const first = open()
    expect(openChoiceThread(first.file, input()).changed).toBeNull()
    const other = openChoiceThread(first.file, input('water-how'))
    expect(other.changed).toBe('opened')
    expect(other.file.threads).toHaveLength(2)
    expect(choiceThreadId('task-lead', 'water-how')).not.toBe(choiceThreadId('task-other', 'water-how'))
  })

  it('survives the store\'s read; a broken field is dropped and the thread reads as an ordinary one', () => {
    const file = normalizeThreads(JSON.parse(JSON.stringify(open().file)), 'task-lead')
    expect(file.threads[0].choice?.recommended).toBe('later')
    const broken = normalizeThreads({ ...open().file, threads: [{ ...open().thread, choice: { board: 'task-lead' } }] }, 'task-lead')
    expect(broken.threads[0].choice).toBeUndefined()
    expect(normalizeThreadChoice({ board: 'b', id: 'c', options: [{ value: 'x', label: 'X' }], recommended: 'nope' })).toEqual({ board: 'b', id: 'c', options: [{ value: 'x', label: 'X' }] })
  })
})

describe('the thread says how its choice ended', () => {
  it('his own answer closes it as known, with what he chose', () => {
    const r = open()
    const out = settleHeldThread(r.file, r.thread.id, 'choice', choiceOutcome({ option: 'later', label: 'Next week' }), at(5))!
    expect(out.thread).toMatchObject({ state: 'answered', reply: 'You answered: Next week', closed: { how: 'acked', by: 'human' }, choice: { done: true } })
    expect(holdsChoice(out.thread)).toBe(false)
  })

  it('an agent\'s answer for him stays open as news; words alone are quoted', () => {
    const r = open()
    const out = settleHeldThread(r.file, r.thread.id, 'choice', choiceOutcome({ option: '', text: 'Wait for rain', text_by: 'task:task-vp', text_by_name: 'the Garden VP' }), at(5))!
    expect(out.thread.closed).toBeUndefined()
    expect(out.thread.reply).toBe('Answered for you by the Garden VP: “Wait for rain”')
  })

  it('a choice gone from the Board drops it; the experiment off sets it aside and on again opens it', () => {
    const r = open()
    expect(settleHeldThread(r.file, r.thread.id, 'choice', { kind: 'moot', words: 'Gone' }, at(5))!.thread.closed?.how).toBe('dropped')
    const off = settleHeldThread(r.file, r.thread.id, 'choice', { kind: 'off' }, at(5))!
    expect(off.thread.choice?.off).toBe(true)
    const again = openChoiceThread(off.file, input())
    expect(again.changed).toBe('reopened')
    expect(again.thread.closed).toBeUndefined()
    expect(holdsChoice(again.thread)).toBe(true)
  })

  it('a thread its node moved on (no longer in needs) is left as it is, only its choice reads ended', () => {
    const r = open()
    const moved: ThreadsFile = { ...r.file, threads: [{ ...r.thread, state: 'working' }] }
    expect(settleHeldThread(moved, r.thread.id, 'choice', { kind: 'moot', words: 'Gone' }, at(5))!.thread).toEqual({ ...moved.threads[0], choice: { ...moved.threads[0]!.choice, done: true } })
  })
})

const thread = (over: Partial<OrgThread> & { id: string }): OrgThread => ({
  title: over.id, state: 'working', messages: [], createdAt: at(0), updatedAt: at(1), ...over,
} as OrgThread)

describe('the state groups of his Threads (brief_off)', () => {
  const answeredNews = thread({ id: 'th-read', state: 'answered', reply: 'Done, see the beds.', replyAt: at(9), updatedAt: at(9) })
  // His one-word message is settled by the agent's mark that it asks nothing (asksNothing), never by its words.
  const answeredSeen = thread({ id: 'th-seen', state: 'answered', reply: 'Old news.', replyAt: at(2), reactedAt: at(3), entriesRead: { description: at(2) }, messages: [{ id: 'm1', text: 'ok', at: at(3), via: 'chat', asksNothing: { by: 'task:task-lead', at: at(4) } } as never] })
  const all = [
    open().thread,
    answeredNews,
    answeredSeen,
    thread({ id: 'th-work', state: 'working' }),
    thread({ id: 'th-pend', state: 'pending' }),
    thread({ id: 'th-snooze', state: 'needs', snoozed: { until: at(600), at: at(2) } }),
    thread({ id: 'th-done', state: 'answered', closed: { how: 'acked', at: at(4), by: 'human' } as never }),
  ]

  it('puts each thread in one group: Needs you, Done (read), Working, Waiting, Closed (done), Archived', () => {
    const g = groupThreads(all, NOW)
    expect(g.needs.map((t) => t.id)).toEqual([choiceThreadId('task-lead', 'plant-when')])
    expect(g.read.map((t) => t.id)).toEqual(['th-read'])
    expect(g.working.map((t) => t.id)).toEqual(['th-work'])
    expect(g.waiting.map((t) => t.id).sort()).toEqual(['th-pend', 'th-snooze'])
    // Read and answered: over, so it waits on nothing.
    expect(g.known.map((t) => t.id)).toEqual(['th-seen'])
    expect(g.done.map((t) => t.id)).toEqual(['th-done'])
    expect(g.archived).toEqual([])
    expect(Object.values(g).flat()).toHaveLength(all.length)
  })

  it('a thread asked in a task waits; a thread of a task below listed above it needs him', () => {
    expect(threadGroupOf(thread({ id: 'a', state: 'pending', askedIn: { task: 't', title: 'T', ask: 'Pick', via: 'owner' } }), false, NOW)).toBe('waiting')
    expect(threadGroupOf(thread({ id: 'b', state: 'needs', owner: { task_id: 't', title: 'T' } } as never), true, NOW)).toBe('needs')
  })

  // A reply on its way leaves nothing for the reader to do, so its card must not stay in Needs you.
  it('a thread of a task below listed only because his reply is on its way is the task\'s move, not his', () => {
    const below = thread({ id: 'c', state: 'working', owner: { task_id: 't', title: 'T' },
      messages: [{ id: 'tm-c', at: at(5), text: 'Plant them next week', via: 'follow-up', delivery: { state: 'claimed', at: at(5) } }] } as never)
    expect(threadGroupOf(below, true, NOW)).toBe('working')
    expect(threadGroupOf(below, false, NOW)).toBe('waiting')
  })

  it('a task\'s state is its first group that holds an open thread: needs > read > working > waiting', () => {
    expect(threadStateOf(all, NOW)).toMatchObject({ state: 'needs', title: 'Plant the beds this week or next?' })
    expect(threadStateOf(all.slice(1), NOW)?.state).toBe('read')
    expect(threadStateOf(all.slice(3), NOW)?.state).toBe('working')
    expect(threadStateOf([all[4]], NOW)?.state).toBe('waiting')
    // Only closed threads: history, no status now.
    expect(threadStateOf([all[6]], NOW)).toBeNull()
    expect(threadStateOf([], NOW)).toBeNull()
    // A pointer a moved thread left behind is the other node's.
    expect(threadStateOf([thread({ id: 'gone', state: 'needs', movedTo: { task: 'x', title: 'X', at: at(1) } as never })], NOW)).toBeNull()
  })
})

/**
 * An answer in free words may itself be a question, so it must stay on its card as a message that waits for an answer,
 * not as a "You answered: ..." quote. One write files the words and ends the item, for a Board choice and a letter: with
 * two writes the card could close and open again between them, and what stays unread would depend on their order.
 */
describe('his own words end a held item in the one write that files them (threads_answer_before_ask)', () => {
  beforeEach(() => { setAnswerBeforeAsk(true); setChoiceReads(true) })
  afterEach(() => { setAnswerBeforeAsk(false); setChoiceReads(false) })
  const ASKS = 'Which of the two costs less to keep?'
  const board = { option: '', at: at(5), text: ASKS }
  const letterInput = { letter: { id: 'lt-path-1', subject: 'Gravel or bark on the path?', preview: 'Both are in stock.', detail: 'Both are in stock.', createdAt: Date.parse(at(1)), task: 'task-lead', options: [{ id: 'gravel', label: 'Gravel' }] }, by: 'task:task-lead' as const, at: at(1) }
  const his = { text: ASKS, at: at(5), letter: 'lt-path-1', about: letterInput.letter.subject }
  const kinds = [
    ['a Board choice', () => { const r = open(); return settleHeldInWords(r.file, r.thread.id, 'choice', choiceOutcome(board), choiceHisWords('task-lead', 'plant-when', board, (n) => n), at(5))! }],
    ['a letter', () => { const r = openLetterThread(emptyThreads('task-lead'), letterInput as never); return settleHeldInWords(r.file, r.thread.id, 'letter', { kind: 'his', words: `You wrote back: \u201c${ASKS}\u201d` }, his, at(5))! }],
  ] as const
  it.each(kinds)('%s: his message waits for its answer, the thread is at work, nothing quotes him and nothing of the item is left to read', (_name, end) => {
    const { thread: t } = end()
    expect([t.state, t.closed, (t.choice ?? t.letter)?.done]).toEqual(['working', undefined, true])
    expect(t.messages.map((m) => m.text)).toEqual([ASKS])
    expect(t.reply ?? '').not.toContain(ASKS)
    expect(t.entriesRead?.opener, 'the item itself, read by answering it').toBeDefined()
    expect(stillWaits(t, t.messages[0]!), 'he waits for an answer').toBe(true)
    // Answered and asked again in one reply: his question no longer reads as waiting.
    const again = { ...t, state: 'needs' as const, reply: 'Gravel, about 20 a year. Gravel or bark?', replyAt: at(8), needsAt: at(8) }
    expect(stillWaits(again, again.messages[0]!), 'answered by the words that ask again').toBe(false)
  })

  it('a Board choice synced again files his words once', () => {
    const [, end] = kinds[0]
    const first = end()
    expect(settleHeldInWords(first.file, first.thread.id, 'choice', choiceOutcome(board), choiceHisWords('task-lead', 'plant-when', board, (n) => n), at(6))).toBeNull()
  })

  it.each([['the letter ended first', true], ['its delivery came first', false]] as const)('a letter\'s words read from its delivery too are one message, the same card either way (%s)', (_name, endFirst) => {
    const r = openLetterThread(emptyThreads('task-lead'), letterInput as never)
    const id = r.thread.id
    const deliver = (file: ThreadsFile) => fileMessage(file, { text: ASKS, via: 'letter', letter: 'lt-path-1', about: his.about, threadId: id, key: 'qm-row-1', sid: 's-1', at: at(5), newThreadId: 'th-00000000000a' }).file
    const settle = (file: ThreadsFile) => settleHeldInWords(file, id, 'letter', { kind: 'his', words: `You wrote back: \u201c${ASKS}\u201d` }, his, at(5))!.file
    const t = (endFirst ? deliver(settle(r.file)) : settle(deliver(r.file))).threads.find((x) => x.id === id)!
    expect([t.state, t.letter?.done, t.messages.length, !!t.entriesRead?.opener, t.closed]).toEqual(['working', true, 1, true, undefined])
  })

  it('words of a choice whose thread left needs are filed only when he wrote them just now: a sync cannot tell them from old ones', () => {
    const r = open()
    const moved = { ...r.file, threads: r.file.threads.map((t) => ({ ...t, state: 'answered' as const, reply: 'Gravel it is.', replyAt: at(3) })) }
    const end = (file: ThreadsFile, fresh?: boolean) => settleHeldInWords(file, r.thread.id, 'choice', choiceOutcome(board), choiceHisWords('task-lead', 'plant-when', board, (n) => n), at(5), fresh)
    const synced = end(moved)!
    expect([synced.thread.state, synced.thread.choice?.done, synced.thread.messages]).toEqual(['answered', true, []])
    const now = end(synced.file, true)!
    expect([now.thread.state, now.thread.messages.map((m) => m.text)], 'he answers again a choice that ended').toEqual(['working', [ASKS]])
    expect(end(now.file, true), 'once').toBeNull()
  })

  it('with the switch off his words on a letter read its decision alone, never its first post too', () => {
    const r = openLetterThread(emptyThreads('task-lead'), letterInput as never)
    const read = () => fileMessage(r.file, { text: 'ok', via: 'follow-up', threadId: r.thread.id, at: at(5), newThreadId: 'th-00000000000a' }).thread.entriesRead?.opener
    expect(read()).toBeDefined()
    setAnswerBeforeAsk(false)
    expect(read()).toBeUndefined()
  })

  it('off, or an option picked, or answered for him: as before', () => {
    const r = open()
    expect(choiceHisWords('task-lead', 'plant-when', { ...board, option: 'later' }, (n) => n)).toBeUndefined()
    expect(choiceHisWords('task-lead', 'plant-when', { ...board, text_by: 'task:task-cfo' }, (n) => n)).toBeUndefined()
    setAnswerBeforeAsk(false)
    expect(settleHeldInWords(r.file, r.thread.id, 'choice', choiceOutcome(board), choiceHisWords('task-lead', 'plant-when', board, (n) => n), at(5))!.thread).toMatchObject({ state: 'answered', messages: [], closed: { how: 'acked' } })
  })
})

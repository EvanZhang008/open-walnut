/**
 * Work handed on with no thread named (src/core/org/thread-handoff.ts awaitingThreads, handOffLine;
 * thread-handoff-run.ts sayAwaiting). A node that hands work to a task while a message of his waits for
 * its answer may be handing that message's work on (2026-11-23, real use: a card said his words had gone
 * to a team and he asked where the link was; in five days 22 of 58 such sends named no thread). It is told
 * the threads and decides; until 2026-12-28 the thread listed the task by itself, and a card filled with
 * tasks that did other work.
 * Pure: which threads wait, and the lines the op's outcome says. The routes are in
 * tests/e2e/thread-handoff-unnamed.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, THREAD_TASKS_MAX, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { AWAITING_MAX_MS, AWAITING_NAMED_MAX, awaitingThreads } from '../../../src/core/org/thread-handoff.js'
import { handOffLine } from '../../../src/core/org/thread-handoff-line.js'

const NODE = 'orchard-handoff-node'
const NOW = Date.parse('2026-11-20T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()

const ask = (f: ThreadsFile, text: string, minAgo: number) => fileMessage(f, { text, via: 'chat', at: at(minAgo) })
const answer = (f: ThreadsFile, msg: string, minAgo: number) => setAnswers(f, new Map([[msg, { text: 'Pruned on Tuesday.', at: at(minAgo) }]])).file
const ids = (threads: readonly OrgThread[]) => awaitingThreads(threads, NOW).map((t) => t.id)
const patched = (f: ThreadsFile, id: string, patch: Partial<OrgThread>): ThreadsFile => ({ ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) })

describe('the threads a node is answering now', () => {
  it('a message of his with no answer yet: its thread waits', () => {
    const a = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 3)
    expect(ids(a.file.threads)).toEqual([a.thread.id])
  })

  it('none once the node answered it; a later message of his waits again', () => {
    const a = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 30)
    const answered = answer(a.file, a.message.id, 28)
    expect(ids(answered.threads)).toEqual([])
    const more = fileMessage(answered, { text: 'And the pear trees?', via: 'follow-up', at: at(2), threadId: a.thread.id })
    expect(more.thread.id).toBe(a.thread.id)
    expect(ids(more.file.threads)).toEqual([a.thread.id])
  })

  it('two threads he wrote in before the node spoke both wait, the last one he wrote in first', () => {
    const a = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 6)
    const b = ask(a.file, 'Is the cider press booked for Saturday?', 4)
    expect(b.thread.id).not.toBe(a.thread.id)
    expect(ids(b.file.threads)).toEqual([b.thread.id, a.thread.id])
  })

  it('a message older than the node\'s last answer never got one: it is not what this turn is about', () => {
    const old = ask(emptyThreads(NODE), 'Did the ladder come back from the neighbour?', 600)
    const a = ask(old.file, 'Which apple trees need pruning this week?', 120)
    const f = answer(a.file, a.message.id, 100)
    const now = ask(f, 'Is the cider press booked for Saturday?', 1)
    expect(ids(now.file.threads)).toEqual([now.thread.id])
    // The answer that says when the node last spoke may sit on a closed thread.
    const closed = patched(now.file, a.thread.id, { closed: { at: at(90), by: 'human', how: 'acked' } } as Partial<OrgThread>)
    expect(ids(closed.threads)).toEqual([now.thread.id])
  })

  it('never a message past its time, a closed thread, or one that moved to another node', () => {
    const stale = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', AWAITING_MAX_MS / 60_000 + 1)
    expect(ids(stale.file.threads)).toEqual([])
    const a = ask(emptyThreads(NODE), 'Is the cider press booked for Saturday?', 5)
    expect(ids(patched(a.file, a.thread.id, { closed: { at: at(1), by: 'human', how: 'dropped' } } as Partial<OrgThread>).threads)).toEqual([])
    expect(ids(patched(a.file, a.thread.id, { movedTo: { task: 'orchard-other-node', title: 'Other' } } as Partial<OrgThread>).threads)).toEqual([])
    // A time that is no time never counts.
    const odd = { ...a.file, threads: a.file.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, at: 'soon' })) })) }
    expect(ids(odd.threads)).toEqual([])
  })

  it('never his answer to a letter: its answer is read on the letter\'s own thread (review 2026-11-28)', () => {
    const a = ask(emptyThreads(NODE), 'Yes, book the press for Saturday.', 5)
    const letter = { ...a.file, threads: a.file.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, via: 'letter' as const, letter: 'lt-0000aaaa' })) })) }
    expect(ids(letter.threads)).toEqual([])
    expect(ids(a.file.threads)).toEqual([a.thread.id])
  })
})

describe('a send its host delivered, drained later', () => {
  it('names only what waited when it was sent, never a message he wrote since', () => {
    const a = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 10)
    const b = ask(a.file, 'And is the cider press booked?', 2)
    expect(awaitingThreads(b.file.threads, NOW - 5 * 60_000).map((t) => t.id)).toEqual([a.thread.id])
  })
})

describe('what the op\'s outcome says', () => {
  it('a card that lists other tasks too is shown whole to the agent that keeps it, with the call that takes one off', () => {
    const line = handOffLine({ moved: [], linked: [{ id: 'th-aaaa1111', title: 'Apple pruning', list: { tasks: [{ id: 'task-saw', title: 'Buy a saw', done: true }, { id: 'task-prune', title: 'Prune row one' }] } }] })
    expect(line).toContain('Thread th-aaaa1111 "Apple pruning" lists this task now')
    expect(line).toContain('names 2 tasks to him as the ones doing this: task-saw "Buy a saw" (complete), task-prune "Prune row one".')
    expect(line).toContain('thread_update {"id":"th-aaaa1111","drop_tasks":["<its id>"]}')
    expect(line).not.toContain('gave way')
  })

  it('a full card says which task gave way to the new one, and one that could not be listed is not said to be', () => {
    const line = handOffLine({ moved: [], linked: [{ id: 'th-aaaa1111', title: 'Apple pruning', list: { tasks: [{ id: 'task-prune', title: 'Prune row one' }], gone: [{ id: 'task-saw', title: 'Buy a saw' }] } }] })
    expect(line).toContain('task-saw "Buy a saw" gave way')
    const failed = handOffLine({ moved: [], linked: [{ id: 'th-aaaa1111', title: 'Apple pruning', list: { failed: true } }] })
    expect(failed).toContain('could not list this task')
    expect(failed).not.toContain('lists this task now')
  })

  it('a thread the node named reads as before', () => {
    expect(handOffLine({ moved: [], linked: [{ id: 'th-aaaa1111', title: 'Apple pruning' }] })).toBe('Thread th-aaaa1111 "Apple pruning" lists this task now and is answered there. Say on its card here who has it (its hidden lines draw the card): he opens the answer from it.')
  })

  it('threads that wait and were not linked are named, with the call that lists the task on one', () => {
    const line = handOffLine({ moved: [], linked: [], unnamed: { task: 'task-press', threads: [{ id: 'th-aaaa1111', title: 'Apple pruning' }, { id: 'th-bbbb2222', title: 'Cider press' }], more: 2 } })
    expect(line).toContain('You named no thread')
    expect(line).toContain('th-aaaa1111 "Apple pruning", th-bbbb2222 "Cider press" and 2 more')
    expect(line).toContain('thread_update {"id":"th-aaaa1111","add_tasks":["task-press"]}')
    expect(line.length).toBeLessThan(420)
  })

  // 2026-12-22: a hand-off never moves the thread; the node names it to the task that got the work, which writes that thread.
  it('work that went to an Org node: the thread is never listed there nor moved; the sender names it in its next message', () => {
    const line = handOffLine({ moved: [], linked: [], unnamed: { task: 'node-orchard', node: true, threads: [{ id: 'th-aaaa1111', title: 'Apple pruning' }] } })
    expect(line).toContain('name it in your next message to that node ("thread":"th-aaaa1111")')
    expect(line).not.toContain('thread_move')
    expect(line).not.toContain('add_tasks')
  })

  it('nothing to say when nothing was handed on', () => {
    expect(handOffLine(null)).toBe('')
    expect(handOffLine({ moved: [], linked: [] })).toBe('')
    expect(AWAITING_NAMED_MAX).toBe(3)
  })
})

describe('a card that already names as many tasks as it holds', () => {
  const full = () => {
    const a = ask(emptyThreads(NODE), 'Which apple trees need pruning this week?', 3)
    const tasks = Array.from({ length: THREAD_TASKS_MAX }, (_, i) => `task-row-${i}`)
    return { id: a.thread.id, tasks, file: patched(a.file, a.thread.id, { tasks }) }
  }

  // 2026-12-28, real use: a card with 12 tasks of other work left out the thirteenth, the one doing the work, and nobody was told.
  it('the task an agent just gave the work goes on, and the oldest gives way', () => {
    const { id, tasks, file } = full()
    expect(updateThread(file, id, { add_tasks: ['task-new'] }, `task:${NODE}`, at(0)).thread.tasks).toEqual([...tasks.slice(1), 'task-new'])
    expect(updateThread(file, id, { add_tasks: [tasks[0]!] }, `task:${NODE}`, at(0)).thread.tasks).toEqual(tasks)
  })

  it('a task taken off leaves the others, and words that are no id take nothing off', () => {
    const { id, tasks, file } = full()
    expect(updateThread(file, id, { drop_tasks: [tasks[3]!, 'task-elsewhere'] }, `task:${NODE}`, at(0)).thread.tasks).toEqual(tasks.filter((x) => x !== tasks[3]))
    expect(updateThread(file, id, { drop_tasks: [tasks[0]!], add_tasks: ['task-new'] }, `task:${NODE}`, at(0)).thread.tasks).toEqual([...tasks.slice(1), 'task-new'])
    expect(updateThread(file, id, { add_tasks: ['Prune row one'] }, `task:${NODE}`, at(0)).thread.tasks).toEqual(tasks)
    expect(updateThread(file, id, { drop_tasks: tasks }, `task:${NODE}`, at(0)).thread.tasks).toBeUndefined()
  })

  it('his own attach takes nothing off: the picker says the card is full', () => {
    const { id, tasks, file } = full()
    expect(updateThread(file, id, { add_tasks: ['task-new'] }, 'human', at(0)).thread.tasks).toEqual(tasks)
  })
})

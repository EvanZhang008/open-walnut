/**
 * Answers survive a merge and a move (2026-12-19 check: a thread a task opened took in his messages of
 * an older thread by a merge, and 7 of the 8 stored no answer). Every message of his that a merge
 * (threads-model.ts mergeThreads, the thread_update merge_into door) or a move between nodes
 * (moveThreadOut, moveThreadIn: thread_move) carries keeps its `answer` and, with threads_requests, its
 * request and the replies named under it (the requests write layer run as the move write it is,
 * thread-requests-write.ts withRequests). A message that had no answer before the merge has none
 * after: the merge does not lose answers; one it never had is not made up either.
 *
 * Fails when a merge or move drops a message's answer, its request number, or a reply under it.
 * Invented gardening data only.
 */
import { describe, expect, it } from 'vitest'
import { mergeThreads, moveThreadIn, moveThreadOut, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { FIRST_MARKS, withRequests, type NumberMarks } from '../../../src/core/org/thread-requests-write.js'
import { requestsOf, standingAsk } from '../../../src/core/org/thread-requests.js'
import { withoutMergeSaid } from '../../../src/core/org/merge-message.js'

const NODE = 'node-garden'
const T0 = Date.parse('2026-12-08T18:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const file = (threads: OrgThread[], taskId = NODE): ThreadsFile => ({ version: 1, taskId, threads })
const msg = (id: string, min: number, text: string, answer?: { text: string; min: number; part?: boolean }): ThreadMessage => ({
  id, at: at(min), text, via: 'chat', ...(answer ? { answer: { text: answer.text, at: at(answer.min), ...(answer.part ? { part: true } : {}) } } : {}),
} as ThreadMessage)
const get = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!

const OLD = 'th-garden00old1'
const OPENED = 'th-garden00new1'
// His eight messages of 18:45 to 19:22, seven answered (one reply covering two of them), the last not yet.
const EIGHT: ThreadMessage[] = [
  msg('tm-00000000c001', 45, 'When do the dahlias come up?', { text: 'After the first frost, in late October.', min: 46 }),
  msg('tm-00000000c002', 48, 'How deep do they go back in?', { text: 'Six inches, crown up.', min: 50, part: true }),
  msg('tm-00000000c003', 52, 'And the cannas?', { text: 'The same way, a little deeper.', min: 55 }),
  msg('tm-00000000c004', 58, 'Where do they sit over winter?', { text: 'In dry peat in the shed, frost free.', min: 60, part: true }),
  msg('tm-00000000c005', 63, 'Check them how often?', { text: 'Once a month for rot.', min: 66 }),
  msg('tm-00000000c006', 70, 'What if one rots?', { text: 'Cut the soft part out and dust it with sulphur.', min: 74 }),
  msg('tm-00000000c007', 71, 'Is sulphur safe near the cat?', { text: 'Cut the soft part out and dust it with sulphur.', min: 74 }),
  msg('tm-00000000c008', 82, 'Thanks, and the gladioli?'),
]
const answersOf = (t: OrgThread) => Object.fromEntries(t.messages.map((m) => [m.id, m.answer ? { text: m.answer.text, at: m.answer.at } : null]))
/** The replies of each request of his messages (the thread's own first post is a request of the kept thread alone). */
const repliesOf = (t: OrgThread) => Object.fromEntries(requestsOf(t).filter((q) => q.messageIds.length).map((q) => [q.messageIds.join(','), q.replies.map((r) => ({ name: r.name, text: r.text }))]))

/** The old thread numbered as a node's write numbers it (answers become replies), with the thread the task opened at 19:51 beside it. */
function before(): { f: ThreadsFile; marks: NumberMarks } {
  const old: OrgThread = { id: OLD, title: 'Lifting the dahlias', state: 'answered', messages: EIGHT, createdAt: at(45), updatedAt: at(82) } as OrgThread
  const opened: OrgThread = {
    id: OPENED, title: 'Winter storage for the tubers', state: 'answered', messages: [], createdAt: at(111), updatedAt: at(111),
    opener: { text: 'The shed shelf is full: should the tubers go in the garage instead?', at: at(111), from: 'task' },
  } as unknown as OrgThread
  const r = withRequests(file([]), file([old, opened]), { node: NODE, marks: FIRST_MARKS, at: at(100) })
  return { f: r.file, marks: r.marks }
}

describe('a merge keeps every answer and reply of the messages it moves', () => {
  it('the numbered thread holds its answers as replies (the shape the merge is checked on)', () => {
    const { f } = before()
    const reqs = requestsOf(get(f, OLD))
    expect(reqs.length).toBeGreaterThan(0)
    expect(reqs.flatMap((q) => q.replies).length).toBeGreaterThanOrEqual(6)
  })

  it.each(['agent', 'human'] as const)('merged by %s into a thread the node opened later: every answer and reply kept', (by) => {
    const { f, marks } = before()
    const was = get(f, OLD)
    const merged = mergeThreads(f, OLD, OPENED, by, at(120), by === 'human' ? {} : { userWords: 'Thanks, and the gladioli?' }).file
    const after = withRequests(f, merged, { node: NODE, marks, at: at(120), move: {} }).file
    const into = withoutMergeSaid(get(after, OPENED), OLD)
    expect(into.messages.map((m) => m.id)).toEqual(EIGHT.map((m) => m.id))
    expect(answersOf(into)).toEqual(answersOf(was))
    // Seven of the eight answered before; the same seven after.
    expect(into.messages.filter((m) => m.answer).length).toBe(7)
    // Each request keeps its number and the replies named under it.
    expect(into.messages.map((m) => m.req)).toEqual(was.messages.map((m) => m.req))
    expect(repliesOf(into)).toEqual(repliesOf(was))
    // A write after the merge (any door) files no reply twice and drops none.
    const again = withRequests(after, after, { node: NODE, marks, at: at(121) }).file
    expect(repliesOf(withoutMergeSaid(get(again, OPENED), OLD))).toEqual(repliesOf(was))
  })
})

describe('the replies under a first post the merge ends', () => {
  const POST = 'Six pear trees along the wall need ties before the storm.', ONE = 'Four of the six are tied, two wait for wire.', TWO = 'The wire came and all six are tied.'
  type Reply = { id?: string; name: string; n?: number; kind: string; text: string; acted?: unknown; told?: boolean; was?: unknown; replaces?: string }
  const all = (t: OrgThread): Reply[] => [t.opener, ...t.messages].flatMap((h) => ((h as unknown as { replies?: Reply[] } | undefined)?.replies ?? []))
  /** A thread the node opened, with two results and a word on the way under its first post, and the thread it goes into. */
  function opened() {
    const from = { id: OLD, title: 'Pears', state: 'answered', by: `task:${NODE}`, messages: [], createdAt: at(1), updatedAt: at(1), opener: { text: POST, at: at(1), from: 'node', by: `task:${NODE}` } } as unknown as OrgThread
    const kept = { id: OPENED, title: 'Storm', state: 'answered', by: `task:${NODE}`, messages: [msg('tm-00000000d001', 3, 'Is the garden ready?')], createdAt: at(2), updatedAt: at(3), opener: { text: 'The storm comes at six.', at: at(2), from: 'node', by: `task:${NODE}` } } as unknown as OrgThread
    let r = withRequests(file([]), file([from, kept]), { node: NODE, marks: FIRST_MARKS, at: at(4) })
    const say = (text: string, min: number, said: object) => {
      const next = file(r.file.threads.map((t) => (t.id === OLD ? { ...t, reply: text, replyAt: at(min), updatedAt: at(min) } : t)))
      r = withRequests(r.file, next, { node: NODE, marks: r.marks, at: at(min), said: [{ thread: OLD, ...said }] as never, turn: { row: `row-${min}` } as never })
    }
    say(ONE, 5, { kind: 'answer' }); say('Fetching the wire.', 7, { kind: 'update', told: true }); say(TWO, 9, { kind: 'answer' })
    return r
  }
  const merged = (cur: ThreadsFile, marks: NumberMarks, record = true) => withRequests(cur, mergeThreads(cur, OLD, OPENED, 'agent', at(20), record ? {} : { record: false }).file, { node: NODE, marks, at: at(20), move: {} }).file

  it.each([['on one task', true], ['across two tasks, which leaves no record beside it', false]] as const)('%s: each is a message of the kept thread, unread as it was, one a newer result had taken the place of too', (_, record) => {
    const { file: cur, marks } = opened(), was = all(get(cur, OLD)).filter((r) => r.text !== POST), before = all(get(cur, OPENED)).length
    expect(was.map((r) => [r.text, !!r.acted])).toEqual([[ONE, false], ['Fetching the wire.', true], [TWO, false]])
    const kept = get(merged(cur, marks, record), OPENED), now = all(kept)
    // As it was, but for the name and the number it has there; `was` says the number it had.
    for (const r of was) { const { name: _n, n, in: _in, ...rest } = r as Reply & { in?: string }; expect(now.find((x) => x.id === r.id), r.text).toMatchObject({ ...rest, was: { thread: OLD, n } }) }
    // Its first post, its replies, and the merge's own message where the merge is one of two cards.
    expect(now.length).toBe(before + 1 + was.length + (record ? 1 : 0))
    expect(new Set(now.map((r) => r.id)).size).toBe(now.length)
    expect(requestsOf(kept).flatMap((q) => q.replies).filter((r) => !r.acted && [POST, ONE, TWO].includes(r.text)).map((r) => r.text)).toEqual([POST, ONE, TWO])
  })

  it('one he had pressed on stays pressed, and a correction still names the one it corrects', () => {
    const { file: cur, marks } = opened(), old = get(cur, OLD), ack = { at: at(10), how: 'ack', by: 'human' }
    const opener = old.opener as unknown as { replies: Reply[] }, [one, two] = [ONE, TWO].map((text) => opener.replies.find((r) => r.text === text)!)
    const pressed = file(cur.threads.map((t) => (t.id === OLD ? { ...t, opener: { ...opener, replies: opener.replies.map((r) => (r === one ? { ...r, acted: ack } : r === two ? { ...r, replaces: one!.name } : r)) } } as unknown as OrgThread : t)))
    const now = all(get(merged(pressed, marks), OPENED)), by = (text: string) => now.find((r) => r.text === text)!
    expect([by(ONE).acted, by(TWO).acted, by(TWO).replaces]).toEqual([ack, undefined, by(ONE).name])
  })

  it('a decision that waits on the kept thread waits as before, whatever came with the merge; the same one asked on both is asked once', () => {
    for (const both of [false, true]) {
      const { file: cur, marks } = opened(), asks = (id: string) => ({ state: 'needs', needsAt: at(12), ask: 'Wire or twine?', askId: `ask-${id}`, options: [{ label: 'Wire' }, { label: 'Twine' }], reply: 'Both hold a tree.', replyAt: at(12), updatedAt: at(12) })
      const next = file(cur.threads.map((t) => (t.id === OPENED ? { ...t, ...asks('0000garden01'), createdAt: at(0) } : both ? { ...t, ...asks('0000garden02') } : t) as unknown as OrgThread))
      const r = withRequests(cur, next, { node: NODE, marks, at: at(12), said: [{ thread: OPENED, kind: 'ask' }, ...(both ? [{ thread: OLD, kind: 'ask' }] : [])] as never, turn: { row: 'row-12' } as never })
      const kept = get(withRequests(r.file, mergeThreads(r.file, OLD, OPENED, 'agent', at(20), { sameDecision: true }).file, { node: NODE, marks: r.marks, at: at(20), move: {} }).file, OPENED)
      const waits = requestsOf(kept).map((q) => standingAsk(q.replies, kept as never)).filter((x) => !!x)
      expect(waits.map((x) => [x!.askId, x!.options, x!.acted])).toEqual([['ask-0000garden01', ['Wire', 'Twine'], undefined]])
      expect(all(kept).filter((x) => x.kind === 'ask' && !x.acted).length, 'asked once').toBe(1)
      expect(all(kept).filter((x) => !x.acted && [ONE, TWO].includes(x.text)).map((x) => x.text)).toEqual([ONE, TWO])
    }
  })
})

describe('a move to another node keeps every answer and reply', () => {
  it('thread_move: out of one node, into the other, answers, numbers and replies whole', () => {
    const { f } = before()
    const was = get(f, OLD)
    const out = moveThreadOut(f, OLD, { task: 'node-shed', title: 'Shed' }, 'agent', at(130))
    const there = moveThreadIn(file([], 'node-shed'), out.thread, { task: NODE, title: 'Garden' }, 'agent', at(130)).file
    const after = withRequests(file([], 'node-shed'), there, { node: 'node-shed', marks: FIRST_MARKS, at: at(130), move: { from: NODE } }).file
    const moved = get(after, OLD)
    expect(answersOf(moved)).toEqual(answersOf(was))
    expect(moved.messages.map((m) => m.req)).toEqual(was.messages.map((m) => m.req))
    expect(repliesOf(moved)).toEqual(repliesOf(was))
  })
})

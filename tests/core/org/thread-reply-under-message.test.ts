/**
 * A reply of the node is stored under the message of his it answers (src/core/org/thread-requests-edit.ts,
 * thread-requests-replies.ts, 2026-12-23: several messages of his can share one request number, and every
 * reply went under the first of them). When nothing names one: under the last of his the node had read,
 * never the first of the number. Names stay unique within the number, his acts find a reply wherever it is,
 * and the statuses say owed per message, with threads stored the old way reading as before. Invented garden data.
 */
import { boxWords } from '../../helpers/box-words.js'
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { SaidLine } from '../../../src/core/org/reply-said.js'
import { EARLIER_LABEL } from '../../../src/core/org/thread-reply-view.js'
import { requestsOf, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { withRequests, type RequestActs } from '../../../src/core/org/thread-requests-write.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

const NODE = 'node-garden'
const T = 'th-cdcdcdcd0001'
const S = '11111111-2222-4333-8444-555555555555'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const M1 = 'tm-c00001'
const M2 = 'tm-c00002'
const msg = (id: string, min: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'follow-up', ...extra } as ThreadMessage)
const get = (f: ThreadsFile) => f.threads.find((t) => t.id === T)!
function write(f: ThreadsFile, change: (t: OrgThread) => OrgThread, min: number, o: { acts?: RequestActs; said?: SaidLine[] } = {}): ThreadsFile {
  return withRequests(f, { ...f, threads: [change(get(f) as OrgThread)] }, { node: NODE, marks: { req: 9, thread: 9 }, at: at(min), ...o }).file
}
const start = (messages: ThreadMessage[]): ThreadsFile => write({ version: 1, taskId: NODE, threads: [] }, () => ({ id: T, title: 'Bed 3', state: 'working', messages, createdAt: at(1), updatedAt: at(1) } as OrgThread), 1)
const two = (second: Partial<ThreadMessage> = {}) => start([msg(M1, 1, 'How is bed 3 doing?'), msg(M2, 2, 'And does the hose still leak?', second)])
const summary = (text: string, min: number) => (t: OrgThread): OrgThread => ({ ...t, state: 'answered', reply: text, replyAt: at(min), reply_sid: S } as OrgThread)
const answer = (id: string, text: string, min: number, extra: Record<string, unknown> = {}) => (t: OrgThread): OrgThread => ({ ...t, state: 'answered', messages: t.messages.map((m) => (m.id === id ? { ...m, answer: { text, at: at(min), sid: S, ...extra } } : m)) } as OrgThread)
const patch = (id: string, p: Partial<ThreadMessage>) => (t: OrgThread): OrgThread => ({ ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, ...p } : m)) })
const under = (f: ThreadsFile) => get(f).messages.map((m) => ((m as { replies?: ThreadReply[] }).replies ?? []).map((r) => r.name))
const boxes = (f: ThreadsFile) => { const b = boxWords(status5Of(get(f), T0 + 900 * 60_000)); return [b[M1], b[M2]] }
const PENDING = { delivery: { state: 'pending', at: at(2) } } as Partial<ThreadMessage>
const READ = { delivery: { state: 'delivered', at: at(20) } } as Partial<ThreadMessage>

const DUG = 'Bed 3 is dug over and the grit is mixed in, ready for bulbs.'
const HOSE = 'The hose leaks at its joint by the greenhouse; a washer is on order.'

describe('where a reply is stored', () => {
  it('both messages share one number', () => {
    expect(get(two()).messages.map((m) => (m as { req?: number }).req)).toEqual([9, 9])
  })

  it('an answer on the second message is under the second, the first message\'s under the first', () => {
    let f = write(two(), answer(M1, DUG, 5), 5)
    expect(under(f)).toEqual([['A1'], []])
    f = write(f, answer(M2, HOSE, 9), 9)
    expect(under(f)).toEqual([['A1'], ['A2']])
    f = write(f, answer(M2, 'The washer came and the hose is dry at the joint now.', 40), 40)
    expect(under(f)).toEqual([['A1'], ['A2', 'A3']])
    expect(requestsOf(get(f))[0]!.replies.map((r) => r.name)).toEqual(['A1', 'A2', 'A3'])
  })

  it('a summary that names no message is under the last of his, each update beside the one before', () => {
    let f = write(two(), summary(DUG, 5), 5)
    f = write(f, summary(HOSE, 6), 6)
    expect(under(f)).toEqual([[], ['A1', 'A2']])
  })

  it('a message the node has not read yet is not the one answered', () => {
    let f = write(two(PENDING), summary(DUG, 5), 5)
    expect(under(f)).toEqual([['A1'], []])
    f = write(f, patch(M2, READ), 20)
    f = write(f, summary(HOSE, 25), 25)
    expect(under(f)).toEqual([['A1'], ['A2']])
  })

  it('an unread message of a later number does not take the summary either', () => {
    let f = write(start([msg(M1, 1, 'How is bed 3 doing?')]), answer(M1, DUG, 5), 5)
    f = write(f, (t) => ({ ...t, messages: [...t.messages, msg(M2, 8, 'And the hose?', PENDING)] }), 8)
    f = write(f, summary('Bed 3 is planted too: forty tulips, 15 cm deep.', 9), 9)
    expect(under(f)).toEqual([['A1', 'A2'], []])
  })

  it('a decision is under the last message read, and his choice finds it', () => {
    let f = write(two(), (t) => ({ ...t, state: 'needs', ask: 'New hose or a washer?', askId: 'ak-0000000001', options: [{ label: 'New hose' }, { label: 'Washer' }], needsAt: at(5), reply: 'The hose leaks. New hose or a washer?', replyAt: at(5) } as OrgThread), 5)
    expect(under(f)).toEqual([[], ['A1']])
    f = write(f, (t) => ({ ...t, state: 'working', by: 'human', messages: [...t.messages, msg('tm-c00003', 6, 'Washer', { answers: { ask_id: 'ak-0000000001' } } as never)] } as OrgThread), 6)
    expect(requestsOf(get(f))[0]!.replies[0]!.acted).toMatchObject({ how: 'choice' })
  })

  it('one chat message by two doors, its part on his newest message, then the whole reply on the older one: one reply by the message\'s id, on the newest', () => {
    const whole = `I looked at both.\n\n${HOSE}\n\nBed 3 is next.`
    const f = write(write(two(), answer(M2, HOSE, 5, { msgId: 'msg-1' }), 5), answer(M1, whole, 5, { msgId: 'msg-1' }), 5.1)
    expect(under(f)).toEqual([[], ['A1']])
    expect(requestsOf(get(f))[0]!.replies[0]!.text).toBe(whole)
    expect(boxes(f)).toEqual(['read', 'read'])
    // With no id nothing says they are one: two replies, each under its own message.
    const g = write(write(two(), answer(M2, HOSE, 5), 5), answer(M1, whole, 6), 6)
    expect(under(g)).toEqual([['A2'], ['A1']])
    expect(boxes(g)).toEqual(['read', 'read'])
  })

  it.each([['Nothing changed in the shed since Monday.', 'No'], ['Yes, both rows are in. The hose is at the greenhouse.', 'Yes'], ['It is 12 degrees in the greenhouse.', '12']])('"%s" on the first, then "%s" on the second: each under its own, in one write or two', (first, second) => {
    const one = write(two(), (t) => answer(M2, second, 5, { msgId: 'm2' })(answer(M1, first, 5, { msgId: 'm1' })(t)), 5)
    const apart = write(write(two(), answer(M1, first, 5, { msgId: 'm1' }), 5), answer(M2, second, 6, { msgId: 'm2' }), 6)
    for (const f of [one, apart]) expect(get(f).messages.map((m) => ((m as { replies?: ThreadReply[] }).replies ?? []).map((r) => r.text))).toEqual([[first], [second]])
  })

  it('two parts of one chat message for his two messages are two replies, each under its own', () => {
    const ids = { msgId: 'msg-1' }
    const one = write(two(), (t) => answer(M2, HOSE, 5, ids)(answer(M1, DUG, 5, ids)(t)), 5)
    const apart = write(write(two(), answer(M1, DUG, 5, ids), 5), answer(M2, HOSE, 5, ids), 5.1)
    for (const f of [one, apart]) expect(under(f)).toEqual([['A1'], ['A2']])
  })

  it('an answer on the first message, then a write that names none and goes on from it: it grows where it stands', () => {
    let f = write(two(), answer(M1, DUG, 5), 5)
    f = write(f, summary(`${DUG} The tulips are next.`, 9), 9)
    expect(under(f)).toEqual([['A1'], []])
    expect(requestsOf(get(f))[0]!.replies[0]!.text).toBe(`${DUG} The tulips are next.`)
    // The same words named for the second message are a reply of its own.
    f = write(f, answer(M2, `${DUG} The tulips are next. So is the hose.`, 12), 12)
    expect(under(f)).toEqual([['A1'], ['A2']])
  })

  it('new words that carry the unread ones as the earlier note are a reply of their own, under the last message read', () => {
    let f = write(two(PENDING), summary(DUG, 5), 5)
    expect(boxes(f)).toEqual(['read', 'unanswered'])
    f = write(f, patch(M2, READ), 20)
    f = write(f, summary(`${HOSE}\n\n${EARLIER_LABEL.en} ${DUG}`, 25), 25)
    expect(under(f)).toEqual([['A1'], ['A2']])
    expect(boxes(f)).toEqual(['read', 'read'])
  })

  it('two replies of one name, as the release before could write them: the later takes the next free name', () => {
    const f = two()
    const reply = (name: string, min: number, text: string, id: string): ThreadReply => ({ name, id, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', placed: true } as ThreadReply)
    const both = { ...get(f), messages: get(f).messages.map((m, i) => ({ ...m, replies: i === 0 ? [reply('A1', 5, DUG, 'rp-00000001')] : [reply('A1', 9, HOSE, 'rp-00000002')] })) } as OrgThread
    const g = write({ ...f, threads: [both] }, summary('The washer came and the hose is dry at the joint now.', 40), 40)
    expect(under(g)).toEqual([['A1'], ['A2', 'A3']])
    expect(requestsOf(get(g))[0]!.replies.map((r) => r.text)).toEqual([DUG, HOSE, 'The washer came and the hose is dry at the joint now.'])
  })
})

describe('his acts', () => {
  it('an Acknowledge by number and name finds the reply under any message', () => {
    let f = write(write(two(), answer(M1, DUG, 5), 5), answer(M2, HOSE, 9), 9)
    f = write(f, (t) => ({ ...t, updatedAt: at(12) }), 12, { acts: { thread: T, seen: [], replies: [{ req: 9, name: 'A2' }] } })
    expect(requestsOf(get(f))[0]!.replies.map((r) => [r.name, r.acted?.how])).toEqual([['A1', undefined], ['A2', 'ack']])
    expect(under(f)).toEqual([['A1'], ['A2']])
  })
})

describe('the statuses, per message', () => {
  it('the first is answered, the second still waits for its answer, then has it', () => {
    let f = write(two(PENDING), answer(M1, DUG, 5), 5)
    f = write(f, (t) => ({ ...t, state: 'working' }), 6)
    expect(boxes(f)).toEqual(['read', 'unanswered'])
    f = write(f, answer(M2, HOSE, 25), 25)
    expect(boxes(f)).toEqual(['read', 'read'])
  })

  it('an Acknowledge of the first message\'s reply leaves the second\'s to read', () => {
    let f = write(write(two(), answer(M1, DUG, 5), 5), answer(M2, HOSE, 9), 9)
    f = write(f, (t) => ({ ...t, updatedAt: at(12) }), 12, { acts: { thread: T, seen: [], replies: [{ req: 9, name: 'A1' }] } })
    expect(boxes(f)).toEqual(['acknowledged', 'read'])
  })

  it('his second message is on its way: WIP, also once he acknowledged the result before it', () => {
    let f = write(two(PENDING), answer(M1, DUG, 5), 5)
    f = write(f, (t) => ({ ...t, updatedAt: at(12), ackedAt: at(12), ackedResult: true } as OrgThread), 12, { acts: { thread: T, seen: 'all' } })
    expect(boxes(f)).toEqual(['acknowledged', 'unanswered'])
  })

  it('a message that was never sent waits for nothing', () => {
    const f = write(two({ delivery: { state: 'dropped', at: at(3) } } as Partial<ThreadMessage>), (t) => ({ ...answer(M1, DUG, 5)(t), state: 'working' }), 5)
    expect(under(f)).toEqual([['A1'], []])
    expect(boxes(f)[1]).not.toBe('unanswered')
  })

  it('one answer to both messages answers both', () => {
    const f = write(two(), (t) => answer(M2, HOSE, 5)(answer(M1, HOSE, 5)(t)), 5)
    expect(under(f)).toEqual([[], ['A1']])
    expect(boxes(f)).toEqual(['read', 'read'])
  })

  it('the same words named for the second message in another turn are its own answer', () => {
    let f = write(two(), answer(M1, 'Done.', 5), 5)
    f = write(f, answer(M2, 'Done.', 9), 9)
    expect(under(f)).toEqual([['A1'], ['A2']])
    expect(boxes(f)).toEqual(['read', 'read'])
  })

  it('a thread stored the old way (every reply under the first message) reads as before: both answered', () => {
    const f = two()
    const t = get(f)
    const reply = (name: string, min: number, text: string): ThreadReply => ({ name, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer' })
    const old = { ...t, messages: t.messages.map((m, i) => (i === 0 ? { ...m, replies: [reply('A1', 5, DUG), reply('A2', 9, HOSE)] } : { ...m, answer: { text: HOSE, at: at(9) } })) } as OrgThread
    expect(boxes({ ...f, threads: [old] })).toEqual(['read', 'read'])
    const bare = { ...t, messages: t.messages.map((m, i) => (i === 0 ? { ...m, replies: [reply('A1', 5, DUG)] } : { ...m, ...READ })) } as OrgThread
    expect(boxes({ ...f, threads: [bare] })).toEqual(['read', 'read'])
    // And its next reply is named after them all, under the message it answers.
    const next = write({ ...f, threads: [old] }, answer(M2, 'The washer came and the hose is dry at the joint now.', 40), 40)
    expect(requestsOf(get(next))[0]!.replies.map((r) => r.name)).toEqual(['A1', 'A2', 'A3', 'A4'].slice(0, requestsOf(get(next))[0]!.replies.length))
    expect(under(next)[1]).toHaveLength(1)
  })
})

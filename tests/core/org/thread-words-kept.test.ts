/**
 * What the node wrote is never overwritten by what it wrote next (src/core/org/thread-requests-replies.ts,
 * 2026-12-23: a second update within two minutes took the place of the first, which was then nowhere in
 * the thread). A different text is a reply of its own. One reply stays: the same words, a text holding the
 * other whole, or two doors of one write (the same chat message or op call), the longer text then followed
 * by the other's own paragraphs. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { TurnWrite } from '../../../src/core/org/turn-write-mark.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'

const NODE = 'node-garden'
const T = 'th-abababab0001'
const S = '11111111-2222-4333-8444-555555555555'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const msg = (id: string, min: number, text: string): ThreadMessage => ({ id, at: at(min), text, via: 'chat' })
const start = (messages: ThreadMessage[]): ThreadsFile => write({ version: 1, taskId: NODE, threads: [] }, () => ({ id: T, title: 'Bed 3', state: 'working', messages, createdAt: at(1), updatedAt: at(1) } as OrgThread), 1)
const get = (f: ThreadsFile) => f.threads.find((t) => t.id === T)!
function write(f: ThreadsFile, change: (t: OrgThread) => OrgThread, min: number, turn?: Partial<TurnWrite>): ThreadsFile {
  const t = change(get(f) as OrgThread)
  return withRequests(f, { ...f, threads: [t] }, { node: NODE, marks: { req: 9, thread: 9 }, at: at(min), ...(turn ? { turn: { sid: S, at: at(min), ...turn } } : {}) }).file
}
const summary = (text: string, min: number, state: 'working' | 'answered' = 'working') => (t: OrgThread): OrgThread => ({ ...t, state, reply: text, replyAt: at(min), reply_sid: S } as OrgThread)
const answer = (id: string, text: string, min: number, extra: Record<string, unknown> = {}) => (t: OrgThread): OrgThread => ({ ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, answer: { text, at: at(min), sid: S, ...extra } } : m)) })
const said = (f: ThreadsFile) => requestsOf(get(f)).flatMap((r) => r.replies.map((x) => [x.name, x.text]))
const asked = () => start([msg('tm-a00001', 1, 'How is bed 3 doing?')])

const FIRST = 'Bed 3 is dug over and the grit is mixed in, ready for bulbs.'
const SECOND = 'The hose at the greenhouse leaks at its joint; I ordered a washer.'

describe('a different text is its own reply', () => {
  it('two updates of one session a minute apart are both kept', () => {
    let f = write(asked(), summary(FIRST, 5), 5, { op: 'thread_update', call: 'op-1' })
    f = write(f, summary(SECOND, 6), 6, { op: 'thread_update', call: 'op-2' })
    expect(said(f)).toEqual([['A1', FIRST], ['A2', SECOND]])
  })

  it('also with nothing known of the writes', () => {
    let f = write(asked(), summary(FIRST, 5), 5)
    f = write(f, summary(SECOND, 5.5), 5.5)
    expect(said(f)).toEqual([['A1', FIRST], ['A2', SECOND]])
  })

  it('an answer written again in other words a minute later keeps the first, named as replaced', () => {
    let f = write(asked(), answer('tm-a00001', FIRST, 5), 5)
    f = write(f, answer('tm-a00001', SECOND, 6), 6)
    expect(said(f)).toEqual([['A1', FIRST], ['A2', SECOND]])
    expect(requestsOf(get(f))[0]!.replies[1]!.replaces).toBe('A1')
  })

  it('answers to two of his messages in one write are two replies', () => {
    let f = start([msg('tm-a00001', 1, 'How is bed 3 doing?'), msg('tm-a00002', 2, 'And the hose?')])
    f = write(f, (t) => answer('tm-a00002', SECOND, 5)(answer('tm-a00001', FIRST, 5)(t)), 5, { row: 'msg-1' })
    expect(said(f)).toEqual([['A1', FIRST], ['A2', SECOND]])
  })
})

describe('one reply stays one', () => {
  it('a text that grew is the same reply, however short it was', () => {
    let f = write(asked(), summary('Bed 3 is dug.', 5), 5)
    f = write(f, summary('Bed 3 is dug. The bulbs go in tomorrow.', 6), 6)
    expect(said(f)).toEqual([['A1', 'Bed 3 is dug. The bulbs go in tomorrow.']])
  })

  it('a shorter text the last reply holds whole adds nothing', () => {
    let f = write(asked(), summary(`${FIRST}\n\n${SECOND}`, 5), 5)
    f = write(f, summary(FIRST, 6), 6)
    expect(said(f)).toEqual([['A1', `${FIRST}\n\n${SECOND}`]])
  })

  it.each([['chat message', { row: 'msg-1' }], ['op call', { op: 'thread_update', call: 'op-1' }]])('two doors of one %s in other words: the longer, then the other\'s own paragraphs', (_name, turn) => {
    const long = `${SECOND}\n\nBed 4 waits for the grit, which comes on Friday.`
    let f = write(asked(), summary(FIRST, 5, 'answered'), 5, turn)
    f = write(f, answer('tm-a00001', long, 5.1), 5.1, turn)
    expect(said(f)).toEqual([['A1', `${long}\n\n${FIRST}`]])
    // The first door again: nothing more to say.
    f = write(f, summary(FIRST, 5.2, 'answered'), 5.2, turn)
    expect(said(f)).toEqual([['A1', `${long}\n\n${FIRST}`]])
  })

  it('a chat reply read later is the reply its own message filed', () => {
    let f = write(asked(), summary(FIRST, 5, 'answered'), 5, { row: 'msg-1' })
    f = write(f, answer('tm-a00001', `${SECOND} More to come.`, 5, { msgId: 'msg-1' }), 30)
    expect(said(f)).toEqual([['A1', `${SECOND} More to come.\n\n${FIRST}`]])
  })

  it('two doors in the same write keep both texts', () => {
    const f = write(asked(), (t) => summary(FIRST, 5, 'answered')(answer('tm-a00001', SECOND, 4)(t)), 5)
    expect(said(f)).toEqual([['A1', `${SECOND}\n\n${FIRST}`]])
  })

  it('holding words and the result of one write are both kept, the held ones as the working reply', () => {
    let f = write(asked(), summary('On it.', 5), 5, { row: 'msg-1' })
    f = write(f, answer('tm-a00001', SECOND, 5.1), 5.1, { row: 'msg-1' })
    expect(requestsOf(get(f))[0]!.replies.map((r) => [r.name, r.kind, r.text])).toEqual([['A1', 'working', 'On it.'], ['A2', 'answer', SECOND]])
  })

  it('two texts too long for one reply are two', () => {
    const wall = (w: string) => Array.from({ length: 1500 }, (_, i) => `${w}${i}`).join(' ')
    let f = write(asked(), summary(wall('rose'), 5, 'answered'), 5, { row: 'msg-1' })
    f = write(f, answer('tm-a00001', wall('tulip'), 5.1), 5.1, { row: 'msg-1' })
    expect(said(f).map(([n]) => n)).toEqual(['A1', 'A2'])
  })
})

it('a short word inside another word is not said by it: "No." beside "Nothing leaks" is kept', () => {
  let f = write(asked(), summary('No.\n\nThe tap by the shed is dry.', 5, 'answered'), 5, { row: 'msg-1' })
  f = write(f, answer('tm-a00001', 'Nothing leaks in the greenhouse; the joint holds since the new washer went in.', 5.1), 5.1, { row: 'msg-1' })
  expect(said(f)).toEqual([['A1', 'Nothing leaks in the greenhouse; the joint holds since the new washer went in.\n\nNo.\n\nThe tap by the shed is dry.']])
})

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
import { clipTo } from '../../../src/core/org/thread-answer-max.js'
import { requestsOf, standingAsk, TOLD } from '../../../src/core/org/thread-requests.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import { messageStatus, status5Of, statusItemsOf, threadStatus } from '../../../src/core/org/thread-status5.js'
import { named } from '../../../src/core/org/which-message-name.js'

const NODE = 'node-garden'
const T = 'th-abababab0001'
const S = '11111111-2222-4333-8444-555555555555'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const msg = (id: string, min: number, text: string): ThreadMessage => ({ id, at: at(min), text, via: 'chat' })
const start = (messages: ThreadMessage[]): ThreadsFile => write({ version: 1, taskId: NODE, threads: [] }, () => ({ id: T, title: 'Bed 3', state: 'working', messages, createdAt: at(1), updatedAt: at(1) } as OrgThread), 1)
const get = (f: ThreadsFile) => f.threads.find((t) => t.id === T)!
const NOW = T0 + 900 * 60_000
/** How many decisions wait on him. */
const decisions = (f: ThreadsFile) => statusItemsOf(get(f)).filter((x) => messageStatus(x.item, NOW) === 'decide').length
function write(f: ThreadsFile, change: (t: OrgThread) => OrgThread, min: number, turn?: Partial<TurnWrite>, tells = false): ThreadsFile {
  const t = change(get(f) as OrgThread)
  return withRequests(f, { ...f, threads: [t] }, { node: NODE, marks: { req: 9, thread: 9 }, at: at(min), ...(turn ? { turn: { sid: S, at: at(min), ...turn } } : {}), ...(tells ? { said: [{ thread: T, ...TOLD }] } : {}) }).file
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

describe('a part and the fuller text, on one message of his in one session', () => {
  const PUMP = 'The pump in the shed leaks and needs a new seal before the winter comes.'
  it.each([
    ['a paragraph of it', PUMP, `Both are done.\n\n${PUMP}\n\n${SECOND}`],
    ['its second sentence', PUMP, `Done. ${PUMP}`],
    ['a middle sentence', 'Pump done.', 'All well. Pump done. More later.'],
    ['a bullet', PUMP, `Both looked at:\n- ${PUMP}\n- ${SECOND}`],
    ['a sentence after a Chinese one', '\u6cf5\u4fee\u597d\u4e86\u3002', '\u90fd\u770b\u4e86\u3002\u6cf5\u4fee\u597d\u4e86\u3002\u660e\u5929\u518d\u6765\u3002'],
  ])('%s is one reply, the fuller text once, in either order', (_name, part, whole) => {
    const partFirst = write(write(asked(), summary(part, 5, 'answered'), 5, { op: 'thread_update', call: 'op-1' }), answer('tm-a00001', whole, 6, { msgId: 'msg-1' }), 6)
    const wholeFirst = write(write(asked(), answer('tm-a00001', whole, 5, { msgId: 'msg-1' }), 5), summary(part, 6, 'answered'), 6, { op: 'thread_update', call: 'op-1' })
    const oneRow = write(write(asked(), summary(part, 5, 'answered'), 5, { row: 'msg-1' }), answer('tm-a00001', whole, 5.1, { msgId: 'msg-1' }), 5.1)
    for (const f of [partFirst, wholeFirst, oneRow]) expect(said(f)).toEqual([['A1', whole]])
  })

  it.each([['No', 'Nothing changed in the shed since Monday.'], ['No', 'No frost is due before Friday.'], ['12', 'It is 12.5 degrees in the greenhouse.'], ['Bed 3', 'Bed 3 and bed 4 are dug.']])('"%s" does not stand in "%s": two replies', (part, whole) => {
    const f = write(write(asked(), summary(whole, 5, 'answered'), 5), summary(part, 6, 'answered'), 6)
    expect(said(f)).toEqual([['A1', whole], ['A2', part]])
  })

  it('a reply he acted on never grows: the fuller text is a new one, unread', () => {
    const whole = Array.from({ length: 500 }, (_, i) => `row${i}`).join(' ')
    for (const [first, then] of [[PUMP, `${PUMP} The seal costs 4 dollars.`], [clipTo(whole, 2000), whole]] as const) {
      let f = write(asked(), summary(first, 5, 'answered'), 5)
      f = withRequests(f, { ...f, threads: [{ ...get(f), updatedAt: at(6) }] }, { node: NODE, marks: { req: 9, thread: 9 }, at: at(6), acts: { thread: T, seen: [], replies: [{ req: 9, name: 'A1' }] } }).file
      f = write(f, answer('tm-a00001', then, 7), 7)
      expect(requestsOf(get(f))[0]!.replies.map((r) => [r.text, !!r.acted])).toEqual([[first, true], [then, false]])
    }
  })
})

describe('an old answer a longer reply holds, from before answers were marked', () => {
  it('stays where it is: a thread he finished shows nothing new at its next write', () => {
    const f = write(asked(), summary('x', 5), 5)
    const reply = { name: 'A1', id: 'rp-00000001', at: at(6), filedAt: at(6), kind: 'answer', from: 'summary', text: `${FIRST} ${SECOND}`, acted: { at: at(9), how: 'ack' } }
    // As the store hands it out: its words say which message they are.
    const old = named({ ...get(f), state: 'answered', reply: `${FIRST} ${SECOND}`, replyAt: at(6), messages: get(f).messages.map((m) => ({ ...m, answerFiled: undefined, answer: { text: SECOND, at: at(5) }, replies: [reply] })) } as unknown as OrgThread)
    const before = { ...f, threads: [old] }
    const after = write(before, (t) => ({ ...t, title: 'Bed three' }), 60)
    expect(said(after)).toEqual([['A1', `${FIRST} ${SECOND}`]])
    expect(threadStatus(get(after) as never, NOW)).toBe(threadStatus(old as never, NOW))
    expect(status5Of(get(after), T0)).toEqual(status5Of(old, T0))
    expect(get(after).messages[0]!.answer!.text).toBe(SECOND)
  })
})

describe('one reply stays one', () => {
  it('a text that grew is the same reply, however short it was', () => {
    let f = write(asked(), summary('Bed 3 is dug.', 5), 5)
    f = write(f, summary('Bed 3 is dug. The bulbs go in tomorrow.', 6), 6)
    expect(said(f)).toEqual([['A1', 'Bed 3 is dug. The bulbs go in tomorrow.']])
  })

  it('the store\'s own cut of a text is that text', () => {
    const whole = Array.from({ length: 500 }, (_, i) => `row${i}`).join(' ')
    let f = write(asked(), summary(clipTo(whole, 2000), 5, 'answered'), 5)
    f = write(f, answer('tm-a00001', whole, 6), 6)
    expect(said(f)).toEqual([['A1', whole]])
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

  it('holding words and the result of one write are both kept, the held ones told, nothing to press', () => {
    let f = write(asked(), summary('On it.', 5), 5, { row: 'msg-1' }, true)
    f = write(f, answer('tm-a00001', SECOND, 5.1), 5.1, { row: 'msg-1' })
    expect(requestsOf(get(f))[0]!.replies.map((r) => [r.name, r.kind, r.told === true, r.text])).toEqual([['A1', 'update', true, 'On it.'], ['A2', 'answer', false, SECOND]])
  })

  it('two texts too long for one reply are two', () => {
    const wall = (w: string) => Array.from({ length: 1500 }, (_, i) => `${w}${i}`).join(' ')
    let f = write(asked(), summary(wall('rose'), 5, 'answered'), 5, { row: 'msg-1' })
    f = write(f, answer('tm-a00001', wall('tulip'), 5.1), 5.1, { row: 'msg-1' })
    expect(said(f).map(([n]) => n)).toEqual(['A1', 'A2'])
  })
})

describe('a decision asked again in other words', () => {
  const needs = (ask: string, min: number, options = ['Washer', 'New hose'], askId = 'ak-0000000001') => (t: OrgThread): OrgThread => ({ ...t, state: 'needs', ask, askId, options: options.map((label) => ({ label })), needsAt: at(5), reply: ask, replyAt: at(min), reply_sid: S } as OrgThread)
  const stands = (f: ThreadsFile) => { const r = requestsOf(get(f))[0]!; return standingAsk(r.replies, get(f))?.name }
  const twice = () => write(write(asked(), needs(ASK, 5), 5), needs(AGAIN, 50), 50)
  const ASK = 'The hose leaks at its joint. A washer, or a new hose?'
  const AGAIN = 'The washer did not hold. Another washer, or a new hose for forty?'

  it('the old asking is kept, read, behind the new one, which alone stands', () => {
    const f = twice()
    const [old, now] = requestsOf(get(f))[0]!.replies
    expect(said(f)).toEqual([['A1', ASK], ['A2', AGAIN]])
    expect(old).toMatchObject({ kind: 'ask', ask: ASK, options: ['Washer', 'New hose'], acted: { how: 'legacy' } })
    expect(now).toMatchObject({ kind: 'ask', ask: AGAIN, replaces: 'A1' })
    expect(now!.acted).toBeUndefined()
    expect(stands(f)).toBe('A2')
    expect(decisions(f)).toBe(1)
    // One box asks him, none shows the old words as new.
    const s = status5Of(get(f), T0 + 900 * 60_000)
    expect(s.thread).toBe('decide')
    expect(Object.values(s.boxes).filter((b) => b === 'decide' || b === 'read')).toEqual(['decide'])
  })

  it('the same question asked twice is one; with other choices it is a new message with its own time, the old one over', () => {
    let f = write(asked(), needs(ASK, 5), 5)
    f = write(f, (t) => ({ ...needs(ASK, 5)(t), needsBuzzedAt: at(7) } as OrgThread), 7)
    expect(said(f)).toHaveLength(1)
    f = write(f, needs(ASK, 9, ['Washer', 'Tape it']), 9)
    expect(requestsOf(get(f))[0]!.replies.map((r) => [r.at, r.options, r.acted?.how])).toEqual([[at(5), ['Washer', 'New hose'], 'legacy'], [at(9), ['Washer', 'Tape it'], undefined]])
  })

  it('his choice in the box of either asking answers the one that stands', () => {
    const his = (extra: Record<string, unknown>) => (t: OrgThread): OrgThread => ({ ...t, state: 'working', by: 'human', messages: [...t.messages, { ...msg('tm-a00009', 60, 'New hose'), ...extra }] } as OrgThread)
    for (const extra of [{ answers: { ask_id: 'ak-0000000001' } }, { re: 'tm-a00001', reReplies: ['A1'], inBox: true }]) {
      const f = write(twice(), his(extra), 60)
      expect(requestsOf(get(f))[0]!.replies.map((r) => [r.name, r.acted?.how])).toEqual([['A1', 'legacy'], ['A2', 'choice']])
    }
  })

  it('asked again for a question of his that joins after it: it stands once, under that question, and the old asking stays', () => {
    let f = write(asked(), needs(ASK, 5), 5)
    f = write(f, needs(AGAIN, 50), 50, { row: 'msg-1' })
    f = write(f, (t) => ({ ...t, messages: [...t.messages, msg('tm-a00002', 49, 'Did the washer hold?')] } as OrgThread), 50)
    f = write(f, answer('tm-a00002', AGAIN, 50), 50, { row: 'msg-1' })
    expect(requestsOf(get(f)).map((r) => r.replies.map((x) => [x.text, x.kind, x.replaces, x.acted?.how]))).toEqual([
      [[ASK, 'ask', undefined, 'legacy']],
      [[AGAIN, 'ask', undefined, undefined]],
    ])
  })

  it('asked again after his question on it: it stands once, under his question, the first asking is read behind his first message', () => {
    for (const id of ['ak-0000000001', '']) {
      const ask = (min: number) => (t: OrgThread) => { const { askId, ...rest } = needs(ASK, min)(t); return (id ? { ...rest, askId } : rest) as OrgThread }
      let f = write(asked(), ask(5), 5)
      f = write(f, (t) => ({ ...t, state: 'working', by: 'human', ask: undefined, options: undefined, messages: [...t.messages, msg('tm-a00002', 20, 'Why not tape it?')] } as OrgThread), 20)
      f = write(f, answer('tm-a00002', 'Tape lets go once it is wet.', 25), 25)
      f = write(f, (t) => ({ ...ask(30)(t), needsAt: at(30), by: 'agent' } as OrgThread), 30)
      const all = requestsOf(get(f)).map((r) => [r.status, r.replies.filter((x) => x.kind === 'ask').map((x) => x.acted?.how)])
      expect(all, id || 'no id').toEqual([[expect.not.stringMatching('needs'), ['legacy']], ['needs', [undefined]]])
      expect(decisions(f)).toBe(1)
    }
  })

  it('one chat message that asks twice: another question keeps both, the same one with fewer choices is one message with those', () => {
    const FIRST = [ASK, ['Washer', 'New hose']]
    for (const [second, kept] of [[needs(AGAIN, 5), [FIRST, [AGAIN, ['Washer', 'New hose']]]], [needs(ASK, 5, ['Washer']), [[ASK, ['Washer']]]]] as const) {
      let f = write(asked(), needs(ASK, 5), 5, { row: 'msg-1' })
      f = write(f, second, 5.1, { row: 'msg-1' })
      expect(requestsOf(get(f))[0]!.replies.map((r) => [r.ask, r.options])).toEqual(kept)
      expect(decisions(f)).toBe(1)
    }
  })
})

describe('a decision put in the words of the message before it', () => {
  const Q = 'The hose leaks at its joint. A washer, or a new hose?'
  const ask = (min: number) => (t: OrgThread): OrgThread => ({ ...t, state: 'needs', ask: 'Washer or new hose?', askId: 'ak-0000000001', options: [{ label: 'Washer' }, { label: 'New hose' }], needsAt: at(min) } as OrgThread)
  const all = (f: ThreadsFile) => requestsOf(get(f)).flatMap((r) => r.replies.map((x) => [x.name, x.kind, x.text]))
  const unread = (f: ThreadsFile) => statusItemsOf(get(f)).filter((x) => x.item.author === 'node' && messageStatus(x.item, NOW) === 'read').length

  it('by another write seconds later: that message asks now', () => {
    const f = write(write(asked(), summary(Q, 5, 'answered'), 5, { op: 'thread_update', call: 'op-1' }), ask(5.2), 5.3, { op: 'thread_update', call: 'op-2' })
    expect([all(f), decisions(f), unread(f)]).toEqual([[['A1', 'ask', Q]], 1, 0])
    expect(requestsOf(get(f))[0]!.replies[0]).toMatchObject({ ask: 'Washer or new hose?', options: ['Washer', 'New hose'], askId: 'ak-0000000001' })
  })

  it('as the first post, days later: the post asks now', () => {
    const f = write({ version: 1, taskId: NODE, threads: [] }, () => ({ id: T, title: 'Hose', state: 'working', by: 'agent', opener: { text: Q, at: at(1), from: 'node', by: 'agent' }, reply: Q, replyAt: at(1), messages: [], createdAt: at(1), updatedAt: at(1) } as unknown as OrgThread), 1)
    const g = write(f, ask(8000), 8000)
    expect([all(g).filter(([, , text]) => text === Q), decisions(g), unread(g)]).toEqual([[['A1', 'ask', Q]], 1, 0])
    // The session went on without his pick: he never read the post, so it is his to read again.
    const { ask: _ask, options: _options, ...rest } = get(g) as unknown as Record<string, unknown>
    const h = write(g, () => ({ ...rest, state: 'working' }) as unknown as OrgThread, 8001)
    expect([decisions(h), unread(h), threadStatus(get(h) as never, NOW + 8001 * 60_000)]).toEqual([0, 1, 'read'])
  })

  it('his message, his Acknowledge or another answer between them: two', () => {
    const first = write(asked(), summary(Q, 5, 'answered'), 5)
    const wrote = write(first, (t) => ({ ...t, messages: [...t.messages, msg('tm-a00002', 6, 'Is it the old hose?')] } as OrgThread), 6)
    const read = structuredClone(first); (get(read).messages[0] as unknown as { replies: Array<Record<string, unknown>> }).replies[0]!.acted = { at: at(6), how: 'ack' }
    const answered = write(first, answer('tm-a00001', SECOND, 6), 6)
    for (const [i, f] of [wrote, read, answered].entries()) {
      const g = write(f, (t) => ({ ...ask(7)(t), reply: Q, replyAt: at(7) }) as OrgThread, 7)
      expect([all(g).filter(([, , text]) => text === Q).map(([, kind]) => kind), decisions(g)], String(i)).toEqual([['answer', 'ask'], 1])
    }
  })
})

describe('no limit on how many', () => {
  it('a hundred updates he has not read are all kept', () => {
    let f = asked()
    for (let i = 0; i < 100; i++) f = write(f, summary(`Row ${i} of the long bed is weeded.`, 5 + i), 5 + i)
    expect(said(f)).toHaveLength(100)
    expect(said(f)[0]).toEqual(['A1', 'Row 0 of the long bed is weeded.'])
    expect(said(f)[99]![0]).toBe('A100')
  })
})

it('a short word inside another word is not said by it: "No." beside "Nothing leaks" is kept', () => {
  let f = write(asked(), summary('No.\n\nThe tap by the shed is dry.', 5, 'answered'), 5, { row: 'msg-1' })
  f = write(f, answer('tm-a00001', 'Nothing leaks in the greenhouse; the joint holds since the new washer went in.', 5.1), 5.1, { row: 'msg-1' })
  expect(said(f)).toEqual([['A1', 'Nothing leaks in the greenhouse; the joint holds since the new washer went in.\n\nNo.\n\nThe tap by the shed is dry.']])
})

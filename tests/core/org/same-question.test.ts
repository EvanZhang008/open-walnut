/**
 * What a card line says of his message (experiment threads_request_response): the pure layer.
 *  - src/core/org/same-question.ts headsOf: which of his messages are one question, by the stored pointers;
 *  - request-words-write.ts withRequestWords: what a line's same, follows and asks store, and each refusal;
 *  - no status and no count changes with a grouping (thread-requests.ts).
 * The line's own form is tests/lib/card-tag-said.test.ts; the flow on a server is
 * tests/e2e/request-response.test.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'
import { headsOf, joinsAfter, saidAgain, typedAt } from '../../../src/core/org/same-question.js'
import { withRequestWords, type RequestWords } from '../../../src/core/org/request-words-write.js'
import { threadStatus } from '../../../src/core/org/thread-status5.js'
import { requestsOf, type RequestThread, type ThreadReply } from '../../../src/core/org/thread-requests.js'

const T = 'th-eeeeee000031'
const OTHER = 'th-eeeeee000032'
const at = (min: number) => new Date(Date.parse('2026-12-08T08:00:00.000Z') + min * 60_000).toISOString()
const reply = (name: string, min: number, text: string, extra: Partial<ThreadReply> = {}): ThreadReply => ({ name, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...extra })
type Msg = ThreadMessage & { req?: number; reqNode?: string; round?: string; replies?: ThreadReply[]; sameAs?: string; reactsTo?: { req: number } }
const msg = (n: number, min: number, text: string, extra: Partial<Msg> = {}): Msg => ({ id: `tm-a0000${n}`, at: at(min), text, via: 'chat', req: n, round: String.fromCharCode(64 + n), ...extra } as Msg)
const answered = (n: number, min: number, text: string, words: string, extra: Partial<Msg> = {}, r: Partial<ThreadReply> = {}): Msg =>
  msg(n, min, text, { answer: { text: words, at: at(min + 1), part: true }, answerFiled: undefined, replies: [reply(`${String.fromCharCode(64 + n)}1`, min + 1, words, r)], ...extra } as Partial<Msg>)
const thread = (messages: Msg[], extra: Partial<OrgThread> = {}, id = T): OrgThread => ({ id, title: 'Tulip bed', state: 'answered', messages, tno: 1, createdAt: at(1), updatedAt: at(1), ...extra } as OrgThread)
/** Three questions, each with its own number and answer; the first two answers he has read. */
const three = (sameAs: Array<string | undefined> = []) => thread([
  answered(1, 10, 'How deep do the tulips go?', '15 cm.', { sameAs: sameAs[0] }, { acted: { at: at(12), how: 'ack' } }),
  answered(2, 20, 'Tulips, how deep?', '15 cm, as I said.', { sameAs: sameAs[1] }, { acted: { at: at(22), how: 'ack' } }),
  answered(3, 30, 'What depth for the tulip bulbs?', '15 cm deep, pointed end up.', { sameAs: sameAs[2] }),
])
/** His questions, each by the numbers of its messages, in the order he first asked. */
const view = (t: OrgThread) => {
  const heads = headsOf(t.messages as Msg[])
  const out = new Map<string, number[]>()
  for (const m of t.messages as Msg[]) { const k = heads.get(m.id) ?? m.id; out.set(k, [...(out.get(k) ?? []), m.req!]) }
  return [...out.values()]
}
const all = () => true
const none = () => new Map()
const said = (t: OrgThread, same: number[], saw: (t: OrgThread, m: ThreadMessage) => boolean = all) => { const got = withRequestWords(t, { same }, saw, none); return got.refused[0] ?? got.t }
const plain = <X,>(x: X): X => JSON.parse(JSON.stringify(x)) as X

describe('which messages are one question', () => {
  const heads = (messages: Msg[]) => Object.fromEntries(headsOf(messages))
  it('a chain leads to its first: 3 to 2, 2 to 1', () => {
    expect(heads([msg(1, 1, 'a'), msg(2, 2, 'b', { sameAs: 'tm-a00001' }), msg(3, 3, 'c', { sameAs: 'tm-a00002' }), msg(4, 4, 'd')]))
      .toEqual({ 'tm-a00001': 'tm-a00001', 'tm-a00002': 'tm-a00001', 'tm-a00003': 'tm-a00001' })
  })
  it('a pointer on one message speaks for every message of its number', () => {
    expect(heads([msg(1, 1, 'a'), msg(2, 2, 'b'), { ...msg(2, 3, 'b2'), id: 'tm-b00002', sameAs: 'tm-a00001' }]))
      .toEqual({ 'tm-a00001': 'tm-a00001', 'tm-a00002': 'tm-a00001', 'tm-b00002': 'tm-a00001' })
  })
  it('a circle, a message that is not here, his own request, a reaction and a malformed value join nothing', () => {
    expect(heads([msg(1, 1, 'a', { sameAs: 'tm-a00002' }), msg(2, 2, 'b', { sameAs: 'tm-a00001' })])).toEqual({})
    // One that leads into a circle is its own head too.
    expect(heads([msg(1, 1, 'a', { sameAs: 'tm-a00002' }), msg(2, 2, 'b', { sameAs: 'tm-a00001' }), msg(3, 3, 'c', { sameAs: 'tm-a00001' })])).toEqual({})
    expect(heads([msg(1, 1, 'a', { sameAs: 'tm-a00001' }), msg(2, 2, 'b', { sameAs: 'tm-gone99' })])).toEqual({})
    expect(heads([msg(1, 1, 'a'), { ...msg(2, 2, 'ok, thanks'), req: undefined, reactsTo: { req: 1 } }, msg(3, 3, 'c', { sameAs: 'tm-a00002' })])).toEqual({})
    expect(heads([msg(1, 1, 'a'), msg(2, 2, 'b', { sameAs: 7 as unknown as string })])).toEqual({})
  })
  it('the head moved away: the rest stay together, and it is back with it', () => {
    const ms = [msg(1, 1, 'a'), msg(2, 2, 'b', { sameAs: 'tm-a00001' }), msg(3, 3, 'c', { sameAs: 'tm-a00002' })]
    expect(heads(ms.slice(1))).toEqual({ 'tm-a00002': 'tm-a00002', 'tm-a00003': 'tm-a00002' })
    expect(Object.keys(heads(ms))).toHaveLength(3)
  })
  it('the same number given by another node is another request', () => {
    expect(heads([msg(1, 1, 'a'), { ...msg(1, 2, 'b', { reqNode: 'node-shed', sameAs: 'tm-a00001' }), id: 'tm-b00001' }])).toEqual({ 'tm-a00001': 'tm-a00001', 'tm-b00001': 'tm-a00001' })
  })
})

describe('grouping is the drawing\'s alone', () => {
  it('the requests, their statuses and counts are what they are with no grouping', () => {
    const [plainOnes, grouped] = [three(), three([undefined, 'tm-a00001', 'tm-a00002'])].map((t) => t as unknown as RequestThread)
    expect(requestsOf(grouped!).map((r) => [r.no, r.status])).toEqual([[1, 'done'], [2, 'done'], [3, 'fyi']])
    expect(plain(requestsOf(grouped!))).toEqual(plain(requestsOf(plainOnes!)))
    expect(threadStatus(grouped as never, Date.parse(at(600)))).toBe(threadStatus(plainOnes as never, Date.parse(at(600))))
  })
})

describe('what a line\'s same stores', () => {
  const pointers = (x: unknown) => ((x as OrgThread).messages as Msg[]).map((m) => m.sameAs)
  it('his newest message points at the one named; several named are one union', () => {
    expect(pointers(said(three(), [1]))).toEqual([undefined, undefined, 'tm-a00001'])
    const t = said(three(), [1, 2]) as OrgThread
    expect(view(t)).toEqual([[1, 2, 3]])
    expect(pointers(said(three(), [2, 1]))).toEqual(pointers(t))
    // Said again: nothing to write.
    expect(said(t, [1, 2])).toBe(t)
    expect(said(t, [3, 2])).toBe(t)
  })
  it('a question grouped already is joined by its head, never in a circle', () => {
    const t = said(three([undefined, undefined, 'tm-a00002']), [1]) as OrgThread
    expect(view(t)).toEqual([[1, 2, 3]])
  })
  it('a message the reply did not read is never the one grouped', () => {
    expect(pointers(said(three(), [1], (_t, m) => m.id !== 'tm-a00003'))).toEqual([undefined, 'tm-a00001', undefined])
  })
  it('same="" takes the newest grouping off whole, from the message that says so too, and gives the exact view back', () => {
    const grouped = said(three(), [1, 2]) as OrgThread
    expect(plain(said(grouped, []))).toEqual(plain(three()))
    const later = { ...grouped, messages: [...grouped.messages, msg(4, 40, 'No, the second one was about the daffodils.')] } as OrgThread
    expect(view(said(later, []) as OrgThread)).toEqual([[1], [2], [3], [4]])
  })
  it('each refusal, in the words a refused place gets', () => {
    const why = (x: unknown) => x as { code: string; why: string }
    expect(why(said(three(), [9]))).toEqual({ what: 'same', code: 'unknown', why: `#9 is no request of ${T}; its requests: #1, #2, #3` })
    const other = thread([msg(7, 5, 'Is the hose long enough?')], {}, OTHER)
    expect(why(withRequestWords(three(), { same: [7] }, all, () => new Map([[7, other]])).refused[0])).toEqual({ what: 'same', code: 'elsewhere', why: `#7 is on ${OTHER}: say it in ${OTHER}'s line` })
    expect(why(said(three(), [3])).code).toBe('own')
    expect(why(said(three(), [])).code).toBe('nothing')
    expect(why(said(thread([]), [1])).code).toBe('nothing')
    expect(why(said(thread([msg(2, 2, 'a')], { opener: { text: 'Frost tonight', at: at(1), from: 'trigger', req: 1, round: 'A' } as OrgThread['opener'] }), [1])).code).toBe('opener')
    expect(why(said({ ...three(), closed: { by: 'human', at: at(50), how: 'acked' } } as OrgThread, [1])).code).toBe('closed')
  })
})

describe('what a line\'s follows and asks store', () => {
  const put = (t: OrgThread, said: RequestWords, saw = all as (t: OrgThread, m: ThreadMessage) => boolean) => withRequestWords(t, said, saw, none)
  const newest = (t: OrgThread) => { const m = t.messages.at(-1) as Msg & { followsTo?: string; asks?: string }; return { followsTo: m.followsTo, asks: m.asks } }
  it('his newest message is a new request that names the one it goes on from, with its one line', () => {
    const { t, refused } = put(three(), { follows: [1], asks: 'How deep do tulips go in sand?' })
    expect(refused).toEqual([])
    expect(newest(t)).toEqual({ followsTo: 'tm-a00001', asks: 'How deep do tulips go in sand?' })
    expect(view(t)).toEqual([[1], [2], [3]])
    // His own words stay as typed, and the same line again writes nothing.
    expect(t.messages.map((m) => m.text)).toEqual(three().messages.map((m) => m.text))
    expect(put(t, { follows: [1], asks: 'Said another way' }).t).toBe(t)
    expect(newest(put(t, { follows: [] }).t).followsTo).toBeUndefined()
  })
  it('a thanks asks nothing, so it writes no head', () => {
    const thanked = thread([...three().messages as Msg[], { ...msg(4, 40, 'ok, thanks'), req: undefined, reactsTo: { req: 3 } }])
    expect(put(thanked, { asks: 'Thanks' }).t).toBe(thanked)
  })
  it('it never goes on from the question it asks again or a number that is not here, and the rest of the line still stands; from a first post it is in the Request of that one', () => {
    const got = put(three(), { same: [1], follows: [1] })
    expect(got.refused).toMatchObject([{ what: 'follows', code: 'own' }])
    expect(view(got.t)).toEqual([[1, 3], [2]])
    const bad = put(three(), { follows: [9], asks: 'How deep?' })
    expect([bad.refused.map((r) => [r.what, r.code]), newest(bad.t)]).toEqual([[['follows', 'unknown']], { followsTo: undefined, asks: 'How deep?' }])
    const opened = thread([msg(2, 2, 'a')], { opener: { text: 'Frost tonight', at: at(1), from: 'trigger', req: 1, round: 'A' } as OrgThread['opener'] })
    const inPost = put(opened, { follows: [1] })
    expect([inPost.refused, (inPost.t.messages[0] as { sameAs?: string }).sameAs]).toEqual([[], 'opener'])
    expect(put({ ...three(), closed: { by: 'human', at: at(50), how: 'acked' } } as OrgThread, { asks: 'How deep?' }).t.messages).toEqual(three().messages)
  })
  it('a message sent while the reply was written is not spoken for', () => {
    const t = put(three(), { asks: 'How deep, again?' }, (_t, m) => m.id !== 'tm-a00003').t
    expect((t.messages as Array<Msg & { asks?: string }>).map((m) => m.asks)).toEqual([undefined, 'How deep, again?', undefined])
  })
})

describe('typed on words that answer none of his (kept under his message, drawn on their own)', () => {
  const none = { id: 'rp-none', noAnswer: true as const }
  const box = answered(1, 10, 'How deep do the tulips go?', '15 cm.')
  const kept = { ...box, replies: [...box.replies!, reply('A2', 14, 'The bed was measured.', none)] } as Msg
  const typed = (extra: object) => msg(2, 20, 'And the roses?', { re: box.id, ...extra } as Partial<Msg>)
  it.each([['by the reply he pressed', { replyTo: { thread: T, id: 'rp-none' }, pressedReply: true }], ['by the name his send gave', { reReplies: ['A2'] }]])('is in no box of his, known %s', (_how, extra) => {
    expect(typedAt([kept, typed(extra)], typed(extra)).re).toBe('rp-none')
  })
  it.each([['the answer beside it', { reReplies: ['A1'] }], ['both', { reReplies: ['A1', 'A2'] }], ['none by name', {}], ['both, the later kept as what he replied to', { reReplies: ['A1', 'A2'], replyTo: { thread: T, id: 'rp-none' } }], ['the question alone, the words the server took it for a reply to', { replyTo: { thread: T, id: 'rp-none' } }]])('typed on %s, it is in the box it names', (_how, extra) => {
    expect(typedAt([kept, typed(extra)], typed(extra)).re).toBe(box.id)
  })
  it('one filed in that box before this rule is not taken for one the agent said he asked again', () => {
    const old = typed({ sameAs: box.id, reReplies: ['A2'] })
    expect(saidAgain([kept, old], old)).toEqual([])
    expect(headsOf([kept, old]).get(old.id)).toBe(box.id)
  })
  it('one stored under the summary before this rule, and filed in his question by it, is read as it was: never one asked again', () => {
    const old = typed({ re: 'description', sameAs: box.id, replyTo: { thread: T, id: 'rp-none' } })
    expect(typedAt([kept, old], old).re).toBe(box.id)
    expect(saidAgain([kept, old], old)).toEqual([])
  })
  it('two lines typed in the box of the question go together, whatever the first was taken for a reply to', () => {
    const first = typed({ replyTo: { thread: T, id: 'rp-none' } }), next = msg(3, 21, 'The old ones.', { re: box.id } as Partial<Msg>)
    expect(joinsAfter([kept, first, next], first, next)).toBe(true)
  })
  it('a line on the question and one on the words that answer none do not', () => {
    const first = typed({ replyTo: { thread: T, id: 'rp-none' } }), next = msg(3, 21, 'And the tap?', { re: box.id, replyTo: { thread: T, id: 'rp-none' }, pressedReply: true } as Partial<Msg>)
    expect(joinsAfter([kept, first, next], first, next)).toBe(false)
  })
})

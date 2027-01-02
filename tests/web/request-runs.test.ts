/** Which boxes of a thread card make one Request, and what its head says (web/src/components/org/request-runs.ts). */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { firstDrawn } from '../../web/src/components/org/drawn-open'
import { cardHeads, headOfBox, inAskedOrder, onlyDrawnIn, requestHeads, runOfBox, runsOf, withStoredReplies } from '../../web/src/components/org/request-runs'
import type { CardBox, CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'

type Box = CardBox<OrgThread['messages'][number]>
const m = (id: string, req: number | undefined, more: Record<string, unknown> = {}) => ({ id, at: `2026-12-23T09:${String(10 + Number(id.slice(1))).padStart(2, '0')}:00.000Z`, text: `words ${id}`, via: 'chat', ...(req !== undefined ? { req, round: 'A' } : {}), ...more })
const thread = (messages: unknown[]) => ({ id: 'th-1', title: 'Heater', state: 'working', messages }) as unknown as OrgThread
const box = (id: string, t: OrgThread, more: Partial<Box> = {}): Box => ({ key: id, ackId: id, kind: 'answer', messages: t.messages.filter((x) => x.id === id), text: `answer ${id}`, at: '2026-12-23T10:00:00.000Z', ack: null, ...more })

describe('the Requests of a thread', () => {
  const t = thread([
    m('m1', 57, { asks: 'Why does the heater stop?' }), m('m2', 58, { asks: 'Can the pump start later?', followsTo: 'm1' }),
    m('m3', 59, { asks: 'Why, again?', sameAs: 'm1' }), m('m4', 60, { reactsTo: { req: 58 } }), m('m5', 61),
  ])
  const heads = requestHeads(t)

  it('one question asked twice is one Request, by the line of the first; the others are numbered by when they were asked', () => {
    expect(heads.get('m3')).toBe(heads.get('m1'))
    expect(heads.get('m1')).toMatchObject({ id: 'm1', n: 1, times: 2, title: 'Why does the heater stop?' })
    expect(heads.get('m2')).toMatchObject({ n: 2, times: 1, follows: { id: 'm1', n: 1 } })
    // No title on any message of it: no Request, so no number; its words are drawn all the same.
    expect(heads.get('m5')).toEqual({ id: 'm5', n: 0, times: 1 })
  })
  it('only those with a title are numbered, in the order he asked; one that comes later moves no group', () => {
    const ms = [m('m1', 1), m('m2', 2, { asks: 'The pump' }), m('m3', 3, { answer: { text: 'Yes.', at: '1' } }), m('m4', 4, { followsTo: 'm1' }), m('m5', 5, { asks: 'The hose', asksAbout: 'Long enough for bed 3?', followsTo: 'm1' })]
    const shown = (messages: unknown[]) => [...new Set(requestHeads(thread(messages)).values())].map((h) => [h.id, h.n, h.title])
    const none = shown(ms.map(({ asks: _a, ...x }: Record<string, unknown>) => x))
    expect(none.map(([, n]) => n)).toEqual(none.map(() => 0))
    const some = shown(ms)
    expect(some.filter(([, n]) => n)).toEqual([['m1', 1, 'The pump'], ['m5', 2, 'The hose']])
    expect(requestHeads(thread(ms)).get('m5')).toMatchObject({ about: 'Long enough for bed 3?' })
    expect(requestHeads(thread(ms)).get('m5'), 'what it goes on from is no Request').not.toHaveProperty('follows', { id: 'm4', n: 0 })
    const titled = shown(ms.map((x) => (x.id === 'm3' ? { ...x, asks: 'The timer' } : x)))
    expect(titled.map(([id]) => id)).toEqual(some.map(([id]) => id))
    expect(titled.map(([, n]) => n)).toEqual([1, 2, 0, 3])
  })
  it('his thanks asks nothing, so it is no Request', () => {
    expect(heads.get('m4')).toBeUndefined()
    expect(headOfBox(heads, box('m4', t))).toBeUndefined()
  })
  // 2026-12-26: a choice, or his thanks on a decision, has no number: a "Message" beside the Request after a reload. Its place is the question it was filed on, never a guess.
  it('his words on a decision that have no number are in the Request that asked it, asked no second time; with no sure record of the question they are in none', () => {
    const ask = (askId: string) => ({ replies: [{ id: `rp-${askId}`, name: 'A1', at: '2026-01-05T08:00:00.000Z', filedAt: '2026-01-05T08:00:00.000Z', kind: 'ask', text: 'Now?', ask: 'Now?', from: 'ask', askId }] })
    const act = { reactsTo: { req: 58 } }
    const answered = thread([m('m1', 57, { asks: 'The heater', ...ask('ask-1') }), m('m2', 58, { asks: 'The pump', ...ask('ask-2') }),
      m('m3', undefined, { ...act, answers: { ask_id: 'ask-1' } }), m('m4', undefined, { ...act, onQuestion: { askId: 'ask-1', thanks: true } }), m('m5', undefined, { ...act, onQuestion: { under: 'm1' } }), m('m6', undefined, { ...act, took: { askId: 'ask-1' } }),
      // The task's own question took the older decision's id on a row from before; one no message holds; his plain thanks.
      m('m7', undefined, { ...act, took: { askId: 'ask-1', state: 'answered' } }), m('m8', undefined, { ...act, answers: { ask_id: 'ask-9' } }), m('m9', undefined, act),
      // His own words on it from before, numbered: as they were drawn.
      m('m10', 59, { took: { askId: 'ask-1' } })])
    const h = requestHeads(answered)
    expect(['m3', 'm4', 'm5', 'm6'].map((id) => h.get(id)?.id)).toEqual(['m1', 'm1', 'm1', 'm1'])
    expect(['m7', 'm8', 'm9', 'm10'].map((id) => h.get(id)?.id)).toEqual([undefined, undefined, undefined, 'm10'])
    expect(h.get('m1')).toMatchObject({ n: 1, times: 1, title: 'The heater' })
  })
  it('his thanks typed in the box of a Request is in it, asked no second time; typed in no message of his it is in none', () => {
    const thanks = (id: string, re?: string) => m(id, undefined, { reactsTo: { req: 58 }, ...(re ? { re } : {}) })
    const h = requestHeads(thread([m('m1', 57, { asks: 'The heater' }), m('m2', 58, { asks: 'The pump' }), thanks('m3', 'm1'), thanks('m4', 'description'), thanks('m5')]))
    expect(['m3', 'm4', 'm5'].map((id) => h.get(id)?.id)).toEqual(['m1', undefined, undefined])
    expect(h.get('m1')).toMatchObject({ n: 1, times: 1 })
  })
  it('a Request stands where its first box stands; a decision keeps its own box', () => {
    const line = ['m1', 'm2', 'm3', 'm5'].map((id) => ({ b: box(id, t) }))
    expect(runsOf(line, (b) => runOfBox(heads, b as Box)).map((r) => r.map((x) => x.b.key))).toEqual([['m1', 'm3'], ['m2'], ['m5']])
    expect(runOfBox(heads, box('m3', t, { kind: 'decision' }))).toBe('decision m3')
  })
  it('words on their way to the thread are no Request yet: they stand by themselves', () => {
    expect(requestHeads(thread([{ ...m('m1', 57), replies: [{ name: 'A1', at: '1', filedAt: '1', kind: 'answer', text: 'Yes.', from: 'answer' }] } as never, m('m2', undefined)])).get('m2')).toEqual({ id: 'm2', n: 0, times: 1 })
  })
})

describe('the order of a card\'s runs', () => {
  it('goes by when each was first asked, words of the node by when they came', () => {
    const x = (id: string, asked: string | null, at: string) => ({ b: { key: id, at, messages: asked ? [{ id, at: asked }] : [] } })
    const runs = [[x('m2', '02', '03')], [x('u1', null, '04')], [x('m1', '01', '09'), x('m5', '05', '06')]]
    expect(inAskedOrder(runs).map((r) => r[0]!.b.key)).toEqual(['m1', 'm2', 'u1'])
  })
  it('older words with no title that only stand in a Request do not place it: a question between the two that gets its title stands over it', () => {
    const said = (id: string, req: number, more: Record<string, unknown> = {}) => m(id, req, { readsNothing: true, ...more, replies: [{ name: 'A1', id: `r${id}`, at: '2026-12-23T10:00:00.000Z', filedAt: '2026-12-23T10:00:00.000Z', kind: 'answer', from: 'answer', placed: true, text: `answer ${id}` }] })
    const t = thread([said('m1', 57), said('m2', 58), said('m3', 59, { asks: 'The fish' })])
    const titled = thread([said('m1', 57), said('m2', 58, { asks: 'The pump' }), said('m3', 59, { asks: 'The fish' })])
    const draw = (x: OrgThread): string[][] => {
      const guest = (b: Box) => onlyDrawnIn(x, b, () => false), heads = cardHeads(x), line = x.messages.map((y) => ({ b: box(y.id, x) }))
      const { runs } = firstDrawn('th-guest', { open: line.map((y) => y.b), earlier: [] }, () => false, () => [], (b) => runOfBox(heads, b), false, guest)
      return inAskedOrder(runsOf(line, (b) => runs.get(b.key)!), undefined, guest).map((r) => r.map((y) => y.b.key))
    }
    expect(draw(t)).toEqual([['m1', 'm2', 'm3']])
    expect(draw(titled)).toEqual([['m2'], ['m1', 'm3']])
  })
  it('on the lighter card goes by the earliest of its messages, so boxes filed in another order by a press change no places', () => {
    const x = (id: string, asked: string[], at: string) => ({ b: { key: id, at, messages: asked.map((a, i) => ({ id: `${id}.${i}`, at: a })) } })
    const pump = [x('m2', ['02'], '03')], newer = x('m5', ['05'], '06'), older = x('m1', ['01'], '09')
    const order = (heater: typeof pump) => inAskedOrder([pump, heater], undefined, undefined, true).map((r) => r.map((y) => y.b.key).sort().join())
    expect(order([older, newer])).toEqual(['m1,m5', 'm2'])
    expect(order([newer, older])).toEqual(['m1,m5', 'm2'])
    expect(order([x('m1', ['05', '01'], '09')])).toEqual(['m1', 'm2'])
  })
})

describe('what he has in front of him keeps its place', () => {
  it('a question the agent says later he asked before joins its Request only as the card is drawn anew', () => {
    const own = { asks: 'Which bed gets the beans?' }
    const before = thread([m('m1', 57, own), m('m2', 58, own), m('m3', 59, own)])
    const after = thread([m('m1', 57, own), m('m2', 58, own), m('m3', 59, { ...own, sameAs: 'm1' })])
    const draw = (t: OrgThread, id = 'th-still') => firstDrawn(id, { open: t.messages.map((x) => box(x.id, t)), earlier: [] }, () => false, () => [], (b) => runOfBox(requestHeads(t), b)).runs
    draw(before)
    expect(draw(after).get('m3')).not.toBe('m1')
    expect(draw(after, 'th-anew').get('m3')).toBe('m1')
  })
  it('one that comes while he looks is in its Request at once: one Request is one card', () => {
    const more = thread([m('m1', 57), m('m2', 58), m('m3', 59, { sameAs: 'm1' })])
    const draw = (t: OrgThread) => firstDrawn('th-joins', { open: t.messages.map((x) => box(x.id, t)), earlier: [] }, () => false, () => [], (b) => runOfBox(requestHeads(t), b)).runs
    draw(thread([m('m1', 57), m('m2', 58)]))
    expect(draw(more).get('m3')).toBe('m1')
  })
})

describe('a read message whose answer the thread keeps only as a reply', () => {
  const t = thread([m('m1', 57, { replies: [{ name: 'A1', at: '2026-12-23T09:20:00.000Z', filedAt: 'x', kind: 'working', text: 'On it', from: 'answer' }, { name: 'A2', at: '2026-12-23T09:30:00.000Z', filedAt: 'x', kind: 'answer', text: 'On Saturday.', from: 'summary' }] })])
  const card = (earlier: Box[]): CardBoxes<OrgThread['messages'][number]> => ({ decision: null, open: [], earlier })
  it('has it as its Response, said once', () => {
    const his = box('m1', t, { kind: 'waiting', text: undefined, waits: false })
    const update: Box = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'On  Saturday.', at: '2026-12-23T09:30:00.000Z', ack: null }
    const out = withStoredReplies(card([his, update]), t)
    expect(out.earlier).toHaveLength(1)
    expect(out.earlier[0]).toMatchObject({ key: 'm1', kind: 'answer', text: 'On Saturday.', at: '2026-12-23T09:30:00.000Z' })
  })
  it('an answer it has already stays', () => {
    const c = card([box('m1', t)])
    expect(withStoredReplies(c, t)).toBe(c)
  })
})

describe('words of his that are only drawn in a Request', () => {
  const t = thread([m('m1', 1, { asks: 'Dig the bed' }), m('m2', 2), m('m3', 1), m('m4', 3)]), box = (...ids: string[]) => ({ messages: ids.map((id) => ({ id })) })
  const none = () => false
  it('stand in it on the card, and are none of it for what he writes from its own Reply', () => {
    expect(headOfBox(cardHeads(t), box('m2') as never)?.id).toBe('m1')
    expect(['m1', 'm2', 'm3', 'm4'].map((id) => onlyDrawnIn(t, box(id), none))).toEqual([false, true, false, true])
    expect(onlyDrawnIn(t, box('m2', 'm3'), none), 'one of them is of it').toBe(false)
  })
  it('his answer to a decision asked in it is of it, and so is a box with no words of his', () => {
    expect(onlyDrawnIn(t, box('m2'), (id) => id === 'm2')).toBe(false)
    expect(onlyDrawnIn(t, box(), none)).toBe(false)
  })
})

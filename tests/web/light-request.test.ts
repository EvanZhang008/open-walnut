/**
 * The lighter card draws a decision inside the Request it was asked in (web/src/components/org/light-request.ts):
 * under his words, by its time, in the list and By conversation. The decision's box is still the one box of it.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { asksAlone, asRequest, atTheirQuestion, homeOf, placeInside, saidBefore, withSaid } from '../../web/src/components/org/light-request'
import { requestHeads, runOfBox, runsOf } from '../../web/src/components/org/request-runs'
import { asksNamed } from '../../web/src/components/org/request-stands'
import { asksAt } from '../../web/src/components/org/kept-question'
import { greyedIn } from '../../web/src/components/org/ThreadTimeList'
import { status5Of } from '../../src/core/org/thread-status5'
import { DECISION_BOX, type AckStays } from '../../web/src/components/org/ack-stay'
import { boxesIn, itemsOfThread, withAnswered } from '../../web/src/components/org/thread-time-model'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

type Box = CardBox<OrgThread['messages'][number]>
const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const ASK = 'Does the paper-boat race start on Tuesday?'
const reply = (id: string, min: number, extra: object) => ({ id: `rp-${id}`, name: 'A1', at: at(min), filedAt: at(min), placed: true, ...extra })
const his = (id: string, req: number, min: number, asks: string, replies: object[]) => ({ id, at: at(min), text: `words ${id}`, via: 'chat', req, round: 'A', asks, readsNothing: true, replies })
/** Two Requests; the first asks him to decide, after an answer he has (`acted`) or has not read. */
const thread = (o: { acted?: boolean; answered?: boolean } = {}) => ({
  id: 'th-1', title: 'Boat race', createdAt: at(0), updatedAt: at(40), latest: 'Boats', state: o.answered ? 'working' : 'needs',
  ...(o.answered ? {} : { ask: ASK, askId: 'ak-1', needsAt: at(20), options: [{ id: 'o1', label: 'Tuesday', recommended: true }, { id: 'o2', label: 'Later' }] }),
  messages: [
    his('m1', 1, 1, 'The boats', [
      reply('1', 5, { kind: 'answer', from: 'answer', text: 'The boats are made of blue paper.', ...(o.acted === false ? {} : { acted: { how: 'ack', at: at(6) } }) }),
      reply('2', 20, { kind: 'ask', from: 'ask', text: 'All boats are folded.', ask: ASK, askId: 'ak-1', options: ['Tuesday', 'Later'], ...(o.answered ? { acted: { how: 'choice', at: at(30), pick: { id: 'o1', label: 'Tuesday' } } } : {}) }),
    ]),
    his('m2', 2, 10, 'The flag', [reply('3', 12, { kind: 'answer', from: 'answer', text: 'Green.', acted: { how: 'ack', at: at(13) } })]),
  ],
}) as unknown as OrgThread
const decision = (more: Partial<Box> = {}): Box => ({ key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: 'All boats are folded.', at: at(20), ack: null, ...more }) as Box

describe('the Request a decision stands in', () => {
  const t = thread(), heads = requestHeads(t)
  it('is the one of his message it was asked under, whatever its box holds', () => {
    expect(homeOf(heads, t, decision())).toBe('m1')
    expect(runOfBox(heads, decision(), homeOf(heads, t, decision()))).toBe('m1')
  })
  it('held by no message (its task\'s report asks it): the last Request begun by the time it was asked, and with none by then the first', () => {
    const own = { ...t, messages: t.messages.map((m) => ({ ...m, replies: [] })) } as OrgThread, home = (min: number) => homeOf(requestHeads(own), own, decision({ at: at(min) }))
    expect([20, 10, 5, 0].map(home)).toEqual(['m2', 'm2', 'm1', 'm1'])
    expect(runOfBox(heads, decision())).toBe('decision decision')
  })
  it('asked again by its task\'s report under its id, after he answered it: a question of its own, in the last Request, and never named as the one he answered', () => {
    const done = thread({ answered: true }), held = { ...done, heldAsk: { at: at(35) }, reportAsk: { id: 'ak-1', at: at(35), ask: ASK } } as unknown as OrgThread, again = decision({ at: at(35) })
    expect(asksNamed(held)).toEqual([])
    expect(homeOf(requestHeads(held), held, again)).toBe('m2')
    // His answer files it, under that Request: it is named as that message, and the first one keeps its own name.
    const filed = { ...held, messages: [held.messages[0]!, { ...held.messages[1]!, replies: [reply('9', 35, { kind: 'ask', from: 'ask', text: 'The pond froze.', ask: ASK, askId: 'ak-1', options: ['Tuesday', 'Later'], acted: { how: 'choice', at: at(40), pick: { id: 'o2', label: 'Later' } } })] }] } as unknown as OrgThread
    expect(asksNamed(filed)).toEqual(['ask rp-9'])
    expect(homeOf(requestHeads(filed), filed, again)).toBe('m2')
    // One he has not answered, or answered since the report put it, is the one a message holds.
    for (const t of [{ ...thread(), ...{ heldAsk: held.heldAsk, reportAsk: held.reportAsk } }, { ...done, heldAsk: { at: at(20) }, reportAsk: { id: 'ak-1', at: at(20), ask: ASK } }]) expect(asksNamed(t as OrgThread)).toEqual(['ask rp-2'])
  })
  it('none asked by no message of his, his words with no title before it: with them, whatever he asks after it', () => {
    const [first, later] = t.messages.map((m) => ({ ...m, replies: [] })), before = { ...t, messages: [{ ...first!, asks: undefined }] } as OrgThread, after = { ...before, messages: [...before.messages, { ...later!, at: at(30) }] } as OrgThread
    for (const own of [before, after]) expect(homeOf(requestHeads(own), own, decision())).toBe('m1')
  })
  it('stored under words he wrote after it was asked: the Request there was then', () => {
    // By when the question was put, as it is kept: the box says since when the card waits on him, which another question may have begun.
    const late = (min: number) => ({ ...t, messages: [{ ...t.messages[0]!, replies: [] }, { ...t.messages[1]!, replies: (t.messages[0] as { replies?: object[] }).replies!.map((r) => ({ ...r, at: at(min) })) }] }) as unknown as OrgThread
    expect([[20, 20], [20, 5], [5, 5]].map(([asked, waits]) => homeOf(requestHeads(late(asked!)), late(asked!), decision({ at: at(waits!) })))).toEqual(['m2', 'm2', 'm1'])
  })
  it('his words, held by its box or drawn nowhere, stand over it once; its place on the card is theirs', () => {
    const words = { key: 'm1', ackId: 'm1', kind: 'waiting', messages: [t.messages[0]!], at: at(1), ack: null } as Box, d = decision(), held = decision({ messages: [t.messages[0]!] })
    const home = (b: Box) => homeOf(heads, t, b), line = (bs: Box[]) => withSaid(bs.map((b) => ({ b, earlier: false })), heads, () => t, t)
    for (const bs of [[d], [held], [d, words]]) {
      const runs = runsOf(line(bs), (b) => runOfBox(heads, b, home(b))).map((run) => asRequest(run, 'm1'))
      expect(runs).toHaveLength(1)
      expect(runs[0]!.map((x) => x.b.kind)).toEqual(['waiting', 'decision'])
      expect(runs[0]![0]!.b.messages.map((m) => m.id)).toEqual(['m1'])
    }
    expect(line([d])[0]!.b, 'the same box at every draw').toBe(line([d])[0]!.b)
  })
  it('what he was answered before it goes with his words, with its own key; the question goes with the decision', () => {
    const b = decision({ messages: [t.messages[0]!], more: [{ kind: 'answer', text: 'one', at: at(5) }, { kind: 'answer', text: 'two', at: at(6) }] as Box['more'] })
    expect(saidBefore(b)).toMatchObject({ key: 'm1', kind: 'answer', text: 'two', at: at(6), more: [{ text: 'one' }] })
    expect(asksAlone(b)).toMatchObject({ kind: 'decision', text: 'All boats are folded.', messages: [] })
    expect(asksAlone(b).more).toBeUndefined()
  })
})

describe('its place among what was said', () => {
  const part = (key: string, times: number[]) => ({ key, last: true, items: times })
  const inside = (min: number) => ({ key: 'd', at: at(min), waits: true, node: null })
  const place = (parts: Array<ReturnType<typeof part>>, min: number) => placeInside<number, ReturnType<typeof part>>(parts, [inside(min)], at).map((x) => ('node' in x ? 'decision' : `${x.key} ${x.items.join(',')}${x.last ? '' : ' cut'}`))
  it('is its time; a part that goes on after it is cut there and keeps its name', () => {
    expect(place([part('a', [1, 2])], 5)).toEqual(['a 1,2', 'decision'])
    expect(place([part('a', [1, 9])], 5)).toEqual(['a 1 cut', 'decision', 'a/d 9'])
    expect(place([part('a', [1]), part('b', [9])], 5)).toEqual(['a 1', 'decision', 'b 9'])
    expect(place([part('a', [6, 9])], 5), 'asked before all of it').toEqual(['decision', 'a 6,9'])
  })
})

describe('By conversation', () => {
  const NOW = Date.parse(at(60)), NONE = new Set<string>()
  const items = (t: OrgThread, aside: boolean) => itemsOfThread({ ...t, status5: status5Of(t as never, NOW) } as never, NONE, NOW, { decision: (x) => ({ stored: x, decides: x.state === 'needs' }), everyAck: true, once: true, status: true, aside })
  const of = (list: ReturnType<typeof items>, title: string) => list.filter((c) => c.title === title || c.b?.kind === 'decision')
  it('the decision is what the item of its Request asks, in either look', () => {
    const [on, ...rest] = of(items(thread(), true), 'The boats')
    expect(rest).toEqual([])
    expect(on).toMatchObject({ title: 'The boats', read: false, b: { kind: 'decision' } })
    expect(boxesIn(on!).filter((b) => b.kind !== 'decision').flatMap((b) => b.messages.map((m) => m.id))).toEqual(['m1'])
    expect(of(items(thread(), false), 'The boats')).toHaveLength(1)
  })
  it('answered, it stays in that item, by the same name, while the list holds his press', () => {
    const before = items(thread(), true), was = new Map(), t = thread({ answered: true })
    withAnswered(before, was, [thread()], () => true, () => true)
    const after = withAnswered(items(t, true), was, [t], () => false, () => true)
    expect(of(after, 'The boats').map((c) => c.id)).toEqual(of(before, 'The boats').map((c) => c.id))
    expect(of(after, 'The boats')[0]).toMatchObject({ past: true, b: { kind: 'decision' } })
  })
  it('his answer greys the item only once nothing else in it is his to read', () => {
    const press = { stays: new Map([['th-1', { boxes: new Set([DECISION_BOX]), row: thread() }]]) } as unknown as AckStays
    const grey = (acted: boolean) => greyedIn(press, of(items(thread({ acted }), true), 'The boats')[0]!)
    expect([grey(true), grey(false)]).toEqual([true, false])
  })
  it('nor while an older or a newer question beside it waits, on a thread no message of his opened', () => {
    const wood = reply('1', 5, { kind: 'ask', from: 'ask', text: 'Both float.', ask: 'Which wood?', askId: 'ak-1', options: ['Oak', 'Pine'], undecided: true, keptOpen: at(20) }), nails = reply('2', 20, { name: 'A2', kind: 'ask', from: 'ask', text: 'Both hold.', ask: 'Which nails?', askId: 'ak-2', options: ['Brass', 'Steel'] })
    const t = { id: 'th-2', title: 'The raft', createdAt: at(0), updatedAt: at(20), state: 'needs', ask: 'Which nails?', askId: 'ak-2', needsAt: at(20), options: [{ id: 'o1', label: 'Brass' }], messages: [], opener: { id: 'rp-0', at: at(0), text: 'The raft came up.', from: 'node', req: 1, round: 'A', replies: [wood, nails] } } as unknown as OrgThread
    // He answers either one, and the card goes on drawing it in the decision's box for a moment.
    for (const row of [asksAt(t, wood as never, 'opener'), t]) {
      const press = { stays: new Map([['th-2', { boxes: new Set([DECISION_BOX]), row }]]) } as unknown as AckStays, all = items(row, true)
      expect(all.length).toBeGreaterThan(0)
      for (const c of all.filter((x) => boxesIn(x).some((b) => b.kind === 'decision'))) expect(greyedIn(press, c)).toBe(false)
    }
  })
})

// A decision an agent raises on a card of its own must have a request.
describe('a decision no message of his holds', () => {
  const post = (o: { his?: boolean } = {}) => ({
    id: 'th-2', title: 'Rose bed', createdAt: at(0), updatedAt: at(40), state: 'needs', ask: ASK, askId: 'ak-9', needsAt: at(20), options: [{ id: 'o1', label: 'Tuesday', recommended: true }, { id: 'o2', label: 'Later' }],
    opener: { id: 'op-1', text: 'I looked at the rose bed.', at: at(0), from: 'node', by: 'task:a', req: 1, round: 'A', replies: [reply('q9', 20, { text: 'The bed is dry.', kind: 'ask', ask: ASK, askId: 'ak-9', from: 'ask' })] },
    messages: o.his ? [his('tm-9', 2, 10, 'The gate', [reply('g9', 12, { text: 'It is shut.', kind: 'answer', from: 'answer' })])] : [],
  }) as unknown as OrgThread
  const items = (t: OrgThread) => itemsOfThread({ ...t, status5: status5Of(t as never, Date.parse(at(41))) } as never, new Set(), Date.parse(at(41)), { decision: () => ({ stored: t, decides: true }), everyAck: true, status: true, once: true, joined: true } as never)

  it.each([[false], [true]])('is in the Request of the first post, with that post (beside words of his: %s)', (withHis) => {
    const t = post({ his: withHis }), one = items(t).find((c) => boxesIn(c).some((b) => b.kind === 'decision'))!
    expect(boxesIn(one).map((b) => b.kind)).toEqual(['opener', 'decision'])
    const h = requestHeads(t).get('opener')!
    expect([h.n, h.first, h.title]).toEqual([1, true, undefined])
  })
})

describe('what he said from the field at a question he answered', () => {
  type Row = { key: string; asks?: string[]; on?: string; parts?: Row[] }
  const order = (rows: Row[]) => atTheirQuestion(rows, { asks: (r) => r.asks, on: (r) => r.on, cut: (r) => r.parts ?? [r] }).map((r) => r.key)
  const Q1: Row = { key: 'q1', asks: ['1'] }, Q2: Row = { key: 'q2', asks: ['2'] }

  it('stands before the next question, each in the order he said them', () => {
    expect(order([Q1, Q2, { key: 'answer' }, { key: 'a', on: '1' }, { key: 'b', on: '1' }, { key: 'c', on: '2' }])).toEqual(['q1', 'a', 'b', 'q2', 'answer', 'c'])
  })
  it('is taken out of a row it shares with others', () => {
    expect(order([Q1, Q2, { key: 'run', parts: [{ key: 'run' }, { key: 'a', on: '1' }, { key: 'run/2' }] }])).toEqual(['q1', 'a', 'q2', 'run', 'run/2'])
  })
  it.each<[string, Row[]]>([['no question stands between', [Q1, { key: 'answer' }, { key: 'a', on: '1' }]], ['its question is not drawn here', [Q2, { key: 'a', on: '1' }]]])('stays by its time where %s', (_why, rows) => {
    expect(order(rows)).toEqual(rows.map((r) => r.key))
  })
})

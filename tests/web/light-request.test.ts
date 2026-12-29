/**
 * The lighter card draws a decision inside the Request it was asked in (web/src/components/org/light-request.ts;
 * 2026-12-27): under his words, by its time, in the list and By conversation. The decision's box is still the one box of it.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { asksAlone, asRequest, homeOf, placeInside, saidBefore, withSaid } from '../../web/src/components/org/light-request'
import { requestHeads, runOfBox, runsOf } from '../../web/src/components/org/request-runs'
import { greyedIn } from '../../web/src/components/org/ThreadTimeList'
import { status5Of } from '../../src/core/org/thread-status5'
import { DECISION_BOX, type AckStays } from '../../web/src/components/org/ack-stay'
import { boxesIn, itemsOfThread, withAnswered } from '../../web/src/components/org/thread-time-model'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

type Box = CardBox<OrgThread['messages'][number]>
const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const ASK = 'Does the plumber come on Tuesday?'
const reply = (id: string, min: number, extra: object) => ({ id: `rp-${id}`, name: 'A1', at: at(min), filedAt: at(min), placed: true, ...extra })
const his = (id: string, req: number, min: number, asks: string, replies: object[]) => ({ id, at: at(min), text: `words ${id}`, via: 'chat', req, round: 'A', asks, readsNothing: true, replies })
/** Two Requests; the first asks him to decide, after an answer he has (`acted`) or has not read. */
const thread = (o: { acted?: boolean; answered?: boolean } = {}) => ({
  id: 'th-1', title: 'Kitchen', createdAt: at(0), updatedAt: at(40), latest: 'Pipes', state: o.answered ? 'working' : 'needs',
  ...(o.answered ? {} : { ask: ASK, askId: 'ak-1', needsAt: at(20), options: [{ id: 'o1', label: 'Tuesday', recommended: true }, { id: 'o2', label: 'Later' }] }),
  messages: [
    his('m1', 1, 1, 'The pipes', [
      reply('1', 5, { kind: 'answer', from: 'answer', text: 'The pipes are 18 years old.', ...(o.acted === false ? {} : { acted: { how: 'ack', at: at(6) } }) }),
      reply('2', 20, { kind: 'ask', from: 'ask', text: 'All pipes cost 2600.', ask: ASK, askId: 'ak-1', options: ['Tuesday', 'Later'], ...(o.answered ? { acted: { how: 'choice', at: at(30), pick: { id: 'o1', label: 'Tuesday' } } } : {}) }),
    ]),
    his('m2', 2, 10, 'The stone', [reply('3', 12, { kind: 'answer', from: 'answer', text: 'Quartz.', acted: { how: 'ack', at: at(13) } })]),
  ],
}) as unknown as OrgThread
const decision = (more: Partial<Box> = {}): Box => ({ key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: 'All pipes cost 2600.', at: at(20), ack: null, ...more }) as Box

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
  it('none asked by no message of his, his words with no title before it: with them, whatever he asks after it', () => {
    const [first, later] = t.messages.map((m) => ({ ...m, replies: [] })), before = { ...t, messages: [{ ...first!, asks: undefined }] } as OrgThread, after = { ...before, messages: [...before.messages, { ...later!, at: at(30) }] } as OrgThread
    for (const own of [before, after]) expect(homeOf(requestHeads(own), own, decision())).toBe('m1')
  })
  it('stored under words he wrote after it was asked: the Request there was then', () => {
    const late = { ...t, messages: [{ ...t.messages[0]!, replies: [] }, { ...t.messages[1]!, replies: (t.messages[0] as { replies?: object[] }).replies }] } as unknown as OrgThread
    expect([20, 5].map((min) => homeOf(requestHeads(late), late, decision({ at: at(min) })))).toEqual(['m2', 'm1'])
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
    expect(asksAlone(b)).toMatchObject({ kind: 'decision', text: 'All pipes cost 2600.', messages: [] })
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
    const [on, ...rest] = of(items(thread(), true), 'The pipes')
    expect(rest).toEqual([])
    expect(on).toMatchObject({ title: 'The pipes', read: false, b: { kind: 'decision' } })
    expect(boxesIn(on!).filter((b) => b.kind !== 'decision').flatMap((b) => b.messages.map((m) => m.id))).toEqual(['m1'])
    expect(of(items(thread(), false), 'The pipes')).toHaveLength(1)
  })
  it('answered, it stays in that item, by the same name, while the list holds his press', () => {
    const before = items(thread(), true), was = new Map(), t = thread({ answered: true })
    withAnswered(before, was, [thread()], () => true, () => true)
    const after = withAnswered(items(t, true), was, [t], () => false, () => true)
    expect(of(after, 'The pipes').map((c) => c.id)).toEqual(of(before, 'The pipes').map((c) => c.id))
    expect(of(after, 'The pipes')[0]).toMatchObject({ past: true, b: { kind: 'decision' } })
  })
  it('his answer greys the item only once nothing else in it is his to read', () => {
    const press = { stays: new Map([['th-1', { boxes: new Set([DECISION_BOX]), row: thread() }]]) } as unknown as AckStays
    const grey = (acted: boolean) => greyedIn(press, of(items(thread({ acted }), true), 'The pipes')[0]!)
    expect([grey(true), grey(false)]).toEqual([true, false])
  })
})

// 2026-12-28, the user, of a decision an agent raised on a card of its own: "there must be a request right".
describe('a decision no message of his holds', () => {
  const post = (o: { his?: boolean; none?: boolean } = {}) => ({
    id: 'th-2', title: 'Rose bed', createdAt: at(0), updatedAt: at(40), state: 'needs', ask: ASK, askId: 'ak-9', needsAt: at(20), options: [{ id: 'o1', label: 'Tuesday', recommended: true }, { id: 'o2', label: 'Later' }],
    ...(o.none ? {} : { opener: { id: 'op-1', text: 'I looked at the rose bed.', at: at(0), from: 'node', by: 'task:a', req: 1, round: 'A', replies: [reply('q9', 20, { text: 'The bed is dry.', kind: 'ask', ask: ASK, askId: 'ak-9', from: 'ask' })] } }),
    messages: o.his ? [his('tm-9', 2, 10, 'The gate', [reply('g9', 12, { text: 'It is shut.', kind: 'answer', from: 'answer' })])] : [],
  }) as unknown as OrgThread
  const items = (t: OrgThread) => itemsOfThread({ ...t, status5: status5Of(t as never, Date.parse(at(41))) } as never, new Set(), Date.parse(at(41)), { decision: () => ({ stored: t, decides: true }), everyAck: true, status: true, once: true, joined: true } as never)

  it.each([[false], [true]])('is in the Request of the first post, with that post (beside words of his: %s)', (withHis) => {
    const t = post({ his: withHis }), one = items(t).find((c) => boxesIn(c).some((b) => b.kind === 'decision'))!
    expect(boxesIn(one).map((b) => b.kind)).toEqual(['opener', 'decision'])
    const h = requestHeads(t).get('opener')!
    expect([h.n, h.first, h.title]).toEqual([1, true, undefined])
  })

  it('is the first post, and so Request 1, on a thread that holds nothing else', () => {
    const t = post({ none: true }), b = items(t).flatMap((c) => boxesIn(c)).find((x) => x.kind === 'decision')!, home = homeOf(requestHeads(t), t, b)!
    expect([home, requestHeads(t).get(home)!.n]).toEqual(['opener', 1])
    expect(asRequest([{ b, earlier: false }], home).map((x) => x.b.kind)).toEqual(['opener', 'decision'])
  })
})

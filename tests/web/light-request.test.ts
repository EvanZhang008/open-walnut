/**
 * The lighter card draws a decision inside the Request it was asked in (web/src/components/org/light-request.ts;
 * 2026-12-27): under his words, by its time, in the list and By conversation. The decision's box is still the one box of it.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { asksAlone, asksLast, homeOf, placeInside, saidBefore, withSaid } from '../../web/src/components/org/light-request'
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
  it('none asked by no message of his: a box of its own, as every decision with the switch off', () => {
    const own = { ...t, messages: t.messages.map((m) => ({ ...m, replies: [] })) } as OrgThread
    expect(homeOf(requestHeads(own), own, decision())).toBeUndefined()
    expect(runOfBox(heads, decision())).toBe('decision decision')
  })
  it('his words, held by its box or drawn nowhere, stand over it once; its place on the card is theirs', () => {
    const words = { key: 'm1', ackId: 'm1', kind: 'waiting', messages: [t.messages[0]!], at: at(1), ack: null } as Box, d = decision(), held = decision({ messages: [t.messages[0]!] })
    const home = (b: Box) => homeOf(heads, t, b), line = (bs: Box[]) => withSaid(bs.map((b) => ({ b, earlier: false })), heads, () => t, t)
    for (const bs of [[d], [held], [d, words]]) {
      const runs = runsOf(line(bs), (b) => runOfBox(heads, b, home(b))).map(asksLast)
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
    expect(place([part('a', [6, 9])], 5), 'never over his words').toEqual(['a 6 cut', 'decision', 'a/d 9'])
  })
})

describe('By conversation', () => {
  const NOW = Date.parse(at(60)), NONE = new Set<string>()
  const items = (t: OrgThread, joined: boolean) => itemsOfThread({ ...t, status5: status5Of(t as never, NOW) } as never, NONE, NOW, { decision: (x) => ({ stored: x, decides: x.state === 'needs' }), everyAck: true, once: true, status: true, joined })
  const of = (list: ReturnType<typeof items>, title: string) => list.filter((c) => c.title === title || c.b?.kind === 'decision')
  it('the decision is what the item of its Request asks; with the switch off it is an item of its own', () => {
    const [on, ...rest] = of(items(thread(), true), 'The pipes')
    expect(rest).toEqual([])
    expect(on).toMatchObject({ title: 'The pipes', read: false, b: { kind: 'decision' } })
    expect(boxesIn(on!).filter((b) => b.kind !== 'decision').flatMap((b) => b.messages.map((m) => m.id))).toEqual(['m1'])
    expect(of(items(thread(), false), 'The pipes')).toHaveLength(2)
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

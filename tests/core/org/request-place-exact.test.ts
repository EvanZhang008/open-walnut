/**
 * A call that places his messages (request-call.ts) places those it names and no other, on a card as long use makes them: several cards joined
 * in one, runs of lines nobody answered, follow-ups typed under a reply, picks on a decision, a few Requests with a title over many
 * messages with none. Made-up garden talks.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-place-exact'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { withinThread } from '../../../src/core/org/request-apart.js'
import { checkRequestCalls, requestCallOf, requestCount, requestDone, tryRequestCalls, tryRequestGroups, withRequestCalls, writeRequestCalls } from '../../../src/core/org/request-call.js'
import { requestsOn } from '../../../src/core/org/request-place.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type M = { id: string; req?: number }
const START = Date.UTC(2026, 0, 5, 8)
const at = (min: number): string => new Date(START + min * 60_000).toISOString()
/** Each joined card brought numbers of its own range. */
const reqOf = (i: number): number => (i % 3 === 0 ? 100 : i % 3 === 1 ? 400 : 900) + i
const his = (i: number, more: object = {}): object => ({ id: `tm-${i}`, n: 2 * i, req: reqOf(i), round: `R${i}`, at: at(i * 10), text: `Garden line ${i}`, via: 'follow-up', ownAnswer: true, ...more })
const said = (i: number, more: object = {}): object => ({ replies: [{ id: `rp-${i}`, name: 'A1', n: 2 * i + 1, kind: 'answer', from: 'answer', text: `Said of ${i}`, at: at(i * 10 + 5), filedAt: at(i * 10 + 5), unread: true, ...more }] })
const typed = (box: number): object => ({ re: `tm-${box}`, sameAs: `tm-${box}`, replyTo: { id: `rp-${box}`, n: 2 * box + 1 } })
const pick = (i: number, on: number): object => ({ id: `tm-${i}`, n: 2 * i, at: at(i * 10), text: 'Option A', via: 'follow-up', picked: true, reactsTo: { req: reqOf(on), reply: 'A1' }, onQuestion: { askId: `ask-gone-${i}` } })

const TITLED = [3, 10, 17, 24, 31, 38, 45, 52], PICKS = [13, 27, 41]
/** No answer under it: a run of them leans on the next line. */
const BARE = new Set([5, 6, 7, 8, 20, 21, 22, 34, 46, 47, 48, 49, 55])
/** Typed in the box of another. */
const TYPED: Record<number, number> = { 4: 3, 11: 10, 12: 9, 14: 12, 15: 12, 18: 17, 25: 24, 28: 26, 29: 28, 32: 31, 36: 35, 39: 38, 43: 42, 53: 52 }
const bigCard = (): OrgThread => ({
  id: 'th-beds', title: 'The beds', titled: true, state: 'answered', createdAt: at(0), updatedAt: at(600), nextN: 200, number: 7,
  messages: Array.from({ length: 55 }, (_, k) => k + 1).map((i) => (PICKS.includes(i) ? pick(i, i - 1) : his(i, {
    ...(BARE.has(i) ? {} : said(i)), ...(TYPED[i] ? typed(TYPED[i]!) : {}), ...(TITLED.includes(i) ? { asks: `Matter ${i}`, asksAbout: `About ${i}` } : {}),
    // Two lines sent before anything came back.
    ...(i === 34 ? { req: reqOf(33) } : {}),
  }))),
}) as never

const msgs = (t: OrgThread): M[] => t.messages as never
const homes = (t: OrgThread): Map<string, string | undefined> => { const rs = requestsOn(t); return new Map(msgs(t).map((x) => [x.id, rs.find((r) => r.ids.includes(x.id))?.head])) }
const place = (t: OrgThread, ...calls: object[]): OrgThread => withRequestCalls(t, requestCallOf(calls)!)
const NOW = START + 3 * 86_400_000
/** All of a card but where his messages stand, what the Requests are called and what keeps his wait as it was. */
const rest = (t: OrgThread) => ({ ...t, updatedAt: 0, messages: t.messages.map((x) => ({ ...x, sameAs: 0, asksAgain: 0, asks: 0, asksAbout: 0, ownAnswer: 0, passedAt: 0 })) })
const waits = (t: OrgThread) => { const { thread, unanswered } = status5Of(t as never, NOW); return { thread, unanswered } }
const counts = (t: OrgThread) => { const { loose: _l, requests: _r, ...c } = requestCount(t, NOW); return c }
/** Only `ids` changed place, and all are in one Request. */
function onlyThese(was: OrgThread, now: OrgThread, ids: readonly string[]): void {
  const [a, b] = [homes(was), homes(now)]
  expect([...b].filter(([id, head]) => head !== a.get(id)).map(([id]) => id).filter((id) => !ids.includes(id))).toEqual([])
  expect(new Set(ids.map((id) => b.get(id))).size).toBe(1)
  expect(b.get(ids[0]!)).toBeDefined()
  expect(rest(now)).toEqual(rest(was))
  expect(counts(now)).toEqual(counts(was))
  expect(waits(now)).toEqual(waits(was))
}

beforeEach(() => { setRequestResponse(true) })
afterAll(() => { setRequestResponse(false) })

describe('a call places the messages it names and no other', () => {
  it('the card is as long use makes it: 55 messages, 8 titled Requests, most in none', () => {
    const c = requestCount(bigCard(), NOW)
    expect([bigCard().messages.length, c.requests]).toEqual([55, 8])
    expect(c.loose).toBeGreaterThanOrEqual(28)
    expect(c.unanswered).toBeGreaterThan(0)
    expect(c.unanswered).toBeLessThan(20)
    expect(c.to_read).toBeGreaterThan(20)
  })

  it('any one of them alone, in a new Request and in an old one', () => {
    const t = bigCard(), was = homes(t)
    for (const x of msgs(t).filter((y) => was.get(y.id) === undefined)) {
      // Two lines of one number go together.
      const ids = x.req === undefined ? [x.id] : msgs(t).filter((y) => y.req === x.req).map((y) => y.id)
      onlyThese(t, place(t, { title: 'Water the beds', messages: [x.id] }), ids)
      const now = place(t, { in: `#${reqOf(17)}`, messages: [x.id] })
      onlyThese(t, now, ids)
      expect(homes(now).get(x.id)).toBe('tm-17')
      expect(requestCount(t, NOW).loose - requestCount(now, NOW).loose).toBe(ids.length)
    }
  }, 60_000)

  it('one that stands in a titled Request goes out of it alone, with those under it left there', () => {
    const t = place(bigCard(), { in: 'tm-17', messages: ['tm-8', 'tm-9', 'tm-12', 'tm-14'] })
    for (const id of ['tm-8', 'tm-9', 'tm-12', 'tm-14', 'tm-18']) { onlyThese(t, place(t, { title: 'Water the beds', messages: [id] }), [id]); onlyThese(t, place(t, { in: 'tm-31', messages: [id] }), [id]) }
  })

  it('a group of several, by numbers and ids, one after the other, until none is left', () => {
    let t = bigCard()
    const loose = msgs(t).filter((x) => homes(t).get(x.id) === undefined).map((x) => x.id)
    for (let i = 0; i < loose.length; i += 6) {
      const ids = loose.slice(i, i + 6).filter((id) => homes(t).get(id) === undefined && id !== 'tm-34')
      const now = place(t, i % 12 ? { in: 'tm-24', messages: ids } : { title: `Heap ${i}`, messages: ids })
      onlyThese(t, now, ids.includes('tm-33') ? [...ids, 'tm-34'] : ids)
      t = now
    }
    expect(requestCount(t, NOW).loose).toBe(0)
  })

  it('a follow-up he typed under a reply is placed as any other; what he took out himself does not go back in', () => {
    const t = bigCard()
    expect(homes(place(t, { in: 'tm-3', messages: [`#${reqOf(12)}`] })).get('tm-12')).toBe('tm-3')
    const out = withinThread(place(t, { in: 'tm-3', messages: ['tm-9'] }), 'tm-9', 'apart')
    expect(() => place(out, { in: 'tm-3', messages: ['tm-9'] })).toThrow('tm-9 stands where he put it himself: he took it out of that Request')
    // The others named with it go all the same.
    onlyThese(out, place(out, { in: 'tm-3', messages: ['tm-9', 'tm-12'] }), ['tm-12'])
    expect(homes(place(out, { in: 'tm-10', messages: ['tm-9'] })).get('tm-9')).toBe('tm-10')
  })

  it('goes in a Request whose first line only leans on the titled message, and that Request stays one', () => {
    const t = { ...bigCard(), messages: [his(1), his(2, { ...said(2), asks: 'Rake the path' }), his(3, said(3))] } as never as OrgThread
    onlyThese(t, place(t, { in: `#${reqOf(1)}`, messages: ['tm-3'] }), ['tm-3'])
  })

  it('his pick on a decision is named by its id or its place on the card, heads a Request, and takes others', () => {
    const t = bigCard()
    onlyThese(t, place(t, { in: 'tm-3', messages: ['tm-13', '#54', 'tm-41'] }), ['tm-13', 'tm-27', 'tm-41'])
    const now = place(t, { title: 'Pick the seed', messages: ['tm-13', 'tm-16'] })
    onlyThese(t, now, ['tm-13', 'tm-16'])
    expect(requestsOn(now).find((r) => r.title === 'Pick the seed')!.ids).toEqual(['tm-13', 'tm-16'])
    onlyThese(now, place(now, { in: 'tm-13', messages: ['tm-19'] }), ['tm-19'])
  })
})

describe('what goes along is named', () => {
  it('the other line of one number, when one line is named by its id', async () => {
    const t = bigCard(), calls = requestCallOf({ title: 'Mend the hose', messages: ['tm-33'] })!
    const read = vi.spyOn(store, 'readThreads').mockResolvedValue({ threads: [t] } as never)
    try {
      const also = await checkRequestCalls('beds', 'th-beds', calls)
      expect(also).toMatchObject([{ refused: [], also: [{ message: 'tm-34', why: expect.stringContaining(`shares the number #${reqOf(33)}`) }] }])
      expect(requestDone(calls, also)[0]).toContain('With it: tm-34 (it shares the number')
      expect(await checkRequestCalls('beds', 'th-beds', requestCallOf({ title: 'Mend the hose', messages: [`#${reqOf(33)}`] })!)).toMatchObject([{ also: [], refused: [] }])
    } finally { read.mockRestore() }
  })
})

describe('beside the ordinary ones', () => {
  const card = (...messages: object[]): OrgThread => ({ ...bigCard(), messages }) as never
  it('a line that asks nothing goes with the message before it, and is named', async () => {
    const t = card(his(1, said(1)), his(2, said(2)), his(3, { asksNothing: true, ownAnswer: undefined }), his(4, said(4))), calls = requestCallOf({ title: 'Mend the hose', messages: ['tm-2'] })!
    onlyThese(t, place(t, { title: 'Mend the hose', messages: ['tm-2'] }), ['tm-2', 'tm-3'])
    const read = vi.spyOn(store, 'readThreads').mockResolvedValue({ threads: [t] } as never)
    try { expect(await checkRequestCalls('beds', 'th-beds', calls)).toMatchObject([{ refused: [], also: [{ message: `#${reqOf(3)}`, why: expect.stringContaining('asks nothing') }] }]) } finally { read.mockRestore() }
    const alone = place(t, { title: 'Say thanks', messages: ['tm-3'] })
    onlyThese(t, alone, ['tm-3'])
  })
  it('a Request the agent opened with a message of its own takes them as any other, picks and those typed under them too', () => {
    const own = { ...(said(1) as { replies: object[] }) }
    const t = card(his(1, { replies: [...own.replies, { id: 'rp-own', name: 'A2', n: 90, kind: 'answer', from: 'answer', text: 'A frost comes', at: at(16), filedAt: at(16), noAnswer: true, asks: 'Cover the beds' }] }), his(2), his(3, said(3)), his(4, { ...said(4), ...typed(3) }), pick(5, 4), his(6, said(6)))
    onlyThese(t, place(t, { in: 'rp-own', messages: ['tm-3', 'tm-5'] }), ['tm-3', 'tm-5'])
    expect(homes(place(t, { in: '#90', messages: ['tm-3'] })).get('tm-3')).toBe('rp-own')
  })
  it('the message the title of a Request stands on goes alone: the title stays with those left there', () => {
    const t = card(his(1, said(1)), his(2, said(2)), his(3, { ...said(3), ...typed(1), asks: 'Rake the path', asksAbout: 'Before the rain' }), his(5, said(5)))
    for (const call of [{ title: 'Mend the hose', messages: ['tm-3', 'tm-5'] }, { in: 'tm-5', title: 'Mend the hose', messages: ['tm-3'] }]) {
      const now = place(t, call)
      onlyThese(t, now, ['tm-3', 'tm-5'])
      expect(requestsOn(now).map((r) => [r.title, r.ids])).toEqual([['Rake the path', ['tm-1']], ['Mend the hose', ['tm-3', 'tm-5']]])
    }
  })
  it('a title on a pick moves no line that leaned through it on the next one', () => {
    const t = card(his(1), pick(2, 1), his(3, { ...said(3), asks: 'Rake the path' }), his(4, said(4))), was = homes(t)
    const now = place(t, { in: 'tm-2', title: 'Pick the seed' })
    expect([...homes(now)].filter(([id, head]) => head !== was.get(id)).map(([id]) => id)).toEqual(['tm-2'])
  })
  it('one named twice, by number and by id, is told once: placed, or not', async () => {
    const t = bigCard(), read = vi.spyOn(store, 'readThreads').mockResolvedValue({ threads: [t] } as never)
    try {
      const calls = requestCallOf({ in: 'tm-24', messages: [`#${reqOf(17)}`, 'tm-17', 'tm-19', `#${reqOf(19)}`] })!, [text] = requestDone(calls, await checkRequestCalls('beds', 'th-beds', calls))
      expect(text).toMatch(new RegExp(`^tm-19, #${reqOf(19)} are in the Request of tm-24\\. Not placed: #${reqOf(17)} opens a Request that holds more`))
      expect(text).not.toContain('tm-17')
    } finally { read.mockRestore() }
  })
  it('both lines of one number may be named by their ids', () => {
    onlyThese(bigCard(), place(bigCard(), { title: 'Mend the hose', messages: ['tm-34', 'tm-33'] }), ['tm-33', 'tm-34'])
    onlyThese(bigCard(), place(bigCard(), { in: 'tm-3', messages: ['tm-34'] }), ['tm-33', 'tm-34'])
  })
  it('a loose one named by `in` with a title heads the new Request, and its neighbours stay', () => {
    const t = card(his(1), his(2, said(2)), his(3, { ...said(3), ...typed(2) }), his(4, said(4)))
    onlyThese(t, place(t, { in: 'tm-2', title: 'Mend the hose', messages: ['tm-4'] }), ['tm-2', 'tm-4'])
  })
})

describe('who waits for an answer stays as it was', () => {
  const card = (...messages: object[]): OrgThread => ({ ...bigCard(), messages }) as never
  it('one nobody answered goes on waiting in a Request with a later answer', () => {
    // The one that asks, by itself, before a Request that was answered after it.
    const t = card(his(1, { sameAs: 'tm-1' }), his(2, { ...said(2), asks: 'Rake the path' }), his(3, said(3)))
    expect(waits(t).unanswered).toEqual(['tm-1'])
    onlyThese(t, place(t, { in: 'tm-2', messages: ['tm-1'] }), ['tm-1'])
  })
  it.each([['said on its line', { asksAgain: ['tm-1'] }], ['of an older record', {}]])('one nobody answered that asks an answered one again goes on waiting when a later answer comes in their Request, %s', (_how, more) => {
    const t = card(his(1, { ...said(1), asks: 'Mend the pump' }), his(2, { sameAs: 'tm-1', ...more }), his(3, said(3)))
    expect(waits(t).unanswered).toEqual(['tm-2'])
    onlyThese(t, place(t, { in: 'tm-1', messages: ['tm-3'] }), ['tm-3'])
  })
  it('one answered together with the next line does not wait again when that one goes', () => {
    const t = card(his(1), his(2, said(2)), his(3, { ...said(3), asks: 'Rake the path' }))
    expect(waits(t).unanswered ?? []).toEqual([])
    onlyThese(t, place(t, { in: 'tm-3', messages: ['tm-2'] }), ['tm-2'])
  })
})

describe('the first post of an agent, by its number or its id', () => {
  const t = { ...bigCard(), opener: { id: 'rp-post', n: 8, req: 188, at: at(1), text: 'The greenhouse is cold' }, messages: [his(1, said(1)), his(2, said(2))] } as never as OrgThread
  it.each(['#188', '#8', 'rp-post'])('%s is titled again, and messages go in it', (name) => {
    const titled = place(t, { in: name, title: 'Heat the greenhouse', about: 'Before the frost' })
    expect(titled.opener).toMatchObject({ asks: 'Heat the greenhouse', asksAbout: 'Before the frost' })
    expect({ ...titled, opener: 0 }).toEqual({ ...t, opener: 0 })
    const now = place(titled, { in: name, messages: ['tm-2'] })
    onlyThese(titled, now, ['tm-2'])
    expect(homes(now).get('tm-2')).toBe('rp-post')
  })
})

describe.each([['the database', true], ['the files', false]] as const)('a list of calls is counted as a whole, kept in %s', (_name, db) => {
  const node = 'beds'
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db); _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); setRequestResponse(true)
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [bigCard()] }, out: null, changed: { kind: 'updated', threadId: 'th-beds' } }) as never)
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
  const kept = async (): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === 'th-beds')!

  it('nothing is written, what is refused is told by number, and the rest is what the calls then make', async () => {
    const was = await kept(), first = { title: 'Water the beds', messages: [`#${reqOf(5)}`, `#${reqOf(9)}`, 'tm-13'] }, second = { in: `#${reqOf(5)}`, messages: ['tm-12', 'tm-33'] }
    const bad = { in: 'tm-24', messages: ['#7777', `#${reqOf(17)}`, 'tm-19'] }
    const dry = await tryRequestGroups(node, 'th-beds', [first, bad, second])
    expect(await kept()).toEqual(was)
    expect(dry.refused).toEqual([{ group: 2, message: '#7777', why: expect.stringContaining('#7777 is no message of his') }, { group: 2, message: `#${reqOf(17)}`, why: expect.stringContaining('opens a Request that holds more, "Matter 17"') }])
    expect(dry.also).toEqual([{ group: 3, message: 'tm-34', why: expect.stringContaining('shares the number') }])
    expect(dry.after).toEqual({ ...dry.before, loose: dry.before.loose - 7, requests: dry.before.requests + 1 })
    await writeRequestCalls(node, 'th-beds', requestCallOf(first)!); await writeRequestCalls(node, 'th-beds', requestCallOf(bad)!); await writeRequestCalls(node, 'th-beds', requestCallOf(second)!)
    const now = await kept()
    expect([homes(now).get('tm-19'), homes(now).get('tm-17')]).toEqual(['tm-24', 'tm-17'])
    expect(rest(now)).toEqual(rest(was))
    expect([counts(now), waits(now)]).toEqual([counts(was), waits(was)])
    const [before, after] = [homes(was), homes(now)]
    expect([...after].filter(([id, head]) => head !== before.get(id)).map(([id]) => id)).toEqual(['tm-5', 'tm-9', 'tm-12', 'tm-13', 'tm-19', 'tm-33', 'tm-34'])
    expect((await tryRequestCalls(node, 'th-beds', requestCallOf({ in: 'tm-3', title: 'Matter 3' })!)).before).toEqual(dry.after)
  })
})

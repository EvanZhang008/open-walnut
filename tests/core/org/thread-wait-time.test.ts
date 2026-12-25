/**
 * A session's waiting is a snooze (src/core/org/thread-wait-time.ts, 2026-12-24): a thread a session leaves
 * waiting has a time, whatever door it wrote through, and one that waited from before has none until such a
 * write. What is no wait of the session's gets none, and its own wait hides nothing he has not read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('thread-wait-time'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { hisSnoozeNote } from '../../../src/core/org/thread-snooze-times.js'
import { fileThreadMessage, putDefaultWaits, openNodeThread, patchThread, readThreads, writeOwnThreads } from '../../../src/core/org/threads-store.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { shownToHim, snoozedNow } from '../../../src/core/org/thread-view.js'
import { defaultWaitHours, defaultWaitWords, nextWait, withWaitTime, waitNote, waitsUntimed } from '../../../src/core/org/thread-wait-time.js'
import { settledWaits } from '../../../src/core/org/thread-wait-settle.js'
import { mergeThreads, type OrgThread, type ThreadPatch, type ThreadSnoozed } from '../../../src/core/org/threads-model.js'

/** What makes his reading of each reply his own (a reply is the card's words). */
const SWITCHES = [setReplyTag, setOneMatter, setReplyIsCard]
const NODE = 'garden'
const ME = `task:${NODE}` as const
const T0 = Date.UTC(2026, 11, 24, 8, 0)
const HOUR = 3_600_000
const FIRST = defaultWaitHours(1)

it('a wait of which nothing comes is looked at more and more rarely, once a week in the end', () => {
  expect([1, 2, 3, 4, 5, 6, 99].map(defaultWaitHours)).toEqual([4, 12, 24, 72, 168, 168, 168])
  expect([1, 3, 4, 5].map(defaultWaitWords)).toEqual(['at most 4 h', 'at most 24 h', 'at most 3 days', 'at most 7 days'])
})
const at = (h: number) => vi.setSystemTime(T0 + h * HOUR)
const iso = (h: number) => new Date(T0 + h * HOUR).toISOString()
const thread = async (id: string) => (await readThreads(NODE)).threads.find((t) => t.id === id)!
const asked = async () => (await fileThreadMessage(NODE, { text: 'paint the shed when it is dry', via: 'chat', at: new Date().toISOString() })).thread.id
const mine = (id: string, patch: ThreadPatch) => patchThread(NODE, id, patch, ME, undefined, { author: true })

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); at(0) })
afterEach(async () => { vi.useRealTimers(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a thread a session leaves waiting has a time', () => {
  it.each([
    ['its thread_update', async () => { const id = await asked(); await mine(id, { state: 'pending' }); return id }],
    ['a thread it opens', async () => (await openNodeThread(NODE, { title: 'Shed', text: 'The shed waits for paint.', from: 'node', state: 'pending' }, ME, undefined, { author: true })).id],
    ['a line of its own', async () => { const id = await asked(); await writeOwnThreads(NODE, () => ({ writes: [{ id, patch: { state: 'pending' } }], opens: [] }), ME); return id }],
  ])('%s with none given: four hours', async (_door, wait) => {
    const t = await thread(await wait())
    expect(t).toMatchObject({ state: 'pending', snoozed: { until: iso(FIRST), at: iso(0), by: ME } })
    expect(waitNote(t, {}, ME)).toContain('woken in at most 4 h')
  })

  it('the time it gave stands, and so does one that still runs, his too', async () => {
    const id = await asked()
    expect(waitNote(await mine(id, { state: 'pending', snooze: '2d' }), { snooze: '2d' }, ME)).toBeUndefined()
    at(1)
    await mine(id, { state: 'pending', latest: 'Still drying' })
    expect((await thread(id)).snoozed?.until).toBe(iso(48))
    await patchThread(NODE, id, { snooze: '3d' }, 'human')
    const kept = await mine(id, { state: 'pending' })
    expect(kept.snoozed).toMatchObject({ until: iso(73), by: 'human' })
    expect(waitNote(kept, {}, ME)).toBeUndefined()
  })

  it('one that waited from before has the first one from the session\'s next write on it, when no step gave it one', async () => {
    const id = await asked()
    await patchThread(NODE, id, { state: 'pending' }, ME)
    expect((await thread(id)).snoozed).toBeUndefined()
    at(100)
    await patchThread(NODE, id, { known: 'all' }, 'human')
    expect((await thread(id)).snoozed).toBeUndefined()
    await mine(id, { latest: 'Still drying' })
    expect((await thread(id)).snoozed?.until).toBe(iso(100 + FIRST))
  })

  it('back at work its wait is over, and his own snooze is not', async () => {
    const id = await asked()
    await mine(id, { state: 'pending' })
    at(1)
    expect((await mine(id, { latest: 'Still drying' })).snoozed?.until).toBe(iso(FIRST))
    expect((await mine(id, { state: 'working' })).snoozed).toBeUndefined()
    await mine(id, { state: 'pending' })
    await writeOwnThreads(NODE, () => ({ writes: [{ id, patch: { state: 'working' } }], opens: [] }), ME)
    expect((await thread(id)).snoozed).toBeUndefined()
    await mine(id, { state: 'pending' })
    await patchThread(NODE, id, { snooze: '3d' }, 'human')
    expect((await mine(id, { state: 'working' })).snoozed?.by).toBe('human')
  })

  it('what is no wait of the session gets none: Walnut sets it aside, he does, or another task asks him', async () => {
    for (const by of ['agent', 'human'] as const) {
      const id = await asked()
      await patchThread(NODE, id, { state: 'pending' }, by)
      expect((await thread(id)).snoozed, by).toBeUndefined()
    }
    const id = await asked()
    await mine(id, { state: 'working' })
    expect((await thread(id)).snoozed).toBeUndefined()
  })
})

it('its wait hides nothing he has not read: the card stands until he does, and then it is put aside', async () => {
  for (const on of SWITCHES) on(true)
  try {
    const id = await asked()
    at(1)
    await mine(id, { state: 'answered', reply: 'The first coat is on. The second goes on when it is dry, in about four hours, and then the shed is done.' })
    expect(shownToHim(await thread(id))).toBe(true)
    at(2)
    const t = await mine(id, { state: 'pending', snooze: '4h' })
    const unread = shownToHim({ ...t, snoozed: undefined })
    expect(shownToHim(t)).toBe(unread)
    expect(snoozedNow(t)).toBe(!unread)
    at(3)
    const read = await patchThread(NODE, id, { known: 'all' }, 'human')
    expect(shownToHim(read)).toBe(false)
    // His own press puts it aside read or not.
    expect(snoozedNow({ ...t, snoozed: { ...t.snoozed!, by: 'human' } })).toBe(true)
  } finally { for (const on of SWITCHES) on(false) }
})

describe('a time nobody chose is longer each time nothing came of it', () => {
  /** The wake at its end, as thread-snooze-wake.ts leaves the thread. */
  const woken = async (id: string) => putDefaultWaits(NODE, (t) => (t.id === id ? nextWait(t, ME, Date.now()) : undefined))
  const hours = async (id: string) => { const s = (await thread(id)).snoozed!; return (Date.parse(s.until) - Date.parse(s.at)) / HOUR }
  const waited = async () => {
    const id = await asked()
    await mine(id, { state: 'pending' })
    const got = [await hours(id)]
    for (const h of [5, 20, 50]) { at(h); await woken(id); await mine(id, { state: 'pending', latest: `Still drying at ${h}` }); got.push(await hours(id)) }
    return { id, got }
  }
  it('4, 12, 24 and 72 hours', async () => { expect((await waited()).got).toEqual([4, 12, 24, 72]) })

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['his message', async (id) => fileThreadMessage(NODE, { text: 'and the door too', via: 'chat', at: new Date().toISOString(), threadId: id })],
    ['words for him', async (id) => mine(id, { state: 'pending', reply: 'The first coat is on.' })],
    ['work on it', async (id) => mine(id, { state: 'working' })],
    ['a time that was chosen', async (id) => { await mine(id, { snooze: '2h' }); at(80) }],
  ])('and 4 again after %s', async (_what, change) => {
    const { id } = await waited()
    at(75)
    await woken(id)
    await change(id)
    vi.setSystemTime(Date.now() + 1000)
    await mine(id, { state: 'pending' })
    expect(await hours(id)).toBe(FIRST)
  })
})

describe('a thread that waits with no time', () => {
  const T: OrgThread = { id: 'th-shed00001', title: 'Shed', titled: true, state: 'pending', by: ME, createdAt: iso(0), updatedAt: iso(0),
    messages: [{ id: 'tm-shed00001', at: iso(0), text: 'paint the shed when it is dry', via: 'chat' }] } as OrgThread
  const over = { until: iso(1), at: iso(0), by: ME }
  it.each<[string, Partial<OrgThread>, boolean]>([
    ['waiting, none set', {}, true],
    ['its time is over', { snoozed: { ...over, ended: { at: iso(1) } } }, true],
    ['its time is still to come', { snoozed: over }, false],
    ['at work', { state: 'working' }, false],
    ['closed', { closed: { at: iso(0), by: ME, why: 'done' } as never }, false],
    ['another task asks him there', { askOwner: { task: 'beds', at: iso(0) } as never }, false],
    ['folded under a new decision', { foldedUnder: 'th-shed00002' as never }, false],
    ['its work goes on by the node\'s word', { ackedAt: iso(0), ackPlaced: { to: 'working', by: 'node', at: iso(0) } as never }, false],
    ['its work went on by the node\'s word, and he wrote since', { ackedAt: iso(-2), ackPlaced: { to: 'working', by: 'node', at: iso(-1) } as never }, true],
  ])('%s', (_name, more, want) => {
    const t = { ...T, ...more } as OrgThread
    expect(waitsUntimed(t)).toBe(want)
    // One rule for who has such a time: what no step gives one gets none after a wake either.
    if (!want && !more.snoozed) expect(nextWait({ ...t, snoozed: over }, ME, T0 + HOUR)).toBeUndefined()
  })
})

it('the session\'s own wait ends when it says the work goes on, by its state or by where it puts one he acknowledged', () => {
  const was = { id: 'th-shed00001', title: 'Shed', titled: true, state: 'pending', by: ME, ackedAt: iso(0), createdAt: iso(-1), updatedAt: iso(0), messages: [],
    snoozed: { until: iso(4), at: iso(0), by: ME, byDefault: 1 } } as unknown as OrgThread
  const placed = (to: string) => ({ ...was, ackPlaced: { to, by: 'node', at: iso(1) } }) as OrgThread
  expect(withWaitTime({ ...was, state: 'working' }, ME, iso(1), { was }).snoozed).toBeUndefined()
  expect(withWaitTime(placed('working'), ME, iso(1), { was }).snoozed).toBeUndefined()
  expect(withWaitTime(placed('waiting'), ME, iso(1), { was }).snoozed).toEqual(was.snoozed)
  // His own stays his.
  const his = { ...was, snoozed: { until: iso(4), at: iso(0), by: 'human' } } as OrgThread
  expect(withWaitTime({ ...placed('working'), snoozed: his.snoozed }, ME, iso(1), { was: his }).snoozed).toEqual(his.snoozed)
})

describe('a snooze he set is his', () => {
  it('no time, default or state of a session changes one that runs, and its merge into another thread neither', async () => {
    const id = await asked()
    await patchThread(NODE, id, { snooze: '3d' }, 'human')
    const his = (await thread(id)).snoozed
    for (const patch of [{ state: 'pending', snooze: '4h' }, { snooze: '9d' }, { snooze: '' }, { state: 'pending' }, { state: 'working' }] as ThreadPatch[]) {
      at(1)
      const t = await mine(id, patch)
      expect(t.snoozed, JSON.stringify(patch)).toEqual(his)
      if (patch.snooze !== undefined) expect(hisSnoozeNote(t, patch.snooze, ME)).toContain(his!.until)
    }
    const other = await asked()
    await mine(other, { state: 'pending' })
    for (const [from, into] of [[id, other], [other, id]] as const) {
      expect(mergeThreads(await readThreads(NODE), from, into, ME, new Date().toISOString()).thread.snoozed).toMatchObject({ until: his!.until, by: 'human' })
    }
    await patchThread(NODE, id, { snooze: '' }, 'human')
    expect((await thread(id)).snoozed).toBeUndefined()
  })
  it('one that is over is no longer in the way', async () => {
    const id = await asked()
    await patchThread(NODE, id, { snooze: '1h' }, 'human')
    at(2)
    expect((await mine(id, { state: 'pending' })).snoozed).toMatchObject({ by: ME, byDefault: 1 })
  })
})

describe('the defaults of one session, looked at together', () => {
  const w = (id: string, h: number, more: Partial<ThreadSnoozed> = {}) => ({ id, s: { until: iso(h), at: iso(0), by: ME, byDefault: 1, ...more } as ThreadSnoozed })
  const times = (m: Map<string, ThreadSnoozed>) => Object.fromEntries([...m].map(([id, s]) => [id, [(Date.parse(s.until) - T0) / HOUR, !!s.clock]]))
  it.each([
    ['end together, at the earliest', [w('a', 4), w('b', 5)], undefined, 0, { b: [4, false] }],
    ['a short one takes a long one along, and is not held by it', [w('a', 24, { byDefault: 3 }), w('b', 4)], undefined, 0, { a: [4, false] }],
    ['a parked task: the clock it comes back by', [w('a', 4), w('b', 5)], iso(48), 0, { a: [48, true], b: [48, true] }],
    ['parked with a trigger and no clock: a due one waits on', [w('a', 4)], null, 4, { a: [28, false] }],
    ['back from the park early: its own length, from now', [w('a', 48, { clock: true })], undefined, 6, { a: [10, false] }],
    ['a park whose clock has passed is none: nothing is put back on it', [w('a', 60)], iso(48), 50, {}],
    ['the clock has come: over, and left as it is', [w('a', 48, { clock: true })], undefined, 48, {}],
    ['nothing to change', [w('a', 5), w('b', 5)], undefined, 1, {}],
  ] as const)('%s', (_name, waits, park, h, want) => {
    expect(times(settledWaits(waits, park, T0 + h * HOUR))).toEqual(want)
  })

  it('a new one every three hours, all day long, holds none past its time, and wakes are few', () => {
    let waits: Array<{ id: string; s: ThreadSnoozed }> = []
    let wakes = 0
    for (let h = 0; h < 72; h++) {
      const due = waits.filter((x) => Date.parse(x.s.until) <= T0 + h * HOUR)
      if (due.length) { wakes++; expect(due).toEqual(waits) }
      // Each is written as waiting again, with nothing new.
      waits = waits.map((x) => (due.includes(x) ? w(x.id, h + defaultWaitHours(x.s.byDefault! + 1), { at: iso(h), byDefault: x.s.byDefault! + 1 }) : x))
      if (h % 3 === 0) waits.push(w(`t${h}`, h + FIRST, { at: iso(h) }))
      const next = settledWaits(waits, undefined, T0 + h * HOUR)
      waits = waits.map((x) => ({ id: x.id, s: next.get(x.id) ?? x.s }))
      for (const x of waits) expect(Date.parse(x.s.until) - Date.parse(x.s.at)).toBeLessThanOrEqual(defaultWaitHours(x.s.byDefault!) * HOUR)
    }
    expect(wakes).toBe(12)
  })
})

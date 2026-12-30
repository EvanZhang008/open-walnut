/**
 * Reference cards under a reply (experiment threads_ref_cards): which ids of the reply's words are
 * drawn, once each and never one already drawn as a card or owned by this task; the one line of a
 * closed one; and the lookups: one request per chat per tick, tried again by itself after a failure.
 * Invented garden data; the long Chinese answer is written with escapes on purpose.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({ calls: [] as Array<{ ids: string[]; chat: string }>, fail: false, home: 'task-child' }))
vi.mock('../../web/src/api/thread-refs', () => ({
  THREAD_REFS_MAX: 40,
  fetchThreadRefs: async (ids: string[], chat: string) => {
    probe.calls.push({ ids: [...ids], chat })
    if (probe.fail) throw new Error('down')
    return ids.filter((id) => !id.endsWith('ffff')).map((id) => ({ id, task_id: probe.home, thread_id: id }))
  },
}))

const { refLineOf, refsToDraw, threadIdsIn, withPicked } = await import('../../web/src/components/sessions/thread-refs-model')
const store = await import('../../web/src/components/sessions/thread-refs-store')

const NOW = Date.parse('2026-12-22T12:00:00.000Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const A = 'th-00000000aaaa'
const B = 'th-00000000bbbb'
const C = 'th-00000000cccc'
// "The seed list of bed 5 is on the wooden shelf: before watering, read the label, then put it back." (repeated to be long)
const LONG_ZH = '\u7b2c 5 \u53f7\u82b1\u5e8a\u7684\u79cd\u5b50\u6e05\u5355\u5728\u6728\u67b6\u4e0a\uff1a\u6d47\u6c34\u4e4b\u524d\uff0c\u5148\u770b\u6807\u7b7e\uff0c\u518d\u653e\u56de\u6728\u67b6\u3002'.repeat(6)

afterEach(() => { store.resetThreadRefsForTest(); probe.calls = []; probe.fail = false; probe.home = 'task-child' })

describe('the ids a reply names', () => {
  it('each once, in order, bare and as a thread link destination, never inside a longer token', () => {
    expect(threadIdsIn(`On card ${B} (see [its card](thread:${A})), again ${B}; path/x-${C} is not one`)).toEqual([B, A])
    expect(threadIdsIn('no ids here')).toEqual([])
    expect(threadIdsIn(undefined)).toEqual([])
  })

  it('draws threads of other tasks once each, never own, gone, missing or already a card', () => {
    const found = new Map([
      [A, { id: A, task_id: 'task-child', thread_id: A }],
      [B, { id: B, task_id: 'task-lead', thread_id: B }],
      [C, { id: C, task_id: 'task-child', thread_id: A }],
      ['th-00000000dddd', { id: 'th-00000000dddd', gone: true }],
      ['th-00000000eeee', { id: 'th-00000000eeee' }],
    ])
    const named = [A, B, C, 'th-00000000dddd', 'th-00000000eeee', 'th-000000009999']
    expect(refsToDraw(named, found, 'task-lead', null)).toEqual([{ id: A, node: 'task-child', asked: A, below: false }])
    expect(refsToDraw(named, found, 'task-lead', new Set([A]))).toEqual([])
    // A clicked one is drawn whoever owns it, never twice.
    const auto = refsToDraw(named, found, 'task-lead', null)
    expect(withPicked(auto, [C, B], found).map((r) => [r.id, r.clicked])).toEqual([[A, false], [B, true]])
  })
})

describe('the one line of a closed reference', () => {
  const m = (min: number, text: string, answer?: string) => ({ id: `tm-${min}`, at: at(min), text, via: 'follow-up' as const, ...(answer ? { answer: { at: at(min - 1), text: answer } } : {}) })

  it('its latest line, else its question, else its newest answer, else that none came', () => {
    const messages = [m(60, 'Is bed 3 ready?', 'Not yet.'), m(20, 'And now?', `${LONG_ZH}\nmore`), m(5, 'Sure?')]
    expect(refLineOf({ latest: 'Waiting on seeds', ask: 'Pick a bed', messages })).toBe('Waiting on seeds')
    expect(refLineOf({ ask: 'Pick a bed\nmore', messages })).toBe('Pick a bed')
    expect(refLineOf({ messages })).toBe(LONG_ZH)
    expect(refLineOf({ messages: [m(5, 'Sure?')] })).toBe('No answer yet')
  })
})

describe('the lookups', () => {
  it('asks every id of one tick in one request, keeps found ones, asks again only what failed', async () => {
    const [a, b, a2] = await Promise.all([store.resolveThreadRef('task-lead', A), store.resolveThreadRef('task-lead', B), store.resolveThreadRef('task-lead', A)])
    expect(probe.calls).toEqual([{ ids: [A, B], chat: 'task-lead' }])
    expect([a?.task_id, b?.task_id, a2?.task_id]).toEqual(['task-child', 'task-child', 'task-child'])
    await store.resolveThreadRef('task-lead', A)
    expect(probe.calls).toHaveLength(1)
    probe.fail = true
    expect(await store.resolveThreadRef('task-lead', C)).toBeNull()
    probe.fail = false
    expect((await store.resolveThreadRef('task-lead', C))?.task_id).toBe('task-child')
    expect(probe.calls).toHaveLength(3)
  })

  it('an id no thread has is kept a while, then asked again', async () => {
    const missing = 'th-00000000ffff'
    expect((await store.resolveThreadRef('task-lead', missing))?.task_id).toBeUndefined()
    expect(store.threadRefOf('task-lead', missing)).toBeDefined()
    const calls = probe.calls.length
    await store.resolveThreadRef('task-lead', missing)
    expect(probe.calls).toHaveLength(calls)
    vi.useFakeTimers({ now: Date.now() + store.LOOK_AGAIN_MS + 1, toFake: ['Date'] })
    await store.resolveThreadRef('task-lead', missing)
    vi.useRealTimers()
    expect(probe.calls).toHaveLength(calls + 1)
  })

  it('a thread that moved is followed each time it moves, and a click asks where it is now', async () => {
    const look = () => store.threadRefOf('task-lead', A)?.task_id
    await store.resolveThreadRef('task-lead', A)
    for (const home of ['task-second', 'task-third']) {
      probe.home = home
      store.relookThreadRef('task-lead', A)
      await vi.waitFor(() => expect(look()).toBe(home))
    }
    // A fresh answer is taken as it is; an old one is asked again, and kept when the server is away.
    probe.home = 'task-fourth'
    expect((await store.lookThreadRef('task-lead', A))?.task_id).toBe('task-third')
    vi.useFakeTimers({ now: Date.now() + store.LOOK_AGAIN_MS + 1, toFake: ['Date'] })
    try {
      probe.fail = true
      expect((await store.lookThreadRef('task-lead', A))?.task_id).toBe('task-third')
      probe.fail = false
      expect((await store.lookThreadRef('task-lead', A))?.task_id).toBe('task-fourth')
    } finally { vi.useRealTimers() }
  })

  it('only the newest reference of a thread in a chat opens by itself', () => {
    const off1 = store.putRefRow('task-lead', A, 'row-1', 1000)
    expect(store.isNewestRefRow('task-lead', A, 1000)).toBe(true)
    const off2 = store.putRefRow('task-lead', A, 'row-2', 2000)
    expect(store.isNewestRefRow('task-lead', A, 1000)).toBe(false)
    expect(store.isNewestRefRow('task-lead', A, 2000)).toBe(true)
    off2()
    expect(store.isNewestRefRow('task-lead', A, 1000)).toBe(true)
    off1()
  })

  it('a failed lookup comes back by itself while a drawn row wants it, and stops when none does', async () => {
    vi.useFakeTimers()
    try {
      probe.fail = true
      const heard = vi.fn()
      store.subscribeThreadRefs(heard)
      const drop = store.wantThreadRefs('task-lead', [A])
      await vi.advanceTimersByTimeAsync(0)
      expect(probe.calls).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(store.RETRY_MS[0])
      expect(probe.calls).toHaveLength(2)
      probe.fail = false
      await vi.advanceTimersByTimeAsync(store.RETRY_MS[1])
      expect(store.threadRefOf('task-lead', A)?.task_id).toBe('task-child')
      expect(heard).toHaveBeenCalled()
      drop()
      probe.fail = true
      const drop2 = store.wantThreadRefs('task-lead', [B])
      await vi.advanceTimersByTimeAsync(0)
      drop2()
      const calls = probe.calls.length
      await vi.advanceTimersByTimeAsync(600_000)
      expect(probe.calls).toHaveLength(calls)
    } finally { vi.useRealTimers() }
  })

  it('an id no task held is asked again while a row draws it, a few times only', async () => {
    vi.useFakeTimers()
    try {
      const LOST = 'th-00000000ffff'
      const drop = store.wantThreadRefs('task-lead', [LOST])
      await vi.advanceTimersByTimeAsync(0)
      expect(store.threadRefOf('task-lead', LOST)).toEqual({ id: LOST })
      const asked = () => probe.calls.filter((c) => c.ids.includes(LOST)).length
      expect(asked()).toBe(1)
      await vi.advanceTimersByTimeAsync(store.MISS_AGAIN_MS[0])
      expect(asked()).toBe(2)
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(asked()).toBe(1 + store.MISS_AGAIN_MS.length)
      drop()
    } finally { vi.useRealTimers() }
  })

  it('a row hears of its own ids alone, and a thread its task no longer lists is looked up once more only', async () => {
    await store.resolveThreadRef('task-lead', A)
    const mine = store.refsStamp('task-lead', [A])
    await store.resolveThreadRef('task-lead', B)
    expect(store.refsStamp('task-lead', [A])).toBe(mine)
    const calls = probe.calls.length
    for (let i = 0; i < 5; i++) { store.relookThreadRef('task-lead', A); await store.resolveThreadRef('task-lead', A) }
    expect(probe.calls).toHaveLength(calls + 1)
    // The same answer again moves nothing, so the card is not drawn anew.
    expect(store.refsStamp('task-lead', [A])).toBe(mine)
  })
})

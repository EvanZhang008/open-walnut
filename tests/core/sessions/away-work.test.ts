/**
 * The one gate of every stop sent late (src/core/sessions/away-work.ts): both journals of the time away are
 * read first. What waits for one is looked at again when a journal was taken and every minute, and a
 * companion that does not answer, while the host does, keeps nothing longer than its bound of awake time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  connected: true, taken: true, up: 0, companion: true as boolean | null, leftOn: new Set<string>(), slept: 0,
  drains: new Map<string, Promise<void>>(), flushed: [] as string[], reads: 0,
}))
vi.mock('../../../src/core/sessions/owner-stop.js', () => ({ ownerConnection: async () => ({ connected: m.connected, linkUpSince: m.up, journalTaken: async () => m.taken }) }))
vi.mock('../../../src/core/offline-merge/companion-read.js', () => ({ companionConfigured: async () => m.companion !== null, readCompanionNow: async () => { m.reads++; return m.companion === true } }))
vi.mock('../../../src/core/offline-merge/journals-read.js', () => ({ journalLeft: async (host: string) => m.leftOn.has(host) }))
vi.mock('../../../src/core/offline-handover.js', () => ({ handoverOver: async (host: string) => { await m.drains.get(host) } }))
vi.mock('../../../src/core/sessions/session-stop.js', () => ({ sessionStops: { flush: async (host: string) => { m.flushed.push(`stops:${host}`) } } }))
vi.mock('../../../src/core/sessions/task-complete-stop.js', () => ({ flushTaskCompleteStops: async (host: string) => { m.flushed.push(`tasks:${host}`) } }))
vi.mock('../../../src/lib/sleep-ledger.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../src/lib/sleep-ledger.js')>()), awakeBetween: (from: number, to: number) => to - from - m.slept, sleptBetween: () => m.slept }))

import { _resetAwayWorkForTesting, awayWorkLeft, COMPANION_SILENT_MAX_MS, journalDrained, neverAwaySince, readAwayWork } from '../../../src/core/sessions/away-work.js'

const both = ['stops:devbox', 'tasks:devbox']
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(m, { connected: true, taken: true, companion: true, slept: 0, reads: 0 })
  m.leftOn.clear()
  m.flushed.length = 0
})
afterEach(() => { _resetAwayWorkForTesting(); vi.useRealTimers() })

/** The companion stays silent while a stop waits `ms`, looked at every minute. */
async function waits(ms: number): Promise<string[]> {
  const said: string[] = []
  for (let left = ms; left > 0; left -= 60_000) { vi.setSystemTime(Date.now() + 60_000); said.push(await readAwayWork('devbox'), String(await awayWorkLeft('devbox', 'orchard'))) }
  return said
}

describe('what was done while this server was away', () => {
  it('is known once both journals are read, by one read for all that ask at once', async () => {
    expect(await Promise.all([readAwayWork('devbox'), readAwayWork('devbox')])).toEqual(['known', 'known'])
    expect(m.reads).toBe(1)
    m.companion = null
    expect(await readAwayWork('devbox')).toBe('known')
  })

  it('is asked about only for a time this server was away: the link that went, or this machine asleep', async () => {
    const now = Date.now()
    const ask = (over: object) => { Object.assign(m, { connected: true, up: now - 60_000, slept: 0, ...over }); return neverAwaySince('devbox', now - 30_000) }
    expect([await ask({}), await ask({ up: now - 10_000 }), await ask({ up: 0 }), await ask({ slept: 5_000 }), await ask({ connected: false })]).toEqual([true, false, false, false, false])
  })

  it('a host with no link asks for no later look: its connect does', async () => {
    m.connected = false
    expect(await readAwayWork('devbox')).toBe('no_link')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(m.flushed).toEqual([])
  })

  it.each([
    ['the companion\'s, of any host', ['companion'], true, both],
    ['the host\'s own', ['devbox'], false, both],
    ['another host\'s', ['newdev'], false, []],
  ])('unread, the stops that wait go when a journal was taken: %s', async (_name, names, companion, flushed) => {
    m.companion = false
    expect(await readAwayWork('devbox')).toBe('unread')
    journalDrained(names, companion)
    await vi.advanceTimersByTimeAsync(0)
    expect(m.flushed).toEqual(flushed)
  })

  it('a drain that runs just then is waited for, not taken for a record that is left', async () => {
    m.leftOn.add('devbox')
    expect(await awayWorkLeft('devbox', 'orchard')).toBe(true)
    m.drains.set('devbox', new Promise((resolve) => { setTimeout(() => { m.leftOn.delete('devbox'); resolve() }, 5_000) }))
    const left = awayWorkLeft('devbox', 'orchard')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await left).toBe(false)
    m.drains.clear()
  })

  it('while a record is left there they are looked at again every minute', async () => {
    m.leftOn.add('devbox')
    expect(await readAwayWork('devbox')).toBe('known')
    expect(await awayWorkLeft('devbox', 'orchard')).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(m.flushed).toEqual(both)
  })

  it('a companion that does not answer holds them for its bound of awake time, then the host\'s journal alone decides', async () => {
    m.companion = false
    // What its failed read leaves: any record may be there still.
    m.leftOn.add('companion')
    expect(await readAwayWork('devbox')).toBe('unread')
    vi.setSystemTime(Date.now() + 8 * 3_600_000)
    m.slept = 8 * 3_600_000
    expect(await readAwayWork('devbox')).toBe('unread')
    expect((await waits(COMPANION_SILENT_MAX_MS)).slice(-2)).toEqual(['known', 'false'])
    expect(await awayWorkLeft('devbox', 'orchard')).toBe(false)
    // The host's own journal is never passed over.
    m.taken = false
    expect(await readAwayWork('devbox')).toBe('unread')
    Object.assign(m, { taken: true, companion: true })
    m.leftOn.clear()
    expect(await readAwayWork('devbox')).toBe('known')
    m.companion = false
    expect(await readAwayWork('devbox')).toBe('unread')
  })

  it('the wait of an earlier stop says nothing of a later one: that one waits its own bound', async () => {
    m.companion = false
    m.leftOn.add('companion')
    expect((await waits(COMPANION_SILENT_MAX_MS + 60_000)).slice(-2)).toEqual(['known', 'false'])
    // That stop went; a week on another waits, and the companion is silent in its first second.
    vi.setSystemTime(Date.now() + 7 * 24 * 3_600_000)
    expect(await readAwayWork('devbox')).toBe('unread')
    expect(await awayWorkLeft('devbox', 'orchard')).toBe(true)
  })

  it('journals taken one after the other look at one host again at most every few seconds', async () => {
    m.leftOn.add('devbox')
    await awayWorkLeft('devbox', 'orchard')
    for (let i = 0; i < 100; i++) {
      journalDrained(['companion'], true)
      await vi.advanceTimersByTimeAsync(100)
      await awayWorkLeft('devbox', 'orchard')
    }
    // Ten seconds of them.
    expect(m.flushed.filter((f) => f.startsWith('stops:')).length).toBeLessThanOrEqual(3)
    expect(m.flushed.length).toBeGreaterThan(0)
  })
})

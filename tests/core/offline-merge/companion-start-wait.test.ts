/**
 * This Mac's own start of a task the companion's machine may have started while this Mac was away
 * (src/core/offline-merge/companion-start-wait.ts):
 *   - it waits until that machine's journal was read since this Mac may last have been away: after a boot, a
 *     lost link, a sleep; with a record of the task still there, it waits on;
 *   - it never waits with the switch off, with no companion or one that may not lead, for a task that has a
 *     session, for one made since, or for a machine that keeps no journal;
 *   - with the switch that lets the companion give a start to another machine, the companion's own journal is read
 *     first too; a machine it is known to have given one to is waited for however long, whatever the switches say;
 *   - the wait ends after START_WAIT_MS, and then it is said once for that absence that the machine was not read.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('companion-start-wait'))

const h = vi.hoisted(() => ({
  on: true, gives: false, follower: false, allowed: true, running: false, slept: 0,
  link: { connected: true, connectPhaseSince: 0, disconnectedSince: null as number | null } as { connected: boolean; connectPhaseSince: number; disconnectedSince: number | null; lastLongBreak?: { from: number; to: number } } | null,
  dialled: 0, cap: true, poked: 0, letters: [] as string[],
}))
vi.mock('../../../src/core/offline-merge/journals-read.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/offline-merge/journals-read.js')>()),
  letterUnread: async (_kind: string, _op: string | undefined, taskId: string) => { h.letters.push(taskId) } }))
vi.mock('../../../src/core/replica-takeover.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/replica-takeover.js')>()), leaderExperimentOn: async (id: string) => h.on && (id !== 'hosts_start_while_away' || h.gives) }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/server-role.js')>()), isFollower: () => h.follower }))
vi.mock('../../../src/core/leader/primary-leader.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/leader/primary-leader.js')>()), backupLeaderAllowed: async () => h.allowed }))
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({ ...(await orig<typeof import('../../../src/providers/daemon-connection.js')>()), peekDaemonConnection: () => h.link }))
vi.mock('../../../src/lib/sleep-ledger.js', async (orig) => ({ ...(await orig<typeof import('../../../src/lib/sleep-ledger.js')>()), sleptBetween: () => h.slept,
  sleepIntervals: (_from: number, to: number) => (h.slept ? [{ start: to - h.slept, end: to }] : []) }))
vi.mock('../../../src/core/offline-handover.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/offline-handover.js')>()), handoverRunningFor: () => h.running }))
vi.mock('../../../src/core/hosts/link.js', () => ({ link: async () => { h.dialled++; return { hasCapability: () => h.cap, drainJournalSoon: () => {} } }, refusalOf: async () => null }))
vi.mock('../../../src/core/sessions/start-queue.js', async (orig) => ({ ...(await orig<typeof import('../../../src/core/sessions/start-queue.js')>()), pokeStarts: () => { h.poked++ } }))

import { CompanionUnreadError, _setCompanionUnreadSinceForTesting, companionJournalRead, companionStartWait, companionUnread, keptStartSid, startWaitsOn, startingKept, tellRanUnread } from '../../../src/core/offline-merge/companion-start-wait.js'
import { START_WAIT_MS, _resetJournalsReadForTesting, noteDrainEnded } from '../../../src/core/offline-merge/journals-read.js'
import { applyStartGiven, _resetGivenStartsForTesting } from '../../../src/core/offline-merge/given-starts.js'
import { dropGivenStart } from '../../../src/core/offline-merge/ledger.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { _resetCompanionHeardForTesting, noteCompanionHeard } from '../../../src/core/leader/companion-heard.js'
import { resetCloudBoxStateForTest, setCloudBoxState } from '../../../src/core/hosts/cloud-box-host.js'
import type { Task } from '../../../src/core/types.js'

const BOX = '__cloudbox__'
const task = (over: Partial<Task> = {}): Task => ({ id: 'mtaskgate-0001', title: 'Tar the hull', created_at: '2026-01-01T00:00:00.000Z', session_ids: [], ...over }) as Task
const wait = (t = task()) => companionStartWait(t, 0)
const read = (left?: string[]) => noteDrainEnded([BOX], !!left, left)
let companion = true

beforeEach(() => {
  Object.assign(h, { on: true, gives: false, follower: false, allowed: true, running: false, slept: 0, dialled: 0, cap: true, poked: 0, letters: [], link: { connected: true, connectPhaseSince: 0, disconnectedSince: null } })
  companion = true
  _resetJournalsReadForTesting()
  _setCompanionUnreadSinceForTesting(null)
  for (const id of ['mtaskgate-0001', 'mtaskgate-0002']) dropGivenStart(id)
  _resetGivenStartsForTesting()
  _setCompanionForTesting({ configured: async () => companion, read: async () => undefined })
  setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'ready', checkedAt: null })
  _resetCompanionHeardForTesting()
})
afterAll(() => { _setCompanionForTesting(null); resetCloudBoxStateForTest(); _resetJournalsReadForTesting() })

describe('a start of a task the companion\'s machine may have started', () => {
  it('after a boot: waits, asks for that journal, and goes once it was read', async () => {
    expect(await wait()).toBe('wait')
    await vi.waitFor(() => expect(h.dialled).toBe(1))
    read()
    expect(await wait()).toBe('go')
  })

  it('a record of this task is still there: waits; another task\'s holds nothing', async () => {
    read(['mtaskgate-0001'])
    expect(await wait()).toBe('wait')
    expect(await wait(task({ id: 'mtaskgate-0002' }))).toBe('go')
    read()
    h.running = true
    expect(await wait()).toBe('wait')
  })

  it('the link was lost for long, came back since, or this Mac slept: read again; a short drop is none', async () => {
    read()
    h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: Date.now() - 5_000 }
    expect(await wait()).toBe('go')
    h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: Date.now() - 120_000 }
    expect(await wait()).toBe('wait')
    // Made since the link went: the companion's copy never had it.
    expect(await wait(task({ created_at: new Date().toISOString() }))).toBe('go')
    h.link = { connected: true, connectPhaseSince: Date.now() + 1_000, disconnectedSince: null }
    expect(await wait()).toBe('wait')
    h.link = { connected: true, connectPhaseSince: 0, disconnectedSince: null }
    h.slept = 120_000
    expect(await wait()).toBe('wait')
  })

  it('the companion\'s own journal goes by the same: never read, or read before this Mac was last away, it may hold a word', async () => {
    expect(await companionUnread()).toBe(true)
    noteDrainEnded(['companion'], true)
    expect(await companionUnread(), 'never read to its end').toBe(true)
    noteDrainEnded(['companion'], false)
    expect(await companionUnread()).toBe(false)
    noteDrainEnded(['companion'], true)
    expect(await companionUnread(), 'a read that broke off after a whole one, this Mac here all the while').toBe(false)
    h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: Date.now() - 5_000 }
    expect(await companionUnread(), 'a short drop').toBe(false)
    h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: Date.now() - 120_000 }
    expect(await companionUnread(), 'down since before it was read, when the companion answered').toBe(false)
    expect(await companionUnread(Date.now() + 120_000), 'and down for long after that').toBe(true)
    noteDrainEnded(['companion'], true)
    expect(await companionUnread(Date.now() + 120_000), 'a read that broke off is not one after it').toBe(true)
    h.link = { connected: true, connectPhaseSince: Date.now() + 1_000, disconnectedSince: null }
    expect(await companionUnread(), 'that machine came up a moment after').toBe(false)
    const later = Date.now() + 120_000
    h.link = { connected: true, connectPhaseSince: later, disconnectedSince: null, lastLongBreak: { from: later - 60_000, to: later } }
    expect(await companionUnread(later), 'away for long since, and back').toBe(true)
    h.link = { connected: true, connectPhaseSince: 0, disconnectedSince: null }
    h.slept = 120_000
    expect(await companionUnread(), 'slept since').toBe(true)
  })

  it('a kept start says the session id it is made under, while it runs', async () => {
    expect(await startingKept('mtaskgate-0001', async () => keptStartSid('mtaskgate-0001'), 'sid-of-its-op')).toBe('sid-of-its-op')
    expect(keptStartSid('mtaskgate-0001')).toBeUndefined()
  })

  it('it is over in the end: the start runs, and it is said that the machine was not read', async () => {
    _setCompanionUnreadSinceForTesting(Date.now() - START_WAIT_MS - 1)
    expect(await wait()).toBe('go-unread')
  })

  it('a task made just now never waits: with the link back a moment ago, a journal half read, a drain running, a sleep before it', async () => {
    read()
    await new Promise((r) => setTimeout(r, 2))
    const now = Date.now()
    const fresh = task({ id: 'mtaskgate-0003', created_at: new Date(now).toISOString() })
    h.link = { connected: true, connectPhaseSince: now, disconnectedSince: null }
    // Every older task waits: the link came back after the journal was last read.
    expect(await wait()).toBe('wait')
    expect(await wait(fresh)).toBe('go')
    noteDrainEnded([BOX], true)
    expect(await wait()).toBe('wait')
    expect(await wait(fresh)).toBe('go')
    h.running = true
    expect(await wait()).toBe('wait')
    expect(await wait(fresh)).toBe('go')
    // This Mac slept since it was made: the companion may have had it and led.
    h.slept = 120_000
    expect(await wait(fresh)).toBe('wait')
    h.slept = 0
    // A record of this very task waits there.
    h.running = false
    read(['mtaskgate-0003'])
    expect(await wait(fresh)).toBe('wait')
  })

  it('a start with nothing to wait for does not begin the others\' wait again', async () => {
    _setCompanionUnreadSinceForTesting(Date.now() - START_WAIT_MS - 1)
    expect(await wait(task({ id: 'mtaskgate-0003', created_at: new Date(Date.now() + 1_000).toISOString() }))).toBe('go')
    expect(await wait()).toBe('go-unread')
  })

  it('one letter per absence, not one per start; the next absence has its own', async () => {
    _setCompanionUnreadSinceForTesting(Date.now() - START_WAIT_MS - 1)
    for (const id of ['mtaskgate-0001', 'mtaskgate-0002', 'mtaskgate-0004']) {
      expect(await wait(task({ id }))).toBe('go-unread')
      tellRanUnread(id)
    }
    expect(h.letters).toEqual(['mtaskgate-0001'])
    // A drain that was cut short is no end of it.
    noteDrainEnded([BOX], true)
    companionJournalRead(BOX)
    expect(await wait()).toBe('go-unread')
    tellRanUnread('mtaskgate-0001')
    expect(h.letters).toHaveLength(1)
    read()
    companionJournalRead(BOX)
    h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: Date.now() - 60_000 }
    expect(await wait()).toBe('wait')
    tellRanUnread('mtaskgate-0002')
    expect(h.letters).toEqual(['mtaskgate-0001', 'mtaskgate-0002'])
  })

  it('a link that is just back brings the journal first, however long the wait was; time asleep is no waiting', async () => {
    _setCompanionUnreadSinceForTesting(Date.now() - START_WAIT_MS - 1)
    h.link = { connected: true, connectPhaseSince: Date.now() - 500, disconnectedSince: null }
    expect(await wait()).toBe('wait')
    h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: Date.now() - START_WAIT_MS }
    expect(await wait()).toBe('go-unread')
    h.slept = 60_000
    expect(await wait()).toBe('wait')
  })

  it('a link that comes back every minute and never brings the journal: its first return alone gives it a minute more', async () => {
    const start = Date.now()
    const at = vi.spyOn(Date, 'now')
    try {
      const said: string[] = []
      _setCompanionUnreadSinceForTesting(start - START_WAIT_MS - 1)
      // Back for the first time now, then again every 50 s.
      for (const ms of [0, 40_000, 55_000, 65_000, 110_000, 600_000]) {
        at.mockReturnValue(start + ms)
        h.link = { connected: true, connectPhaseSince: start + ms - (ms % 50_000), disconnectedSince: null }
        said.push(`${ms / 1000}: ${await wait()}`)
      }
      expect(said).toEqual(['0: wait', '40: wait', '55: wait', '65: go-unread', '110: go-unread', '600: go-unread'])
      // The next absence has a first return of its own.
      read()
      companionJournalRead(BOX)
      h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: start + 600_000 }
      at.mockReturnValue(start + 700_000)
      expect(await wait()).toBe('wait')
      at.mockReturnValue(start + 700_000 + START_WAIT_MS)
      h.link = { connected: true, connectPhaseSince: start + 700_000 + START_WAIT_MS - 1_000, disconnectedSince: null }
      expect(await wait()).toBe('wait')
    } finally { at.mockRestore() }
  })

  const MIN = 60_000, HOUR = 60 * MIN
  it.each(['flapped once in the first', 'never back in the first'])('away again before the first absence\'s journal was read: waited for anew (%s)', async (first) => {
    const t0 = Date.now(), at = vi.spyOn(Date, 'now')
    try {
      const old = () => wait(task({ id: 'mtaskgate-0009' }))
      read()
      h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: t0 + MIN }
      at.mockReturnValue(t0 + 2 * MIN)
      expect(await old()).toBe('wait')
      if (first.startsWith('flapped')) {
        h.link = { connected: true, connectPhaseSince: t0 + 5 * MIN, disconnectedSince: null, lastLongBreak: { from: t0 + MIN, to: t0 + 5 * MIN } }
        at.mockReturnValue(t0 + 5 * MIN + 2_000)
        expect(await old()).toBe('wait')
      }
      h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: t0 + 5 * MIN + 5_000 }
      at.mockReturnValue(t0 + 40 * MIN)
      expect(await old()).toBe('go-unread')
      tellRanUnread('mtaskgate-0009')
      // The lid was closed for 8 hours: the companion led, and may have started any task.
      const w = t0 + 40 * MIN + 8 * HOUR
      h.slept = 8 * HOUR
      at.mockReturnValue(w + 1_000)
      expect(await old()).toBe('wait')
      h.slept = 0
      const back = { connected: true, connectPhaseSince: w + 3_000, disconnectedSince: null, lastLongBreak: { from: t0 + 5 * MIN + 5_000, to: w + 3_000 } }
      for (const ms of [3_500, 30_000, 10 * MIN]) {
        h.link = back
        at.mockReturnValue(w + ms)
        expect({ ms, step: await old() }).toEqual({ ms, step: 'wait' })
      }
      // It is bounded as the first was, and has a letter of its own.
      at.mockReturnValue(w + 32 * MIN)
      expect(await old()).toBe('go-unread')
      tellRanUnread('mtaskgate-0009')
      expect(h.letters).toHaveLength(2)
    } finally { at.mockRestore() }
  })

  it('the link lost for long again, before and after the wait was over: its next return has its time, and no start is put off for ever', async () => {
    const t0 = Date.now(), at = vi.spyOn(Date, 'now')
    const lost = (from: number) => { h.link = { connected: false, connectPhaseSince: 0, disconnectedSince: t0 + from } }
    const back = (from: number, to: number) => { h.link = { connected: true, connectPhaseSince: t0 + to, disconnectedSince: null, lastLongBreak: { from: t0 + from, to: t0 + to } } }
    const ask = async (ms: number) => { at.mockReturnValue(t0 + ms); return wait() }
    try {
      read()
      // Lost for a minute of every two, its journal never read.
      const said: string[] = []
      for (let m = 1; m <= 45; m += 2) {
        lost(m * MIN)
        said.push(await ask(m * MIN + 50_000))
        back(m * MIN, (m + 1) * MIN)
        expect({ m, step: await ask((m + 1) * MIN + 500) }).toEqual({ m, step: 'wait' })
      }
      expect(said.slice(0, 14).every((s) => s === 'wait')).toBe(true)
      expect(said).toContain('go-unread')
      // Over, and lost again for an hour: the start that comes then waits for what was done in that hour.
      lost(100 * MIN)
      expect(await ask(160 * MIN)).toBe('wait')
      back(100 * MIN, 161 * MIN)
      expect(await ask(161 * MIN + 500)).toBe('wait')
    } finally { at.mockRestore() }
  })

  it('nothing to wait for: the switch off, no companion, one that may not lead, a session, a task made since the boot, a start that waited already, a machine with no journal', async () => {
    h.on = false
    expect(await wait()).toBe('go')
    h.on = true; companion = false
    expect(await wait()).toBe('go')
    companion = true; h.allowed = false
    expect(await wait()).toBe('go')
    h.allowed = true; h.follower = true
    expect(await wait()).toBe('go')
    h.follower = false
    expect(await wait(task({ session_id: 'a-session' }))).toBe('go')
    expect(await wait(task({ created_at: new Date(Date.now() + 1_000).toISOString() }))).toBe('go')
    expect(await startingKept('mtaskgate-0001', () => wait())).toBe('go')
    expect(h.dialled).toBe(0)
    h.cap = false
    expect(await wait()).toBe('wait')
    await vi.waitFor(async () => expect(await wait()).toBe('go'))
  })

  it('the drain that ends the wait runs the queued starts at once', async () => {
    companionJournalRead(BOX)
    expect(await wait()).toBe('wait')
    companionJournalRead('devbox')
    read()
    h.poked = 0
    companionJournalRead(BOX)
    await vi.waitFor(() => expect(h.poked).toBeGreaterThan(0))
  })
})

describe('a start the companion may have given to another machine', () => {
  const given = (host = 'devbox', taskId = 'mtaskgate-0001') => applyStartGiven({ hostKey: 'companion', remap: new Map(), result: { replayed: 0, skipped: 0 } } as never, { seq: 1, at: 1, kind: 'start-given', taskId, host })
  const later = async () => { const at = Date.now(); await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(at), { interval: 1 }) }

  it('known: waits for that machine alone, past the half hour and with the switches off, and goes once it was read', async () => {
    read()
    given()
    const t0 = Date.now()
    const at = vi.spyOn(Date, 'now')
    try {
      for (const min of [0, 29, 31, 90]) { at.mockReturnValue(t0 + min * 60_000); expect(await wait(), `after ${min} min`).toBe('wait') }
      h.on = false
      expect(await wait(), 'the switch off').toBe('wait')
    } finally { at.mockRestore() }
    expect(h.letters).toEqual([])
    expect(startWaitsOn('mtaskgate-0001')).toEqual({ host: 'devbox', reason: expect.stringContaining('gave its start to devbox') })
    expect(new CompanionUnreadError('mtaskgate-0001').on.host).toBe('devbox')
    // Another task waits for nothing.
    expect(await wait(task({ id: 'mtaskgate-0002' }))).toBe('go')
    h.on = true
    expect(await wait()).toBe('wait')
    await later()
    noteDrainEnded(['devbox'], false)
    h.poked = 0
    companionJournalRead('devbox')
    await vi.waitFor(() => expect(h.poked).toBeGreaterThan(0))
    expect(await wait()).toBe('go')
  })

  it('a record of the task left there keeps it waiting; its session ends the wait; a machine with no journal is not waited for', async () => {
    read()
    given()
    await later()
    noteDrainEnded(['devbox'], true, ['mtaskgate-0001'])
    expect(await wait()).toBe('wait')
    expect(await wait(task({ session_id: 'a-session' }))).toBe('go')
    h.cap = false
    expect(await wait()).toBe('wait')
    await vi.waitFor(async () => expect(await wait()).toBe('go'))
  })

  it.each([true, false])('its session was read there, the grant not yet: waits past the half hour, asks the companion, says which machine (the switch on: %s)', async (on) => {
    read()
    h.gives = on
    h.on = on
    let asked = 0
    _setCompanionForTesting({ configured: async () => true, read: async () => { asked++ } })
    noteDrainEnded(['devbox', 'devbox.example.test'], true, ['mtaskgate-0001'], ['mtaskgate-0001'])
    const t0 = Date.now(), at = vi.spyOn(Date, 'now')
    try {
      for (const min of [0, 29, 31, 90]) { at.mockReturnValue(t0 + min * 60_000); expect(await wait(), `after ${min} min`).toBe('wait') }
    } finally { at.mockRestore() }
    expect(asked).toBeGreaterThan(0)
    expect(h.letters).toEqual([])
    expect(startWaitsOn('mtaskgate-0001')).toEqual({ host: 'devbox', reason: expect.stringMatching(/started it on devbox .*cloud companion has not said/) })
    // That machine is switched off for good: nothing of it is waited for.
    h.on = true; h.gives = false; h.cap = false
    await vi.waitFor(async () => expect(await wait()).toBe('go'))
    h.on = on; h.gives = on; h.cap = true
    noteDrainEnded(['devbox', 'devbox.example.test'], true, ['mtaskgate-0001'], ['mtaskgate-0001'])
    expect(await wait()).toBe('wait')
    // What its caller says goes before it: a kept start did its own waiting, a task with its session has nothing to wait for.
    expect(await startingKept('mtaskgate-0001', () => wait())).toBe('go')
    expect(await wait(task({ session_id: 'a-session' }))).toBe('go')
    // The grant comes: that machine is read for it. Or none ever does: its record is settled there. Either ends the wait.
    given()
    expect(await wait()).toBe('wait')
    expect(startWaitsOn('mtaskgate-0001').reason).toContain('gave its start to devbox')
    await later()
    noteDrainEnded(['devbox', 'devbox.example.test', 'companion'], false)
    h.poked = 0
    companionJournalRead('devbox')
    await vi.waitFor(() => expect(h.poked).toBeGreaterThan(0))
    expect(await wait()).toBe('go')
  })

  it('a record left in the companion\'s own journal, or on its own machine, is no start given elsewhere: bounded as before, and nothing with the switch off', async () => {
    for (const host of ['companion', BOX]) {
      _resetJournalsReadForTesting()
      _setCompanionUnreadSinceForTesting(null)
      h.on = true
      read()
      noteDrainEnded([host], true, ['mtaskgate-0001'], ['mtaskgate-0001'])
      if (host === BOX) {
        expect(await wait()).toBe('wait')
        const at = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + START_WAIT_MS + 1_000)
        try { expect(await wait()).toBe('go-unread') } finally { at.mockRestore() }
      }
      h.on = false
      expect(await wait(), host).toBe('go')
    }
  })

  it('not known: the companion\'s own journal is read first, with that switch alone, and the wait for it is bounded', async () => {
    read()
    expect(await wait(), 'the switch off: as before').toBe('go')
    h.gives = true
    let asked = 0
    _setCompanionForTesting({ configured: async () => true, read: async () => { asked++ } })
    expect(await wait()).toBe('wait')
    expect(asked).toBe(1)
    expect(await wait(task({ created_at: new Date(Date.now() + 1_000).toISOString() })), 'made since this Mac was away').toBe('go')
    noteDrainEnded(['companion'], false)
    h.poked = 0
    companionJournalRead('companion')
    await vi.waitFor(() => expect(h.poked).toBeGreaterThan(0))
    expect(await wait()).toBe('go')
    // Never answered: past the half hour it goes, and that is said.
    _resetJournalsReadForTesting()
    read()
    expect(await wait()).toBe('wait')
    const at = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + START_WAIT_MS + 1_000)
    try { expect(await wait()).toBe('go-unread') } finally { at.mockRestore() }
  })

  it.each(['no link to it was ever made', 'one was asked for and refused'])('a companion that runs no sessions: its own link says how long this Mac was away (%s)', async (how) => {
    h.gives = true
    h.link = how.startsWith('no') ? null : { connected: false, connectPhaseSince: 0, disconnectedSince: null }
    setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'exec_off', checkedAt: null })
    const t0 = Date.now(), at = vi.spyOn(Date, 'now')
    const clock = (sec: number) => at.mockReturnValue(t0 + sec * 1_000)
    /** A beat at that second, the companion last heard at `heard`. */
    const beat = (sec: number, heard: number, relayed = true) => { clock(sec); noteCompanionHeard({ relayed, heardMsAgo: (sec - heard) * 1_000 }) }
    const made = (sec: number) => task({ id: 'mtaskgate-0002', created_at: new Date(t0 + sec * 1_000).toISOString() })
    try {
      clock(5)
      noteDrainEnded(['companion'], false)
      for (const sec of [15, 30]) beat(sec, sec - 1)
      expect(await wait()).toBe('go')
      // Gone for a few seconds: no absence.
      beat(45, 40, false)
      beat(60, 59)
      expect(await wait(), 'a short drop').toBe('go')
      // The net goes at 61 and is back at 660. devbox was given the task and started it; its link here is back first.
      for (const sec of [75, 90, 105]) beat(sec, 59)
      for (const sec of [120, 300, 645]) beat(sec, 59, false)
      clock(658)
      expect(await wait(), 'the companion not linked yet').toBe('wait')
      expect(await wait(made(62)), 'made as the net went').toBe('wait')
      expect(await wait(made(400)), 'made while it was gone: the companion never had it').toBe('go')
      beat(661, 660)
      expect(await wait(), 'the companion linked, its journal not read yet').toBe('wait')
      expect(await wait(made(50)), 'made before the net went, this server running').toBe('wait')
      clock(663)
      noteDrainEnded(['companion'], false)
      companionJournalRead('companion')
      beat(676, 675)
      expect(await wait()).toBe('go')
      // Away again, never read: bounded as any, and the absence after that is waited for anew.
      for (const sec of [700, 1_300]) beat(sec, 690, false)
      expect(await wait()).toBe('wait')
      clock(1_300 + START_WAIT_MS / 1_000)
      expect(await wait()).toBe('go-unread')
      beat(4_000, 3_999)
      beat(5_000, 4_100, false)
      expect(await wait()).toBe('wait')
    } finally { at.mockRestore() }
  })
})

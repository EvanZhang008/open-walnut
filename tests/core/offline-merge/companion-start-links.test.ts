/**
 * Could the companion have given a start since this Mac last read its journal to the end
 * (src/core/offline-merge/companion-start-wait.ts mayHaveGivenSince)? It gives while this Mac is silent to it (its
 * bridge) or to the machine it leads, so a silence of either link alone since that read has the journal read again:
 *   - its bridge alone was cut, its machine linked all the while: for good, and back again;
 *   - the whole net was cut for 70 s, which the link to its machine notices late and shows as a short drop;
 *   - the clock set back an hour hides no absence, and no journal read before it counts;
 *   - with the switch off only the link to its machine counts, and only a start known to be another machine's waits.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('companion-start-links'))

interface Link { connected: boolean; connectPhaseSince: number; disconnectedSince: number | null; lastLongBreak: { from: number; to: number } | null }
const h = vi.hoisted(() => ({ on: true, gives: true, box: null as unknown }))
vi.mock('../../../src/core/replica-takeover.js', async (orig) => ({ ...(await orig<object>()), leaderExperimentOn: async (id: string) => h.on && (id !== 'hosts_start_while_away' || h.gives) }))
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...(await orig<object>()), isFollower: () => false }))
vi.mock('../../../src/core/leader/primary-leader.js', async (orig) => ({ ...(await orig<object>()), backupLeaderAllowed: async () => true }))
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({ ...(await orig<object>()), peekDaemonConnection: () => h.box }))
vi.mock('../../../src/core/hosts/link.js', () => ({ link: async () => ({ hasCapability: () => true, drainJournalSoon: () => {} }), refusalOf: async () => null }))

import { _setCompanionUnreadSinceForTesting, companionJournalRead, companionStartWait, companionUnread, mayHoldUnread } from '../../../src/core/offline-merge/companion-start-wait.js'
import { _resetJournalsReadForTesting, noteDrainEnded } from '../../../src/core/offline-merge/journals-read.js'
import { _resetGivenStartsForTesting } from '../../../src/core/offline-merge/given-starts.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { _resetCompanionHeardForTesting, noteCompanionHeard } from '../../../src/core/leader/companion-heard.js'
import { resetCloudBoxStateForTest, setCloudBoxState } from '../../../src/core/hosts/cloud-box-host.js'
import type { Task } from '../../../src/core/types.js'

const BOX = '__cloudbox__', ID = 'mbedgate-0001', HOUR = 3_600
const t0 = Date.now() + 1_000
const at = vi.spyOn(Date, 'now')
const clock = (sec: number) => at.mockReturnValue(t0 + sec * 1_000)
const made = (sec: number | null): Task => ({ id: ID, title: 'Water bed 1', created_at: sec === null ? '2026-01-01T00:00:00.000Z' : new Date(t0 + sec * 1_000).toISOString(), session_ids: [] }) as unknown as Task
/** The next start of a bed made long ago, or at that second. */
const start = (sec: number | null = null) => companionStartWait(made(sec), 0)
/** The regular frames for the companion up to `to`; it was last heard at `heard`, or answers each. */
const beats = (from: number, to: number, heard?: number, relayed = true) => { for (let s = from; s <= to; s += 15) { clock(s); noteCompanionHeard({ relayed, heardMsAgo: heard === undefined ? 0 : (s - heard) * 1_000 }) } }
const readAt = (sec: number, hosts = ['companion', BOX]) => { clock(sec); for (const n of hosts) { noteDrainEnded([n], false); companionJournalRead(n) } }
const box = (over: Partial<Link> = {}) => { h.box = { connected: true, connectPhaseSince: t0 - 60_000, disconnectedSince: null, lastLongBreak: null, ...over } }

beforeEach(() => {
  clock(0)
  h.on = true; h.gives = true
  box()
  _resetJournalsReadForTesting()
  _resetGivenStartsForTesting()
  _setCompanionUnreadSinceForTesting(null)
  _setCompanionForTesting({ configured: async () => true, read: async () => undefined })
  setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'ready', checkedAt: null })
  _resetCompanionHeardForTesting(t0)
})
afterAll(() => { at.mockRestore(); _setCompanionForTesting(null); resetCloudBoxStateForTest(); _resetJournalsReadForTesting() })

describe('either link silent since the journal was read', () => {
  it('the companion\'s bridge alone: waits while it is cut and once it is back, until both journals were read again', async () => {
    readAt(1)
    beats(15, 60)
    expect(await start(), 'an ordinary minute').toBe('go')
    // The bridge goes at 61; its machine stays linked. Frames go out for a while, then the bridge is given up.
    beats(75, 90, 60)
    expect(await start(), 'half a minute is a short break').toBe('go')
    beats(105, 135, 60, false)
    expect(await start(), 'silent for 75 s').toBe('wait')
    expect([await companionUnread(), await mayHoldUnread(made(null))], 'and so for a start the companion kept').toEqual([true, true])
    beats(150, 165)
    expect(await start(), 'back, not read since').toBe('wait')
    readAt(166, ['companion'])
    expect(await start(), 'its machine\'s own journal too').toBe('wait')
    readAt(167)
    expect(await start()).toBe('go')
    beats(180, 400)
    expect(await start(), 'an ordinary day goes on').toBe('go')
  })

  it('a bridge that never comes back: each read over the other door counts for a short break, no longer', async () => {
    readAt(1)
    beats(15, 600, 0, false)
    expect(await start()).toBe('wait')
    readAt(601)
    expect(await start()).toBe('go')
    clock(640)
    expect(await start()).toBe('go')
    clock(650)
    expect(await start()).toBe('wait')
  })

  it('the whole net gone for 70 s, which the link to its machine shows as a short drop', async () => {
    readAt(1)
    beats(15, 30)
    // Cut at 31. That link is given up at 80 and back at 101: 21 s by its own word.
    beats(45, 75, 30)
    box({ connected: false, connectPhaseSince: 0, disconnectedSince: t0 + 80_000 })
    beats(90, 90, 30, false)
    expect(await start()).toBe('wait')
    box({ connectPhaseSince: t0 + 101_000 })
    clock(105)
    noteCompanionHeard({ relayed: true, heardMsAgo: 2_000 })
    readAt(106, [BOX])
    expect(await start(), 'the companion\'s own journal is not read yet').toBe('wait')
    readAt(107, ['companion'])
    expect(await start()).toBe('go')
  })

  it('a task made while either link was down for sure is one the companion has no copy of; made before that, it waits', async () => {
    readAt(1)
    beats(15, 30)
    beats(45, 120, 30, false)
    expect(await start(40), 'the bridge may have been up').toBe('wait')
    expect(await start(100)).toBe('go')
  })
})

describe('the clock set back', () => {
  it('an hour: what was read before it is read again, and an absence in that hour is seen', async () => {
    beats(0, 2 * HOUR)
    readAt(2 * HOUR)
    expect(await start()).toBe('go')
    // 01:00 once more, with the net gone. Before the next beat nothing is known of it.
    beats(HOUR + 15, HOUR + 30, HOUR + 1)
    expect(await start(), 'every journal is read again').toBe('wait')
    readAt(HOUR + 31)
    expect(await start()).toBe('go')
    beats(HOUR + 45, HOUR + 120, HOUR + 30, false)
    expect(await start(), 'silent in that hour').toBe('wait')
    beats(HOUR + 135, HOUR + 150)
    readAt(HOUR + 151)
    beats(HOUR + 165, 2 * HOUR + 60)
    expect(await start(), 'and no wait is left of it').toBe('go')
  })
})

describe('with the switch off', () => {
  it('the bridge says nothing, with its machine linked and with no machine of it', async () => {
    h.gives = false
    readAt(1)
    beats(15, 300, 0, false)
    expect(await start()).toBe('go')
    expect([await companionUnread(), await mayHoldUnread(made(null))]).toEqual([false, false])
    h.box = null
    expect(await start()).toBe('go')
    expect([await companionUnread(), await mayHoldUnread(made(null))]).toEqual([false, false])
  })

  it('a record of the task left on another machine holds no start, but its session read there does', async () => {
    for (const on of [true, false]) {
      h.on = on; h.gives = false
      readAt(1)
      noteDrainEnded(['devbox'], true, [ID])
      expect(await start(), 'a close of it waits there').toBe('go')
      noteDrainEnded(['devbox'], true, [ID], [ID])
      expect(await start(), 'its session was read there').toBe('wait')
      // A read that broke off since says nothing of it.
      noteDrainEnded(['devbox'], true)
      expect(await start()).toBe('wait')
      noteDrainEnded(['devbox'], false)
      expect(await start()).toBe('go')
    }
  })
})

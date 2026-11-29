/**
 * The web's words for a start an older Walnut queued (web/src/utils/start-queue-words.ts) are the
 * server's (src/core/user-status.ts queuedWaitingOn), for a status the server has not derived yet.
 */
import { afterEach, describe, it, expect, vi } from 'vitest'
import { startQueueWords } from '../../web/src/utils/start-queue-words'
import { noteServerPlatform } from '../../web/src/utils/host-display-label'
import { queuedWaitingOn } from '../../src/core/user-status'

afterEach(() => {
  vi.unstubAllEnvs()
  noteServerPlatform({ platform: 'darwin' })
})

describe('queued start words', () => {
  it.each([
    [{ host: 'clouddev', reason: 'all 24 slots taken' }],
    [{ host: '__local__', reason: 'load past 6 per CPU' }],
    [{ host: '__local__' }],
    [{}],
    [{ host: '@ios', reason: 'mac is out of reach' }],
    [{ host: '@ios+always-on' }],
  ])('%j reads the same on the web and on the server', (q) => {
    for (const platform of ['darwin', 'linux']) {
      vi.stubEnv('WALNUT_LEADER_PLATFORM', platform)
      noteServerPlatform({ platform })
      expect(startQueueWords(q)).toBe(queuedWaitingOn(q))
    }
  })

  it('names the server\'s own machine by its platform', () => {
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'darwin')
    expect(queuedWaitingOn({ host: '__local__' })).toBe('Waiting for a free slot on this Mac: Walnut starts it automatically when there is room')
    vi.stubEnv('WALNUT_LEADER_PLATFORM', 'linux')
    expect(queuedWaitingOn({ host: '__local__' })).toBe('Waiting for a free slot on this computer: Walnut starts it automatically when there is room')
    noteServerPlatform({ platform: 'linux' })
    expect(startQueueWords({ host: '__local__' })).toBe('Waiting for a free slot on this computer: Walnut starts it automatically when there is room')
  })

  it('says what it waits for and that Walnut starts it without another retry', () => {
    expect(queuedWaitingOn({ host: 'clouddev', reason: 'all 24 slots taken' }))
      .toBe('Waiting for a free slot on clouddev (all 24 slots taken): Walnut starts it automatically when there is room')
  })

  it('a start that asked for what a machine has says which machine it waits for, not a slot', () => {
    expect(queuedWaitingOn({ host: '@ios', reason: 'mac is out of reach' }))
      .toBe('Waiting for a machine with ios (mac is out of reach): Walnut starts it automatically when one is back')
  })
})

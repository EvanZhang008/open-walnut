/**
 * Two aliases recorded as one daemon whose links name different instances (sameDaemonHostsOf,
 * src/providers/same-daemon-mismatch.ts): kept as one while that is new, split once it lasts.
 * 2026-11-30: during a daemon update one alias's link was up on the new instance while the other's
 * still held the exited one for a second; split at once, the first alias pushed itself as the
 * daemon's name and the host's service restarted under it mid-probation, which rolled the host back.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-same-daemon-mismatch'))
const recorded = vi.hoisted(() => ({ pairs: {} as Record<string, string[]>, forgot: [] as string[][] }))
vi.mock('../../src/core/hosts/same-daemon-record.js', () => ({
  recordedSameDaemon: async (h: string) => recorded.pairs[h] ?? [],
  rememberSameDaemon: async () => {},
  forgetSameDaemon: async (a: string, b: string) => { recorded.forgot.push([a, b]) },
}))

import { sameDaemonHostsOf, setPooledConnectionForTest } from '../../src/providers/daemon-connection.js'
import { MISMATCH_GRACE_MS, MISMATCH_STALE_MS, _resetSameDaemonMismatchForTesting } from '../../src/providers/same-daemon-mismatch.js'

function link(host: string, instance: string | null): void {
  setPooledConnectionForTest(host, { host, connected: instance !== null, daemonInstanceId: instance, liveInstanceId: instance, fenceFileChanges: () => {}, helloTargetIdentity: async () => null } as never)
}

afterEach(() => {
  for (const h of ['clouddev', 'newdev']) setPooledConnectionForTest(h, null)
  recorded.pairs = {}
  recorded.forgot = []
  _resetSameDaemonMismatchForTesting()
  vi.restoreAllMocks()
})

describe('two recorded aliases on different instances', () => {
  it('a replacement\'s moment (one link still on the exited instance) keeps them one daemon; a mismatch that lasts splits them', async () => {
    recorded.pairs = { newdev: ['clouddev'], clouddev: ['newdev'] }
    link('newdev', 'd-new'); link('clouddev', 'd-old')
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    expect(recorded.forgot).toEqual([])
    // The older link caught up: one instance again, and the clock is gone.
    link('clouddev', 'd-new')
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    // A mismatch that lasts the grace: two daemons after all.
    link('clouddev', 'd-other')
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    now += MISMATCH_GRACE_MS
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['newdev'])
    expect(recorded.forgot).toEqual([['newdev', 'clouddev']])
  })

  it('a link that goes down ends the mismatch: one that comes back mismatched gets a whole grace of its own', async () => {
    recorded.pairs = { newdev: ['clouddev'], clouddev: ['newdev'] }
    link('newdev', 'd-new'); link('clouddev', 'd-old')
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    now += MISMATCH_GRACE_MS / 2
    link('clouddev', null)
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    now += MISMATCH_GRACE_MS / 2 + 1_000
    link('clouddev', 'd-old')
    // Past the grace from the first sight, but the mismatch began again at this look.
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    now += MISMATCH_GRACE_MS - 1_000
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    expect(recorded.forgot).toEqual([])
    now += 1_000
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['newdev'])
    expect(recorded.forgot).toEqual([['newdev', 'clouddev']])
  })

  it('an old blip nobody saw end never splits a later one at once', async () => {
    recorded.pairs = { newdev: ['clouddev'], clouddev: ['newdev'] }
    link('newdev', 'd-new'); link('clouddev', 'd-old')
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    // No look while they agreed; the next look is long after, on another replacement's moment.
    now += MISMATCH_STALE_MS + 1_000
    expect(await sameDaemonHostsOf('newdev', 'd-new')).toEqual(['clouddev', 'newdev'])
    expect(recorded.forgot).toEqual([])
  })
})

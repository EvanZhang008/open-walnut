/**
 * A hello right after the leader starts (every deploy), before it has read its own build: a one-service
 * host's walnut file would read as the same build and end its file build wait and behind clock
 * (daemon-update-wait.ts noteRunningBuild). The hello says which build runs only once the leader's own
 * build is read (review round 2 of the file build update, 2026-12-09).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { noteRunningBuild } from '../../src/providers/daemon-update-wait.js'
import { _setLeaderFileBuildForTest, updateKeyOf, runningKeyOf } from '../../src/providers/one-service-file-build.js'
import { EXPECTED, TARGET, priv } from '../helpers/daemon-connection-update-stubs.js'

vi.mock('../../src/providers/daemon-update-wait.js', async (orig) => ({ ...(await orig<object>()), noteRunningBuild: vi.fn() }))

const LEADER = '0.9.4-1a2b3c4d'
const OTHER = '0.9.4-9f8e7d6c'
const conns: DaemonConnection[] = []

afterEach(() => {
  for (const c of conns.splice(0)) c.disconnect()
  _setLeaderFileBuildForTest(undefined)
  vi.restoreAllMocks()
  vi.mocked(noteRunningBuild).mockClear()
})

function helloFrom(host: string): DaemonConnection {
  vi.spyOn(log.session, 'info').mockImplementation(() => {})
  vi.spyOn(log.session, 'warn').mockImplementation(() => {})
  const c = new DaemonConnection(host, TARGET)
  conns.push(c)
  vi.spyOn(priv(c), 'getExpectedDaemonVersion').mockReturnValue(EXPECTED)
  vi.spyOn(priv(c), '_sendHandshake').mockResolvedValue({ ok: true, capabilities: [], version: EXPECTED, serves: 'walnut-serve', serviceHome: WALNUT_HOME, fileBuild: OTHER })
  return c
}

describe('the hello of a one-service host says which build runs only once the leader build is read', () => {
  it('before the read: nothing is said; once read, the host\'s file build is said, never the daemon version alone', async () => {
    let answer: (b: { id: string }) => void = () => {}
    _setLeaderFileBuildForTest(undefined, () => new Promise<{ id: string }>((r) => { answer = r }))
    const c = helloFrom('fb-hello-late')
    await priv(c).verifyCapabilities()
    expect(noteRunningBuild).not.toHaveBeenCalled()
    answer({ id: LEADER })
    const gap = { host: OTHER, leader: LEADER }
    await vi.waitFor(() => expect(noteRunningBuild).toHaveBeenCalledWith('fb-hello-late', runningKeyOf(EXPECTED, gap), updateKeyOf(EXPECTED, gap)))
    expect(noteRunningBuild).toHaveBeenCalledTimes(1)
  })

  it('with the leader build known: said at the hello itself', async () => {
    _setLeaderFileBuildForTest(LEADER)
    const c = helloFrom('fb-hello-known')
    await priv(c).verifyCapabilities()
    const gap = { host: OTHER, leader: LEADER }
    expect(noteRunningBuild).toHaveBeenCalledWith('fb-hello-known', runningKeyOf(EXPECTED, gap), updateKeyOf(EXPECTED, gap))
  })

  it('a read that fails says nothing at that hello (the next hello says it)', async () => {
    _setLeaderFileBuildForTest(undefined, () => Promise.reject(new Error('transient')))
    const c = helloFrom('fb-hello-failed')
    await priv(c).verifyCapabilities()
    await new Promise((r) => setImmediate(r))
    expect(noteRunningBuild).not.toHaveBeenCalled()
  })
})

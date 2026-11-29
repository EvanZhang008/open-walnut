/**
 * A host replica names the server's own machine (`__local__` in its data, which is the leader's) by
 * the leader's platform, never by the platform it runs on itself (core/own-machine.ts ownPlatform,
 * replication/needs-leader.ts noteLeaderMachine), every piece a real process
 * (tests/helpers/replica-cluster.ts).
 *
 *   mac     the leader stands for a Mac (the cluster pins it darwin) and the replica runs on this
 *           box (Linux in CI): with the Mac asleep the replica answers by itself, its config says
 *           darwin (the console reads "This Mac") and every answer it accepted names darwin (a
 *           server names its platform on every such answer, a Mac too, so a companion can tell a
 *           Mac leader from an older one that names none).
 *           Before 2026-11-29 it said its own platform: "This computer" for the Mac's own machine.
 *   linux   the leader is no Mac (pinned linux: its config copy carries leader_machine): the
 *           replica answering by itself says linux and carries the header, so the console and an
 *           op shaped on another machine read "this computer".
 *
 * A replica on a real Mac of a Linux leader is the second case seen from the other side; this box
 * cannot be a Mac, so tests/core/own-machine.test.ts pins that one with the process's platform
 * stubbed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startReplicaCluster, type ReplicaCluster } from '../helpers/replica-cluster.js'

const RUN = process.platform !== 'win32'

describe.skipIf(!RUN).each([
  { leader: 'mac', env: {}, platform: 'darwin', header: 'darwin' },
  { leader: 'linux', env: { WALNUT_LEADER_PLATFORM: 'linux' }, platform: 'linux', header: 'linux' },
] as const)('a host replica of a leader on $leader, the leader asleep', ({ env, platform, header }) => {
  let c: ReplicaCluster
  let token = ''

  beforeAll(async () => {
    c = await startReplicaCluster({ twin: 'source', macEnv: env })
    token = await c.pairDevice('acme-phone')
  }, 600_000)

  afterAll(async () => { await c?.stop() }, 120_000)

  it('names the leader\'s machine, with the leader\'s header, while it answers by itself', async () => {
    // Awake: the leader's own answer, forwarded as it came.
    const awake = await c.replica('GET', '/api/v1/tasks', { token })
    expect(awake.status).toBe(200)
    expect(awake.headers['x-walnut-platform']).toBe(header)

    c.sleepMac()
    try {
      await c.waitAway(token)
      const config = await c.replica('GET', '/api/config', { token })
      expect(config.status, config.text.slice(0, 400)).toBe(200)
      expect(config.json.platform).toBe(platform)
      expect(config.headers['x-walnut-platform']).toBe(header)
      const tasks = await c.replica('GET', '/api/v1/tasks', { token })
      expect(Number(tasks.headers['x-walnut-offline'])).toBeGreaterThan(0)
      expect(tasks.headers['x-walnut-platform']).toBe(header)
      // A call with no credential gets no platform, from any server.
      const unsigned = await c.replica('GET', '/api/config')
      expect(unsigned.status).toBe(401)
      expect(unsigned.headers['x-walnut-platform']).toBeUndefined()
    } finally {
      c.wakeMac()
    }
  }, 300_000)
})

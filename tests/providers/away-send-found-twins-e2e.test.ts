/**
 * Words his page sent to a session on a host while the leader was away, whose answer the page never got:
 * the page sends them again, to the leader once it is back. The leader must find them in the session, or
 * he reads his own words twice (2026-12-29).
 *
 * On a REAL standalone daemon process (daemon-standalone.ts under bun): the replica's follower.send writes
 * the line, then the leader asks for the fate of the send's own uuid, as sessions/send-once.ts does; and a
 * copy it writes all the same (it could not ask yet) carries that uuid, which the session holds already.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { WebSocket } from 'ws'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-away-send-found-twins-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import {
  BUN, REPLICA_SPEC_ENV, cleanupFollowerTwins, cmd, connectWs, linkFollower, spawnFollowerTwin, startMockSession, type Daemon,
} from '../helpers/follower-twin-rig.js'

const WALNUT = 'wmarinaawaysend1'
const A = 'aaaaaaaa-8888-4888-8888-888888888888'
const TASK_A = 'mawaysend-0008'
const USER_UUID = '2d0e9f8a-3b4c-4d5e-9f0a-1b2c3d4e5f60'
const MID = `qm-u-${USER_UUID}`

let base = ''
const started: number[] = []
let d: Daemon
let follower: WebSocket

beforeAll(async () => {
  if (!BUN) return
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'asf-'))
  d = await spawnFollowerTwin({ base, name: 'asf', takeoverMs: 3_000, beatMs: 1_000, started, env: { WALNUT_LEADER_DROP_GRACE_MS: '0' } })
  const mac = await connectWs(d.port)
  const beat = setInterval(() => { try { mac.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, 500)
  try {
    expect((await cmd(mac, { cmd: 'hello', run: 'run-asf-1' })).ok).toBe(true)
    expect((await startMockSession({ base, name: 'asf-a', d, mac, sid: A, home: WALNUT_HOME, task: TASK_A })).ok).toBe(true)
    expect((await cmd(mac, { cmd: 'host.slice', slice: {
      v: 1, home: WALNUT_HOME, hash: 'h-asf', asOf: Date.now(), host: 'asf',
      sessions: [{ sid: A, taskId: TASK_A, title: 'Count the gulls' }],
      tasks: [{ id: TASK_A, title: 'Count the gulls', phase: 'IN_PROGRESS', project: 'Acme' }], requests: [], boards: [], boardOf: {},
    } })).ok).toBe(true)
    expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...MAC_DRAINS] })).ok).toBe(true)
    const linked = await linkFollower({ base, name: 'asf', d, mac, home: WALNUT_HOME, walnutId: WALNUT, serverPort: 41_267, env: { ...REPLICA_SPEC_ENV } })
    expect(linked.hello.ok, JSON.stringify(linked.hello)).toBe(true)
    follower = linked.follower
  } finally { clearInterval(beat); mac.close() }
  await vi.waitFor(async () => {
    if ((await cmd(follower, { cmd: 'follower.status' })).primaryConnected !== false) throw new Error('the daemon still sees the Mac')
  }, { timeout: 30_000, interval: 100 })
}, 120_000)

afterAll(async () => {
  try { follower?.close() } catch { /* closed */ }
  if (base) await cleanupFollowerTwins(base, started)
}, 60_000)

describe.skipIf(!BUN)('a send a host took while the leader was away', () => {
  it('is known by the leader under the send\'s own uuid', async () => {
    const sent = await cmd(follower, { cmd: 'follower.send', sid: A, text: 'Count the terns too', messageId: MID, person: true })
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, delivered: true, messageId: MID })
    const mac = await connectWs(d.port)
    try {
      const fate = async (uuid: string) => String((await cmd(mac, { cmd: 'line.fate', sid: A, uuid, messageIds: [MID] })).fate)
      expect(['waiting', 'ran']).toContain(await fate(USER_UUID))
      expect(['waiting', 'ran']).not.toContain(await fate('3e1f0a9b-4c5d-4e6f-8a1b-2c3d4e5f6071'))
    } finally { mac.close() }
  }, 60_000)
})

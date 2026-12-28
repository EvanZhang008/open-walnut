/**
 * A test run's write from a session on a host while the leader is away (core/test-run.ts): nothing on the
 * host takes it. The journal has no label, so the leader would replay an ordinary write (2026-12-28: a
 * test's task_create went to the host's own Walnut server and came up on the user's board).
 *
 * On a REAL standalone daemon process (daemon-standalone.ts under bun), with a fake leader and a fake own
 * server that would take whatever it is asked:
 *   an ordinary write and a test run's read are asked of the own server, as before;
 *   a test run's create, own close and thread are refused, asked of nobody, and leave no record.
 * The companion's side is tests/e2e/companion-close-mac-away-live-e2e.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { WebSocket } from 'ws'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-run-away-twins-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { gatewayCall, type LiveDaemon } from '../helpers/live-daemon.js'
import {
  BUN, REPLICA_SPEC_ENV, cleanupFollowerTwins, cmd, connectWs, linkFollower, nextFrameId, spawnFollowerTwin, startMockSession, type Daemon,
} from '../helpers/follower-twin-rig.js'

const WALNUT = 'wmarinatestrun1'
const A = 'aaaaaaaa-7777-4777-8777-777777777777'
const TASK_A = 'mtstrun-0007'
const BEAT = 1_000
const RUN = 'production:gulls'

let base = ''
const started: number[] = []
let d: Daemon
let follower: WebSocket
const asked: string[] = []

const call = (name: string, args: Record<string, unknown>, testRun?: string) =>
  gatewayCall(d as unknown as LiveDaemon, A, name, args, testRun) as Promise<Record<string, any>>

beforeAll(async () => {
  if (!BUN) return
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-'))
  d = await spawnFollowerTwin({ base, name: 'tra', takeoverMs: 3_000, beatMs: BEAT, started, env: { WALNUT_LEADER_DROP_GRACE_MS: '0' } })
  const mac = await connectWs(d.port)
  const beat = setInterval(() => { try { mac.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, BEAT / 2)
  try {
    expect((await cmd(mac, { cmd: 'hello', run: 'run-tra-1', readOps: ['folder_list'] })).ok).toBe(true)
    expect((await startMockSession({ base, name: 'tra-a', d, mac, sid: A, home: WALNUT_HOME, task: TASK_A })).ok).toBe(true)
    expect((await cmd(mac, { cmd: 'host.slice', slice: {
      v: 1, home: WALNUT_HOME, hash: 'h-tra', asOf: Date.now(), host: 'tra',
      sessions: [{ sid: A, taskId: TASK_A, title: 'Count the gulls' }],
      tasks: [{ id: TASK_A, title: 'Count the gulls', phase: 'IN_PROGRESS', project: 'Acme' }], requests: [], boards: [], boardOf: {},
    } })).ok).toBe(true)
    expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...MAC_DRAINS] })).ok).toBe(true)
    const linked = await linkFollower({ base, name: 'tra', d, mac, home: WALNUT_HOME, walnutId: WALNUT, serverPort: 41_263, env: { ...REPLICA_SPEC_ENV } })
    expect(linked.hello.ok, JSON.stringify(linked.hello)).toBe(true)
    follower = linked.follower
  } finally { clearInterval(beat); mac.close() }
  follower.on('message', (data) => {
    let m: Record<string, any>
    try { m = JSON.parse(String(data)) } catch { return }
    if (m.ev !== 'gateway-request') return
    asked.push(String(m.payload?.name ?? ''))
    follower.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, result: { by: 'own server' } }))
  })
  await vi.waitFor(async () => {
    if ((await cmd(follower, { cmd: 'follower.status' })).primaryConnected !== false) throw new Error('the daemon still sees the Mac')
  }, { timeout: 30_000, interval: 100 })
}, 120_000)

afterAll(async () => {
  try { follower?.close() } catch { /* closed */ }
  if (base) await cleanupFollowerTwins(base, started)
}, 60_000)

describe.skipIf(!BUN)('a test run on a host whose leader is away', () => {
  it('an ordinary write and a test run\'s read go to the own server; a test run\'s write goes to nobody and is not kept', async () => {
    expect(await call('task_create', { title: 'An ordinary one', record_only: true })).toMatchObject({ ok: true, result: { by: 'own server' } })
    expect(await call('task_get', { id: TASK_A }, RUN)).toMatchObject({ ok: true })
    // A read only the leader's hello named, answered by the own server.
    expect(await call('folder_list', {}, RUN)).toMatchObject({ ok: true, result: { by: 'own server' } })
    // A value that is no label is an ordinary write on the real process too (lib/test-run-label.ts).
    for (const none of ['', '0', 'false', ' ']) {
      expect(await call('task_create', { title: 'Ordinary too', record_only: true }, none), JSON.stringify(none)).toMatchObject({ ok: true, result: { by: 'own server' } })
    }
    const before = [...asked]
    expect(before).toContain('task_create')
    for (const [name, args] of [
      ['task_create', { title: 'A test one', record_only: true }],
      ['task_complete', { id: TASK_A }],
      ['task_complete', { id: TASK_A, result: 'Nine gulls' }],
      ['task_update', { id: TASK_A, title: 'Renamed' }],
      ['thread_create', { title: 'Gulls', text: 'How many?', from: 'task' }],
    ] as Array<[string, Record<string, unknown>]>) {
      const r = await call(name, args, RUN)
      expect(r, `${name}: ${JSON.stringify(r)}`).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
    }
    expect(asked).toEqual(before)
    const mac = await connectWs(d.port)
    try {
      expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...MAC_DRAINS] })).ok).toBe(true)
      expect((await cmd(mac, { cmd: 'offline.drain', home: WALNUT_HOME, kinds: [...MAC_DRAINS] })).records ?? []).toEqual([])
    } finally { mac.close() }
  }, 120_000)
})

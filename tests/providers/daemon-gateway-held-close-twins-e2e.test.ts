/**
 * A session's close of its own task while the leader is away is held whole on its host, before any
 * door could take it, and the leader runs it once as that session when it is back (2026-12-08: a
 * session's `task_complete` with a result reached the cloud companion while the Mac slept and
 * completed the task at once, ten seconds after its own `usage_watch` was held on its host).
 *
 * On a REAL standalone daemon process (daemon-standalone.ts under bun) and a fake leader (this test
 * as the Mac on the daemon's trusted socket, its drain run by the leader's own handover code with
 * the op executor stubbed):
 *
 *   a new leader (its drains name held-close), with this host's own Walnut server linked
 *     the Mac away  -> usage_watch set answers held; then task_complete of its own task (with a
 *                      result and a score) answers held, NOT complete, naming the task; its retry
 *                      answers as that one, a task_update to COMPLETE is not recorded and says the
 *                      held one stands; this host's own server is never asked the close (no door takes it)
 *     the Mac back  -> its drain replays the watch first, then the close once, as the session,
 *                      under the call's own id, with every field; a second drain finds nothing
 *   an older leader (its drains lack held-close), the daemon alone
 *     the Mac away  -> a bare own close is journaled as before (a queued task-fields write), no hold
 *
 * Hygiene: every dir is under a temp `base`; each daemon is stopped by the pid it wrote into its own
 * dir, the fake host server and the mock sessions by the pids they logged (cleanupFollowerTwins).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { WebSocket } from 'ws'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-close-twins-e2e'))
const executeOp = vi.hoisted(() => vi.fn())
// The executor is stubbed; with no op registry a held write's arguments are judged as given (offline-merge/held-replace.ts).
vi.mock('../../src/ops/index.js', () => ({ executeOp, getOp: () => undefined }))
// The task the close names, open on the leader (a held close of a task gone or complete is not run).
vi.mock('../../src/core/task-manager.js', () => ({ updateTaskRaw: async () => ({ changed: false }), getTask: async (id: string) => (id === 'mheldcl-0009' ? { id, title: 'Ship the docs', phase: 'IN_PROGRESS' } : null) }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => null }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession: vi.fn() }))

import { WALNUT_HOME } from '../../src/constants.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { runOfflineHandover } from '../../src/core/offline-handover.js'
import {
  BUN, REPLICA_SPEC_ENV, cleanupFollowerTwins, cmd, connectWs, linkFollower, nextFrameId, spawnFollowerTwin, startMockSession, type Daemon,
} from '../helpers/follower-twin-rig.js'

const WALNUT = 'wmarinaclose1'
const A = 'aaaaaaaa-9999-4999-8999-999999999999'
const TASK_A = 'mheldcl-0009'
/** The quiet window this daemon calls the Mac away by, and its keepalive beat. */
const T = 3_000
const BEAT = 1_000
const OLD_DRAINS = MAC_DRAINS.filter((k) => k !== 'held-close')

let base = ''
const started: number[] = []

const slice = (alias: string) => ({
  v: 1, home: WALNUT_HOME, hash: `h-${alias}`, asOf: Date.now(), host: alias,
  sessions: [{ sid: A, taskId: TASK_A, title: 'Ship the docs' }],
  tasks: [{ id: TASK_A, title: 'Ship the docs', phase: 'IN_PROGRESS', project: 'Acme' }],
  requests: [], boards: [], boardOf: {},
})

/** One session call on the agent-gateway socket, with its own call id, as the `walnut` CLI sends it. */
function call(d: Daemon, name: string, args: Record<string, unknown>, callId?: string, waitMs = 20_000): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const s = net.connect(d.sock)
    let buf = ''
    const t = setTimeout(() => { s.destroy(); reject(new Error(`gateway ${name} timeout`)) }, 60_000)
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid: A, waitMs, args: { name, args, ...(callId ? { callId } : {}) } }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1) { clearTimeout(t); s.destroy(); resolve(JSON.parse(buf.slice(0, nl))) }
    })
    s.on('error', (e) => { clearTimeout(t); reject(e) })
  })
}

/** The daemon, the Mac on it (beating, taking `drains`) and one idle session of its Walnut. */
async function hostWithMac(alias: string, drains: readonly string[]): Promise<{ d: Daemon; mac: WebSocket; stopBeat: () => void }> {
  const d = await spawnFollowerTwin({ base, name: alias, takeoverMs: T, beatMs: BEAT, started, env: { WALNUT_LEADER_DROP_GRACE_MS: '0' } })
  const mac = await connectWs(d.port)
  const beat = setInterval(() => { try { mac.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, BEAT / 2)
  const s = await startMockSession({ base, name: `${alias}-a`, d, mac, sid: A, home: WALNUT_HOME, task: TASK_A })
  expect(s.ok, JSON.stringify(s)).toBe(true)
  expect((await cmd(mac, { cmd: 'host.slice', slice: slice(alias) })).ok).toBe(true)
  expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...drains] })).ok).toBe(true)
  return { d, mac, stopBeat: () => clearInterval(beat) }
}

const records = async (ws: WebSocket, kinds: readonly string[]) =>
  ((await cmd(ws, { cmd: 'offline.drain', home: WALNUT_HOME, kinds: [...kinds] })).records ?? []) as Array<Record<string, any>>

const closeArgs = { id: TASK_A, result: 'Shipped the docs page', evidence: ['docs/page.md'], score: { function: 8, ux: 7, ui: 9 } }
const watchArgs = { action: 'set', targets: ['op:thread_update'], check_after: '24h' }

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'hcl-'))
})

afterAll(async () => {
  await cleanupFollowerTwins(base, started)
}, 60_000)

describe.skipIf(!BUN)('standalone daemon, a leader that takes held closes, this host\'s own server linked: an own close is held whole', () => {
  let host: Awaited<ReturnType<typeof hostWithMac>>
  let follower: WebSocket
  const asked: string[] = []

  beforeAll(async () => {
    host = await hostWithMac('hcf', MAC_DRAINS)
    const linked = await linkFollower({ base, name: 'hcf', d: host.d, mac: host.mac, home: WALNUT_HOME, walnutId: WALNUT, serverPort: 41_261, env: { ...REPLICA_SPEC_ENV } })
    expect(linked.hello.ok, JSON.stringify(linked.hello)).toBe(true)
    follower = linked.follower
    // As this host's real server answers a `leader` row while the Mac is away (local-calls.ts awayReply).
    follower.on('message', (data) => {
      let m: Record<string, any>
      try { m = JSON.parse(String(data)) } catch { return }
      if (m.ev !== 'gateway-request') return
      asked.push(String(m.payload?.name ?? ''))
      follower.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, errorCode: 'needs_leader', error: 'only the leader\'s server takes this', detail: { final: true } }))
    })
  }, 120_000)

  afterAll(() => {
    host?.stopBeat()
    try { follower?.close() } catch { /* closed */ }
    try { host?.mac.close() } catch { /* closed */ }
  })

  it('the Mac away: the watch, then the close, answer held; the close is not complete, its repeats answer as it, and no door is asked it', async () => {
    host.stopBeat()
    host.mac.close()
    await vi.waitFor(async () => {
      const s = await cmd(follower, { cmd: 'follower.status' })
      if (s.primaryConnected !== false) throw new Error('the daemon still sees the Mac')
    }, { timeout: 30_000, interval: 100 })
    const watch = await call(host.d, 'usage_watch', watchArgs, 'oc-hcfwatch1_0001')
    expect(watch, JSON.stringify(watch)).toMatchObject({ ok: true, result: { held: true, op: 'usage_watch' } })
    const close = await call(host.d, 'task_complete', closeArgs, 'oc-hcfclose1_0001')
    expect(close, JSON.stringify(close)).toMatchObject({ ok: true, result: { held: true, op: 'task_complete', closes: TASK_A, completed: false } })
    expect(close.result.seq).toBeGreaterThan(watch.result.seq)
    expect(String(close.result.outcome)).toContain(`task ${TASK_A} is NOT complete yet`)
    expect(String(close.result.next)).toMatch(/Do not complete it again and do not redo the work/)
    const retry = await call(host.d, 'task_complete', closeArgs, 'oc-hcfclose1_0001')
    expect(retry, JSON.stringify(retry)).toMatchObject({ ok: true, result: { held: true, duplicate: true, seq: close.result.seq } })
    const viaUpdate = await call(host.d, 'task_update', { id: TASK_A, phase: 'COMPLETE' }, 'oc-hcfupdat1_0001')
    expect(viaUpdate, JSON.stringify(viaUpdate)).toMatchObject({ ok: true, result: { held: true, duplicate: true, recorded: false, seq: close.result.seq } })
    expect(String(viaUpdate.result.outcome)).toContain(`A close of task ${TASK_A} is already held on this host`)
    expect(asked.filter((op) => op === 'task_complete' || op === 'task_update')).toEqual([])
  }, 90_000)

  it('the Mac back: its drain runs the watch, then the close once, as the session, under the call\'s own id, with every field', async () => {
    executeOp.mockReset()
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const mac = await connectWs(host.d.port)
    try {
      expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...MAC_DRAINS] })).ok).toBe(true)
      const result = await runOfflineHandover({ hostKey: 'hcf', journalV2: true, send: (c, p) => cmd(mac, { cmd: c, ...p }) })
      expect(result, JSON.stringify(result)).toMatchObject({ failed: 0, replayed: 2 })
      expect(executeOp.mock.calls.map(([name, , ctx]) => [name, ctx.callerSid, ctx.callId])).toEqual([
        ['usage_watch', A, 'oc-hcfwatch1_0001'],
        ['task_complete', A, 'oc-hcfclose1_0001'],
      ])
      expect(executeOp.mock.calls[1]![1]).toEqual(closeArgs)
      expect((await records(mac, MAC_DRAINS)).filter((r) => r.kind === 'op' || r.kind === 'task-fields')).toEqual([])
    } finally { mac.close() }
  }, 90_000)
})

describe.skipIf(!BUN)('standalone daemon alone, an older leader that takes no held close: an own close goes as before', () => {
  let host: Awaited<ReturnType<typeof hostWithMac>>

  beforeAll(async () => {
    host = await hostWithMac('hco', OLD_DRAINS)
  }, 120_000)

  afterAll(() => {
    host?.stopBeat()
    try { host?.mac.close() } catch { /* closed */ }
  })

  it('the Mac away: a bare own close is a queued task-fields write, never a held op', async () => {
    host.stopBeat()
    host.mac.close()
    // Nobody leads: a call no server takes is answered here.
    await vi.waitFor(async () => {
      const r = await call(host.d, 'usage_watch', { action: 'help' }, undefined, 0)
      if (r.error?.code !== 'hub_unreachable') throw new Error('the daemon still relays: ' + JSON.stringify(r))
    }, { timeout: 30_000, interval: 200 })
    const close = await call(host.d, 'task_complete', { id: TASK_A }, 'oc-hcoclose1_0001', 0)
    expect(close, JSON.stringify(close)).toMatchObject({ ok: true, result: { queued: true } })
    expect(close.result.held).toBeUndefined()
    expect(close.result.closes).toBeUndefined()
    const mac = await connectWs(host.d.port)
    try {
      expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...OLD_DRAINS] })).ok).toBe(true)
      const kept = await records(mac, OLD_DRAINS)
      expect(kept.filter((r) => r.kind === 'task-fields').map((r) => r.taskId)).toEqual([TASK_A])
      expect(kept.filter((r) => r.kind === 'op' && r.held === true)).toEqual([])
    } finally { mac.close() }
  }, 120_000)
})

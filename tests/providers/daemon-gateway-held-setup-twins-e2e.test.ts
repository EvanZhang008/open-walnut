/**
 * Set-up calls made while the leader is away are held for it, never refused (2026-12-08: with the
 * Mac asleep, a session's `usage_watch exempt` and its kept-local `trigger_create` came back
 * needs_leader and the task had to remember to run both again once the Mac was back).
 *
 * On a REAL standalone daemon process (daemon-standalone.ts under bun) and a fake leader (this test
 * as the Mac on the daemon's trusted socket, its drain run by the leader's own handover code with
 * the op executor stubbed):
 *
 *   with this host's own Walnut server (the test as the follower, refusing as the real one does:
 *   a `leader` row's final needs_leader, a kept-local call's `task_kept_local`)
 *     the Mac away  -> usage_watch exempt answers held (its retry: the same record), a usage_watch
 *                      read answers the refusal, the kept-local trigger_create answers held; an
 *                      ordinary session's thread_update (a `leader` row) and a kept-local session's
 *                      board_edit (held-own-task, 2026-12-08) answer held, each retry the same record
 *     the Mac back  -> its drain takes every record and replays each once, as the session, under
 *                      the call's own id; a second drain finds nothing
 *   with the daemon alone (no follower)
 *     the Mac away  -> usage_watch exempt and thread_update answer held; trigger_create is armed
 *                      here at once, as before
 *     the Mac back  -> replayed once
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

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-setup-e2e'))
const executeOp = vi.hoisted(() => vi.fn())
// The executor is stubbed; with no op registry a held write's arguments are judged as given (offline-merge/held-replace.ts).
vi.mock('../../src/ops/index.js', () => ({ executeOp, getOp: () => undefined }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask: async () => null }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async () => null }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession: vi.fn() }))

import { WALNUT_HOME } from '../../src/constants.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { runOfflineHandover } from '../../src/core/offline-handover.js'
import {
  BUN, REPLICA_SPEC_ENV, cleanupFollowerTwins, cmd, connectWs, linkFollower, nextFrameId, spawnFollowerTwin, startMockSession, type Daemon,
} from '../helpers/follower-twin-rig.js'

const WALNUT = 'wmarinaheld01'
const A = 'aaaaaaaa-8888-4888-8888-888888888888'
const TASK_A = 'mheldsa-0008'
/** The quiet window this daemon calls the Mac away by, and its keepalive beat. */
const T = 3_000
const BEAT = 1_000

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

/** The daemon, the Mac on it (beating) and one idle session of its Walnut. */
async function hostWithMac(alias: string): Promise<{ d: Daemon; mac: WebSocket; stopBeat: () => void }> {
  const d = await spawnFollowerTwin({ base, name: alias, takeoverMs: T, beatMs: BEAT, started, env: { WALNUT_LEADER_DROP_GRACE_MS: '0' } })
  const mac = await connectWs(d.port)
  const beat = setInterval(() => { try { mac.send(JSON.stringify({ id: 0, cmd: 'ping' })) } catch { /* closed */ } }, BEAT / 2)
  const s = await startMockSession({ base, name: `${alias}-a`, d, mac, sid: A, home: WALNUT_HOME, task: TASK_A })
  expect(s.ok, JSON.stringify(s)).toBe(true)
  expect((await cmd(mac, { cmd: 'host.slice', slice: slice(alias) })).ok).toBe(true)
  expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...MAC_DRAINS] })).ok).toBe(true)
  return { d, mac, stopBeat: () => clearInterval(beat) }
}

/** The Mac goes away: its beat stops and its socket closes; resolved once the daemon no longer sees it. */
async function macLeaves(host: { mac: WebSocket; stopBeat: () => void }, ask: WebSocket): Promise<void> {
  host.stopBeat()
  host.mac.close()
  await vi.waitFor(async () => {
    const s = await cmd(ask, { cmd: 'follower.status' })
    if (s.primaryConnected !== false) throw new Error('the daemon still sees the Mac')
  }, { timeout: 30_000, interval: 100 })
}

/** The Mac back on a new socket: its drain runs through the leader's own handover code. */
async function macDrains(d: Daemon, alias: string): Promise<{ mac: WebSocket; records: () => Promise<Array<Record<string, any>>> }> {
  const mac = await connectWs(d.port)
  expect((await cmd(mac, { cmd: 'leader.configure', home: WALNUT_HOME, walnutId: WALNUT, backup: false, drains: [...MAC_DRAINS] })).ok).toBe(true)
  const result = await runOfflineHandover({ hostKey: alias, journalV2: true, send: (c, p) => cmd(mac, { cmd: c, ...p }) })
  expect(result.failed, JSON.stringify(result)).toBe(0)
  const records = async () => ((await cmd(mac, { cmd: 'offline.drain', home: WALNUT_HOME, kinds: [...MAC_DRAINS] })).records ?? []) as Array<Record<string, any>>
  return { mac, records }
}

const exemptArgs = { action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing in real use shows it' }
const triggerArgs = { run: 'test -f /tmp/marina-ready', prompt: 'marina is ready', description: 'wait for marina', every: '5m' }
const threadArgs = { id: 'th-abc123', state: 'working', reply: 'Checking the name.' }
const editArgs = { edits: [{ old: 'Board', new: 'Plan' }] }

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'hse-'))
})

afterAll(async () => {
  await cleanupFollowerTwins(base, started)
}, 60_000)

describe.skipIf(!BUN)('standalone daemon with this host\'s own Walnut server: set-up calls held while the Mac is away', () => {
  let host: Awaited<ReturnType<typeof hostWithMac>>
  let follower: WebSocket
  const asked: string[] = []

  beforeAll(async () => {
    host = await hostWithMac('hsf')
    const linked = await linkFollower({ base, name: 'hsf', d: host.d, mac: host.mac, home: WALNUT_HOME, walnutId: WALNUT, serverPort: 41_251, env: { ...REPLICA_SPEC_ENV } })
    expect(linked.hello.ok, JSON.stringify(linked.hello)).toBe(true)
    follower = linked.follower
    // As this host's real server answers them while the Mac is away: usage_watch is a `leader` row's
    // final refusal (local-calls.ts awayReply), a call of a kept-local task's own session `task_kept_local`.
    follower.on('message', (data) => {
      let m: Record<string, any>
      try { m = JSON.parse(String(data)) } catch { return }
      if (m.ev !== 'gateway-request') return
      const op = String(m.payload?.name ?? '')
      asked.push(op)
      // trigger_create and board_edit come from a kept-local task's session; the rest from an ordinary one.
      const kept = op === 'trigger_create' || op === 'board_edit'
      follower.send(JSON.stringify({
        id: nextFrameId(), cmd: 'gateway-result', relayId: m.relayId, errorCode: 'needs_leader',
        error: kept ? 'this session\'s task is kept local on your Mac, so this host\'s copies leave it out and your Mac answers this call. Nothing was done or saved; run it again once your Mac is back.'
          : 'real use is counted by the leader\'s server only',
        detail: kept ? { why: 'task_kept_local', final: true } : { final: true },
      }))
    })
  }, 120_000)

  afterAll(() => {
    host?.stopBeat()
    try { follower?.close() } catch { /* closed */ }
    try { host?.mac.close() } catch { /* closed */ }
  })

  it('the Mac away: a usage_watch write and a kept-local trigger_create answer held; a read answers the refusal', async () => {
    await macLeaves(host, follower)
    const exempt = await call(host.d, 'usage_watch', exemptArgs, 'oc-hsfexempt_0001')
    expect(exempt, JSON.stringify(exempt)).toMatchObject({ ok: true, result: { held: true, queued: true, op: 'usage_watch' } })
    expect(String(exempt.result.outcome)).toMatch(/Nothing to redo/)
    const again = await call(host.d, 'usage_watch', exemptArgs, 'oc-hsfexempt_0001')
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true, result: { held: true, duplicate: true, seq: exempt.result.seq } })
    const read = await call(host.d, 'usage_watch', { action: 'list' }, 'oc-hsflist12_0001')
    expect(read, JSON.stringify(read)).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    const trig = await call(host.d, 'trigger_create', triggerArgs, 'oc-hsftrigg_0001')
    expect(trig, JSON.stringify(trig)).toMatchObject({ ok: true, result: { held: true, op: 'trigger_create' } })
    expect(String(trig.result.outcome)).toMatch(/not armed on this host/)
    // A session's own-task writes: one whose route has no away row for any task, one held only as kept local.
    const upd = await call(host.d, 'thread_update', threadArgs, 'oc-hsfthrea_0001')
    expect(upd, JSON.stringify(upd)).toMatchObject({ ok: true, result: { held: true, op: 'thread_update' } })
    expect(String(upd.result.outcome)).toMatch(/Nothing to redo/)
    expect(await call(host.d, 'thread_update', threadArgs, 'oc-hsfthrea_0001')).toMatchObject({ ok: true, result: { duplicate: true, seq: upd.result.seq } })
    const edit = await call(host.d, 'board_edit', editArgs, 'oc-hsfbedit_0001')
    expect(edit, JSON.stringify(edit)).toMatchObject({ ok: true, result: { held: true, op: 'board_edit' } })
    expect(await call(host.d, 'board_edit', editArgs, 'oc-hsfbedit_0001')).toMatchObject({ ok: true, result: { duplicate: true, seq: edit.result.seq } })
    expect(asked).toEqual(['usage_watch', 'usage_watch', 'usage_watch', 'trigger_create', 'thread_update', 'thread_update', 'board_edit', 'board_edit'])
  }, 90_000)

  it('the Mac back: its drain replays each once, as the session, under the call\'s own id; a second drain finds nothing', async () => {
    executeOp.mockReset()
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const back = await macDrains(host.d, 'hsf')
    try {
      expect(executeOp.mock.calls.map(([name, args, ctx]) => [name, (args as Record<string, unknown>).action ?? null, ctx.callerSid, ctx.callId])).toEqual([
        ['usage_watch', 'exempt', A, 'oc-hsfexempt_0001'],
        ['trigger_create', null, A, 'oc-hsftrigg_0001'],
        ['thread_update', null, A, 'oc-hsfthrea_0001'],
        ['board_edit', null, A, 'oc-hsfbedit_0001'],
      ])
      // Replayed with the arguments as the caller gave them.
      expect(executeOp.mock.calls.find(([name]) => name === 'thread_update')![1]).toEqual(threadArgs)
      expect(executeOp.mock.calls.find(([name]) => name === 'board_edit')![1]).toEqual(editArgs)
      expect((await back.records()).filter((r) => r.kind === 'op')).toEqual([])
    } finally { back.mac.close() }
  }, 90_000)
})

describe.skipIf(!BUN)('standalone daemon alone (no follower): a usage_watch write and an own-task write are held while the Mac is away', () => {
  let host: Awaited<ReturnType<typeof hostWithMac>>

  beforeAll(async () => {
    host = await hostWithMac('hsa')
  }, 120_000)

  afterAll(() => {
    host?.stopBeat()
    try { host?.mac.close() } catch { /* closed */ }
  })

  it('held while away, armed here as before for a trigger, and replayed once when the Mac is back', async () => {
    host.stopBeat()
    host.mac.close()
    // Nobody leads: a call no server takes is answered here.
    await vi.waitFor(async () => {
      const r = await call(host.d, 'usage_watch', { action: 'help' }, undefined, 0)
      if (r.error?.code !== 'hub_unreachable') throw new Error('the daemon still relays: ' + JSON.stringify(r))
    }, { timeout: 30_000, interval: 200 })
    const exempt = await call(host.d, 'usage_watch', exemptArgs, 'oc-hsaexempt_0001', 0)
    expect(exempt, JSON.stringify(exempt)).toMatchObject({ ok: true, result: { held: true, op: 'usage_watch' } })
    const upd = await call(host.d, 'thread_update', threadArgs, 'oc-hsathrea_0001', 0)
    expect(upd, JSON.stringify(upd)).toMatchObject({ ok: true, result: { held: true, op: 'thread_update' } })
    const trig = await call(host.d, 'trigger_create', triggerArgs, 'oc-hsatrigg_0001', 0)
    expect(trig, JSON.stringify(trig)).toMatchObject({ ok: true })
    expect(trig.result.held).toBeUndefined()
    expect(typeof trig.result.id).toBe('string')
    executeOp.mockReset()
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const back = await macDrains(host.d, 'hsa')
    try {
      const calls = executeOp.mock.calls.map(([name, , ctx]) => [name, ctx.callerSid, ctx.callId ?? null])
      expect(calls.filter(([name]) => name === 'usage_watch')).toEqual([['usage_watch', A, 'oc-hsaexempt_0001']])
      expect(calls.filter(([name]) => name === 'trigger_create')).toHaveLength(1)
      expect(calls.filter(([name]) => name === 'thread_update')).toEqual([['thread_update', A, 'oc-hsathrea_0001']])
      expect((await back.records()).filter((r) => r.kind === 'op')).toEqual([])
    } finally { back.mac.close() }
  }, 120_000)
})

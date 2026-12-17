/**
 * The leader takes the lead back while this host still holds a journal record from the time it was
 * away: a call waiting for it goes once the leader took that journal, not at the claim, on the REAL
 * process manager (daemon-standalone.ts under bun).
 *
 * Until the leader took this host's journal, a session's call is answered here (an id it has not
 * imported yet must never reach it), so a waiting call woken at the claim took that branch and its
 * caller heard hub_unreachable at once for a message only the leader could deliver (review of the
 * wake at the claim, leader-back-relay-twins-e2e.test.ts). Now the claim leaves such calls waiting
 * (daemon-standalone.ts onPrimaryLeads, offlineHost.pendingHandover) and the journal's ack wakes them
 * (cmdOfflineAck).
 *
 *   leader (this process): link A ══╗
 *                                   ╠══► process manager (standalone, bun) ◄── session A's calls (gateway socket)
 *   companion (this process) ═══════╝ bridge
 *
 * The leader answers relays through its real relay answer (gateway-answer.ts serveRelayedCall), with
 * what runs them mocked and counted. Every order is read off an event (a log line, an answer), never
 * off elapsed time: the call's wait is the longest a CLI may give, so a wrong path outlasts the test.
 *
 * Hygiene: every dir is under a temp `base`; the process manager and the mock session are stopped by
 * the pids they wrote (cleanupFollowerTwins).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-leader-back-journal-e2e'))
const runs = vi.hoisted(() => [] as string[])
vi.mock('../../src/core/peers/capability-router.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  handleGatewayCapability: async (_capability: string, _sid: string, body: { name?: string } | undefined) => {
    runs.push(String(body?.name))
    return { ok: true, result: { op: body?.name } }
  },
}))

import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { GATEWAY_MIN_RELAY_MS, GATEWAY_WAIT_MAX_MS, type GatewayResponse } from '../../src/providers/gateway-core.js'
import { BUN, cleanupFollowerTwins, cmd, connectWs, spawnFollowerTwin, startMockSession, type Daemon } from '../helpers/follower-twin-rig.js'
import { startCompanionBridge, type CompanionBridge } from '../helpers/companion-bridge-rig.js'
import { leaderLink, type LeaderLink } from '../helpers/leader-link-rig.js'

const HOME = '/fixture/walnut-home'
const WALNUT = 'wleadjournal01'
const RUN = 'run-marina-0002'
const A = 'aaaaaaaa-7777-4777-8777-777777777777'
const TASK_A = 'mjourn-0007'
/** A task of the same Walnut with nothing on this host: only the leader delivers a message to it. */
const ELSEWHERE = 'mjourn-0042'
const T = 1_500
const CALL_WAIT_MS = GATEWAY_WAIT_MAX_MS
const RIGHT_PATH_MS = 30_000

let base = ''
let d: Daemon
let companion: CompanionBridge
let mac: LeaderLink
const started: number[] = []

function logged(msg: string): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = []
  for (const f of fs.readdirSync(d.dir).filter((n) => /^daemon-.*\.log$/.test(n))) {
    for (const l of fs.readFileSync(path.join(d.dir, f), 'utf8').split('\n')) {
      if (!l) continue
      try { const r = JSON.parse(l) as Record<string, any>; if (r.msg === msg) out.push(r) } catch { /* not a record */ }
    }
  }
  return out
}

async function until<V>(cond: () => V | Promise<V>, ms: number, label: string): Promise<NonNullable<V>> {
  const end = Date.now() + ms
  for (;;) {
    const v = await cond()
    if (v) return v as NonNullable<V>
    if (Date.now() > end) throw new Error('timed out waiting for ' + label)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** One call of session A on the gateway socket; `answered` says whether it has its answer yet. */
function sessionCall(name: string, args: Record<string, unknown>, waitMs: number): { answer: Promise<GatewayResponse>; answered: () => boolean } {
  const s = net.connect(d.sock)
  let buf = ''
  let done = false
  const answer = new Promise<GatewayResponse>((resolve, reject) => {
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid: A, waitMs, args: { name, args } }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1 && !done) { done = true; s.destroy(); resolve(JSON.parse(buf.slice(0, nl)) as GatewayResponse) }
    })
    s.on('error', (e) => { if (!done) reject(e) })
  })
  return { answer, answered: () => done }
}

const slice = () => ({
  v: 1, home: HOME, hash: 'h-journal', asOf: Date.now(), host: 'devbox',
  sessions: [{ sid: A, taskId: TASK_A, title: 'Ship the docs' }],
  tasks: [{ id: TASK_A, title: 'Ship the docs', phase: 'IN_PROGRESS', project: 'Acme' }],
  requests: [], boards: [], boardOf: {},
})

describe.skipIf(!BUN)('the leader takes the lead back with this host\'s journal still to take (real process manager)', () => {
  beforeAll(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wlj-'))
    companion = await startCompanionBridge()
    d = await spawnFollowerTwin({ base, name: 'lj', takeoverMs: T, quietMs: 30_000, beatMs: 120_000, started, env: { WALNUT_GATEWAY_TIMEOUT_MS: String(CALL_WAIT_MS) } })
    const setup = await connectWs(d.port)
    const bridged = await cmd(setup, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${companion.port}/bridge`, token: 't', hostAlias: 'devbox' })
    expect(bridged.ok, JSON.stringify(bridged)).toBe(true)
    setup.close()
    await until(() => companion.linked(), 20_000, 'the bridge')
    mac = await leaderLink({ port: d.port, name: 'A', run: RUN, readOps: ['task_get', 'task_list', 'host_list'] })
    const s = await startMockSession({ base, name: 'lj-a', d, mac: mac.ws, sid: A, home: HOME, task: TASK_A })
    expect(s.ok, JSON.stringify(s)).toBe(true)
    expect((await mac.cmd({ cmd: 'host.slice', slice: slice() })).ok).toBe(true)
    expect(await mac.cmd({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true, drains: [...MAC_DRAINS] })).toMatchObject({ ok: true })
  }, 120_000)

  afterAll(async () => {
    try { mac?.ws.terminate() } catch { /* closed */ }
    await companion?.close()
    await cleanupFollowerTwins(base, started)
  }, 60_000)

  it('a call waiting for the leader is not answered here at the claim; it goes to the leader once the leader took the journal', async () => {
    // The companion leads, then its link goes down: nothing takes a call but the leader.
    const granted = await until(async () => {
      const r = await companion.request('leader.claim', { walnutId: WALNUT, epoch: 2 })
      return r.ok === true ? r : null
    }, 30_000, 'the companion to lead')
    expect(granted).toMatchObject({ epoch: 2, holder: 'backup' })
    await companion.close()
    await until(() => logged('bridge: disconnected — redialing').length > 0, 20_000, 'the bridge to drop')

    // Session A's own task changes here: a journal record the leader has not taken.
    const update = await sessionCall('task_update', { id: TASK_A, title: 'Ship the docs page' }, 0).answer
    expect(update.ok, JSON.stringify(update)).toBe(true)
    // A message only the leader delivers: it waits for the leader.
    const send = sessionCall('task_send', { to: ELSEWHERE, text: 'The docs page is up' }, CALL_WAIT_MS)
    await until(() => logged('gateway: no server connected, waiting for one').length > 0 || logged('gateway: answered offline').some((r) => r.op === 'task_send'), 30_000, 'the message to reach the process manager')
    expect(send.answered()).toBe(false)

    // The leader takes the lead back: the call stays waiting (the journal is still to take).
    expect(RIGHT_PATH_MS).toBeLessThan(CALL_WAIT_MS - GATEWAY_MIN_RELAY_MS)
    expect(await mac.cmd({ cmd: 'leader.claim', home: HOME })).toMatchObject({ ok: true, holder: 'primary' })
    await until(() => logged('gateway: the primary leads again; the calls waiting for it go once it took this host\'s journal')[0], 10_000, 'the claim in the log')

    // The leader drains and acks the journal: now the call goes to it.
    const drained = await mac.cmd({ cmd: 'offline.drain', home: HOME, kinds: [...MAC_DRAINS] })
    const records = (drained.records ?? []) as Array<{ seq: number; kind: string }>
    expect(records.some((r) => r.kind === 'task-fields'), JSON.stringify(drained)).toBe(true)
    expect(send.answered()).toBe(false)
    expect(mac.seen.filter((s) => s.op === 'task_send')).toEqual([])
    expect(await mac.cmd({ cmd: 'offline.ack', home: HOME, seqs: records.map((r) => r.seq), now: Date.now() })).toMatchObject({ ok: true })
    await until(() => send.answered(), RIGHT_PATH_MS, 'the message answered')
    expect(await send.answer).toEqual({ ok: true, result: { op: 'task_send' } })
    const woke = await until(() => logged('gateway: the leader took this host\'s journal; the calls waiting for it go now')[0], 10_000, 'the ack\'s wake in the log')
    expect(woke.waiting).toBeGreaterThanOrEqual(1)
    expect(mac.seen.filter((s) => s.op === 'task_send')).toHaveLength(1)
    expect(runs.filter((r) => r === 'task_send')).toHaveLength(1)
  }, 120_000)
})

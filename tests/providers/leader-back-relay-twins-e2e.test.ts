/**
 * The leader takes the lead back from the cloud companion over its link from before its sleep, which
 * then says nothing more, and a new link of the same server run comes up: every write waiting for the
 * leader goes to it at once and runs once, on the REAL process manager (daemon-standalone.ts under bun).
 *
 * 2026-12-17 03:09Z, on a host while the Mac slept: a task_send waited for the Mac, which took the
 * lead back 16 s before the call's end; the call went only 8 s before its end (the waiting call's
 * own timer, GATEWAY_MIN_RELAY_MS), on the Mac's link from before its sleep, which had stalled. A new
 * link of the same Mac run came up 3 s later and was not used (a relay went again only when its link
 * closed). The caller heard hub_timeout; the Mac delivered the message 8.6 s later and its answer was
 * lost on the dead link. A thread_update the same night had the same shape. Now:
 *   - the claim that takes the lead back wakes the calls waiting for the leader (leader-core.ts
 *     onPrimaryLeads), so each goes at once (with a journal still to take: at its ack,
 *     leader-back-journal-twins-e2e.test.ts);
 *   - a relay in flight on a link that said nothing since it went goes again on a link of the same
 *     run heard since (relay-link-core.ts relayMovesOffSilentLink), and the leader runs it once by its
 *     relay id on whichever link it comes: the leader's own relay answer (gateway-answer.ts) runs here.
 *
 *   leader (this process): link A ══╗
 *                          link B ══╬══► process manager (standalone, bun) ◄── `walnut` calls (gateway socket)
 *   companion (this process) ═══════╝ bridge (the process manager dials it)
 *
 * Every write op of the registry goes through it (an op not tagged readonly, a plugin's included:
 * what a relay may send again only to the same server run, gateway-core.ts relayMayResendTo), so a
 * new write joins by itself. The calls come from outside any session (the `external` caller) and the
 * companion's link is down once it leads: such a call waits for the leader in the same waitForPrimary
 * as a session's call the companion could not take, which is what the field call did. Every order is
 * read off an event (a frame a link got, a line of the process manager's log, an answer on a caller's
 * socket), never off elapsed time: each call's wait is the longest a CLI may give, so a wrong path
 * outlasts the test.
 *
 * Hygiene: every dir is under a temp `base`; the process manager is stopped by the pid it wrote into
 * its own dir (cleanupFollowerTwins).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-leader-back-relay-e2e'))
/** Each run of an op on the leader, as its relay answer runs it (gateway-answer.ts answerRelayedCall). */
const runs = vi.hoisted(() => [] as string[])
vi.mock('../../src/core/peers/capability-router.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  handleGatewayCapability: async (_capability: string, _sid: string, body: { name?: string } | undefined) => {
    runs.push(String(body?.name))
    return { ok: true, result: { op: body?.name } }
  },
}))

import '../../src/ops/index.js'
import { definePluginOp, getOpOwner, opNames, removePluginOps } from '../../src/ops/registry.js'
import { GATEWAY_MIN_RELAY_MS, GATEWAY_WAIT_MAX_MS, relayMayResendTo, type GatewayResponse } from '../../src/providers/gateway-core.js'
import { BUN, cleanupFollowerTwins, cmd, connectWs, spawnFollowerTwin, type Daemon } from '../helpers/follower-twin-rig.js'
import { startCompanionBridge, type CompanionBridge } from '../helpers/companion-bridge-rig.js'
import { leaderLink } from '../helpers/leader-link-rig.js'

const HOME = '/fixture/walnut-home'
const WALNUT = 'wleadback0001'
const RUN = 'run-marina-0001'
/** The takeover window: the companion may lead once the leader was not heard this long. */
const T = 1_500
/**
 * Each call's wait, the longest a CLI may give (GATEWAY_WAIT_MAX_MS), and so each relay attempt's: the
 * wrong paths outlast the test. Before the fix a waiting call went only 8 s before its end (172 s in),
 * and a relay left on the silent link went again only at its attempt's end, the call's end here.
 */
const CALL_WAIT_MS = GATEWAY_WAIT_MAX_MS
/** Well inside the test's time and far inside CALL_WAIT_MS - GATEWAY_MIN_RELAY_MS: only the right path ends a wait this soon. */
const RIGHT_PATH_MS = 30_000

// A plugin's write op: relayed as any write is, so it is in the list too.
definePluginOp('acme', { name: 'acme_ship', title: 'Ship', description: 'Ship a marina build', input: {}, handler: async () => ({}), tags: { readonly: false, remote: 'allow' } })
/** Every op that may change something: the relay's write class (a read may go to any run). */
const WRITE_OPS = opNames({ readonly: false })
/** What the leader's hello names read-only: its core reads, as a Walnut server's does (daemon-connection.ts serverHello). */
const READ_OPS = opNames({ readonly: true }).filter((name) => getOpOwner(name) === 'core')

let base = ''
let d: Daemon
let companion: CompanionBridge
const started: number[] = []

/** The process manager's log records whose message is `msg` (written in batches: wait for a line). */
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

interface OpenCall { op: string; answer: Promise<GatewayResponse>; answered: () => boolean; lines: () => number; close: () => void }

/** A `walnut` call from outside any session, one line on the gateway socket, kept open after its answer. */
function gatewayCall(op: string): OpenCall {
  const s = net.connect(d.sock)
  let buf = ''
  let done = false
  const answer = new Promise<GatewayResponse>((resolve, reject) => {
    s.on('connect', () => s.write(JSON.stringify({ v: 1, op: 'tools.call', sid: 'external', args: { name: op, args: {} }, waitMs: CALL_WAIT_MS }) + '\n'))
    s.on('data', (c) => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl !== -1 && !done) { done = true; resolve(JSON.parse(buf.slice(0, nl)) as GatewayResponse) }
    })
    s.on('error', (e) => { if (!done) reject(e) })
  })
  return { op, answer, answered: () => done, lines: () => buf.split('\n').filter(Boolean).length, close: () => s.destroy() }
}

describe.skipIf(!BUN)('the leader takes the lead back over a link that then goes silent, and a new link comes up (real process manager)', () => {
  beforeAll(async () => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wlb-'))
    companion = await startCompanionBridge()
    // A beat longer than the test: no keepalive marks link A silent (which would wake the calls by itself).
    d = await spawnFollowerTwin({ base, name: 'lb', takeoverMs: T, quietMs: 30_000, beatMs: 120_000, started, env: { WALNUT_GATEWAY_TIMEOUT_MS: String(CALL_WAIT_MS) } })
    // The process manager dials the companion's bridge (set up on a socket of its own, closed after).
    const setup = await connectWs(d.port)
    const bridged = await cmd(setup, { cmd: 'bridge.configure', enabled: true, url: `ws://127.0.0.1:${companion.port}/bridge`, token: 't', hostAlias: 'devbox' })
    expect(bridged.ok, JSON.stringify(bridged)).toBe(true)
    setup.close()
    await until(() => companion.linked(), 20_000, 'the bridge')
  }, 120_000)

  afterAll(async () => {
    removePluginOps('acme')
    await companion?.close()
    await cleanupFollowerTwins(base, started)
  }, 60_000)

  it('the write list is the registry\'s, the field ops and a plugin\'s write among them, each one a relay only its own server run may take again', () => {
    for (const op of ['task_send', 'task_update', 'task_create', 'thread_update', 'acme_ship']) expect(WRITE_OPS).toContain(op)
    expect(relayMayResendTo({ run: RUN, readable: false }, RUN)).toBe(true)
    expect(relayMayResendTo({ run: RUN, readable: false }, 'run-next')).toBe(false)
  })

  it('every write waiting for the leader goes the moment it takes the lead back, moves off its silent link to the new one, and runs once', async () => {
    // The leader's link A, bound; then it says nothing while the companion takes the lead.
    const a = await leaderLink({ port: d.port, name: 'A', run: RUN, readOps: READ_OPS })
    expect(await a.cmd({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true })).toMatchObject({ ok: true })
    // Asked again until the process manager no longer hears the leader (the takeover window).
    const granted = await until(async () => {
      const r = await companion.request('leader.claim', { walnutId: WALNUT, epoch: 2 })
      return r.ok === true ? r : null
    }, 30_000, 'the companion to lead')
    expect(granted).toMatchObject({ epoch: 2, holder: 'backup' })
    // The companion's link goes down (and stays down): nothing takes the calls but the leader, so they wait for it.
    await companion.close()
    await until(() => logged('bridge: disconnected — redialing').length > 0, 20_000, 'the bridge to drop')

    const before = logged('gateway: external caller (no session env)').length
    const calls = WRITE_OPS.map((op) => gatewayCall(op))
    await until(() => logged('gateway: external caller (no session env)').length >= before + calls.length, 30_000, 'every call to reach the process manager')
    expect(a.seen).toEqual([])

    // The leader takes the lead back over link A, which says nothing more after that answer. Every
    // waiting call goes on that claim (the wake names them all), not at its own wait's end.
    expect(RIGHT_PATH_MS).toBeLessThan(CALL_WAIT_MS - GATEWAY_MIN_RELAY_MS)
    a.answers(false)
    expect(await a.cmd({ cmd: 'leader.claim', home: HOME })).toMatchObject({ ok: true, holder: 'primary' })
    await until(() => WRITE_OPS.every((op) => a.seen.some((s) => s.op === op)), RIGHT_PATH_MS, 'every call on link A, sent on the claim')
    const woke = await until(() => logged('gateway: the primary leads again; the calls waiting for it go now')[0], 10_000, 'the wake in the log')
    expect(woke.waiting).toBeGreaterThanOrEqual(calls.length)

    // A new link B of the same server run comes up while A stays open and silent.
    const b = await leaderLink({ port: d.port, name: 'B', run: RUN, readOps: READ_OPS })
    expect(await b.cmd({ cmd: 'leader.configure', home: HOME, walnutId: WALNUT, backup: true })).toMatchObject({ ok: true })
    // Moved at once: the attempt on A would end only with the call (CALL_WAIT_MS).
    await until(() => calls.every((c) => c.answered()), RIGHT_PATH_MS, 'every call answered')
    const answers = await Promise.all(calls.map((c) => c.answer))
    answers.forEach((r, i) => expect(r, WRITE_OPS[i]).toEqual({ ok: true, result: { op: WRITE_OPS[i] } }))
    await until(() => logged('gateway: a relay leaves a link silent since it went for one that answers').length >= calls.length, 20_000, 'the moves in the log')
    for (const op of WRITE_OPS) expect(b.seen.filter((s) => s.op === op), op).toHaveLength(1)
    // B's answers are the ones taken (the run on A, answered again on B by the leader's dedupe).
    for (const r of await Promise.all(b.acks)) expect(r.ok === true && r.stale === undefined, JSON.stringify(r)).toBe(true)

    // Link A speaks again: what it held is the same runs' answers, and each finds its call answered.
    a.answers(true)
    await until(() => a.acks.length >= calls.length, 10_000, 'A\'s late answers')
    for (const r of await Promise.all(a.acks)) expect(r).toMatchObject({ ok: true, stale: true })
    for (const op of WRITE_OPS) {
      // One relay per call, run once on the leader (its own dedupe, across both links).
      expect(new Set([...a.seen, ...b.seen].filter((s) => s.op === op).map((s) => s.relayId)).size, op).toBe(1)
      expect(runs.filter((r) => r === op), op).toHaveLength(1)
    }
    expect(logged('gateway: primary timed out')).toEqual([])
    for (const c of calls) {
      expect(c.lines(), c.op).toBe(1)
      c.close()
    }
  }, 120_000)
})

/**
 * The Mac's side of the hand-back of a led ask, end to end on a real server
 * (src/core/approvals/led-mirrors.ts, led-relay.ts): an ask the cloud companion keeps reaches the
 * Mac's list, a click in its console and a host's wait are relayed to the companion, and the
 * asking session hears the answer from the Mac once.
 *
 * Real: the server (its approvals routes and list behind the whole middleware, the drain and its
 * ledger, the two senders to the companion, the mirrors file). Stand-ins: the cloud companion (an
 * HTTP server with its two doors, keeping one ask the way its store does and writing a state
 * record for each change), and the delivery into the session (recorded, not made). The two real
 * stores against each other are tests/core/approvals/led-handback-table.test.ts; the companion's
 * real doors are tests/e2e/led-asks-companion-e2e.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-led-asks-mac-e2e'))

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
/** What the Mac told a session. */
const told = vi.hoisted(() => [] as Array<{ sid: string; text: string }>)
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { told.push({ sid, text }); return { id: `msg-${told.length}` } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { drainCompanionJournalNow } from '../../src/core/companion-journal-drain.js'
import { _resetCloudIngestForTesting } from '../../src/core/cloud-ingest.js'
import { _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { _resetMirrorEffectsForTesting, tellMirrorAsker } from '../../src/core/approvals/led-mirror-effects.js'
import { createApproval } from '../../src/core/approvals/store.js'

const HOST = 'build-box'
const SID = '11111111-2222-4333-8444-555555555531'
const LED_ID = 'apr-C1Ab3_xYz09-QwErTy'
const TOKEN = 'mac-machine-credential-for-this-test'
const TASK_TITLE = 'Release the marina build'
const DIGEST = 'd'.repeat(64)

/** The companion: one ask, kept as its store keeps it, a state record for every change, every call it got. */
const companion = {
  ask: null as Record<string, any> | null,
  rev: 0,
  seq: 0,
  journal: [] as Array<Record<string, any>>,
  drains: [] as string[][],
  calls: [] as Array<Record<string, any>>,
}
function changed(): void {
  const a = companion.ask!
  const rev = ++companion.rev
  companion.journal.push({
    v: 2, seq: ++companion.seq, at: Date.now(), opId: `as-${a.id}-${rev}`, rev: 1, kind: 'approval-state',
    askId: a.id, stateRev: rev, view: structuredClone(a), ended: a.status !== 'pending', led: { host: HOST, epoch: 2 },
  })
}
function ask(taskId: string): void {
  const now = Date.now()
  companion.ask = {
    id: LED_ID, status: 'pending', what: 'Push the release', mode: 'tap', digest: DIGEST,
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 30 * 24 * 3_600_000).toISOString(),
    requester: { host: HOST, taskId, sessionId: SID, taskTitle: TASK_TITLE, identity: 'verified' },
    context: { why: 'The checks passed.', whyFrom: 'asker', summary: 'The checks passed.' },
    untilBack: true, owner: 'companion', led: { host: HOST, epoch: 2 },
  }
  changed()
}
function door(): express.Express {
  const app = express()
  app.use((req, res, next) => { if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.status(401).json({ error: 'unauthorized' }); return } next() })
  app.use(express.json())
  app.post('/bridge/journal', (req, res) => {
    const { cmd, params } = req.body as { cmd: string; params: Record<string, any> }
    if (cmd === 'offline.drain') { companion.drains.push(params.kinds ?? []); res.json({ ok: true, records: companion.journal.filter((r) => (params.kinds ?? []).includes(r.kind)), more: false, now: Date.now(), writes: ['approval-state'] }); return }
    if (cmd === 'offline.ack') { companion.journal = companion.journal.filter((r) => !(params.seqs as number[]).includes(r.seq)); res.json({ ok: true, remaining: companion.journal.length }); return }
    res.status(400).json({ ok: false, error: 'unknown command', code: 'bad_request' })
  })
  app.post('/bridge/approvals', (req, res) => {
    const call = req.body as Record<string, any>
    companion.calls.push(call)
    const a = companion.ask
    if (!a || call.id !== a.id) { res.status(404).json({ error: 'No such approval.', code: 'not_found' }); return }
    const decided = a.status === 'approved' || a.status === 'denied'
    switch (call.op) {
      case 'get': res.json({ approval: a }); return
      case 'wait': res.json({ approval: a, used: false }); return
      case 'answer': {
        if (a.status !== 'pending') { res.status(409).json({ error: 'Already answered.', code: `already_${a.status}` }); return }
        if (call.digest !== a.digest) { res.status(409).json({ error: 'The request changed.', code: 'changed' }); return }
        a.status = call.decision === 'approve' ? 'approved' : 'denied'
        a.answer = { decision: call.decision, at: new Date().toISOString(), mode: 'tap', device: call.device }
        changed()
        res.json({ approval: a })
        return
      }
      case 'tell': {
        const first = decided && !a.askerToldAt && !a.readAt && !a.consumedAt
        if (first) { a.askerToldAt = new Date().toISOString(); changed() }
        res.json({ first })
        return
      }
      default: res.status(400).json({ error: 'unknown op', code: 'bad_request', notRun: true })
    }
  })
  // Every other lane of the Mac's (its copies, its events) is taken and dropped: a lane refused
  // would rest all of them, the two under test included (core/cloud-ingest.ts cloudIngestResting).
  app.use('/bridge', (_req, res) => { res.json({ ok: true }) })
  return app
}

let server: Server
let standIn: Server
let base = ''
let taskId = ''
let live: typeof bridgeCfg
let dead: typeof bridgeCfg

async function http(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}
const pendingIds = async () => ((await http('GET', '/api/v1/approvals')).body.approvals as Array<{ id: string }>).map((a) => a.id)
const mirrorOnDisk = async () => (JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'approvals', 'led-mirrors.json'), 'utf8')).mirrors as Array<Record<string, any>>).find((m) => m.id === LED_ID)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  standIn = await new Promise<Server>((resolve) => { const s = door().listen(0, '127.0.0.1', () => resolve(s)) })
  standIn.keepAliveTimeout = 600_000
  live = { enabled: true, url: `ws://127.0.0.1:${(standIn.address() as AddressInfo).port}/bridge`, token: TOKEN }
  dead = { enabled: true, url: 'ws://127.0.0.1:9/bridge', token: TOKEN }
  bridgeCfg = live
  server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  _resetCloudIngestForTesting({ stepRetryMs: [] })
  _setHandoverBackoffForTesting([1, 1])
  // No timer tells the session by itself: the case about the telling calls it.
  _resetMirrorEffectsForTesting({ grace: 3_600_000, retry: [] })
  await updateConfig({ experimental: { companion_owns_asks: true } })
  taskId = (await addTask({ title: TASK_TITLE, project: 'Acme' })).task.id
  await createSessionRecord(SID, taskId, 'Acme', '/tmp', { title: TASK_TITLE })
}, 180_000)

afterAll(async () => {
  _setHandoverBackoffForTesting(null)
  await stopServer()
  await new Promise<void>((r) => standIn?.close(() => r()))
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('an ask the companion keeps, on the Mac that leads its host again', () => {
  it('the drain names the kind and the Mac\'s list shows the ask beside its own, whole for the person and as the host view for a host', async () => {
    ask(taskId)
    const own = (await createApproval({ what: 'Send the weekly note', requester: { host: HOST, taskId: 't-acme-notes', sessionId: 's-acme-notes' }, untilBack: true, detailRole: 'technical' })).approval
    expect(await pendingIds()).toEqual([own.id])
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0, replayed: 1 })
    expect(companion.drains.at(-1)).toContain('approval-state')
    expect(companion.journal, 'the Mac took the record').toEqual([])
    const list = (await http('GET', '/api/v1/approvals')).body.approvals as Array<Record<string, any>>
    expect(list.map((a) => a.id).sort()).toEqual([LED_ID, own.id].sort())
    expect(list.find((a) => a.id === LED_ID)).toMatchObject({ owner: 'companion', status: 'pending', requester: { taskTitle: TASK_TITLE }, context: { why: 'The checks passed.' } })
    const fromHost = (await http('GET', '/api/v1/approvals', undefined, { 'x-walnut-origin': `host:${HOST}` })).body.approvals as Array<Record<string, any>>
    const led = fromHost.find((a) => a.id === LED_ID)!
    expect(Object.keys(led.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    expect(led.context).toBeUndefined()
    // The Mac's own store holds nothing of it.
    const store = JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'approvals', 'approvals.json'), 'utf8'))
    expect(store.approvals.map((a: { id: string }) => a.id)).toEqual([own.id])
  }, 60_000)

  it('a host\'s wait is relayed and comes back as the host view; with the companion down it is 503 owner_unreachable, nothing run', async () => {
    const read = await http('POST', `/api/v1/approvals/${LED_ID}/wait`, { token: 'the-askers-token', wait_ms: 0 })
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body).toMatchObject({ used: false, approval: { id: LED_ID, status: 'pending' } })
    expect(Object.keys(read.body.approval.requester).sort()).toEqual(['host', 'sessionId', 'taskId'])
    expect(companion.calls.at(-1)).toMatchObject({ op: 'wait', id: LED_ID, token: 'the-askers-token', wait_ms: 0 })
    bridgeCfg = dead
    _resetCloudIngestForTesting({ stepRetryMs: [] })
    const calls = companion.calls.length
    const down = await http('POST', `/api/v1/approvals/${LED_ID}/wait`, { token: 'the-askers-token', wait_ms: 0 })
    expect(down.status).toBe(503)
    expect(down.body).toMatchObject({ code: 'owner_unreachable', notRun: true })
    expect(companion.calls).toHaveLength(calls)
    bridgeCfg = live
    _resetCloudIngestForTesting({ stepRetryMs: [] })
  }, 60_000)

  it('he answers in the Mac\'s console: a session is refused before anything is relayed, his click is decided on the companion, and the mirror follows by its next state', async () => {
    const calls = companion.calls.length
    const session = await http('POST', `/api/v1/approvals/${LED_ID}/answer`, { decision: 'approve', digest: DIGEST }, { 'x-walnut-caller-sid': SID })
    expect(session.status).toBe(403)
    expect(session.body.code).toBe('human_only')
    expect(companion.calls).toHaveLength(calls)
    const click = await http('POST', `/api/v1/approvals/${LED_ID}/answer`, { decision: 'approve', digest: DIGEST, device: { name: 'Console', kind: 'web' } })
    expect(click.status, JSON.stringify(click.body)).toBe(200)
    expect(click.body.approval).toMatchObject({ id: LED_ID, status: 'approved', answer: { decision: 'approve', device: { name: 'Console', kind: 'web' } } })
    expect(companion.calls.at(-1)).toMatchObject({ op: 'answer', id: LED_ID, decision: 'approve', digest: DIGEST, device: { name: 'Console', kind: 'web' } })
    // The Mac wrote nothing of the click: its mirror is what the companion last wrote for it.
    expect((await mirrorOnDisk())?.view.status).toBe('pending')
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0, replayed: 1 })
    expect((await mirrorOnDisk())?.view).toMatchObject({ status: 'approved', answer: { decision: 'approve' } })
    expect(await pendingIds()).not.toContain(LED_ID)
    const all = (await http('GET', '/api/v1/approvals?status=all')).body.approvals as Array<Record<string, any>>
    expect(all.find((a) => a.id === LED_ID)?.status).toBe('approved')
  }, 60_000)

  it('the asking session hears the answer from the Mac once, with the telling taken at the companion', async () => {
    expect(await tellMirrorAsker(LED_ID)).toBe('told')
    expect(told).toHaveLength(1)
    expect(told[0]!.sid).toBe(SID)
    expect(told[0]!.text).toContain('Approved')
    expect(told[0]!.text).toContain(LED_ID)
    expect(companion.calls.at(-1)).toEqual({ op: 'tell', id: LED_ID })
    expect(await tellMirrorAsker(LED_ID)).toBe('read')
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    expect((await mirrorOnDisk())?.view.askerToldAt).toBeTruthy()
    expect(await tellMirrorAsker(LED_ID)).toBe('read')
    expect(told).toHaveLength(1)
  }, 60_000)

  it('the companion lost the ask: the Mac answers a definite 410 ask_lost that names it', async () => {
    const kept = companion.ask
    companion.ask = null
    const lost = await http('POST', `/api/v1/approvals/${LED_ID}/wait`, { token: 'the-askers-token', wait_ms: 0 })
    expect(lost.status).toBe(410)
    expect(lost.body.code).toBe('ask_lost')
    expect(lost.body.error).toContain(LED_ID)
    companion.ask = kept
  }, 60_000)

  it('the experiment off, the ask ended: no mirror in the list and the drain names no approval-state; a led ask\'s id with no mirror is unknown as any unknown id, and the ask it mirrors is still relayed by its id', async () => {
    await updateConfig({ experimental: { companion_owns_asks: false } })
    try {
      const calls = companion.calls.length
      const all = (await http('GET', '/api/v1/approvals?status=all')).body.approvals as Array<{ id: string }>
      expect(all.map((a) => a.id)).not.toContain(LED_ID)
      const unknown = await http('GET', '/api/v1/approvals/apr-Ab3_xYz09-Qw')
      const led = await http('GET', '/api/v1/approvals/apr-C1Zz3_xYz09-QwErTy')
      expect(led.status).toBe(unknown.status)
      expect(led.body).toEqual(unknown.body)
      expect(companion.calls).toHaveLength(calls)
      // The ask the companion took while it was on: the switch stops new asks only, so a call on
      // it still reaches the one store that can answer.
      const kept = await http('GET', `/api/v1/approvals/${LED_ID}`)
      expect(kept.status, JSON.stringify(kept.body)).toBe(200)
      expect(kept.body.approval.id).toBe(LED_ID)
      expect(companion.calls).toHaveLength(calls + 1)
      await drainCompanionJournalNow()
      expect(companion.drains.at(-1)).not.toContain('approval-state')
      expect(companion.drains.at(-1)!.length).toBeGreaterThan(5)
    } finally {
      await updateConfig({ experimental: { companion_owns_asks: true } })
    }
    expect((await http('GET', '/api/v1/approvals?status=all')).body.approvals.map((a: { id: string }) => a.id)).toContain(LED_ID)
  }, 60_000)
})

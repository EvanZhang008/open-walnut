/**
 * An approval ask a session on a host made while the leader was away, end to end on the leader's
 * side (2026-12-11: a push's ask ended "not approved" while the Mac slept, and nobody told the
 * session when it was back). The host's record is the one the real holdWrite keeps (a note of the
 * step: offline-host-core.ts holdAwayAsk); the REAL server drains it (offline-handover.ts), holds it
 * (approvals/away-asks.ts, held-asks.ts), its sweep tells the session once, and the session's rerun
 * is an ordinary ask of that session (the store, as its route makes it), which ends the held ask. Only
 * the delivery into the session is recorded (and still made); nothing reaches a device.
 *
 * And the same call asked by the cloud companion too (2026-12-12: the companion made the ask, its
 * answer was lost on the way, and a later copy of the call was kept as a note). The note comes from
 * the real holdWrite, so it names its call by the hash a store keeps of the asking write; the
 * companion is a stand-in with its journal's door, and the Mac's real drain takes its asks as
 * mirrors. With the experiment on, the note of a call the companion asked is dropped in both
 * orders and the person has one ask; a call the companion never asked is asked as before, after the
 * companion's journal was read or after the bounded wait; another run of the command keeps its
 * note. With the experiment off (every case of the first describe, and one of its own): as before.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-away-ask-kept-e2e'))
/** No cloud companion is set up until a case sets one (`live`, or `dead` for one that cannot be reached). */
let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
/** What Walnut tells a session: recorded, then delivered as before. */
const told = vi.hoisted(() => [] as Array<{ sid: string; text: string }>)
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return {
    ...real,
    sendMessageToSession: (async (sid: string, text: string, ...rest: unknown[]) => {
      told.push({ sid, text })
      return (real.sendMessageToSession as (...a: unknown[]) => unknown)(sid, text, ...rest)
    }) as typeof real.sendMessageToSession,
  }
})

import type { Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { drainCompanionJournalNow } from '../../src/core/companion-journal-drain.js'
import { _resetCloudIngestForTesting } from '../../src/core/cloud-ingest.js'
import { AWAY_NOTE_COMPANION_WAIT_MS, _resetAwayNotesForTesting } from '../../src/core/approvals/away-asks.js'
import { askKeyHashOf } from '../../src/core/approvals/ask-again.js'
import { listLedMirrors, noteLedAskLost } from '../../src/core/approvals/led-mirrors.js'
import { _resetMirrorEffectsForTesting } from '../../src/core/approvals/led-mirror-effects.js'
import { writeOpId } from '../../src/lib/op-call-id.js'
import { getOp } from '../../src/ops/index.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf, type HoldAbout } from '../../src/providers/follower-gateway-core.js'
import { askOfKeyHash, createApproval, listApprovals, cancelInternal } from '../../src/core/approvals/store.js'
import { _clearHeldForFixture, listHeld, sweepHeld } from '../../src/core/approvals/held-asks.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'
import { ASK_PROOF } from '../helpers/held-samples.js'
import { JHOME, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const SID = 'cafebabe-7777-4777-8777-777777777771'
const OTHER_SID = 'cafebabe-7777-4777-8777-777777777772'
const HOST = 'devbox'
const OTHER_HOST = 'buildbox'

let server: HttpServer | null = null
let taskId = ''
let otherTaskId = ''
let cwd = ''
let n = 0

/** The host's journal record of `args` asked by session `sid` while no leader took it (its real holdWrite). */
function keptNote(args: Record<string, unknown>, o: { about?: HoldAbout; sid?: string; madeAt?: number; call?: string } = {}): OfflineRecord {
  const sid = o.sid ?? SID
  const h = journalHost(journalTmpDir(), { now: o.madeAt ?? Date.now() }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host: HOST, sessions: [{ sid, taskId: o.sid ? otherTaskId : taskId, title: 'Release docs' }], tasks: [] }))
  const payload = (id: string) => ({ name: 'approval_request', args: { ...args, detail: 'the push', _call_id: o.call ?? 'oc-oneask001_e2e1' }, callId: id, callerProof: { ...ASK_PROOF } })
  // The CLI's copies, each under a new gateway call id: one note.
  for (let i = 0; i < 2; i++) {
    const r = h.host.holdWrite(JHOME, sid, 'tools.call', payload(`oc-awayask${String(++n).padStart(3, '0')}_e2e1`), undefined, holdOptionsOf(o.about))
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, result: { held: true, op: 'approval_request', ...(i ? { duplicate: true } : {}) } })
  }
  const recs = h.journal.records(JHOME).filter((r) => r.kind === 'op')
  expect(recs).toHaveLength(1)
  return recs[0] as unknown as OfflineRecord
}

/** One drain of `rec` from host `host`: its counts and acks. */
async function drain(rec: OfflineRecord, host = HOST) {
  let drained = false
  const acks: unknown[] = []
  const result = await runOfflineHandover({
    hostKey: host,
    send: async (cmd, params) => {
      if (cmd === 'offline.ack') { acks.push(params?.upTo ?? params?.seqs); return { ok: true } }
      if (cmd !== 'offline.drain') return { ok: true }
      if (drained) return { ok: true, records: [] }
      drained = true
      return { ok: true, records: [rec] }
    },
  })
  return { acks, replayed: result.replayed, skipped: result.skipped }
}

/**
 * The session's rerun of the step: the ask its route makes for that session on that host
 * (approvals-v1.ts requesterOf). Made on the store: through the route the server tells its own call
 * from another process's by reading the socket's process, which a loaded test host sometimes misses.
 */
const rerun = (over: Record<string, unknown> = {}) => createApproval({
  what: PUSH.what, why: PUSH.why, timeoutMs: 60_000,
  requester: { host: HOST, taskId, sessionId: SID, taskTitle: 'Release docs', command: PUSH.command, cwd, ...over } as never,
})
const toldTo = (sid: string) => told.filter((t) => t.sid === sid && t.text.includes('held approval request'))
const PUSH = { what: 'Push release 2.4 to origin', command: 'git push origin main', why: 'ship the docs fix' }

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  taskId = (await addTask({ title: 'Release docs', project: 'Acme', source: 'local' } as never)).task.id
  otherTaskId = (await addTask({ title: 'Build site', project: 'Marina' })).task.id
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'away-ask-cwd-'))
  await createSessionRecord(SID, taskId, 'Acme', cwd, { host: HOST, title: 'Release docs', initialProcessStatus: 'idle' })
  await createSessionRecord(OTHER_SID, otherTaskId, 'Marina', cwd, { host: OTHER_HOST, title: 'Build site', initialProcessStatus: 'idle' })
  _setHandoverBackoffForTesting([60_000])
}, 120_000)

beforeEach(async () => {
  told.length = 0
  await _clearHeldForFixture()
  for (const a of await listApprovals({ status: 'pending' })) await cancelInternal(a.id, 'next test')
})

afterAll(async () => {
  _setHandoverBackoffForTesting(null)
  cleanupJournalDirs()
  try { await stopServer() } catch { /* best effort */ }
  if (cwd) fs.rmSync(cwd, { recursive: true, force: true })
})

describe('an ask kept on a host while the leader was away reaches the person through the rerun, once', () => {
  it('drained: held, nothing asked; the session told once to take the step again; its rerun asks once and ends the held ask', async () => {
    const before = (await listApprovals({ status: 'all' })).length
    const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads' })
    const r = await drain(rec)
    expect(r).toMatchObject({ replayed: 1, skipped: 0 })
    expect(r.acks).toHaveLength(1)
    // A note, not an ask: nothing is on the person's devices.
    expect((await listApprovals({ status: 'all' })).length).toBe(before)
    const held = await listHeld()
    expect(held).toHaveLength(1)
    // Its task is the leader's own reading of the session, never the note's.
    expect(held[0]).toMatchObject({ what: PUSH.what, reason: 'leader_away', singleUse: false, requester: { host: HOST, taskId, sessionId: SID, command: PUSH.command, cwd } })
    // The sweep (also kicked by the drain): the session is told once.
    await sweepHeld()
    await vi.waitFor(() => { if (!toldTo(SID).length) throw new Error('not told yet') }, { timeout: 10_000, interval: 50 })
    await sweepHeld()
    expect(toldTo(SID)).toHaveLength(1)
    const words = toldTo(SID)[0]!.text
    expect(words).toContain('Your Mac is back')
    expect(words).toContain(`(${PUSH.command})`)
    expect(words).toContain('Take the same step again now, once')
    expect(words).not.toMatch(/not approved/i)
    // The rerun: an ordinary ask of that session on that host.
    const id = (await rerun()).approval.id
    expect((await listApprovals({ status: 'all' })).length).toBe(before + 1)
    const done = await listHeld({ all: true })
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ state: 'asked', askedAs: id })
    // No second note, and the same record drained again (a lost ack) asks nothing and tells nothing.
    await sweepHeld()
    const again = await drain(rec)
    expect(again).toMatchObject({ replayed: 0, skipped: 1 })
    await sweepHeld()
    expect(toldTo(SID)).toHaveLength(1)
    expect((await listApprovals({ status: 'all' })).length).toBe(before + 1)
  }, 60_000)

  it('a task kept local on the leader (refused as kept local on the host): held for the session\'s own task, read on the leader', async () => {
    const rec = keptNote({ ...PUSH, cwd: path.join(cwd, 'tasks', taskId) }, { about: 'kept_local' })
    expect(await drain(rec)).toMatchObject({ replayed: 1, skipped: 0 })
    const held = await listHeld()
    expect(held).toHaveLength(1)
    expect(held[0]!.requester).toMatchObject({ taskId, sessionId: SID, taskTitle: 'Release docs' })
    await sweepHeld()
    await vi.waitFor(() => { if (!toldTo(SID).length) throw new Error('not told yet') }, { timeout: 10_000, interval: 50 })
  }, 60_000)

  it('a single-use step waits for the person (the fence), and is not told while he is away', async () => {
    const rec = keptNote({ ...PUSH, cwd, single_use: true }, { about: 'nobody_leads' })
    expect(await drain(rec)).toMatchObject({ replayed: 1 })
    const held = await listHeld()
    expect(held[0]).toMatchObject({ reason: 'leader_away', singleUse: true, state: 'held' })
    await sweepHeld()
    // The test server's person was never seen: a fresh single-use ask would be refused, so nothing is told.
    expect(toldTo(SID)).toEqual([])
    expect((await listHeld())[0]).toMatchObject({ state: 'held' })
  }, 60_000)

  it('not held: a note naming a session of another host; a step asked since the note was made', async () => {
    // Session OTHER_SID runs on buildbox: devbox's journal cannot raise a note for it.
    const forged = keptNote({ ...PUSH, cwd }, { sid: OTHER_SID })
    expect(await drain(forged)).toMatchObject({ replayed: 0, skipped: 1 })
    expect(await listHeld()).toEqual([])
    // The leader came back inside the CLI's own ask-again window and a copy got through: the note is moot.
    const madeAt = Date.now() - 60_000
    await rerun()
    const late = keptNote({ ...PUSH, cwd }, { madeAt })
    expect(await drain(late)).toMatchObject({ replayed: 0, skipped: 1 })
    expect(await listHeld()).toEqual([])
    await sweepHeld()
    expect(told.filter((t) => t.text.includes('held approval request'))).toEqual([])
  }, 60_000)
})

/** The hash a store keeps of the ask the call `callId` makes: its first write to the op's own route (ops/executor.ts nextWriteOpId). */
function storeHash(callId: string): string {
  const bind = (getOp('approval_request') as unknown as { bind: { method: string; path: string } }).bind
  return askKeyHashOf(writeOpId(callId, bind.method, bind.path, 0))
}

/** The cloud companion: the asks it made, its journal with a state record for each, and every read the Mac made of that journal. */
const companion = { journal: [] as Array<Record<string, any>>, views: new Map<string, Record<string, any>>(), seq: 0, asks: 0, reads: 0 }

/** The companion made its ask from the call `call` while it led the host: the ask's first state is in its journal. */
function companionAsked(call: string, over: Record<string, unknown> = {}): string {
  const id = `apr-C1e2e${String(++companion.asks).padStart(13, '0')}`
  const now = Date.now()
  const view = {
    id, status: 'pending', what: PUSH.what, mode: 'tap', digest: 'd'.repeat(64),
    createdAt: new Date(now - 120_000).toISOString(), expiresAt: new Date(now + 30 * 24 * 3_600_000).toISOString(),
    requester: { host: HOST, taskId, sessionId: SID, taskTitle: 'Release docs', identity: 'verified', command: PUSH.command, cwd },
    context: { why: PUSH.why, whyFrom: 'asker', summary: PUSH.why }, untilBack: true, owner: 'companion', led: { host: HOST, epoch: 2 }, ...over,
  }
  companion.views.set(id, view)
  companion.journal.push({
    v: 2, seq: ++companion.seq, at: now, opId: `as-${id}-1`, rev: 1, kind: 'approval-state',
    askId: id, stateRev: 1, view: structuredClone(view), ended: view.status !== 'pending', led: { host: HOST, epoch: 2 }, askKeyHash: storeHash(call),
  })
  return id
}

function door(): express.Express {
  const app = express()
  app.use(express.json())
  app.post('/bridge/journal', (req, res) => {
    const { cmd, params } = req.body as { cmd: string; params: Record<string, any> }
    if (cmd === 'offline.drain') {
      companion.reads++
      res.json({ ok: true, records: companion.journal.filter((r) => (params.kinds ?? []).includes(r.kind)), more: false, now: Date.now(), writes: ['approval-state'] })
      return
    }
    if (cmd === 'offline.ack') { companion.journal = companion.journal.filter((r) => !(params.seqs as number[]).includes(r.seq)); res.json({ ok: true, remaining: companion.journal.length }); return }
    res.status(400).json({ ok: false, error: 'unknown command', code: 'bad_request' })
  })
  // The Mac asks for an open ask before it counts it (led-mirror-effects.ts): answered as the store would.
  app.post('/bridge/approvals', (req, res) => {
    const call = req.body as Record<string, any>
    const view = companion.views.get(String(call.id))
    if (!view) { res.status(404).json({ error: 'No such approval.', code: 'not_found' }); return }
    if (call.op === 'get') { res.json({ approval: view }); return }
    res.status(400).json({ error: 'not in this test', code: 'bad_request', notRun: true })
  })
  // Every other lane of the Mac's is taken and dropped: a lane refused would rest all of them.
  app.use('/bridge', (_req, res) => { res.json({ ok: true }) })
  return app
}

describe('the same call asked by the cloud companion too: one ask, never none', () => {
  let standIn: HttpServer
  let live: typeof bridgeCfg = { enabled: false }
  const dead: typeof bridgeCfg = { enabled: true, url: 'ws://127.0.0.1:9/bridge', token: 'machine-credential-of-this-test' }
  let calls = 0
  const newCall = () => `oc-ledcall${String(++calls).padStart(3, '0')}_e2e1`
  const useCompanion = (cfg: typeof bridgeCfg) => { bridgeCfg = cfg; _resetCloudIngestForTesting({ stepRetryMs: [] }) }
  const experiment = (on: boolean) => updateConfig({ experimental: { companion_owns_asks: on } })
  /** What the person is asked: the Mac's own open asks, and the companion's (its mirrors here). */
  const onHisDevices = async () => [...(await listApprovals({ status: 'pending' })), ...(await listLedMirrors())].map((a) => a.id)
  const keyOf = (rec: OfflineRecord) => (rec as { askKeyHash?: string }).askKeyHash
  /** Sweeps until the session was told (the Mac reads the companion's journal on its own first). */
  const toldAfterSweeps = () => vi.waitFor(async () => { await sweepHeld(); if (!toldTo(SID).length) throw new Error('not told yet') }, { timeout: 20_000, interval: 100 })

  beforeAll(async () => {
    standIn = await new Promise<HttpServer>((resolve) => { const s = door().listen(0, '127.0.0.1', () => resolve(s)) })
    live = { enabled: true, url: `ws://127.0.0.1:${(standIn.address() as AddressInfo).port}/bridge`, token: 'machine-credential-of-this-test' }
    // No timer tells a session an answer by itself in these cases.
    _resetMirrorEffectsForTesting({ grace: 3_600_000, retry: [] })
    await experiment(true)
  }, 60_000)

  beforeEach(async () => {
    await _resetAwayNotesForTesting()
    companion.journal = []
    fs.rmSync(path.join(WALNUT_HOME, 'approvals', 'led-mirrors.json'), { force: true })
    useCompanion(live)
  })

  afterAll(async () => {
    useCompanion({ enabled: false })
    await experiment(false)
    _resetMirrorEffectsForTesting()
    await new Promise<void>((r) => standIn.close(() => r()))
  })

  it('the hash a note names its call by is the hash this store keeps of the ask that call\'s write makes', async () => {
    const call = newCall()
    const rec = keptNote({ what: 'Publish the site', command: 'make publish', cwd }, { about: 'nobody_leads', call })
    expect(keyOf(rec)).toBe(storeHash(call))
    // The store, asked by that call's write: its route takes the write's op id as the ask's key (approvals-v1.ts).
    const made = await createApproval({
      what: 'Publish the site', timeoutMs: 60_000, askKey: writeOpId(call, 'POST', '/approvals', 0),
      requester: { host: HOST, taskId, sessionId: SID, taskTitle: 'Release docs', command: 'make publish', cwd } as never,
    })
    expect((await askOfKeyHash(keyOf(rec)!))?.id).toBe(made.approval.id)
  }, 60_000)

  it('the mirror first: the note of the same call is never held, its session is told nothing, and the person has the one ask', async () => {
    const call = newCall()
    const y = companionAsked(call)
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0, replayed: 1 })
    const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call })
    expect(await drain(rec)).toMatchObject({ replayed: 0, skipped: 1 })
    // Never held; what stays is the record that it was asked as the companion's ask.
    expect(await listHeld()).toEqual([])
    expect(await listHeld({ all: true })).toMatchObject([{ state: 'asked', askedAs: y, askKeyHash: storeHash(call) }])
    await sweepHeld()
    expect(toldTo(SID)).toEqual([])
    expect(await onHisDevices()).toEqual([y])
  }, 60_000)

  it('never none: the companion loses the ask a note was dropped for (the mirror first), so the session is told once and its rerun asks', async () => {
    const call = newCall()
    const y = companionAsked(call)
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0, replayed: 1 })
    expect(await drain(keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call }))).toMatchObject({ replayed: 0, skipped: 1 })
    expect(await listHeld()).toEqual([])
    // The companion answers "no such ask" (it lost its data): nobody will answer Y.
    expect(await noteLedAskLost(y)).toBe(true)
    expect(await onHisDevices()).toEqual([])
    await toldAfterSweeps()
    // Heard again: the session is not told a second time.
    await noteLedAskLost(y)
    await sweepHeld()
    expect(toldTo(SID)).toHaveLength(1)
    const again = await rerun()
    expect(await onHisDevices()).toEqual([again.approval.id])
    expect(await listHeld()).toEqual([])
  }, 60_000)

  it('the note first: the Mac reads the companion\'s journal itself, the ask of the same call ends the note, and its session is told nothing', async () => {
    const call = newCall()
    const y = companionAsked(call)
    const reads = companion.reads
    const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call })
    expect(await drain(rec)).toMatchObject({ replayed: 1, skipped: 0 })
    await vi.waitFor(async () => { expect(await listHeld({ all: true })).toMatchObject([{ state: 'asked', askedAs: y, askKeyHash: storeHash(call) }]) }, { timeout: 20_000, interval: 100 })
    expect(companion.reads).toBeGreaterThan(reads)
    await sweepHeld()
    expect(toldTo(SID)).toEqual([])
    expect(await onHisDevices()).toEqual([y])
  }, 60_000)

  it('the note first and the companion not reached yet: the note waits, told to nobody; reached inside the bound, the ask ends it', async () => {
    const call = newCall()
    const y = companionAsked(call)
    useCompanion(dead)
    const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call })
    expect(await drain(rec)).toMatchObject({ replayed: 1, skipped: 0 })
    // A plain step goes at the first sweep on main: here it waits for the companion's asks.
    await sweepHeld()
    await sweepHeld(Date.now() + AWAY_NOTE_COMPANION_WAIT_MS - 30_000)
    expect(toldTo(SID)).toEqual([])
    expect(await listHeld()).toMatchObject([{ state: 'held', releases: 0 }])
    // Reachable again: its journal is read (a read that joined one still failing is tried again), and the ask ends the note.
    useCompanion(live)
    await vi.waitFor(async () => {
      await drainCompanionJournalNow()
      expect(await listHeld({ all: true })).toMatchObject([{ state: 'asked', askedAs: y }])
    }, { timeout: 20_000, interval: 100 })
    await sweepHeld()
    expect(toldTo(SID)).toEqual([])
    expect(await onHisDevices()).toEqual([y])
  }, 60_000)

  it('never none: the companion made no ask of the call (its journal read, nothing there), so the note is asked as before, once', async () => {
    const reads = companion.reads
    const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call: newCall() })
    expect(await drain(rec)).toMatchObject({ replayed: 1, skipped: 0 })
    await toldAfterSweeps()
    expect(companion.reads).toBeGreaterThan(reads)
    await sweepHeld()
    expect(toldTo(SID)).toHaveLength(1)
    expect(toldTo(SID)[0]!.text).toContain('Take the same step again now, once')
    const id = (await rerun()).approval.id
    expect(await onHisDevices()).toEqual([id])
    expect(await listHeld({ all: true })).toMatchObject([{ state: 'asked', askedAs: id }])
  }, 60_000)

  it('never none: the companion cannot be reached at all, so the note waits its bound and is then asked as before, once', async () => {
    useCompanion(dead)
    const call = newCall()
    const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call })
    expect(await drain(rec)).toMatchObject({ replayed: 1, skipped: 0 })
    await sweepHeld()
    expect(toldTo(SID)).toEqual([])
    expect(await listHeld()).toMatchObject([{ state: 'held', askKeyHash: storeHash(call) }])
    // The sweep that runs once the bound is over.
    await sweepHeld(Date.now() + AWAY_NOTE_COMPANION_WAIT_MS)
    expect(toldTo(SID)).toHaveLength(1)
    const id = (await rerun()).approval.id
    expect(await onHisDevices()).toEqual([id])
  }, 60_000)

  it('another run of the same command is another call: run 1 asked on the companion and spent, run 2\'s note is kept and asked', async () => {
    const at = (ago: number) => new Date(Date.now() - ago).toISOString()
    companionAsked(newCall(), { status: 'approved', answer: { decision: 'approve', at: at(60_000), mode: 'tap', device: { name: 'Test iPhone', kind: 'iphone' } }, readAt: at(55_000), consumedAt: at(50_000) })
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0, replayed: 1 })
    // The same step of the same session, minutes later, noted by its host.
    const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call: newCall() })
    expect(await drain(rec)).toMatchObject({ replayed: 1, skipped: 0 })
    await toldAfterSweeps()
    await sweepHeld()
    expect(toldTo(SID)).toHaveLength(1)
    const id = (await rerun()).approval.id
    expect(await onHisDevices()).toEqual([id])
  }, 60_000)

  it('a note with no hash (an older host): as before, told at the first sweep, whatever the companion holds and though it cannot be reached', async () => {
    companionAsked(newCall())
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0, replayed: 1 })
    useCompanion(dead)
    const { askKeyHash: _none, ...older } = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call: newCall() }) as OfflineRecord & { askKeyHash?: string }
    expect(await drain(older as unknown as OfflineRecord)).toMatchObject({ replayed: 1, skipped: 0 })
    await sweepHeld()
    await vi.waitFor(() => { if (!toldTo(SID).length) throw new Error('not told yet') }, { timeout: 10_000, interval: 50 })
    expect(toldTo(SID)).toHaveLength(1)
  }, 60_000)

  it('the experiment off: a keyed note goes exactly as before, though the companion\'s ask of the same call is on disk; nothing waits, the companion is not read', async () => {
    const call = newCall()
    companionAsked(call)
    expect(await drainCompanionJournalNow()).toMatchObject({ failed: 0, replayed: 1 })
    await experiment(false)
    try {
      await _resetAwayNotesForTesting()
      const reads = companion.reads
      const rec = keptNote({ ...PUSH, cwd }, { about: 'nobody_leads', call })
      expect(keyOf(rec)).toBe(storeHash(call))
      expect(await drain(rec)).toMatchObject({ replayed: 1, skipped: 0 })
      await sweepHeld()
      await vi.waitFor(() => { if (!toldTo(SID).length) throw new Error('not told yet') }, { timeout: 10_000, interval: 50 })
      expect(toldTo(SID)).toHaveLength(1)
      expect(await listHeld()).toMatchObject([{ state: 'released' }])
      expect(companion.reads).toBe(reads)
    } finally { await experiment(true) }
  }, 60_000)
})

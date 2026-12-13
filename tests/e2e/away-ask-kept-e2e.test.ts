/**
 * An approval ask a session on a host made while the leader was away, end to end on the leader's
 * side (2026-12-11: a push's ask ended "not approved" while the Mac slept, and nobody told the
 * session when it was back). The host's record is the one the real holdWrite keeps (a note of the
 * step: offline-host-core.ts holdAwayAsk); the REAL server drains it (offline-handover.ts), holds it
 * (approvals/away-asks.ts, held-asks.ts), its sweep tells the session once, and the session's rerun
 * is an ordinary ask of that session (the store, as its route makes it), which ends the held ask. Only
 * the delivery into the session is recorded (and still made); nothing reaches a device.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-away-ask-kept-e2e'))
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
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf, type HoldAbout } from '../../src/providers/follower-gateway-core.js'
import { createApproval, listApprovals, cancelInternal } from '../../src/core/approvals/store.js'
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
function keptNote(args: Record<string, unknown>, o: { about?: HoldAbout; sid?: string; madeAt?: number } = {}): OfflineRecord {
  const sid = o.sid ?? SID
  const h = journalHost(journalTmpDir(), { now: o.madeAt ?? Date.now() }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host: HOST, sessions: [{ sid, taskId: o.sid ? otherTaskId : taskId, title: 'Release docs' }], tasks: [] }))
  const payload = (id: string) => ({ name: 'approval_request', args: { ...args, detail: 'the push', _call_id: 'oc-oneask001_e2e1' }, callId: id, callerProof: { ...ASK_PROOF } })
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

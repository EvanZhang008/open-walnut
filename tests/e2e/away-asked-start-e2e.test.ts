/**
 * A start asked while the Mac was away runs once, on the Mac, when it takes the task in
 * (core/offline-merge/asked-starts.ts, journal kind `start-asked`).
 *
 * Why (2026-12-03): a session on a dev host called task_create while the Mac was away. The cloud
 * companion made the task and answered "start it with task_start once your Mac answers". The caller
 * never did, and the task sat not started for 80 minutes after the Mac took the lead back. The start
 * a create asked for now rides the journal beside its create, and the Mac runs it after the drain.
 *
 * Real: the Mac's server, its handover (offline-handover.ts) over a journal handed out as the
 * companion's (host key `companion`, journal v2), the drain's apply, the op registry, the start
 * route, the session runner over a mock daemon, the mock CLI. Pinned:
 *   - a create and its asked start, drained: the task runs once, with the start's own message, as its
 *     asking session (its reply request names that session);
 *   - the same records drained again (a Mac that stopped before its ack): still one start;
 *   - a create with no asked start (a record_only create, or an older companion's journal that has no
 *     such record): drained as before, never started;
 *   - a task its asker started itself after the Mac was back: the asked start does not start it again;
 *   - an asked start whose task is not here yet waits for it, and runs once it arrives; a later ask of
 *     the same task (its caller asked again with other settings) replaces the earlier one;
 *   - an ask its host could not prove the session of (`unproven`), naming no mode, starts in the mode an
 *     online start of that caller gets (the outside caller's ceiling), never in the bypass session's own;
 *   - a drain that runs inside a person's op call still starts as the record's caller: its reply goes to
 *     that session, and an unproven ask for bypass is still refused.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('away-asked-start-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionsForTask } from '../../src/core/session-tracker.js'
import { listAllSessionRequests } from '../../src/core/session-requests.js'
import { _resetOfflineHandoverForTesting, runOfflineHandover, type HandoverConnection } from '../../src/core/offline-handover.js'
import { askedStarts, runAskedStarts } from '../../src/core/offline-merge/asked-starts.js'
import { _inCallerScopeForTesting } from '../../src/ops/executor.js'

const SID = '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f'
let server: Server
let port: number
let daemon: MockDaemon
let leadTaskId = ''
let seq = 0
let n = 0

/** A journal as the companion hands it out: drained in order, acked by seq. */
function journal(records: Array<Record<string, unknown>>): { conn: HandoverConnection; acked: number[] } {
  const acked: number[] = []
  const conn: HandoverConnection = {
    hostKey: 'companion', journalV2: true,
    send: async (cmd, p) => {
      if (cmd === 'offline.drain') return { ok: true, records: records.filter((r) => !acked.includes(r.seq as number)), now: Date.now() }
      if (cmd === 'offline.ack') acked.push(...((p?.seqs as number[]) ?? []))
      return { ok: true }
    },
  }
  return { conn, acked }
}

const createRecord = (taskId: string, title: string) => ({
  v: 2, seq: ++seq, at: Date.now(), kind: 'task-create', opId: `op-aws-create-${++n}`, rev: 1,
  taskId, fields: { title }, placement: { project: 'Marina' }, actor: { kind: 'session', sid: SID },
})
const askedRecord = (taskId: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  v: 2, seq: ++seq, at: Date.now(), kind: 'start-asked', opId: `op-aws-start-${++n}`, rev: 1,
  taskId, args, actor: { kind: 'session', sid: SID }, ...extra,
})
const newId = () => `aws${Date.now().toString(36)}${(++n).toString(36).padStart(4, '0')}`

/** The starts the daemon was asked for whose first message carries `words`. */
const startsWith = (words: string) => daemon.getCommandHistoryFor('start').filter((c) => String(c.payload.message ?? '').includes(words))

async function drain(records: Array<Record<string, unknown>>): Promise<number[]> {
  _resetOfflineHandoverForTesting()
  const j = journal(records)
  await runOfflineHandover(j.conn)
  // The handover starts the run itself; this joins it (or runs once more after it).
  await runAskedStarts('test')
  return j.acked
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(path.resolve(import.meta.dirname, '../providers/mock-claude.mjs'))
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const address = server.address()
  port = typeof address === 'object' && address ? address.port : 0
  // The asking session: a worker on its own task, as on 2026-12-03.
  leadTaskId = (await addTask({ title: 'Marina lead', project: 'Marina' } as never)).task.id
  await createSessionRecord(SID, leadTaskId, 'Marina', WALNUT_HOME, { mode: 'bypass', initialProcessStatus: 'stopped' } as never)
}, 120_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a start asked while the Mac was away', () => {
  it('a create and its asked start: the task runs once, as its asker, and a redrain starts nothing more', async () => {
    const id = newId()
    const words = 'Fix the marina sync, asked while the Mac was away.'
    const records = [createRecord(id, 'Marina sync fix'), askedRecord(id, { message: words, cwd: WALNUT_HOME })]
    const acked = await drain(records)
    expect(acked).toEqual(records.map((r) => r.seq))
    await vi.waitFor(() => expect(startsWith(words)).toHaveLength(1), { timeout: 30_000 })
    await vi.waitFor(async () => expect((await getSessionsForTask(id)).length).toBe(1), { timeout: 20_000 })
    // Its reply goes back to the session that asked (expect_reply defaults on for a session's start).
    const asked = (await listAllSessionRequests()).filter((r) => r.toTaskId === id)
    expect(asked.map((r) => r.fromSessionId)).toEqual([SID])
    expect(askedStarts()).toEqual([])
    // The Mac stopped before its ack: the same records come again. Still one start.
    await drain(records)
    await new Promise((r) => setTimeout(r, 1_500))
    expect(startsWith(words)).toHaveLength(1)
    expect((await getSessionsForTask(id)).length).toBe(1)
  }, 90_000)

  it('a create with no asked start (record_only, or an older journal): drained as before, never started', async () => {
    const id = newId()
    const acked = await drain([createRecord(id, 'Marina placeholder')])
    expect(acked).toHaveLength(1)
    const task = await getTask(id)
    expect(task).toMatchObject({ id, title: 'Marina placeholder', phase: 'TODO' })
    await new Promise((r) => setTimeout(r, 1_500))
    expect(await getSessionsForTask(id)).toEqual([])
    expect(askedStarts()).toEqual([])
  }, 60_000)

  it('its asker started it after the Mac was back: the asked start does not start it again', async () => {
    const id = newId()
    const words = 'Rebuild the marina index, asked while away.'
    // The create drained first; then the asker's own start, the moment the Mac answers.
    await drain([createRecord(id, 'Marina index rebuild')])
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${id}/start`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
      body: JSON.stringify({ cwd: WALNUT_HOME, message: `${words} (retried)`, expect_reply: false }),
    })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    await vi.waitFor(() => expect(startsWith(words)).toHaveLength(1), { timeout: 30_000 })
    // Then its asked start reaches the Mac: kept, looked at, and not run.
    await drain([askedRecord(id, { message: words, cwd: WALNUT_HOME })])
    await new Promise((r) => setTimeout(r, 1_500))
    expect(startsWith(words)).toHaveLength(1)
    expect(askedStarts()).toEqual([])
  }, 90_000)

  it('an unproven caller\'s ask with no mode starts capped exactly as its online start would', async () => {
    const modeOf = async (id: string) => (await getSessionsForTask(id))[0]?.mode
    // Online: the same caller, its host's daemon unable to prove the session.
    const online = (await addTask({ title: 'Marina online unproven', project: 'Marina' } as never)).task.id
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${online}/start`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID, 'x-walnut-caller-unproven': '1' },
      body: JSON.stringify({ cwd: WALNUT_HOME, message: 'Online unproven marina start.', expect_reply: false }),
    })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    await vi.waitFor(async () => expect((await getSessionsForTask(online)).length).toBe(1), { timeout: 30_000 })
    // Away: the same ask, kept with the mark, run by the Mac after the drain.
    const id = newId()
    const words = 'Away unproven marina start.'
    await drain([createRecord(id, 'Marina away unproven'), askedRecord(id, { message: words, cwd: WALNUT_HOME, expect_reply: false }, { unproven: true })])
    await vi.waitFor(() => expect(startsWith(words)).toHaveLength(1), { timeout: 30_000 })
    await vi.waitFor(async () => expect((await getSessionsForTask(id)).length).toBe(1), { timeout: 20_000 })
    expect(await modeOf(online)).toBe('default')
    expect(await modeOf(id)).toBe(await modeOf(online))
    // And an unproven ask for the bypass mode is refused as online: nothing starts.
    const loose = newId()
    const looseWords = 'Away unproven bypass marina start.'
    await drain([createRecord(loose, 'Marina away loose'), askedRecord(loose, { message: looseWords, cwd: WALNUT_HOME, mode: 'bypass', expect_reply: false }, { unproven: true })])
    await new Promise((r) => setTimeout(r, 1_500))
    expect(startsWith(looseWords)).toHaveLength(0)
    expect(askedStarts()).toEqual([])
  }, 90_000)

  it('a drain inside a person\'s op call starts as the record\'s caller, never as the person', async () => {
    const id = newId()
    const words = 'Person-scoped drain marina start.'
    const loose = newId()
    const looseWords = 'Person-scoped unproven bypass marina start.'
    await _inCallerScopeForTesting({ kind: 'person' }, () => drain([
      createRecord(id, 'Marina person scope'), askedRecord(id, { message: words, cwd: WALNUT_HOME }),
      createRecord(loose, 'Marina person scope loose'), askedRecord(loose, { message: looseWords, cwd: WALNUT_HOME, mode: 'bypass', expect_reply: false }, { unproven: true }),
    ]))
    await vi.waitFor(() => expect(startsWith(words)).toHaveLength(1), { timeout: 30_000 })
    // As the session: its reply request names it (a person's start would name none).
    await vi.waitFor(async () => expect((await listAllSessionRequests()).filter((r) => r.toTaskId === id).map((r) => r.fromSessionId)).toEqual([SID]), { timeout: 20_000 })
    // As an unproven caller: bypass is refused (a person's start would have run it).
    await new Promise((r) => setTimeout(r, 1_500))
    expect(startsWith(looseWords)).toHaveLength(0)
    expect(askedStarts()).toEqual([])
  }, 90_000)

  it('an asked start whose task is not here yet waits for it, and runs once it arrives; a later ask replaces it', async () => {
    const id = newId()
    const first = 'Tidy the marina docs, the first ask.'
    const words = 'Tidy the marina docs, asked again before its create arrived.'
    await drain([askedRecord(id, { message: first, cwd: WALNUT_HOME, expect_reply: false }), askedRecord(id, { message: words, cwd: WALNUT_HOME, expect_reply: false })])
    expect(askedStarts().map((s) => s.taskId)).toEqual([id])
    expect(startsWith(words)).toHaveLength(0)
    // Its create comes later (the companion's queue, after the journal).
    await drain([createRecord(id, 'Marina docs tidy')])
    await vi.waitFor(() => expect(startsWith(words)).toHaveLength(1), { timeout: 30_000 })
    expect(startsWith(first)).toHaveLength(0)
    expect(askedStarts()).toEqual([])
  }, 90_000)
})

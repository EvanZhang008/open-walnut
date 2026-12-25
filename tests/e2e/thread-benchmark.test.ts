/**
 * The Threads benchmark on a real server (experiment threads_benchmark,
 * src/core/org/thread-benchmark.ts, routes src/web/routes/thread-benchmark-v1.ts, op
 * thread_benchmark). A lead of a made-up ferry office gets five messages of the user that each
 * open a thread; the lead merges one into another, the user closes one in the list, the lead closes
 * one quoting his words asking for it and one quoting a plain thanks of his. One run counts the day: what his messages opened,
 * the merge, both closes told apart. The read route and the op show the same row; no count asks a
 * model anything (the model read of the day was removed 2026-12-18: every door to a model is
 * watched here and must stay untouched); the clock's pass counts the node when it is due and only
 * then; with the switch off nothing is counted and nothing is written.
 * Mocked: constants; the two doors to a model are wrapped to count their calls.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-benchmark-e2e'))
/** Every ask of a model, through either door (a read of the thread check's kind, or a direct fast-model call). */
const modelAsks = vi.hoisted(() => [] as string[])
vi.mock('../../src/core/org/thread-audit-call.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/org/thread-audit-call.js')>()
  return { ...real, auditRead: async (...args: Parameters<typeof real.auditRead>) => { modelAsks.push(`auditRead:${args[0]}`); return real.auditRead(...args) } }
})
vi.mock('../../src/core/fast-model-call.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/fast-model-call.js')>()
  return { ...real, callFastModel: async (...args: Parameters<typeof real.callFastModel>) => { modelAsks.push(`callFastModel:${args[0].source}`); return real.callFastModel(...args) } }
})
// The thread check's own reads stay out of this test (its buffer of new threads would start one).
process.env.WALNUT_THREAD_BUFFER_COUNT = '100000'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { BENCH_EVERY_MS, benchNode, resetThreadBenchmarkForTests, runBenchmarkPass, startThreadBenchmark, threadBenchmarkClockRuns } from '../../src/core/org/thread-benchmark.js'
import { benchFilePath, readBench, type BenchRow } from '../../src/core/org/thread-benchmark-store.js'
import { addCounts, zeroCounts, type BenchCounts } from '../../src/core/org/thread-benchmark-rules.js'

let server: Server
let root = ''
const LEAD_SID = 'bench-lead-1'
let lead = ''
async function api<T = Record<string, any>>(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`${root}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
/**
 * A time `sec` seconds ago, never before today's UTC midnight (plus `i` ms, so the order holds): the
 * test's messages are all of one UTC day, whenever it runs (2026-12-17: run at 00:19Z, half of them
 * were yesterday's and the day's read was made twice).
 */
const recent = (sec: number, i: number) => new Date(Math.max(Date.now() - sec * 1000, new Date().setUTCHours(0, 0, 0, i))).toISOString()
const setSwitch = async (on: boolean) => expect((await api('PUT', '/api/config', { experimental: { threads_benchmark: on } })).status).toBe(200)
/** The rows of a run or a read summed over its days: the test's messages may straddle a UTC midnight. */
const summed = (rows: readonly BenchRow[]): BenchCounts => rows.map((r) => r.counts).reduce(addCounts, zeroCounts())
const fileExists = () => fs.stat(benchFilePath()).then(() => true, () => false)
/** `run` with no model asked meanwhile, by any door. */
async function noModel<T>(run: () => Promise<T>): Promise<T> {
  const before = modelAsks.length
  const out = await run()
  expect(modelAsks.slice(before), 'the Threads benchmark asked a model').toEqual([])
  return out
}

let ids: string[] = []

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  lead = (await addTask({ title: 'Ferry office VP', project: 'BenchProj', source: 'local', org_role: 'lead' } as never)).task.id
  await createSessionRecord(LEAD_SID, lead, 'BenchProj', undefined, { initialProcessStatus: 'idle' })
}, 60_000)
afterAll(async () => {
  resetThreadBenchmarkForTests()
  _resetOrgEnabledForTesting()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('the Threads benchmark', () => {
  it('counts nothing and writes nothing while its switch is off', async () => {
    const texts = ['when does the ferry timetable change', 'the ferry timetable for winter please', 'order rope for berth four', 'the crane inspection is due', 'repaint the pilot boat']
    ids = []
    for (const [i, text] of texts.entries()) ids.push((await fileThreadMessage(lead, { text, via: 'chat', at: recent(50 - i * 10, i) })).thread.id)
    expect(new Set(ids).size).toBe(5)
    const off = await api('POST', '/api/v1/thread-benchmark/run', { task: lead })
    expect(off.json).toMatchObject({ ran: false, why: 'off', rows: [] })
    expect(await runBenchmarkPass()).toEqual([])
    const read = await api('GET', '/api/v1/thread-benchmark')
    expect(read.json).toMatchObject({ on: false, days: [] })
    expect(await fileExists()).toBe(false)
  })

  it('counts a day: what his messages opened, the merge, his own close and the close he asked an agent for', async () => {
    await setSwitch(true)
    const [timetable, timetableAgain, rope, crane, boat] = ids
    const session = { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID } as const
    // The lead merges the second timetable thread into the first.
    const merged = await executeOp('thread_update', { id: timetableAgain, merge_into: timetable }, session)
    expect(merged.ok, JSON.stringify(merged)).toBe(true)
    // He closes one in the list himself (nothing answered there yet, so it is no Acknowledge).
    const his = await api('PATCH', `/api/v1/tasks/${lead}/threads/${rope}`, { close: 'dropped' })
    expect(his.status, JSON.stringify(his.json)).toBe(200)
    // He asks for another to be closed, in words on it; the lead closes it quoting them (a node's close names its TL;DR).
    await fileThreadMessage(lead, { text: 'the inspection passed, close this thread', via: 'follow-up', threadId: crane, at: new Date().toISOString() })
    const asked = await api('PATCH', `/api/v1/tasks/${lead}/threads/${crane}`, { close: 'acked', user_words: 'the inspection passed, close this thread', latest: 'Crane inspection: passed.' }, LEAD_SID)
    expect(asked.status, JSON.stringify(asked.json)).toBe(200)
    // On a third he only reacts; the lead closes it quoting that reaction: no request of his.
    await fileThreadMessage(lead, { text: 'looks good, thanks', via: 'follow-up', threadId: boat, at: new Date().toISOString() })
    const reacted = await api('PATCH', `/api/v1/tasks/${lead}/threads/${boat}`, { close: 'acked', user_words: 'looks good, thanks', latest: 'Pilot boat: done, he likes the colour.' }, LEAD_SID)
    expect(reacted.status, JSON.stringify(reacted.json)).toBe(200)
    const stored = (await readThreads(lead)).threads
    const craneNow = stored.find((t) => t.id === crane)
    // The close keeps which message of his it quoted and where, never the words or a verdict about them.
    expect(craneNow?.closed).toMatchObject({ onHisWord: true, quoted: { message: craneNow?.messages.at(-1)?.id, from: 0, to: 'the inspection passed, close this thread'.length } })
    expect(stored.find((t) => t.id === boat)?.closed).toMatchObject({ onHisWord: true, quoted: { message: stored.find((t) => t.id === boat)?.messages.at(-1)?.id } })
    expect(stored.find((t) => t.id === rope)?.closed).toMatchObject({ by: 'human' })
    expect(stored.find((t) => t.id === rope)?.closed?.quoted).toBeUndefined()

    const run = await noModel(() => api<{ ran: boolean; rows: Array<{ date: string; row: BenchRow }> }>('POST', '/api/v1/thread-benchmark/run', { task: lead }))
    expect(run.status).toBe(200)
    expect(run.json.ran).toBe(true)
    const counts = summed(run.json.rows.map((r) => r.row))
    // Five chat messages and the two follow-ups; five threads opened, one merged by the lead's session within the minute, four of their own.
    expect(counts).toMatchObject({ messages: 7, opened: 5, merged: 1, mergedFast: 1, kept: 4, nodeOpened: 0, splits: 0, hisMerges: 0, agentMerges: 1, walnutMerges: 0, sessionMerges: 1, chatOpened: 0, chatJoins: 0 })
    // His own close, the close he asked the agent for, and the close the agent made on his reaction: three classes.
    expect(counts.closed).toMatchObject({ himself: 1, asked: 1, his_word: 1, walnut: 0, node: 0, reacted: 0 })
    const newest = run.json.rows[0].row
    expect(newest.open).toMatchObject({ total: 1 })
    // Counts only: no model read on a row, no count of model calls in the answer.
    expect(run.json.rows.every((r) => r.row.read === undefined)).toBe(true)
    expect(run.json).not.toHaveProperty('calls')
  })

  it('shows the same rows on the read route and the op, and holds only numbers and ids', async () => {
    const read = await api<{ on: boolean; days: Array<{ date: string; totals: { counts: BenchCounts; verdict: string }; nodes: Record<string, BenchRow> }>; totals: { counts: BenchCounts; verdict: string } }>('GET', `/api/v1/thread-benchmark?task=${lead}&days=2`)
    expect(read.status).toBe(200)
    expect(read.json.on).toBe(true)
    expect(read.json.totals.counts).toMatchObject({ messages: 7, opened: 5, merged: 1, kept: 4 })
    expect(read.json.totals).not.toHaveProperty('read')
    expect(read.json.days.every((d) => Object.keys(d.nodes).join() === lead)).toBe(true)
    // None of his words is in the file.
    const text = await fs.readFile(benchFilePath(), 'utf-8')
    for (const words of ['ferry timetable', 'order rope', 'crane inspection', 'pilot boat', 'close this thread', 'looks good']) expect(text).not.toContain(words)
    const op = await executeOp('thread_benchmark', { task: lead, days: 2 }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })
    expect(op.ok, JSON.stringify(op)).toBe(true)
    const outcome = JSON.stringify(op)
    expect(outcome).toContain('his 7 message(s) opened 5 thread(s); 1 (20%) were merged into another')
    expect(outcome).toContain('1 by him in the list, 1 by an agent he asked, 1 by an agent on his word otherwise')
    expect(outcome).toContain('Merges made: 0 by him in the list, 1 by an agent or Walnut (0 by Walnut, 1 by a session)')
    expect(outcome).not.toMatch(/model read/i)
    expect((await api('GET', '/api/v1/thread-benchmark?days=0')).status).toBe(400)
    expect((await api('POST', '/api/v1/thread-benchmark/run', {})).status).toBe(400)
  })

  it('asks no model however the day changes, and a day is final once its late merges had time to land', async () => {
    // A row an older release wrote (a model's read of the day, the retired thread check's day): kept as written when it is counted again.
    const today = new Date().toISOString().slice(0, 10)
    const raw = JSON.parse(await fs.readFile(benchFilePath(), 'utf-8'))
    expect(raw.days[today]?.[lead], 'today\'s row').toBeTruthy()
    raw.days[today][lead] = { ...raw.days[today][lead], read: { repeats: 1, reasons: ['two timetable threads'] }, audit: { found: 2, repeat: 1, fixed: 0 } }
    await fs.writeFile(benchFilePath(), JSON.stringify(raw))
    await fileThreadMessage(lead, { text: 'add a lamp to the east pier', via: 'chat', at: new Date().toISOString() })
    const changed = await noModel(() => benchNode(lead))
    expect(changed.ran).toBe(true)
    const again = changed.rows.find((r) => r.date === today)?.row
    expect(again?.read).toEqual({ repeats: 1, reasons: ['two timetable threads'] })
    expect(again?.audit).toEqual({ found: 2, repeat: 1, fixed: 0 })
    expect(summed(changed.rows.map((r) => r.row)).messages).toBe(8)
    expect(changed.rows[0].row.final).toBeUndefined()
    // Two days on, today's row is final: no wait for a read that never comes.
    const later = await noModel(() => benchNode(lead, { now: Date.now() + 2 * 24 * 3_600_000, write: false }))
    const todays = later.rows.find((r) => r.date === changed.rows[0].date)
    expect(todays?.row.final).toBe(true)
    expect(Object.keys(later)).not.toContain('calls')
  })

  it('is counted by the clock only when its six hours are up, and the clock stops with its handle', async () => {
    resetThreadBenchmarkForTests()
    // Counted a moment ago by the run: not due.
    expect(await runBenchmarkPass()).toEqual([])
    const later = Date.now() + BENCH_EVERY_MS + 60_000
    expect(await noModel(() => runBenchmarkPass(later))).toEqual([lead])
    // Tried at `later`: not again right after.
    expect(await runBenchmarkPass(later + 60_000)).toEqual([])
    const file = await readBench()
    expect(Object.values(file.days).some((nodes) => nodes[lead]?.at === new Date(later).toISOString())).toBe(true)
    // The server under test started none (the test's server is no ephemeral one, so it did): a handle stops only its own clock.
    const mine = startThreadBenchmark()
    expect(threadBenchmarkClockRuns()).toBe(true)
    const other = startThreadBenchmark()
    mine.stop()
    expect(threadBenchmarkClockRuns()).toBe(true)
    other.stop()
    expect(threadBenchmarkClockRuns()).toBe(false)
    expect(startThreadBenchmark({ ephemeral: true }).stop).toBeTypeOf('function')
    expect(threadBenchmarkClockRuns()).toBe(false)
  })

  it('stops counting when the switch goes off again', async () => {
    await setSwitch(false)
    resetThreadBenchmarkForTests()
    expect(await runBenchmarkPass(Date.now() + 3 * BENCH_EVERY_MS)).toEqual([])
    expect((await api('POST', '/api/v1/thread-benchmark/run', { task: lead })).json).toMatchObject({ ran: false, why: 'off' })
    // The rows already kept still read.
    expect((await api<{ on: boolean; days: unknown[] }>('GET', '/api/v1/thread-benchmark?days=2')).json).toMatchObject({ on: false })
  })
})

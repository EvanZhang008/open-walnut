/**
 * The Threads benchmark on a real server (experiment threads_benchmark,
 * src/core/org/thread-benchmark.ts, routes src/web/routes/thread-benchmark-v1.ts, op
 * thread_benchmark). A lead of a made-up ferry office gets five messages of the user that each
 * open a thread; the lead merges one into another, the user closes one in the list, the lead closes
 * one quoting his words asking for it and one quoting a plain thanks of his. One run counts the day: what his messages opened,
 * the merge, both closes told apart, and the model's read (an injected answer) of the threads that
 * stayed. The read route and the op show the same row; a second run with nothing changed makes no
 * model call; the clock's pass counts the node when it is due and only then; with the switch off
 * nothing is counted and nothing is written.
 * Mocked: constants and the model (the read seam).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-benchmark-e2e'))
// The thread check's own reads stay out of this test (its buffer of new threads would start one).
process.env.WALNUT_THREAD_BUFFER_COUNT = '100000'

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/index.js'
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { BENCH_EVERY_MS, benchNode, resetThreadBenchmarkForTests, runBenchmarkPass, setBenchReadOverride, startThreadBenchmark, threadBenchmarkClockRuns } from '../../src/core/org/thread-benchmark.js'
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

let reads: string[] = []
let ids: string[] = []

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  lead = (await addTask({ title: 'Ferry office VP', project: 'BenchProj', source: 'local', org_role: 'lead' } as never)).task.id
  await createSessionRecord(LEAD_SID, lead, 'BenchProj', undefined, { initialProcessStatus: 'idle' })
  // T1 is the thread with the most of his messages that day: the one the close words went to.
  setBenchReadOverride(async (input) => { reads.push(input); return 'T1: OK\nT2: SAME T1 - both about the ferry timetable\nT3: OK' })
}, 60_000)
afterAll(async () => {
  setBenchReadOverride(null)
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
    expect(reads).toEqual([])
  })

  it('counts a day: what his messages opened, the merge, his own close and the close he asked an agent for', async () => {
    await setSwitch(true)
    const [timetable, timetableAgain, rope, crane, boat] = ids
    const session = { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID } as const
    // The lead merges the second timetable thread into the first.
    const merged = await executeOp('thread_update', { id: timetableAgain, merge_into: timetable }, session)
    expect(merged.ok, JSON.stringify(merged)).toBe(true)
    // He closes one in the list himself.
    const his = await api('PATCH', `/api/v1/tasks/${lead}/threads/${rope}`, { close: 'acked' })
    expect(his.status, JSON.stringify(his.json)).toBe(200)
    // He asks for another to be closed, in words on it; the lead closes it quoting them.
    await fileThreadMessage(lead, { text: 'the inspection passed, close this thread', via: 'follow-up', threadId: crane, at: new Date().toISOString() })
    const asked = await api('PATCH', `/api/v1/tasks/${lead}/threads/${crane}`, { close: 'acked', user_words: 'the inspection passed, close this thread' }, LEAD_SID)
    expect(asked.status, JSON.stringify(asked.json)).toBe(200)
    // On a third he only reacts; the lead closes it quoting that reaction: no request of his.
    await fileThreadMessage(lead, { text: 'looks good, thanks', via: 'follow-up', threadId: boat, at: new Date().toISOString() })
    const reacted = await api('PATCH', `/api/v1/tasks/${lead}/threads/${boat}`, { close: 'acked', user_words: 'looks good, thanks' }, LEAD_SID)
    expect(reacted.status, JSON.stringify(reacted.json)).toBe(200)
    const stored = (await readThreads(lead)).threads
    const craneNow = stored.find((t) => t.id === crane)
    // The close keeps which message of his it quoted and where, never the words or a verdict about them.
    expect(craneNow?.closed).toMatchObject({ onHisWord: true, quoted: { message: craneNow?.messages.at(-1)?.id, from: 0, to: 'the inspection passed, close this thread'.length } })
    expect(stored.find((t) => t.id === boat)?.closed).toMatchObject({ onHisWord: true, quoted: { message: stored.find((t) => t.id === boat)?.messages.at(-1)?.id } })
    expect(stored.find((t) => t.id === rope)?.closed).toMatchObject({ by: 'human' })
    expect(stored.find((t) => t.id === rope)?.closed?.quoted).toBeUndefined()

    const run = await api<{ ran: boolean; rows: Array<{ date: string; row: BenchRow }>; calls: number }>('POST', '/api/v1/thread-benchmark/run', { task: lead })
    expect(run.status).toBe(200)
    expect(run.json.ran).toBe(true)
    const counts = summed(run.json.rows.map((r) => r.row))
    // Five chat messages and the two follow-ups; five threads opened, one merged by the lead within the minute, four of their own.
    expect(counts).toMatchObject({ messages: 7, opened: 5, merged: 1, mergedFast: 1, kept: 4, nodeOpened: 0, splits: 0, hisMerges: 0, agentMerges: 1 })
    // His own close, the close he asked the agent for, and the close the agent made on his reaction: three classes.
    expect(counts.closed).toMatchObject({ himself: 1, asked: 1, his_word: 1, walnut: 0, node: 0, reacted: 0 })
    // The model read the threads his messages are on (the merged one's words are on the thread it went into).
    expect(run.json.calls).toBeGreaterThanOrEqual(1)
    expect(reads.length).toBe(run.json.calls)
    expect(reads[0]).toContain('ferry timetable')
    expect(reads[0]).toMatch(/^<<[0-9a-f]{16}>>\n/)
    const newest = run.json.rows[0].row
    expect(newest.open).toMatchObject({ total: 1 })
    expect(run.json.rows.some((r) => r.row.read?.same === 1 && r.row.read.notes.some((n) => n.includes('same matter as') && n.includes('both about the ferry timetable')))).toBe(true)
  })

  it('shows the same rows on the read route and the op, and holds only numbers, ids and the model\'s reasons', async () => {
    const read = await api<{ on: boolean; days: Array<{ date: string; totals: { counts: BenchCounts; verdict: string }; nodes: Record<string, BenchRow> }>; totals: { counts: BenchCounts; verdict: string; read: { same: number } } }>('GET', `/api/v1/thread-benchmark?task=${lead}&days=2`)
    expect(read.status).toBe(200)
    expect(read.json.on).toBe(true)
    expect(read.json.totals.counts).toMatchObject({ messages: 7, opened: 5, merged: 1, kept: 4 })
    expect(read.json.totals.read.same).toBe(1)
    expect(read.json.days.every((d) => Object.keys(d.nodes).join() === lead)).toBe(true)
    // None of his words is in the file: only the model's reason, which the test gave.
    const text = await fs.readFile(benchFilePath(), 'utf-8')
    for (const words of ['order rope', 'crane inspection', 'pilot boat', 'close this thread', 'looks good']) expect(text).not.toContain(words)
    const op = await executeOp('thread_benchmark', { task: lead, days: 2 }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })
    expect(op.ok, JSON.stringify(op)).toBe(true)
    const outcome = JSON.stringify(op)
    expect(outcome).toContain('his 7 message(s) opened 5 thread(s); 1 (20%) were merged into another')
    expect(outcome).toContain('1 by him in the list, 1 by an agent he asked, 1 by an agent on his word otherwise')
    expect(outcome).toContain('Merges made: 0 by him in the list, 1 by an agent or Walnut')
    expect((await api('GET', '/api/v1/thread-benchmark?days=0')).status).toBe(400)
    expect((await api('POST', '/api/v1/thread-benchmark/run', {})).status).toBe(400)
  })

  it('makes no second model call for a day whose threads read the same, and one more when they changed', async () => {
    const before = reads.length
    const again = await api<{ ran: boolean; calls: number }>('POST', '/api/v1/thread-benchmark/run', { task: lead })
    expect(again.json).toMatchObject({ ran: true, calls: 0 })
    expect(reads.length).toBe(before)
    await fileThreadMessage(lead, { text: 'add a lamp to the east pier', via: 'chat', at: new Date().toISOString() })
    const changed = await api<{ ran: boolean; calls: number; rows: Array<{ row: BenchRow }> }>('POST', '/api/v1/thread-benchmark/run', { task: lead })
    expect(changed.json.ran).toBe(true)
    expect(changed.json.calls).toBeGreaterThanOrEqual(1)
    expect(summed(changed.json.rows.map((r) => r.row)).messages).toBe(8)
    expect(changed.json.rows[0].row.read?.stale).toBeUndefined()
  })

  it('keeps the older read as stale, out of the numbers, when the threads changed and no answer came', async () => {
    const answers = async (input: string) => { reads.push(input); return 'T1: OK\nT2: SAME T1 - both about the ferry timetable\nT3: OK' }
    setBenchReadOverride(async () => { throw new Error('the model is away') })
    await fileThreadMessage(lead, { text: 'check the fog horn on the west pier', via: 'chat', at: new Date().toISOString() })
    const away = await api<{ ran: boolean; calls: number; rows: Array<{ row: BenchRow }> }>('POST', '/api/v1/thread-benchmark/run', { task: lead })
    expect(away.json.ran).toBe(true)
    expect(away.json.rows[0].row.read).toMatchObject({ stale: true, same: 1 })
    expect(away.json.rows[0].row.final).toBeUndefined()
    const shown = await api<{ totals: { read: { threads: number; same: number } } }>('GET', `/api/v1/thread-benchmark?task=${lead}&days=1`)
    expect(shown.json.totals.read).toMatchObject({ threads: 0, same: 0 })
    // The model is back: the same threads are read now, and the read counts again.
    setBenchReadOverride(answers)
    const back = await api<{ calls: number; rows: Array<{ row: BenchRow }> }>('POST', '/api/v1/thread-benchmark/run', { task: lead })
    expect(back.json.calls).toBeGreaterThanOrEqual(1)
    expect(back.json.rows[0].row.read?.stale).toBeUndefined()
    expect(back.json.rows[0].row.read?.same).toBe(1)
  })

  it('keeps an answer it could not read, an empty one too, as failed, and asks again only after six hours', async () => {
    const answers = async (input: string) => { reads.push(input); return 'T1: OK\nT2: SAME T1 - both about the ferry timetable\nT3: OK' }
    let asked = 0
    // The model spent its whole cap thinking: an empty text reads as nothing.
    setBenchReadOverride(async () => { asked++; return '  \n' })
    await fileThreadMessage(lead, { text: 'the gangway rail is loose', via: 'chat', at: new Date().toISOString() })
    const empty = await benchNode(lead)
    expect(empty.rows[0].row.read).toMatchObject({ failed: true, threads: 0 })
    // A day that lacks its read is not final yet.
    expect(empty.rows[0].row.final).toBeUndefined()
    expect(asked).toBe(1)
    // Not asked again at the next run, nor a minute short of six hours on, whatever the model would say.
    setBenchReadOverride(async () => { asked++; return 'I would rather not say.' })
    await benchNode(lead)
    expect((await benchNode(lead, { now: Date.now() + BENCH_EVERY_MS - 60_000, write: false })).calls).toBe(0)
    expect(asked).toBe(1)
    // Six hours on with no answer at all: asked once, still failed.
    setBenchReadOverride(async () => { asked++; throw new Error('the model is away') })
    const away = await benchNode(lead, { now: Date.now() + BENCH_EVERY_MS + 60_000, write: false })
    expect(asked).toBe(2)
    expect(away.rows.some((r) => r.row.read?.failed)).toBe(true)
    // Six hours on with an answer: read, and it counts again.
    setBenchReadOverride(answers)
    const later = await benchNode(lead, { now: Date.now() + BENCH_EVERY_MS + 60_000, write: false })
    expect(later.calls).toBeGreaterThanOrEqual(1)
    expect(later.rows.find((r) => r.row.read && !r.row.read.failed)?.row.read?.same).toBe(1)
  })

  it('is counted by the clock only when its six hours are up, and the clock stops with its handle', async () => {
    resetThreadBenchmarkForTests()
    // Counted a moment ago by the run: not due.
    expect(await runBenchmarkPass()).toEqual([])
    const later = Date.now() + BENCH_EVERY_MS + 60_000
    expect(await runBenchmarkPass(later)).toEqual([lead])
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

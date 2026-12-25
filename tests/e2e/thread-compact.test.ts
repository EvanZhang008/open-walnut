/**
 * Compact on a real server (experiment threads_compact, core/org/thread-compact-run.ts and its
 * routes): several replies of a node he has not read, on one thread, become one combined reply.
 *
 *   - the run compacts a thread with 2 and with 3 unread replies; nothing is marked read and no field
 *     a list sorts by moves; the list keeps its order;
 *   - Undo gives the stored thread back but for one field: `compact` stays as the memory of the Undo
 *     (no words, `undone`), so Walnut's own run leaves those replies alone; an Undo that names
 *     another record than the stored one changes nothing (409 `stale`);
 *   - the model's words are used when they pass the check, and replaced by the newest reply when
 *     they drop one of its paths; a session caller is taken like a person, and recorded;
 *   - a reply filed after the record is not a part of it; asked again, it is combined in;
 *   - his Acknowledge of the parts (the normal PATCH `ack_answers`) reads them, and the record no
 *     longer holds; his Acknowledge of the NEWEST part alone ends it too, the older ones still unread;
 *   - the record survives the SQLite round trip and a server restart;
 *   - a merge keeps the kept thread's record and drops the moving thread's; a split leaves the
 *     record where it was, with one part fewer (not drawn once the part that left was the newest);
 *   - by itself: at 3 unread replies and not at 2, once for a burst;
 *   - switch off: the routes answer 409, nothing runs by itself, and a stored record is not drawn.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-compact'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { sharedAnswers } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsSqliteOn, useThreadsDb } from '../../src/core/org/threads-backend.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { compactDrawn, compactHolds, compactParts, liveParts, partRef, withoutCompact, type CompactThread } from '../../src/core/org/thread-compact.js'
import { compactOn, resetCompactRunForTests } from '../../src/core/org/thread-compact-run.js'
import { compactAutoRuns, compactSoonWaiting, resetCompactAutoForTests, runCompactSoon, setCompactAutoWaitsForTests } from '../../src/core/org/thread-compact-auto.js'

// The real switch of the Threads database: a forced run of the suites must not decide the round trip below.
delete process.env.WALNUT_THREADS_SQLITE
delete process.env.WALNUT_THREADS_EXPORT_MS

let base = ''
let leadId = ''
const T0 = Date.now() - 6 * 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const id = (n: string) => `th-0000000c${n}`
const TWO = id('0a02'), THREE = id('0a03'), KEEP = id('0a04'), INTO = id('0a05'), FROM = id('0a06'), SPLIT = id('0a07'), A2 = id('0a08'), A3 = id('0a09'), OFF = id('0a0a'), NEWEST = id('0a0b')
const PATH_REPLY = 'Fixed: the pump now starts 10 minutes after the heater. The log is in /garden/logs/heater.txt.'

/** His message `n` of thread `t` (asked at minute `min`), with the node's answer one minute later, or none. */
const q = (t: string, n: number, min: number, asked: string, said?: string) => ({
  id: `tm-${t.slice(-4)}00000${n}`, at: at(min), text: asked, via: 'chat', readsNothing: true,
  ...(said ? { answer: { text: said, at: at(min + 1), part: true } } : {}),
})
const thread = (tid: string, title: string, messages: unknown[]): OrgThread => ({
  id: tid, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(200), by: 'task:lead', messages,
}) as unknown as OrgThread

const SEED: OrgThread[] = [
  thread(TWO, 'Greenhouse heater trips at night', [
    q(TWO, 1, 10, 'Why does the heater trip at night?', 'It trips at about 3 am. I think the old thermostat is at fault.'),
    q(TWO, 2, 20, 'Is it fixed?', PATH_REPLY),
  ]),
  thread(THREE, 'Compost bins', [
    q(THREE, 1, 10, 'Are the compost bins turned?', 'The left bin is turned.'),
    q(THREE, 2, 20, 'And the right one?', 'Correction: neither bin was turned, the fork was missing.'),
    q(THREE, 3, 30, 'Is it done now?', 'Both bins are turned now, 40 minutes of work.'),
    q(THREE, 4, 40, 'When do we spread it?'),
    q(THREE, 5, 50, 'Do we need a third bin?'),
  ]),
  thread(KEEP, 'Seed order', [
    q(KEEP, 1, 10, 'Are the bean seeds ordered?', 'Ordered: 3 packets of runner beans.'),
    q(KEEP, 2, 20, 'And the peas?', 'Ordered too: 2 packets of peas.'),
    q(KEEP, 3, 30, 'When do they come?', 'They come on Friday.'),
  ]),
  thread(INTO, 'North bed', [
    q(INTO, 1, 10, 'Is the north bed dug?', 'Half of it is dug.'),
    q(INTO, 2, 20, 'And the rest?', 'All of it is dug now.'),
    q(INTO, 3, 30, 'Is it mulched?', 'Mulched with straw.'),
  ]),
  thread(FROM, 'North bed stakes', [
    q(FROM, 1, 12, 'Are the stakes in?', 'Six stakes are in.'),
    q(FROM, 2, 22, 'Are they tied?', 'All six are tied.'),
  ]),
  thread(SPLIT, 'Water butt', [
    q(SPLIT, 1, 10, 'Is the water butt full?', 'It is half full.'),
    q(SPLIT, 2, 20, 'Does the tap leak?', 'The tap drips; a washer is ordered.'),
    q(SPLIT, 3, 30, 'What about the hedge?', 'The hedge is cut.'),
  ]),
  thread(A2, 'Tool shed', [
    q(A2, 1, 10, 'Is the shed tidy?', 'The shed is swept.'),
    q(A2, 2, 20, 'Is the lock oiled?'),
  ]),
  thread(A3, 'Rose bed', [
    q(A3, 1, 10, 'Are the roses pruned?', 'The front roses are pruned.'),
    q(A3, 2, 20, 'And the back ones?', 'The back roses are pruned too.'),
    q(A3, 3, 30, 'Are they fed?'),
    q(A3, 4, 40, 'Are they mulched?'),
    q(A3, 5, 50, 'Are they deadheaded?'),
  ]),
  thread(NEWEST, 'Apple trees', [
    q(NEWEST, 1, 10, 'Are the apple trees pruned?', 'The two old trees are pruned.'),
    q(NEWEST, 2, 20, 'And the young one?', 'The young tree is pruned too.'),
    q(NEWEST, 3, 30, 'Are they sprayed?', 'All three are sprayed with 5 l of wash.'),
  ]),
  thread(OFF, 'Pond', [
    q(OFF, 1, 10, 'Is the pond net on?', 'The net is on.'),
    q(OFF, 2, 20, 'Is the pump clean?', 'The pump is clean.'),
    q(OFF, 3, 30, 'Are the lilies split?'),
    q(OFF, 4, 40, 'Is the liner sound?'),
  ]),
]

async function config(flags: Record<string, boolean>): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: flags }) })
  expect(put.status).toBe(200)
}
async function switches(on: boolean, compact = on): Promise<void> {
  await config({ threads_reply_is_card: on, threads_reply_tag: on, threads_one_matter: on, threads_card_boxes: on, threads_compact: compact })
  await vi.waitFor(async () => { expect(replyIsCardNow()).toBe(on); expect(await compactOn()).toBe(on && compact) }, { timeout: 5000 })
}

const post = (route: 'run' | 'undo', body: object, headers: Record<string, string> = {}) =>
  fetch(`${base}/api/v1/org/threads-compact/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const run = async (threadId?: string, headers: Record<string, string> = {}) => {
  const res = await post('run', { node: leadId, ...(threadId ? { thread: threadId } : {}) }, headers)
  expect(res.status).toBe(200)
  return (await res.json()) as { compacted: Array<{ thread: string; title: string; parts: number; model: boolean; at: string }>; skipped: Array<{ thread: string; why: string }> }
}
/** One `compacted` row as a run answers it: with the `at` of the record it wrote. */
const row = (thread: string, title: string, parts: number, model: boolean) => ({ thread, title, parts, model, at: expect.any(String) })
/** A session's call: taken like a person's, but for a compact he undid. */
const SESSION = { 'x-walnut-caller-sid': 'sess-garden-0001' }
/** The thread as stored (no read projection). */
const stored = async (tid: string): Promise<OrgThread> => (await store.readThreads(leadId)).threads.find((t) => t.id === tid)!
const view = (t: OrgThread) => t as unknown as CompactThread
const sharedNow = async () => sharedAnswers((await store.readThreads(leadId)).threads)
/** The unread replies of a thread as a record names them: what each Acknowledge sends, and the mark of its words. */
const refs = (t: OrgThread) => compactParts(view(t), new Set(), Date.now()).map(partRef)
const served = async (tid: string): Promise<OrgThread> => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads/${tid}`)).json()) as { thread: OrgThread }).thread
const listed = async (): Promise<string[]> => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads`)).json()) as { threads: OrgThread[] }).threads.map((t) => t.id)
const answer = (messageId: string, text: string) => store.setThreadAnswers(leadId, new Map([[messageId, { text, at: new Date().toISOString() }]]))
const mid = (t: string, n: number) => `tm-${t.slice(-4)}00000${n}`

beforeAll(async () => {
  leadId = (await ensureProjectLead('Allotment')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: SEED }))
  // No run by itself until the test of it: an armed wait never comes due.
  setCompactAutoWaitsForTests({ soon: 3_600_000, floor: 3_600_000 })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await switches(true)
}, 60_000)

afterAll(async () => {
  setAuditReadOverride('compact', null)
  setCompactAutoWaitsForTests(null)
  resetCompactAutoForTests()
  resetCompactRunForTests()
  await config({ threads_sqlite: false }).catch(() => {})
  await switches(false).catch(() => {})
  await stopServer()
})

describe('compact when he asks', () => {
  it('a thread with 2 and one with 3 unread replies are combined; nothing is marked read, no list field moves, the list keeps its order', async () => {
    // Numbered first, as every thread is at its first write, so the run's own write is all that differs.
    await store.writeThreadsFor(leadId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t })) }, out: null }))
    const before = { two: await stored(TWO), three: await stored(THREE) }
    const order = await listed()
    const two = await run(TWO)
    expect(two).toEqual({ compacted: [row(TWO, 'Greenhouse heater trips at night', 2, false)], skipped: [] })
    const three = await run(THREE)
    expect(three.compacted).toEqual([row(THREE, 'Compost bins', 3, false)])
    // Each row names the record it wrote: what an Undo of exactly this compact sends.
    expect(two.compacted[0]!.at).toBe((await stored(TWO)).compact!.at)
    expect(three.compacted[0]!.at).toBe((await stored(THREE)).compact!.at)

    for (const [tid, was] of [[TWO, before.two], [THREE, before.three]] as const) {
      const now = await stored(tid)
      // The record: exactly the unread replies, named as the page's Acknowledge names them; by him; no model here, so the newest reply's words.
      expect(now.compact!.parts).toEqual(refs(was))
      expect(now.compact!.by).toBe('human')
      expect(now.compact!.auto).toBeUndefined()
      expect(now.compact!.text).toBe(was.messages.filter((m) => m.answer).at(-1)!.answer!.text)
      // Nothing else changed: no read mark, no state, no time, no writer. The thread but its record is the thread before.
      expect(withoutCompact(now)).toEqual(was)
      expect(now.messages.map((m) => m.readAt)).toEqual(was.messages.map(() => undefined))
      for (const k of ['known', 'ackedAt', 'state', 'closed', 'updatedAt', 'createdAt', 'reactedAt', 'by', 'entered'] as const) expect((now as unknown as Record<string, unknown>)[k], k).toEqual((was as unknown as Record<string, unknown>)[k])
      // Still unread: every part is still a reply he has to read, and the record holds.
      expect(refs(now)).toEqual(refs(was))
      expect(compactHolds(view(now), await sharedNow(), Date.now())).toBe(true)
      // The page and the phone get the field on the thread they read.
      expect((await served(tid)).compact).toEqual(now.compact)
    }
    expect(await listed()).toEqual(order)
  })

  it('asked again with nothing new: nothing to do, and the record is not rewritten', async () => {
    const was = (await stored(THREE)).compact
    expect(await run(THREE)).toEqual({ compacted: [], skipped: [{ thread: THREE, why: 'compacted' }] })
    expect((await stored(THREE)).compact).toEqual(was)
  })

  it('an Undo that names another record than the stored one changes nothing; a time that is none is refused', async () => {
    const withRecord = await stored(THREE)
    // A page that still shows an older record (Walnut combined more replies since) presses Undo.
    const stale = await post('undo', { node: leadId, thread: THREE, at: at(1) })
    expect(stale.status).toBe(409)
    expect(((await stale.json()) as { error?: { code?: string } }).error).toMatchObject({ code: 'stale' })
    expect((await post('undo', { node: leadId, thread: THREE, at: 'the old one' })).status).toBe(400)
    expect(await stored(THREE)).toEqual(withRecord)
  })

  it('Undo gives the stored thread back but for its `compact`, now the memory of the Undo; a second Undo has nothing to take', async () => {
    const withRecord = await stored(THREE)
    const res = await post('undo', { node: leadId, thread: THREE, at: withRecord.compact!.at })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ undone: true })
    const now = await stored(THREE)
    // The one field that differs from the thread before the compact: `compact`, with no words and `undone`.
    expect(now.compact).toEqual({ text: '', parts: withRecord.compact!.parts, at: expect.any(String), by: 'human', undone: true })
    expect(withoutCompact(now)).toEqual(withoutCompact(withRecord))
    // Nothing is drawn of it: the replies are separate again, and still unread.
    expect(compactDrawn(view(now), await sharedNow(), Date.now(), true)).toBeNull()
    expect(refs(now)).toEqual(withRecord.compact!.parts)
    expect((await served(THREE)).compact).toEqual(now.compact)
    expect(await (await post('undo', { node: leadId, thread: THREE })).json()).toEqual({ undone: false })
    expect(await (await post('undo', { node: leadId, thread: THREE, at: withRecord.compact!.at })).json()).toEqual({ undone: false })
  })

  it('after his Undo a session\'s ask for the thread leaves its replies apart; his own ask combines them, with the model\'s words when they keep the newest reply\'s facts', async () => {
    const inputs: string[] = []
    const words = 'Both bins are turned now, 40 minutes of work.\n\nBefore that: neither was turned because the fork was missing; the first report that the left bin was turned was wrong.'
    setAuditReadOverride('compact', async (input) => { inputs.push(input); return words })
    // He undid this thread's compact above. A session is not refused, and combines nothing: no model is asked.
    const undid = (await stored(THREE)).compact
    expect(await run(THREE, SESSION)).toEqual({ compacted: [], skipped: [{ thread: THREE, why: 'undone' }] })
    expect(inputs).toHaveLength(0)
    expect((await stored(THREE)).compact).toEqual(undid)
    // His own ask from the thread's menu goes over his Undo.
    const out = await run(THREE)
    expect(out.compacted).toEqual([row(THREE, 'Compost bins', 3, true)])
    const now = await stored(THREE)
    expect(now.compact).toMatchObject({ text: words, model: true, by: 'human' })
    expect(now.compact!.undone).toBeUndefined()
    // One read for the one thread, holding its subject and every reply.
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toContain('Subject: Compost bins')
    for (const said of ['The left bin is turned.', 'Correction: neither bin was turned, the fork was missing.', 'Both bins are turned now, 40 minutes of work.']) expect(inputs[0]).toContain(said)
  })

  it('words that drop a path of the newest reply are replaced by that reply, whole', async () => {
    expect(await (await post('undo', { node: leadId, thread: TWO })).json()).toEqual({ undone: true })
    let reads = 0
    setAuditReadOverride('compact', async () => { reads++; return 'Fixed: the pump now starts 10 minutes after the heater. It first looked like the thermostat.' })
    expect((await run(TWO)).compacted).toEqual([row(TWO, 'Greenhouse heater trips at night', 2, false)])
    // Told the path it lost, the second read drops it again: the newest reply stands in.
    expect(reads).toBe(2)
    expect((await stored(TWO)).compact).toMatchObject({ text: PATH_REPLY, model: false })
  })

  it('words that drop a fact get a second read told it as written; words that then keep it are taken', async () => {
    expect(await (await post('undo', { node: leadId, thread: TWO })).json()).toEqual({ undone: true })
    const inputs: string[] = []
    const kept = 'Fixed: the pump now starts 10 minutes after the heater (it first looked like the thermostat); the log is in /garden/logs/heater.txt.'
    setAuditReadOverride('compact', async (input) => { inputs.push(input); return inputs.length === 1 ? 'Fixed: the pump now starts 10 minutes after the heater.' : kept })
    expect((await run(TWO)).compacted).toEqual([row(TWO, 'Greenhouse heater trips at night', 2, true)])
    expect((await stored(TWO)).compact).toMatchObject({ text: kept, model: true })
    expect(inputs).toHaveLength(2)
    expect(inputs[1]).toContain('It left out these facts of the newest reply')
    expect(inputs[1]).toContain('\n/garden/logs/heater.txt\n')
  })

  it('a reply filed after the record is not a part of it; asked again, it is combined in', async () => {
    const record = (await stored(THREE)).compact!
    await answer(mid(THREE, 4), 'We spread it in March, 2 weeks before planting.')
    const now = await stored(THREE)
    // The record is as it was, and names three; the thread has four unread replies.
    expect(now.compact).toEqual(record)
    expect(refs(now)).toHaveLength(4)
    expect(liveParts(view(now), await sharedNow(), Date.now())).toEqual(record.parts)
    expect(refs(now).at(-1)!.id).toBe(mid(THREE, 4))
    expect(record.parts.some((p) => p.id === mid(THREE, 4))).toBe(false)
    // He asks again: one combined reply and one new one are two, so they become one.
    setAuditReadOverride('compact', async () => 'We spread it in March, 2 weeks before planting. Both bins are turned.')
    expect((await run(THREE)).compacted).toEqual([row(THREE, 'Compost bins', 4, true)])
    expect((await stored(THREE)).compact!.parts).toEqual(refs(now))
  })

  it('his Acknowledge of the parts reads them, through the normal thread write; the record then no longer holds', async () => {
    const before = await stored(THREE)
    const parts = before.compact!.parts
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${THREE}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack_answers: parts }) })
    expect(res.status).toBe(200)
    const now = await stored(THREE)
    // Exactly those replies are read; his last question still waits for its answer.
    for (const p of parts) expect(now.messages.find((m) => m.id === p.id)!.readAt, p.id).toBeTruthy()
    expect(now.messages.find((m) => m.id === mid(THREE, 5))!.answer).toBeUndefined()
    expect(refs(now)).toEqual([])
    expect(compactHolds(view(now), await sharedNow(), Date.now())).toBe(false)
    expect(compactDrawn(view(now), await sharedNow(), Date.now(), true)).toBeNull()
  })

  it('his Acknowledge of the NEWEST part alone ends the combined reply: the older replies are separate again, still unread', async () => {
    // Asked by a session here: where nothing was undone it is taken like a person, and the record says who asked.
    expect((await run(NEWEST, SESSION)).compacted).toEqual([row(NEWEST, 'Apple trees', 3, false)])
    const before = await stored(NEWEST)
    expect(before.compact!.by).toBe('agent')
    expect(compactHolds(view(before), await sharedNow(), Date.now())).toBe(true)
    const newest = before.compact!.parts.at(-1)!
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${NEWEST}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack_answers: [{ id: newest.id, at: newest.at }] }) })
    expect(res.status).toBe(200)
    const now = await stored(NEWEST)
    // The record is still stored, with two parts still unread, and it is not drawn: its words led with the reply he just read.
    expect(now.compact).toEqual(before.compact)
    expect(refs(now)).toEqual(before.compact!.parts.slice(0, 2))
    expect(compactDrawn(view(now), await sharedNow(), Date.now(), true)).toBeNull()
    // The two left count plainly: he may ask for them as one again.
    expect((await run(NEWEST)).compacted).toEqual([row(NEWEST, 'Apple trees', 2, false)])
    expect((await stored(NEWEST)).compact!.parts).toEqual(refs(now))
  })

  it('bad calls: no node, a bad thread id, a thread the node has not', async () => {
    expect((await post('run', {})).status).toBe(400)
    expect((await post('run', { node: leadId, thread: 'compost' })).status).toBe(400)
    expect((await post('run', { node: leadId, thread: 'th-00000000dead' })).status).toBe(404)
    expect((await post('undo', { node: leadId })).status).toBe(400)
    expect((await post('run', { node: 'no-such-task' })).status).toBe(404)
  })
})

describe('the record goes where its thread goes', () => {
  it('the SQLite round trip and a server restart keep it', async () => {
    setAuditReadOverride('compact', null)
    expect((await run(KEEP)).compacted).toEqual([row(KEEP, 'Seed order', 3, false)])
    const record = (await stored(KEEP)).compact!
    // Into the database and read from it.
    await config({ threads_sqlite: true })
    await vi.waitFor(async () => expect(await threadsSqliteOn()).toBe(true), { timeout: 5000 })
    expect(await useThreadsDb()).toBe(true)
    expect((await stored(KEEP)).compact).toEqual(record)
    // A compact written while the database holds the threads, then back to the files.
    expect(await (await post('undo', { node: leadId, thread: KEEP })).json()).toEqual({ undone: true })
    expect((await stored(KEEP)).compact).toMatchObject({ undone: true, text: '', parts: record.parts })
    expect((await run(KEEP)).compacted).toHaveLength(1)
    const again = (await stored(KEEP)).compact!
    expect(again.parts).toEqual(record.parts)
    await config({ threads_sqlite: false })
    await vi.waitFor(async () => expect(await threadsSqliteOn()).toBe(false), { timeout: 5000 })
    await vi.waitFor(async () => expect((await stored(KEEP)).compact).toEqual(again), { timeout: 5000 })
    const onDisk = JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`), 'utf8')) as { threads: OrgThread[] }
    expect(onDisk.threads.find((t) => t.id === KEEP)!.compact).toEqual(again)

    await stopServer()
    const server = await startServer({ port: 0, dev: true })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await vi.waitFor(async () => { expect(replyIsCardNow()).toBe(true); expect(await compactOn()).toBe(true) }, { timeout: 10_000 })
    expect((await stored(KEEP)).compact).toEqual(again)
    expect((await served(KEEP)).compact).toEqual(again)
    expect(compactHolds(view(await stored(KEEP)), await sharedNow(), Date.now())).toBe(true)
  }, 90_000)

  it('a merge keeps the kept thread\'s record and drops the moving thread\'s', async () => {
    expect((await run(INTO)).compacted).toHaveLength(1)
    expect((await run(FROM)).compacted).toHaveLength(1)
    const kept = (await stored(INTO)).compact!
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${FROM}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ merge_into: INTO }) })
    expect(res.status).toBe(200)
    const into = await stored(INTO)
    expect(into.compact).toEqual(kept)
    expect(into.messages.map((m) => m.id)).toContain(mid(FROM, 1))
    // The replies that came with the merge are unread replies of their own, outside the record.
    expect(liveParts(view(into), await sharedNow(), Date.now())).toEqual(kept.parts)
    expect(refs(into).length).toBe(kept.parts.length + 2)
    expect((await stored(FROM)).compact).toBeUndefined()
    expect((await stored(FROM)).mergedInto?.id).toBe(INTO)
  })

  it('a split leaves the record on the thread the message left, with one part fewer; the new thread has none', async () => {
    expect((await run(SPLIT)).compacted).toHaveLength(1)
    const record = (await stored(SPLIT)).compact!
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${SPLIT}/split`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: mid(SPLIT, 3), keep_open: true }) })
    expect(res.status).toBe(201)
    const made = ((await res.json()) as { thread: OrgThread }).thread
    expect((await stored(made.id)).compact).toBeUndefined()
    const from = await stored(SPLIT)
    expect(from.compact).toEqual(record)
    expect(liveParts(view(from), await sharedNow(), Date.now())).toEqual(record.parts.filter((p) => p.id !== mid(SPLIT, 3)))
    // The message that left carried the newest part: the card it left is drawn as without a record.
    expect(compactHolds(view(from), await sharedNow(), Date.now())).toBe(false)
    expect(refs(from)).toHaveLength(2)
  })
})

describe('compact by itself', () => {
  it('not at 2 unread replies, at 3 and more; a burst of replies is combined once', async () => {
    resetCompactAutoForTests()
    // Long enough that the two replies of the burst below are both filed before the node is read, on a busy machine too.
    setCompactAutoWaitsForTests({ soon: 1500, floor: 1500 })
    // A turn's end files the second reply of the tool shed thread: two unread, left as they are.
    await answer(mid(A2, 2), 'The lock is oiled.')
    await vi.waitFor(() => expect(compactAutoRuns()).toBe(1), { timeout: 10_000 })
    await vi.waitFor(() => expect(compactSoonWaiting()).toEqual([]), { timeout: 5000 })
    expect(refs(await stored(A2))).toHaveLength(2)
    expect((await stored(A2)).compact).toBeUndefined()
    expect((await stored(A3)).compact).toBeUndefined()
    // Two replies land on the rose bed thread one after the other: four unread, combined in ONE run.
    await answer(mid(A3, 3), 'Fed with 2 l of rose feed.')
    await answer(mid(A3, 4), 'Mulched with bark.')
    await vi.waitFor(async () => expect((await stored(A3)).compact).toBeTruthy(), { timeout: 10_000 })
    const now = await stored(A3)
    expect(now.compact).toMatchObject({ by: 'agent', auto: true, model: false, text: 'Mulched with bark.' })
    expect(now.compact!.parts).toHaveLength(4)
    expect(now.messages.every((m) => m.readAt === undefined)).toBe(true)
    // No second run for the burst, and the compact's own write asks for none.
    await new Promise((r) => setTimeout(r, 2000))
    expect(compactAutoRuns()).toBe(2)
    expect(compactSoonWaiting()).toEqual([])
    // The thread with two is still as it was.
    expect((await stored(A2)).compact).toBeUndefined()
  }, 60_000)

  it('a compact he undid is not made again by Walnut on the same replies', async () => {
    expect(await (await post('undo', { node: leadId, thread: A3 })).json()).toEqual({ undone: true })
    const left = (await stored(A3)).compact!
    expect(left).toMatchObject({ undone: true, text: '', by: 'human' })
    // The memory is on the thread, so a server started anew reads it too (tests/core/org/thread-compact-run.test.ts reads it from a file alone).
    await stopServer()
    const server = await startServer({ port: 0, dev: true })
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await vi.waitFor(async () => { expect(replyIsCardNow()).toBe(true); expect(await compactOn()).toBe(true) }, { timeout: 10_000 })
    const out = await runCompactSoon(leadId)
    expect(out!.skipped).toContainEqual({ thread: A3, why: 'undone' })
    expect((await stored(A3)).compact).toEqual(left)
    // A reply that comes after his Undo does not void it: one new reply beside the four he undid is left alone too.
    // (Written straight into the thread, with no turn-end event: nothing arms a run of its own behind this test.)
    await store.writeThreadsFor(leadId, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => (t.id === A3 ? { ...t, messages: t.messages.map((m) => (m.id === mid(A3, 5) ? { ...m, answer: { text: 'Deadheaded on Sunday.', at: new Date().toISOString(), part: true } } : m)) } : t)) },
      out: true,
    }))
    expect(refs(await stored(A3))).toHaveLength(5)
    expect((await runCompactSoon(leadId))!.skipped).toContainEqual({ thread: A3, why: 'undone' })
    expect((await stored(A3)).compact).toEqual(left)
    expect(await run(A3, SESSION)).toEqual({ compacted: [], skipped: [{ thread: A3, why: 'undone' }] })
    // He asks for it himself: made, and his.
    expect((await run(A3)).compacted).toEqual([row(A3, 'Rose bed', 5, false)])
    expect((await stored(A3)).compact!.by).toBe('human')
    expect((await stored(A3)).compact!.undone).toBeUndefined()
  }, 60_000)
})

describe('switch off', () => {
  it('the routes answer 409, nothing runs by itself, and a stored record is kept but not drawn', async () => {
    await switches(true, false)
    const run409 = await post('run', { node: leadId })
    expect(run409.status).toBe(409)
    const off = ((await run409.json()) as { error?: { code?: string; message?: string } }).error
    expect(off).toMatchObject({ code: 'compact_off' })
    // It names the switch that is off, and none of the ones that are on.
    expect(off!.message).toContain('"Several replies you have not seen on one thread become one card"')
    expect(off!.message).not.toContain('boxes')
    expect((await post('undo', { node: leadId, thread: A3 })).status).toBe(409)
    // A turn's end files two more replies on a thread: four unread now, and nothing is combined.
    const runs = compactAutoRuns()
    await answer(mid(OFF, 3), 'The lilies are split.')
    await answer(mid(OFF, 4), 'The liner is sound.')
    await vi.waitFor(() => expect(compactSoonWaiting()).toEqual([]), { timeout: 10_000 })
    await new Promise((r) => setTimeout(r, 400))
    expect(compactAutoRuns()).toBe(runs)
    expect(await runCompactSoon(leadId)).toBeNull()
    expect(refs(await stored(OFF))).toHaveLength(4)
    expect((await stored(OFF)).compact).toBeUndefined()
    // The record made while it was on is still stored, and a reader that asks the switch draws none: the card as before.
    const kept = await stored(A3)
    expect(kept.compact).toBeTruthy()
    expect(compactDrawn(view(kept), await sharedNow(), Date.now(), await compactOn())).toBeNull()
    expect(compactDrawn(view(kept), await sharedNow(), Date.now(), true)).not.toBeNull()
  }, 30_000)
})

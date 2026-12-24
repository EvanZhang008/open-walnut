/**
 * What the offline host gives the server this daemon started while no server
 * leads (src/providers/offline-host-core.ts `sessionsOf`, `deliverHuman`;
 * docs/plan/walnut-servers-everywhere.md "Host server, leader away"): the copy's
 * sessions with their tasks, and a person's message written as typed and
 * journaled for the server that takes the host back.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { createOfflineHost, type HostSlice, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js'
import { createSendRules } from '../../src/core/sessions/send-rules.js'

const HOME = '/fixture/walnut-home'
const LIVE = 'aaaaaaaa-1111-4111-8111-111111111111'
const IDLE = 'bbbbbbbb-2222-4222-8222-222222222222'
const LANE = 'cccccccc-3333-4333-8333-333333333333'

function slice(): HostSlice {
  return {
    v: 1, home: HOME, hash: 'h1', asOf: Date.parse('2026-10-05T10:00:00Z'), host: 'oldbox',
    sessions: [
      { sid: LIVE, taskId: 'mfix0000-0001', title: 'Fix the build' },
      { sid: IDLE, title: 'Old report' },
      { sid: LANE, title: 'Environment lane', aside: true },
    ],
    tasks: [{ id: 'mfix0000-0001', title: 'Release: fix the build', phase: 'IN_PROGRESS', project: 'Acme' }],
    requests: [],
  }
}

let dirs: string[] = []
const journals: Array<{ close: () => void }> = []
afterEach(() => {
  for (const journal of journals.splice(0)) journal.close()
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})

function harness(over: Partial<OfflineHostDeps> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-alone-'))
  dirs.push(dir)
  const delivered: Array<{ sid: string; text: string; messageId: string }> = []
  const deps: OfflineHostDeps = {
    fs, path, dir,
    now: () => Date.parse('2026-10-05T12:00:00Z'),
    randomHex: (n) => randomBytes(n).toString('hex'),
    keyOf: (home) => createHash('sha1').update(home).digest('hex').slice(0, 12),
    kit: createEnvelopeKit(), rules: createSendRules(),
    log: () => {},
    isLive: (sid) => sid === LIVE,
    turnActive: () => false,
    streamOffset: () => 100,
    deliver: async (sid, text, messageId) => { delivered.push({ sid, text, messageId }); return { ok: true } },
    ...over,
  }
  const host = createOfflineHost(deps)
  journals.push(host.journal)
  host.configure(slice())
  return { host, delivered }
}

describe('sessionsOf', () => {
  it('lists the copy\'s sessions with their task, lane sessions left out', () => {
    const h = harness()
    expect(h.host.sessionsOf(HOME)).toEqual({
      host: 'oldbox', asOf: '2026-10-05T10:00:00.000Z',
      sessions: [
        { sid: LIVE, title: 'Fix the build', taskId: 'mfix0000-0001', taskTitle: 'Release: fix the build', taskPhase: 'IN_PROGRESS' },
        { sid: IDLE, title: 'Old report' },
      ],
    })
  })

  it('has nothing for a Walnut this host keeps no copy for', () => {
    expect(harness().host.sessionsOf('/fixture/other-home')).toBeNull()
  })

  it('shows a task change the host made itself (the overlay)', async () => {
    const h = harness()
    const r = await h.host.handle(HOME, LIVE, 'tools.call', { name: 'task_update', args: { id: 'mfix0000-0001', title: 'Release: build is green' } })
    expect(r.ok).toBe(true)
    expect(h.host.sessionsOf(HOME)!.sessions[0].taskTitle).toBe('Release: build is green')
  })
})

describe('deliverHuman', () => {
  it('writes the text as typed and journals one delivery from no session', async () => {
    const h = harness()
    const r = await h.host.deliverHuman(HOME, LIVE, '  hello from the phone  ', 'qm-alone-1')
    expect(r).toEqual({ ok: true, result: { delivered: true, targetSessionId: LIVE, messageId: 'qm-alone-1' } })
    expect(h.delivered).toEqual([{ sid: LIVE, text: 'hello from the phone', messageId: 'qm-alone-1' }])
    const recs = h.host.drain(HOME).records
    expect(recs).toHaveLength(1)
    expect(recs[0]).toMatchObject({ kind: 'delivery', fromSessionId: '', toSessionId: LIVE, messageId: 'qm-alone-1' })
  })

  it('keeps his words and his Follow up\'s thread on the record, for the server\'s Threads; a value that is no thread id is not kept', async () => {
    const h = harness()
    await h.host.deliverHuman(HOME, LIVE, 'and the roses', 'qm-alone-th1', { threadId: 'th-0a1b2c3d4e5f', person: true })
    await h.host.deliverHuman(HOME, LIVE, 'plain words', 'qm-alone-th2', { threadId: 'th-NOT', person: true })
    const recs = h.host.drain(HOME).records
    expect(recs[0]).toMatchObject({ kind: 'delivery', messageId: 'qm-alone-th1', words: 'and the roses', threadId: 'th-0a1b2c3d4e5f' })
    expect(recs[1]).toMatchObject({ kind: 'delivery', messageId: 'qm-alone-th2', person: true, words: 'plain words' })
    expect('threadId' in recs[1]).toBe(false)
  })

  it('with the thread, the box of the card his Follow up was typed in (threads_box_input); never a box alone', async () => {
    const h = harness()
    await h.host.deliverHuman(HOME, LIVE, 'how deep?', 'qm-alone-bx1', { threadId: 'th-0a1b2c3d4e5f', person: true, threadRe: 'tm-0a1b2c3d4e5f', threadReAt: '2026-12-07T09:01:00.000Z' })
    await h.host.deliverHuman(HOME, LIVE, 'plain', 'qm-alone-bx2', { person: true, threadRe: 'tm-0a1b2c3d4e5f' })
    const recs = h.host.drain(HOME).records
    expect(recs[0]).toMatchObject({ threadId: 'th-0a1b2c3d4e5f', threadRe: 'tm-0a1b2c3d4e5f', threadReAt: '2026-12-07T09:01:00.000Z' })
    expect('threadRe' in recs[1]).toBe(false)
  })

  it('a send its server did not judge the person\'s (an agent, an older server) is delivered and keeps no words', async () => {
    const h = harness()
    expect(await h.host.deliverHuman(HOME, LIVE, 'an agent wrote this', 'qm-alone-ag1', { threadId: 'th-0a1b2c3d4e5f' })).toMatchObject({ ok: true })
    expect(await h.host.deliverHuman(HOME, LIVE, 'an older server sent this', 'qm-alone-ag2')).toMatchObject({ ok: true })
    const recs = h.host.drain(HOME).records
    expect(recs.map((r) => r.kind)).toEqual(['delivery', 'delivery'])
    for (const r of recs) { expect('person' in r).toBe(false); expect('words' in r).toBe(false); expect('threadId' in r).toBe(false) }
  })

  it('keeps a person\'s words on the newest maxKeptWords waiting records: past it the oldest loses them, the record stays', async () => {
    const logs: string[] = []
    const h = harness({ maxKeptWords: 2, log: (_l, msg) => { logs.push(String(msg)) } })
    await h.host.deliverHuman(HOME, LIVE, 'row 1 of the beans', 'qm-alone-bd1', { person: true, threadId: 'th-0a1b2c3d4e5f' })
    // An agent's delivery keeps no words: never counted, never touched.
    await h.host.deliverHuman(HOME, LIVE, 'the hose is coiled', 'qm-alone-bdA')
    for (const n of [2, 3]) await h.host.deliverHuman(HOME, LIVE, `row ${n} of the beans`, `qm-alone-bd${n}`, { person: true })
    const before = h.host.drain(HOME).records
    expect(before.map((r) => r.messageId)).toEqual(['qm-alone-bd1', 'qm-alone-bdA', 'qm-alone-bd2', 'qm-alone-bd3'])
    // The oldest lost its words and thread and stays in its place; the newest two keep theirs.
    expect(before.map((r) => (r as { words?: string }).words)).toEqual([undefined, undefined, 'row 2 of the beans', 'row 3 of the beans'])
    expect(before[0]).toMatchObject({ kind: 'delivery', toSessionId: LIVE, wordsEvicted: true })
    expect('threadId' in before[0]).toBe(false)
    // Never the mark that he wrote it: its task is his whatever became of the words (core/sessions/person-delivery.ts).
    expect(before.map((r) => (r as { person?: true }).person)).toEqual([true, undefined, true, true])
    expect('wordsEvicted' in before[1]).toBe(false)
    expect(logs.filter((m) => /bound is reached/.test(m))).toHaveLength(1)
    expect(h.delivered.map((d) => d.text)).toHaveLength(4)
    // Those four are being drained (handed out, not acked): two more evict neither of them.
    for (const n of [4, 5, 6]) await h.host.deliverHuman(HOME, LIVE, `row ${n} of the beans`, `qm-alone-bd${n}`, { person: true })
    const words = h.host.drain(HOME).records.map((r) => [r.messageId, (r as { words?: string }).words ?? null])
    expect(words).toEqual([
      ['qm-alone-bd1', null], ['qm-alone-bdA', null], ['qm-alone-bd2', 'row 2 of the beans'], ['qm-alone-bd3', 'row 3 of the beans'],
      ['qm-alone-bd4', null], ['qm-alone-bd5', 'row 5 of the beans'], ['qm-alone-bd6', 'row 6 of the beans'],
    ])
  })

  it('gives a message id of another shape a fresh one', async () => {
    const h = harness()
    const r = await h.host.deliverHuman(HOME, LIVE, 'hi', 'not an id')
    expect(r.ok && (r.result.messageId as string)).toMatch(/^qm-offline-[0-9a-f]{16}$/)
  })

  it('refuses a stopped session, a session of no copy, an empty text, and writes nothing', async () => {
    const h = harness()
    expect(await h.host.deliverHuman(HOME, IDLE, 'hi', undefined)).toMatchObject({ ok: false, error: { code: 'not_running' } })
    expect(await h.host.deliverHuman(HOME, 'dddddddd-4444-4444-8444-444444444444', 'hi', undefined)).toMatchObject({ ok: false, error: { code: 'not_found' } })
    expect(await h.host.deliverHuman('/fixture/other-home', LIVE, 'hi', undefined)).toMatchObject({ ok: false, error: { code: 'not_found' } })
    expect(await h.host.deliverHuman(HOME, LIVE, '   ', undefined)).toMatchObject({ ok: false, error: { code: 'bad_request' } })
    expect(await h.host.deliverHuman(HOME, LIVE, 42, undefined)).toMatchObject({ ok: false, error: { code: 'bad_request' } })
    expect(h.delivered).toHaveLength(0)
    expect(h.host.drain(HOME).records).toHaveLength(0)
  })

  it('journals nothing when the write into the session failed', async () => {
    const h = harness({ deliver: async () => ({ ok: false, reason: 'EPIPE' }) })
    expect(await h.host.deliverHuman(HOME, LIVE, 'hi', undefined)).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(h.host.drain(HOME).records).toHaveLength(0)
  })

  it('a deliver that throws is an answer, not a crash', async () => {
    const h = harness({ deliver: async () => { throw new Error('boom') } })
    expect(await h.host.deliverHuman(HOME, LIVE, 'hi', undefined)).toMatchObject({ ok: false, error: { code: 'internal' } })
  })
})

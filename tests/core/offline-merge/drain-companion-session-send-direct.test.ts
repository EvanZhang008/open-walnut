/**
 * The journal kind `session-send-direct` (core/sessions/sent-without-leader.ts on the companion,
 * offline-merge/apply-session-send-direct.ts on the Mac), end to end through the Mac's real drain
 * (companion-journal-drain.ts) over the real door (web/routes/bridge-journal.ts): a person's send
 * the companion delivered to a lead's session while the Mac could not take it is filed in the
 * lead's Threads when the Mac drains.
 *
 * Pinned:
 *   - a Follow up: filed in the thread it named (via follow-up), that thread no longer `answered`,
 *     no other thread got it, and nothing is delivered to the session (its words are there already);
 *   - no thread named: filed by Walnut's pick, at the time it was sent (not the drain's);
 *   - the companion's voice block is not his words;
 *   - one record per message id, and a redrain (the Mac crashed before its ack) is one message;
 *   - the record leaves the companion once the Mac took it; a session the Mac does not know yet
 *     waits apart (its record may come with the host's journal): the records behind it drain on in
 *     the same drain, it is asked again on the backoff, nothing of it reaches the person, and past the
 *     backoff it is given up quietly (no letter, one Walnut Health row);
 *   - an older Mac (its drain does not name the kind) gets no record: nothing is written;
 *   - a task that is no Org node keeps it as an ask it owes an answer (sessions/user-asks.ts), once;
 *   - only the person's words: an agent's send is not saved, and a record without the mark is not filed;
 *   - a filing only: a thread moved to another node, or one of a task below, gets the message where
 *     it lives now and no session is sent anything, on a redrain either;
 *   - no log row carries his words;
 *   - a plugin's program run he wrote to is his from then on, and one complete when he wrote works
 *     again (sessions/person-delivery.ts); a record without the mark leaves it the program's;
 *   - words typed in the box of a thing a close left him end that thing, at the time he sent them (sessions/hold-box.ts);
 *   - a Follow up on a thread holding a live decision letter answers it once with his words (it no
 *     longer waits on him, its turn names the delivery the words had), nothing is delivered, nothing
 *     is filed as a follow-up, and a redrain is the same answer (org/follow-up-answer.ts).
 *
 * CLOUD_MODE is read at import, so the companion and the Mac are two module graphs
 * (vi.resetModules + doMock) over one temp home, as drain-companion-inbox-reply.test.ts.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import express from 'express'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

const constantsBase = createMockConstants('walnut-drain-companion-send-direct')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
/** Every delivery to a session: none may happen here. */
const delivered = vi.hoisted(() => ({ sends: [] as Array<{ sid: string; text: string }> }))
vi.mock('../../../src/core/session-message-queue.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => {
    delivered.sends.push({ sid, text })
    return { id: `msg-${delivered.sends.length}` }
  }),
}))

/** The lead session's transcript as the answer reader reads it (thread-answers.ts rowsSince); empty unless a case sets it. */
const transcript = vi.hoisted(() => ({ rows: [] as Array<{ role: string; text: string; timestamp: string }> }))
vi.mock('../../../src/core/session-projection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/session-projection.js')>()),
  buildSessionTranscript: vi.fn(async (_sid: string, opts: { since?: string } = {}) => ({
    messages: transcript.rows.filter((r) => !opts.since || r.timestamp >= opts.since), truncated: false,
  })),
}))

/** threads_pop_up for the cases that need it (thread-popup-rules.ts reads it from the config otherwise). */
const popup = vi.hoisted(() => ({ on: false }))
vi.mock('../../../src/core/org/thread-popup-rules.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../src/core/org/thread-popup-rules.js')>()
  return { ...mod, threadsPopUpOn: async () => { mod.setThreadsPopUp(popup.on); return popup.on } }
})

async function loadCompanion() {
  vi.resetModules()
  vi.doMock('../../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: true }))
  return {
    journal: await import('../../../src/core/companion-journal.js'),
    sent: await import('../../../src/core/sessions/sent-without-leader.js'),
    door: await import('../../../src/web/routes/bridge-journal.js'),
    auth: await import('../../../src/core/device-auth.js'),
    log: (await import('../../../src/logging/index.js')).log,
  }
}
async function loadMac() {
  vi.resetModules()
  vi.doMock('../../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: false }))
  return {
    taskDb: await import('../../../src/core/task-db.js'),
    drain: await import('../../../src/core/companion-journal-drain.js'),
    handover: await import('../../../src/core/offline-handover.js'),
    ingest: await import('../../../src/core/cloud-ingest.js'),
    sessions: await import('../../../src/core/session-tracker.js'),
    logs: await import('../../../src/logging/subsystem.js'),
    audience: await import('../../../src/core/notifications/audience.js'),
    org: await import('../../../src/core/org/org-store.js'),
    follow: await import('../../../src/core/org/thread-follow.js'),
    threads: await import('../../../src/core/org/threads-store.js'),
    model: await import('../../../src/core/org/threads-model.js'),
    view: await import('../../../src/core/org/thread-view.js'),
    voice: await import('../../../src/core/sessions/voice-reply.js'),
    held: await import('../../../src/core/sessions/held-notices-store.js'),
    letterOps: await import('../../../src/core/human-inbox/letter-ops.js'),
    tasks: await import('../../../src/core/task-manager.js'),
    asks: await import('../../../src/core/sessions/user-asks.js'),
    config: await import('../../../src/core/config-manager.js'),
    letters: await import('../../../src/core/human-inbox/store.js'),
    letterThreads: await import('../../../src/core/human-inbox/letter-threads.js'),
    letterModel: await import('../../../src/core/org/letter-thread-model.js'),
    decision: await import('../../../src/core/human-inbox/open-decision.js'),
  }
}

const HOME = constantsBase.WALNUT_HOME as string
const token = crypto.randomBytes(16).toString('hex')
const SID = 'dddddddd-4444-4444-8444-dddddddddddd'
const WORKER_SID = 'ffffffff-6666-4666-8666-ffffffffffff'
let companion: Awaited<ReturnType<typeof loadCompanion>>
let mac: Awaited<ReturnType<typeof loadMac>>
let server: Server
let leadId = ''
let workerId = ''

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fsp.rm(HOME, { recursive: true, force: true })
  await fsp.mkdir(constantsBase.TASKS_DIR as string, { recursive: true })
  await fsp.writeFile(path.join(HOME, 'auth.json'), JSON.stringify({ devices: [
    { name: 'bridge-local', id: 'd00000000000000d5', tokenHash: crypto.createHash('sha256').update(token).digest('hex'), createdAt: new Date().toISOString(), kind: 'machine' },
  ] }), { mode: 0o600 })
  companion = await loadCompanion()
  companion.auth._resetDeviceAuthForTesting()
  const app = express()
  app.use(companion.door.BRIDGE_JOURNAL_PATH, companion.door.createBridgeJournalRouter())
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  bridgeCfg = { enabled: true, url: `ws://127.0.0.1:${addr.port}/bridge`, token }
  mac = await loadMac()
  mac.ingest._resetCloudIngestForTesting()
  mac.handover._setHandoverBackoffForTesting([1, 1])
  leadId = (await mac.org.ensureProjectLead('Garden')).id
  await mac.sessions.createSessionRecord(SID, leadId, 'Garden', '/tmp', { title: 'Garden lead' })
  workerId = (await mac.tasks.addTask({ title: 'Plant the herb bed', project: 'Garden' })).task.id
  await mac.sessions.createSessionRecord(WORKER_SID, workerId, 'Garden', '/tmp', { title: 'Herb bed' })
  // The Mac drains once with nothing waiting: the companion learns the kinds it takes.
  await mac.drain.drainCompanionJournalNow()
  expect(companion.journal.macDrains('session-send-direct')).toBe(true)
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  mac?.handover._setHandoverBackoffForTesting(null)
  mac?.taskDb.closeDb()
  companion?.journal._resetCompanionJournalForTesting()
  await new Promise<void>((r) => server?.close(() => r()))
  await fsp.rm(HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => { delivered.sends.length = 0 })

const directRecords = () => companion.journal.companionJournalRecords().filter((r) => r.kind === 'session-send-direct')
const leadThreads = async () => (await mac.threads.readThreads(leadId)).threads

const iso = (ms: number) => new Date(ms).toISOString()
/** The lead's write of thread `id` at a time of its own (the store's doors write at now). */
async function leadWrites(id: string, patch: Record<string, unknown>, atMs: number): Promise<void> {
  await mac.threads.writeThreadsFor(leadId, (cur) => ({ file: mac.model.updateThread(cur, id, patch as never, `task:${leadId}`, iso(atMs)).file, out: null }))
}

/** A thread of the lead it answered `ago` ms back, as his view shows it before his Follow up. */
async function answered(text: string, ago = 600_000): Promise<string> {
  const filed = await mac.threads.fileThreadMessage(leadId, { text, via: 'chat', at: iso(Date.now() - ago - 60_000) })
  await leadWrites(filed.thread.id, { state: 'answered', reply: `Done: ${text}.` }, Date.now() - ago)
  return filed.thread.id
}

describe('a send the companion delivered without the Mac, filed when the Mac drains', () => {
  it('a Follow up lands in the thread it named, once, and nothing is delivered again', async () => {
    const beans = await answered('Plant the beans by the fence')
    const other = await answered('Order more mulch')
    const madeAt = Date.now() - 120_000
    const infos = vi.spyOn(companion.log.session, 'info')
    await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000001', text: 'and keep them six inches apart', threadId: beans, madeAt, how: 'direct', person: true })
    // The same delivery settled twice (a late settle, a retry): one record.
    await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000001', text: 'and keep them six inches apart', threadId: beans, madeAt, how: 'direct', person: true })
    expect(directRecords()).toHaveLength(1)
    expect(JSON.stringify(infos.mock.calls), 'no log row carries his words').not.toContain('six inches')
    infos.mockRestore()

    const result = await mac.drain.drainCompanionJournalNow()
    expect(result).toMatchObject({ replayed: 1, failed: 0 })
    expect(directRecords(), 'the record leaves once the Mac took it').toEqual([])
    const list = await leadThreads()
    const t = list.find((x) => x.id === beans)!
    expect(t.messages.at(-1)).toMatchObject({ via: 'follow-up', text: 'and keep them six inches apart' })
    // Its time is when it was sent (the companion's clock, put on the Mac's by the measured offset).
    expect(Math.abs(Date.parse(t.messages.at(-1)!.at) - madeAt)).toBeLessThan(5_000) // wall-clock-ok: the filed stamp is madeAt moved by the measured clock offset, not a span
    expect(t.state).toBe('working')
    expect(list.find((x) => x.id === other)!.messages).toHaveLength(1)
    expect(delivered.sends, 'its words are in the session already').toEqual([])
  })

  it('typed in one box of the card (threads_box_input): filed with that box, it reads nothing (not live: unsure is unseen)', async () => {
    const beans = await answered('Plant the beans by the fence')
    const q = (await leadThreads()).find((x) => x.id === beans)!.messages[0]!.id
    await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000009', text: 'how deep should they go?', threadId: beans, threadRe: q, threadReAt: iso(Date.now() - 500_000), madeAt: Date.now() - 60_000, how: 'direct', person: true })
    expect(directRecords()[0]).toMatchObject({ threadId: beans, threadRe: q })
    expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ replayed: 1, failed: 0 })
    const m = (await leadThreads()).find((x) => x.id === beans)!.messages.at(-1)!
    expect(m).toMatchObject({ via: 'follow-up', text: 'how deep should they go?', inBox: true, notLive: true, readsNothing: true })
  })

  it('the node answered it before the drain: the card stays answered and shown, the message in its place, its answer under it', async () => {
    const now = Date.now()
    const id = await answered('Plant the garlic by the gate')
    const madeAt = now - 300_000
    // The node answered his Follow up 3 minutes ago; the Mac took that line before this drain.
    await leadWrites(id, { state: 'answered', reply: 'Planted the garlic in two rows by the gate.' }, now - 180_000)
    await mac.sessions.updateSessionRecord(SID, { turnEnds: { last: iso(now - 170_000) } })
    transcript.rows = [
      { role: 'user', text: 'two rows please', timestamp: iso(madeAt) },
      { role: 'assistant', text: 'Planted the garlic in two rows by the gate, a hand apart.', timestamp: iso(now - 180_000) },
    ]
    try {
      const before = (await leadThreads()).find((x) => x.id === id)!
      expect(mac.view.shownToHim(before)).toBe(true)
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000007', text: 'two rows please', threadId: id, madeAt, how: 'direct', person: true })
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ replayed: 1, failed: 0 })
      const t = (await leadThreads()).find((x) => x.id === id)!
      expect(t.state).toBe('answered')
      expect(t.updatedAt).toBe(before.updatedAt)
      expect(mac.view.shownToHim(t)).toBe(true)
      expect(t.messages.map((m) => m.text)).toEqual(['Plant the garlic by the gate', 'two rows please'])
      // The answer the node gave after it, read from the session.
      await vi.waitFor(async () => {
        const m = (await leadThreads()).find((x) => x.id === id)!.messages[1]
        expect(m.answer?.text).toBe('Planted the garlic in two rows by the gate, a hand apart.')
      }, { timeout: 10_000, interval: 50 })
      expect((await leadThreads()).find((x) => x.id === id)!.state).toBe('answered')
      expect(delivered.sends).toEqual([])
    } finally {
      transcript.rows = []
      await mac.sessions.updateSessionRecord(SID, { turnEnds: undefined })
    }
  })

  it('no thread named: filed by Walnut\'s pick at the time it was sent; the voice block is not his words', async () => {
    const before = (await leadThreads()).length
    const madeAt = Date.now() - 300_000
    const text = `Fix the gate latch\n\n${mac.voice.voiceReplyBlock()}`
    await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000002', text, madeAt, how: 'host', person: true })
    await mac.drain.drainCompanionJournalNow()
    const list = await leadThreads()
    expect(list).toHaveLength(before + 1)
    const made = list.find((x) => x.messages.some((m) => m.text === 'Fix the gate latch'))!
    expect(made.messages).toEqual([expect.objectContaining({ via: 'chat', text: 'Fix the gate latch' })])
    expect(Math.abs(Date.parse(made.messages[0].at) - madeAt)).toBeLessThan(5_000) // wall-clock-ok: the filed stamp is madeAt moved by the measured clock offset, not a span
    expect(delivered.sends).toEqual([])
  })

  it('a redrain (the Mac crashed before its ack) files it once', async () => {
    const latch = (await leadThreads()).find((x) => x.messages.some((m) => m.text === 'Fix the gate latch'))!
    const rec = { v: 2, seq: 1, at: Date.now(), kind: 'session-send-direct', opId: 'sd-redrain-1', rev: 1, sessionId: SID, messageId: 'qm-mobile-sd0000000003', text: 'oil it too', threadId: latch.id, madeAt: Date.now() - 1000, how: 'direct', person: true }
    const acked: number[] = []
    let drops = 1
    const conn = {
      hostKey: 'companion', journalV2: true,
      send: async (cmd: string, p?: Record<string, unknown>) => {
        if (cmd === 'offline.drain') return { ok: true, records: acked.includes(1) ? [] : [rec], now: Date.now() }
        if (cmd === 'offline.ack') {
          if (drops > 0) { drops--; return { ok: true, remaining: 1 } }
          acked.push(...((p?.seqs as number[]) ?? []))
        }
        return { ok: true }
      },
    }
    for (let round = 0; round < 2; round++) {
      mac.handover._resetOfflineHandoverForTesting()
      await mac.handover.runOfflineHandover(conn as never)
    }
    expect(acked).toEqual([1])
    const t = (await leadThreads()).find((x) => x.id === latch.id)!
    expect(t.messages.filter((m) => m.text === 'oil it too')).toEqual([expect.objectContaining({ via: 'follow-up' })])
  })

  it('a task that is no Org node keeps it as an ask it owes, at the time it was sent, once', async () => {
    const madeAt = Date.now() - 200_000
    const rec = { sessionId: WORKER_SID, messageId: 'qm-mobile-sd0000000006', text: 'use the clay pots', madeAt, how: 'direct' as const, person: true }
    await companion.sent.noteSentWithoutLeader(rec)
    await mac.drain.drainCompanionJournalNow()
    // The same send journaled and drained again (a second record of one message id): one ask.
    await companion.sent.noteSentWithoutLeader(rec)
    const again = await mac.drain.drainCompanionJournalNow()
    expect(again).toMatchObject({ failed: 0 })
    const asks = (await mac.asks.readUserAsks(workerId)).asks.filter((a) => a.text === 'use the clay pots')
    expect(asks).toEqual([expect.objectContaining({ state: 'open', key: 'qm-mobile-sd0000000006', sid: WORKER_SID })])
    expect(Date.parse(asks[0].at)).toBeLessThan(Date.now() - 100_000) // wall-clock-ok: a stamp of when it was sent, 200 s back, not a span
    expect(delivered.sends).toEqual([])
  })

  it('a plugin\'s program run he wrote to is his: the marker comes off, a run complete when he wrote reopens; without his mark it stays the program\'s', async () => {
    const run = async (sid: string, title: string, complete = false) => {
      const id = (await mac.tasks.addTask({ title, project: 'Garden' })).task.id
      await mac.tasks.updateTaskRaw(id, { tags: ['walnut:plugin-run'] }, { pluginRunMarker: true })
      expect((await mac.tasks.getTask(id)).tags).toEqual(['walnut:plugin-run'])
      await mac.sessions.createSessionRecord(sid, id, 'Garden', '/tmp', { title })
      if (complete) await mac.tasks.completeTask(id, { byPerson: true })
      return id
    }
    const [A, B, C] = ['eeeeeeee-5555-4555-8555-00000000000a', 'eeeeeeee-5555-4555-8555-00000000000b', 'eeeeeeee-5555-4555-8555-00000000000c']
    const open = await run(A, 'Order 21')
    const done = await run(B, 'Order 22', true)
    const programs = await run(C, 'Order 23')
    const D = 'eeeeeeee-5555-4555-8555-00000000000d'
    const closedAfter = await run(D, 'Order 24', true)
    await companion.sent.noteSentWithoutLeader({ sessionId: A, messageId: 'qm-mobile-sd0000000021', text: 'check the north bed too', madeAt: Date.now() + 1, how: 'direct', person: true })
    await companion.sent.noteSentWithoutLeader({ sessionId: B, messageId: 'qm-mobile-sd0000000022', text: 'one more bed', madeAt: Date.now() + 1, how: 'host', person: true })
    // Sent an hour before the run was completed: this journal drains apart from the close, so the times decide.
    await companion.sent.noteSentWithoutLeader({ sessionId: D, messageId: 'qm-mobile-sd0000000024', text: 'an hour ago', madeAt: Date.now() - 3_600_000, how: 'direct', person: true })
    companion.journal.appendForMac({ kind: 'session-send-direct', sessionId: C, messageId: 'qm-mobile-sd0000000023', text: 'unjudged words', madeAt: Date.now(), how: 'direct' }, { opId: 'sd-unjudged-2', limit: true, coalesce: false })
    expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    expect((await mac.tasks.getTask(open)).tags ?? []).toEqual([])
    expect(await mac.tasks.getTask(done)).toMatchObject({ phase: 'IN_PROGRESS' })
    expect((await mac.tasks.getTask(done)).tags ?? []).toEqual([])
    expect(await mac.tasks.getTask(closedAfter)).toMatchObject({ phase: 'COMPLETE' })
    expect((await mac.tasks.getTask(closedAfter)).tags ?? []).toEqual([])
    expect((await mac.tasks.getTask(programs)).tags).toEqual(['walnut:plugin-run'])
    expect(delivered.sends).toEqual([])
  })

  it('a run he closed on his phone after he wrote stays closed, whichever of the two drains first; a close no person made does not hold his message back', async () => {
    let n = 0
    const newRun = async (stopped: boolean) => {
      n++
      const sid = `eeeeeeee-5555-4555-8555-0000000001${String(n).padStart(2, '0')}`
      const id = (await mac.tasks.addTask({ title: `Order 4${n}`, project: 'Garden' })).task.id
      await mac.tasks.updateTaskRaw(id, { tags: ['walnut:plugin-run'], phase: 'IN_PROGRESS' }, { pluginRunMarker: true, fieldTimes: { at: iso(Date.now() - 7_200_000) } })
      await mac.sessions.createSessionRecord(sid, id, 'Garden', '/tmp', { title: `Order 4${n}` })
      if (stopped) await mac.sessions.updateSessionRecord(sid, { process_status: 'stopped' })
      return { id, sid, n }
    }
    type Run = Awaited<ReturnType<typeof newRun>>
    const wrote = (r: Run, ago: number, k = 'a') => companion.sent.noteSentWithoutLeader({ sessionId: r.sid, messageId: `qm-mobile-sd00000010${r.n}${k}`, text: 'and the hedge', madeAt: Date.now() - ago, how: 'direct', person: true })
    const closed = (r: Run, ago: number, person: boolean, base = 'IN_PROGRESS') => {
      const at = Date.now() - ago
      const out = companion.journal.journalTaskFields({ opId: `op-phone-close-${r.n}`, taskId: r.id, fields: { phase: { base, value: 'COMPLETE', at }, status: { base: 'in_progress', value: 'done', at } }, ...(person ? { person: true } : {}) })
      expect(out?.ok).toBe(true)
    }
    const drain = async () => expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    const HOUR = 3_600_000
    for (const stopped of [true, false]) for (const closeFirst of [true, false]) {
      const r = await newRun(stopped)
      const steps = [async () => { await wrote(r, HOUR) }, async () => { closed(r, HOUR / 2, true) }]
      for (const step of closeFirst ? steps.reverse() : steps) { await step(); await drain() }
      const says = `${stopped ? 'stopped' : 'live'} session, his ${closeFirst ? 'close' : 'message'} first`
      const t = await mac.tasks.getTask(r.id)
      expect(t, says).toMatchObject({ phase: 'COMPLETE', completed_by_person: true })
      expect(t.tags ?? [], says).toEqual([])
      // Written after he closed it: it works again, and is no longer closed by him.
      await wrote(r, 60_000, 'b')
      await drain()
      expect((await mac.tasks.getTask(r.id)).phase, `${says}, then he wrote again`).toBe(stopped ? 'NEED_ACTION' : 'IN_PROGRESS')
      expect((await mac.tasks.getTask(r.id)).completed_by_person, says).toBeFalsy()
    }
    // The Mac's own sweep closed the run before his close drained: the close is his too.
    const swept = await newRun(true)
    await mac.tasks.completeTask(swept.id, { source: 'program-run-idle' })
    closed(swept, HOUR / 2, true)
    await drain()
    await wrote(swept, HOUR)
    await drain()
    expect(await mac.tasks.getTask(swept.id)).toMatchObject({ phase: 'COMPLETE', completed_by_person: true })
    // A close no person made (Walnut's, a session's): the run is his to read.
    const notHis = await newRun(true)
    closed(notHis, HOUR / 2, false)
    await drain()
    expect((await mac.tasks.getTask(notHis.id)).completed_by_person).toBeFalsy()
    await wrote(notHis, HOUR)
    await drain()
    expect(await mac.tasks.getTask(notHis.id)).toMatchObject({ phase: 'NEED_ACTION', unread: true })
  })

  it('the delivery ledger says each one was the person\'s, when it was sent and which way, once on a redrain', async () => {
    const ledger = await import('../../../src/core/sessions/delivery-ledger.js')
    const { deliveryTrailOf } = await import('../../../src/core/sessions/delivery-ledger-one.js')
    // As startDeliveryLedger installs it: a step that names no task gets its session's.
    ledger.setDeliveryTaskResolver(async (sid) => (await mac.sessions.getSessionByClaudeId(sid))?.taskId ?? undefined)
    const sentAt = Date.now() - 3_600_000
    // Queued on its host: the host's facts say it was written and read, never whose it was.
    const viaHost = { sessionId: SID, messageId: 'qm-mobile-sd00000000e1', text: 'water the ferns', madeAt: sentAt, how: 'host' as const, person: true }
    for (const step of ['written', 'read', 'turn_ok'] as const) await ledger.recordDelivery({ at: iso(sentAt + 50), step, sessionId: SID, ...(step === 'written' ? { id: viaHost.messageId } : { ids: [viaHost.messageId] }) })
    expect((await deliveryTrailOf(viaHost.messageId))?.from).toBeUndefined()
    // The host's direct path: no step of it reaches this ledger from anywhere else.
    const direct = { ...viaHost, messageId: 'qm-mobile-sd00000000e2', how: 'direct' as const }
    // Queued on its host, whose facts come after this record: no word yet of it being in the CLI.
    const early = { ...viaHost, messageId: 'qm-mobile-sd00000000e3' }
    for (let round = 0; round < 2; round++) {
      await companion.sent.noteSentWithoutLeader(early)
      await companion.sent.noteSentWithoutLeader(viaHost)
      await companion.sent.noteSentWithoutLeader(direct)
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    }
    const host = (await deliveryTrailOf(viaHost.messageId))!
    expect(host).toMatchObject({ state: 'read', from: 'person', sessionId: SID, taskId: leadId })
    expect(host.steps.filter((x) => x.step === 'sent')).toEqual([expect.objectContaining({ at: iso(sentAt), source: 'mobile', via: 'companion-send-direct' })])
    expect(host.steps.filter((x) => x.step === 'written')).toHaveLength(1)
    expect(host.steps.filter((x) => x.step === 'queued')).toEqual([expect.objectContaining({ at: iso(sentAt) })])
    const alone = (await deliveryTrailOf(direct.messageId))!
    expect(alone).toMatchObject({ state: 'written', from: 'person', sessionId: SID })
    expect(alone.steps.map((x) => x.step)).toEqual(['sent', 'queued', 'written'])
    expect((await deliveryTrailOf(early.messageId))!).toMatchObject({ state: 'queued', from: 'person', taskId: leadId })
    await ledger.recordDelivery({ at: iso(sentAt + 90), step: 'queued', id: early.messageId, sessionId: SID })
    expect((await deliveryTrailOf(early.messageId))!.state).toBe('queued')
    ledger.setDeliveryTaskResolver(null)
    expect(JSON.stringify([host, alone])).not.toContain('ferns')
  })

  it('an agent\'s send is not saved as his, and a record without the person mark is not filed', async () => {
    const before = JSON.stringify(await leadThreads())
    await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000008', text: 'an agent wrote this', madeAt: Date.now(), how: 'direct', person: false })
    expect(directRecords()).toEqual([])
    // A record that names no person (as a writer that did not judge the sender would write it).
    companion.journal.appendForMac({ kind: 'session-send-direct', sessionId: SID, messageId: 'qm-mobile-sd0000000009', text: 'unjudged words', madeAt: Date.now(), how: 'direct' }, { opId: 'sd-unjudged-1', limit: true, coalesce: false })
    expect(directRecords()).toHaveLength(1)
    const result = await mac.drain.drainCompanionJournalNow()
    expect(result).toMatchObject({ failed: 0, replayed: 0 })
    expect(directRecords()).toEqual([])
    expect(JSON.stringify(await leadThreads())).toBe(before)
  })

  it('a thread moved to another lead: filed there, nothing sent to any session, once on a redrain', async () => {
    const orchard = (await mac.org.ensureProjectLead('Orchard')).id
    // The lead it moved to has a session: a delivery would go to it, and none may.
    await mac.sessions.createSessionRecord('abababab-7777-4777-8777-abababababab', orchard, 'Orchard', '/tmp', { title: 'Orchard lead' })
    const id = await answered('Mend the orchard gate')
    await mac.threads.moveThread({ from: { task: leadId, title: 'Garden' }, to: { task: orchard, title: 'Orchard' }, threadId: id, by: 'agent', kind: 'hand', owners: orchard })
    const rec = { sessionId: SID, messageId: 'qm-mobile-sd0000000010', text: 'use the spare hinge', threadId: id, madeAt: Date.now(), how: 'direct' as const, person: true }
    for (let round = 0; round < 2; round++) {
      await companion.sent.noteSentWithoutLeader(rec)
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    }
    const there = (await mac.threads.readThreads(orchard)).threads.find((x) => x.id === id)!
    expect(there.messages.filter((m) => m.text === 'use the spare hinge')).toHaveLength(1)
    expect(delivered.sends).toEqual([])
  })

  it('a thread of a task below (threads_pop_up): filed on that task\'s thread with no delivery waiting, once on a redrain', async () => {
    popup.on = true
    try {
      const below = await mac.threads.fileThreadMessage(workerId, { text: 'Which pots for the herbs?', via: 'chat', at: iso(Date.now() - 60_000) })
      const rec = { sessionId: SID, messageId: 'qm-mobile-sd0000000011', text: 'the clay ones', threadId: below.thread.id, madeAt: Date.now(), how: 'direct' as const, person: true }
      for (let round = 0; round < 2; round++) {
        await companion.sent.noteSentWithoutLeader(rec)
        expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
      }
      const t = (await mac.threads.readThreads(workerId)).threads.find((x) => x.id === below.thread.id)!
      const filed = t.messages.filter((m) => m.text === 'the clay ones')
      expect(filed).toHaveLength(1)
      // No delivery waits on it (thread-reply.ts would send a pending one to the owner's session): it
      // says only the list he typed it in, delivered and told (review F4, thread-capture.ts).
      expect(filed[0].delivery).toMatchObject({ state: 'delivered', via: leadId, told: true })
      expect(delivered.sends).toEqual([])
      expect((await leadThreads()).flatMap((x) => x.messages).filter((m) => m.text === 'the clay ones')).toEqual([])
    } finally {
      popup.on = false
    }
  })

  it('a session the Mac does not know yet is asked again, and filed once its record arrives', async () => {
    const LATE = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee'
    await companion.sent.noteSentWithoutLeader({ sessionId: LATE, messageId: 'qm-mobile-sd0000000004', text: 'weed the path', madeAt: Date.now(), how: 'direct', person: true })
    // A backoff longer than this case: the retry below is the one the reset lets through.
    mac.handover._setHandoverBackoffForTesting([60_000, 60_000])
    const first = await mac.drain.drainCompanionJournalNow()
    expect(first).toMatchObject({ replayed: 0, failed: 0 })
    expect(directRecords(), 'kept for the next drain, never acked with his words dropped').toHaveLength(1)
    // The host's journal names the session (its record reaches the Mac apart from the companion's).
    const edging = (await mac.tasks.addTask({ title: 'Edge the lawn', project: 'Garden' })).task.id
    await mac.sessions.createSessionRecord(LATE, edging, 'Garden', '/tmp', { title: 'Edge the lawn' })
    // The next drain (the backoff's wait cut short here) files it.
    mac.handover._resetOfflineHandoverForTesting()
    mac.handover._setHandoverBackoffForTesting([1, 1])
    expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    expect(directRecords()).toEqual([])
    // Filed for that task (no Org node: its ask, sessions/user-asks.ts).
    expect((await mac.asks.readUserAsks(edging)).asks.filter((a) => a.text === 'weed the path')).toHaveLength(1)
  })

  it('a session not known waits apart: the ten records behind it drain in the same drain, nothing reaches him, and it is given up quietly with one Health row', async () => {
    const errors: Array<{ subsystem: string; message: string; meta?: Record<string, unknown> }> = []
    mac.logs.setErrorNotificationSink((p) => { errors.push(p) })
    const before = JSON.stringify(await leadThreads())
    const seedlings = await answered('Water the seedlings')
    try {
      mac.handover._setHandoverBackoffForTesting([60_000, 60_000])
      await companion.sent.noteSentWithoutLeader({ sessionId: '99999999-5555-4555-8555-999999999999', messageId: 'qm-mobile-sd0000000012', text: 'nobody holds this', madeAt: Date.now(), how: 'direct', person: true })
      for (let n = 0; n < 10; n++) {
        await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: `qm-mobile-sd00000001${n}0`, text: `tray ${n} gets water`, threadId: seedlings, madeAt: Date.now(), how: 'direct', person: true })
      }
      // One drain: the ten behind it are filed, the one it cannot file waits.
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ replayed: 10, failed: 0 })
      expect(directRecords().map((r) => r.messageId)).toEqual(['qm-mobile-sd0000000012'])
      const tray = (await leadThreads()).find((x) => x.id === seedlings)!.messages.filter((m) => /^tray \d gets water$/.test(m.text))
      expect(tray).toHaveLength(10)
      // Asked again past its wait (cut short here: the wait is the backoff), then given up.
      mac.handover._setHandoverBackoffForTesting([1, 1])
      await vi.waitFor(async () => {
        await mac.drain.drainCompanionJournalNow()
        expect(directRecords()).toEqual([])
      }, { timeout: 10_000, interval: 20 })
      expect(JSON.stringify((await leadThreads()).filter((t) => t.id !== seedlings))).toBe(before)
      // Nothing for the person: one row, and its notice is Walnut Health's (audience.ts).
      const ours = errors.filter((e) => /offline handover|drain record/.test(e.message))
      expect(ours.map((e) => e.message)).toEqual(['offline handover: a best-effort record was given up'])
      expect(mac.audience.audienceOf({ kind: 'operation-error' })).toBe('health')
      // No conflict letter, and no file but the companion's journal holds his words.
      const journalDir = companion.journal.companionJournalDir()
      const holding: string[] = []
      const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name)
          if (p.startsWith(journalDir)) continue
          if (e.isDirectory()) walk(p)
          else if (fs.readFileSync(p).includes('nobody holds this')) holding.push(path.relative(HOME, p))
        }
      }
      walk(HOME)
      expect(holding, 'no file but the companion\'s journal holds his words').toEqual([])
    } finally {
      mac.logs.setErrorNotificationSink(null)
      mac.handover._setHandoverBackoffForTesting([1, 1])
    }
  })

  it('a Follow up on a thread holding a live decision letter answers it once, delivers nothing and files no follow-up', async () => {
    await mac.config.updateConfig({ experimental: { letters_as_threads: true, threads_one_card: true } } as never)
    try {
      expect(await mac.letterThreads.lettersAsThreadsOn()).toBe(true)
      const letter = await mac.letters.sendLetter({
        subject: 'Lay the stepping stones this weekend?', type: 'action_required',
        markdown: 'The stones are stacked by the shed. I recommend laying them on Saturday, before the rain.',
        actions: [{ id: 'lay', label: 'Lay them on Saturday', recommended: true }, { id: 'wait', label: 'Wait for dry weeks' }],
        sender: { sessionId: SID, taskId: leadId },
      } as never)
      await mac.letterThreads.syncLetterThread(letter)
      const id = mac.letterModel.letterThreadId(letter.id)
      expect((await leadThreads()).find((x) => x.id === id)?.state).toBe('needs')
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000020', text: 'Lay them on Saturday', threadId: id, madeAt: Date.now(), how: 'direct', person: true })
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ replayed: 1, failed: 0 })
      const after = (await mac.letters.getLetter(letter.id))!
      expect(after.thread.filter((t) => t.from === 'human').map((t) => [t.text, t.delivery?.status, t.delivery?.sessionId])).toEqual([['Lay them on Saturday', 'queued', SID]])
      expect(mac.decision.awaitsUserDecision(after)).toBe(false)
      expect((await leadThreads()).flatMap((x) => x.messages).filter((m) => m.text === 'Lay them on Saturday'), 'not filed as a follow-up').toEqual([])
      expect(delivered.sends, 'his words are in the session already').toEqual([])
      // The same message journaled and drained again (a settle after the first ack): the same answer, nothing more.
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000020', text: 'Lay them on Saturday', threadId: id, madeAt: Date.now(), how: 'direct', person: true })
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
      expect(directRecords()).toEqual([])
      expect((await mac.letters.getLetter(letter.id))!.thread.filter((t) => t.from === 'human')).toHaveLength(1)
      expect((await leadThreads()).flatMap((x) => x.messages).filter((m) => m.text === 'Lay them on Saturday')).toEqual([])
      expect(delivered.sends).toEqual([])
    } finally {
      await mac.config.updateConfig({ experimental: { letters_as_threads: false, threads_one_card: false } } as never)
    }
  })

  // A Mac that just fell asleep was handed the words too, and the host took them meanwhile (leader/mac-heard.ts):
  // awake again, it reads that relay and drains the companion's record of the same message, in either order.
  describe.each(['relay first', 'record first'] as const)('the same words by the relay a sleeping Mac was handed and by the record: %s', (order) => {
    const n = order === 'relay first' ? 1 : 2
    const both = async (relay: () => Promise<unknown>) => {
      if (n === 1) await relay()
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
      if (n === 2) await relay()
    }

    it('a Follow up is in its thread once', async () => {
      const text = `water them twice a day ${n}`
      const messageId = `qm-mobile-sd00000000a${n}`
      const thread = await answered(`Plant the leeks ${n}`)
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId, text, threadId: thread, madeAt: Date.now() - 60_000, how: 'host', person: true })
      const { prepareHintedSend } = await import('../../../src/core/hints/hint-send.js')
      await both(async () => {
        const send = await prepareHintedSend(SID, (await mac.sessions.getSessionByClaudeId(SID))!, text, { sentBy: 'person', threadKey: messageId, threadId: thread } as never)
        await send.commit()
      })
      expect((await leadThreads()).flatMap((x) => x.messages).filter((m) => m.text === text)).toHaveLength(1)
    })

    it('a decision is answered once', async () => {
      await mac.config.updateConfig({ experimental: { letters_as_threads: true, threads_one_card: true } } as never)
      try {
        const letter = await mac.letters.sendLetter({
          subject: `Prune the pear tree now? ${n}`, type: 'action_required', markdown: 'It is dormant. I recommend pruning it this week.',
          actions: [{ id: 'now', label: 'Prune it now', recommended: true }, { id: 'later', label: 'Leave it for spring' }],
          sender: { sessionId: SID, taskId: leadId },
        } as never)
        await mac.letterThreads.syncLetterThread(letter)
        const threadId = mac.letterModel.letterThreadId(letter.id)
        const messageId = `qm-mobile-sd00000000b${n}`
        await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId, text: 'Prune it now', threadId, madeAt: Date.now(), how: 'host', person: true })
        const { answerFollowUp } = await import('../../../src/core/org/follow-up-answer.js')
        await both(() => answerFollowUp({ taskId: leadId, text: 'Prune it now', person: true, clientId: messageId, threadId, relayed: { messageId, sessionId: SID, stopFence: null } }))
        const after = (await mac.letters.getLetter(letter.id))!
        expect(after.thread.filter((t) => t.from === 'human').map((t) => t.text)).toEqual(['Prune it now'])
        expect(mac.decision.awaitsUserDecision(after)).toBe(false)
      } finally {
        await mac.config.updateConfig({ experimental: { letters_as_threads: false, threads_one_card: false } } as never)
      }
    })
  })

  it('words that settle a letter with no recommended option: the node is told how to read them, never told not to ask', async () => {
    await mac.config.updateConfig({ experimental: { letters_as_threads: true, threads_one_card: true } } as never)
    try {
      const letter = await mac.letters.sendLetter({
        subject: 'Which mulch for the beds?', type: 'action_required',
        markdown: 'The beds need mulch before the dry weeks. Straw is cheaper; pine bark lasts two seasons.',
        actions: [{ id: 'straw', label: 'Straw' }, { id: 'bark', label: 'Pine bark' }],
        sender: { sessionId: SID, taskId: leadId },
      } as never)
      await mac.letterThreads.syncLetterThread(letter)
      const id = mac.letterModel.letterThreadId(letter.id)
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000040', text: 'K', threadId: id, madeAt: Date.now(), how: 'direct', person: true })
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ replayed: 1, failed: 0 })
      expect((await mac.letters.getLetter(letter.id))!.thread.filter((t) => t.from === 'human').map((t) => t.text)).toEqual(['K'])
      const notes = [...(mac.held.held.get(SID)?.values() ?? [])].flatMap((v) => (v.parts ?? []) as Array<{ text: string; mid?: string }>)
        .filter((n) => n.mid === 'qm-mobile-sd0000000040-answered')
      expect(notes).toHaveLength(1)
      // The leader's own reply frame's rule: a bare yes names no option here, so the node asks which.
      expect(notes[0].text).toContain(mac.letterOps.WORDS_ANSWER_ASK_LINE)
      expect(notes[0].text).toContain(letter.id)
      expect(notes[0].text, 'never an instruction against asking').not.toMatch(/do not ask|don't ask|never ask/i)
    } finally {
      await mac.config.updateConfig({ experimental: { letters_as_threads: false, threads_one_card: false } } as never)
    }
  })

  it('a Follow up with pictures on a letter\'s thread stays a follow-up on both journal kinds: the spliced paths, and the host route\'s count', async () => {
    await mac.config.updateConfig({ experimental: { letters_as_threads: true, threads_one_card: true } } as never)
    try {
      const { withImagePaths } = await import('../../../src/core/sessions/cloud-images.js')
      const letter = await mac.letters.sendLetter({
        subject: 'Move the rain barrel to the north corner?', type: 'action_required',
        markdown: 'The barrel overflows by the door. I recommend moving it to the north corner, under the long gutter.',
        actions: [{ id: 'move', label: 'Move it north', recommended: true }, { id: 'stay', label: 'Leave it' }],
        sender: { sessionId: SID, taskId: leadId },
      } as never)
      await mac.letterThreads.syncLetterThread(letter)
      const id = mac.letterModel.letterThreadId(letter.id)
      // The direct path's text names the files the host saved (cloud-session-send.ts withImagePaths);
      // the host route's text does not, and its record counts them (sent-without-leader.ts `pictures`).
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000030', text: withImagePaths('Move it, see the gutter', ['/home/dev/.walnut/uploads/gutter.png']), threadId: id, madeAt: Date.now(), how: 'direct', person: true })
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000031', text: 'And the corner too', threadId: id, madeAt: Date.now(), how: 'host', person: true, pictures: 2 })
      expect(directRecords().find((r) => r.messageId === 'qm-mobile-sd0000000031')).toMatchObject({ pictures: 2 })
      expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ replayed: 2, failed: 0 })
      const after = (await mac.letters.getLetter(letter.id))!
      // The leader's route answers a letter with pictures it saved itself; these are on the session's
      // host, which a letter's turn cannot name, so the send stays a follow-up, which carries them.
      expect(after.thread.filter((t) => t.from === 'human'), 'not the letter\'s answer').toEqual([])
      expect(mac.decision.awaitsUserDecision(after)).toBe(true)
      const texts = (await leadThreads()).find((x) => x.id === id)!.messages.map((m) => m.text)
      expect(texts, 'filed as follow-ups, his words clean of the header').toEqual(['Move it, see the gutter', 'And the corner too'])
      // The node is told why each settled nothing, once, in a quiet note (hints/decision-pictures-note.ts).
      const notes = [...(mac.held.held.get(SID)?.values() ?? [])].flatMap((v) => (v.parts ?? []) as Array<{ text: string; mid?: string }>)
      for (const mid of ['qm-mobile-sd0000000030-pictures', 'qm-mobile-sd0000000031-pictures']) {
        expect(notes.filter((n) => n.mid === mid).map((n) => n.text), mid).toEqual([expect.stringContaining(`did not take it as the answer to your letter ${letter.id}`)])
      }
      expect(delivered.sends).toEqual([])
    } finally {
      await mac.config.updateConfig({ experimental: { letters_as_threads: false, threads_one_card: false } } as never)
    }
  })

  it('typed in the box of a thing a close left him: that thing alone is over, and his words are known by when he sent them', async () => {
    const box = 'hold-0a1b2c3d4e5f', madeAt = Date.now() - 120_000
    await mac.tasks.updateTaskRaw(workerId, { result_report: { status: 'done', at: iso(madeAt - 60_000), owed: { items: ['order the netting', 'oil the hinge'], ask: 'order the netting', at: iso(madeAt - 60_000), by: 'test', item_ids: { 'order the netting': box, 'oil the hinge': 'hold-111111111111' } } } } as never)
    // The Mac heard him write in this session since: that stays the newest it knows.
    const since = { at: iso(madeAt + 60_000), row: 'qm-later', chat: true as const }
    await mac.sessions.updateSessionRecord(WORKER_SID, { humanInputAt: since.at, chatInputAt: since.at, personInputs: [since] })
    await companion.sent.noteSentWithoutLeader({ sessionId: WORKER_SID, messageId: 'qm-mobile-sd0000000040', text: 'Ordered, it comes on Thursday', threadAsk: box, madeAt, how: 'direct', person: true })
    expect(await mac.drain.drainCompanionJournalNow()).toMatchObject({ failed: 0 })
    const owed = (await mac.tasks.getTask(workerId)).result_report!.owed!
    expect(owed.items).toEqual(['oil the hinge'])
    expect(owed.ended).toEqual([expect.objectContaining({ item: 'order the netting', by: 'human', row: 'qm-mobile-sd0000000040' })])
    const inputs = (await mac.sessions.getSessionByClaudeId(WORKER_SID))!.personInputs!
    expect(inputs).toEqual([{ at: expect.any(String), row: 'qm-mobile-sd0000000040', chat: true, to: box }, since])
    expect(Math.abs(Date.parse(inputs[0]!.at) - madeAt)).toBeLessThan(5_000) // wall-clock-ok: the stamp is madeAt moved by the measured clock offset, not a span
    expect(delivered.sends).toEqual([])
  })

  it('an older Mac (its drain does not name the kind) gets no record', async () => {
    const drainsFile = path.join(companion.journal.companionJournalDir(), 'drains.json')
    const saved = await fsp.readFile(drainsFile, 'utf8')
    const kinds = (JSON.parse(saved) as { kinds: string[] }).kinds.filter((k) => k !== 'session-send-direct')
    await fsp.writeFile(drainsFile, JSON.stringify({ v: 1, kinds, at: Date.now() }))
    companion.journal._resetCompanionJournalForTesting()
    try {
      expect(companion.journal.macDrains('session-send-direct')).toBe(false)
      await companion.sent.noteSentWithoutLeader({ sessionId: SID, messageId: 'qm-mobile-sd0000000005', text: 'for an older Mac', madeAt: Date.now(), how: 'direct', person: true })
      expect(directRecords()).toEqual([])
    } finally {
      await fsp.writeFile(drainsFile, saved)
      companion.journal._resetCompanionJournalForTesting()
    }
  })
})

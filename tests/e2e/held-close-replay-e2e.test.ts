/**
 * A session's close of its own task held by its host while the leader was away, run by the REAL
 * server when it is back (offline-handover.ts drain, offline-merge/held-close.ts, the real op
 * executor, routes and close gate: sessions/owed-to-user.ts admitSessionClose with no `replayed`).
 *
 * 2026-12-08, the incident: a session's `usage_watch` was held on its host for the leader and, ten
 * seconds later, its `task_complete` with a result reached the cloud companion, which completed the
 * task at once on data with no ships and no watches; nothing checked it when the leader came back.
 * Here every record is the one the real daemon code keeps (offline-host-core.ts holdWrite and
 * holdOwnClose on a journal host whose session runs on host devbox), drained in the host's seq order:
 *
 *   S1  watch held, then the close: the watch replays first, the close passes the gate, the task is
 *       COMPLETE with its result report and score kept, its session ended
 *   S3  a land the session ran while away (only in its transcript), no watch: closed, recorded as
 *       unwatched, the ship known first
 *   S4  an unanswered request to the task, a trigger still watching its own work: each refuses the
 *       replayed close as it does online
 *   S9  the task closed by a person before the leader replays: the close runs as online on a task
 *       already complete (its result kept, nothing reopened), no notice, no letter
 *   S11 what the session shipped could not be read (its transcript not found): the close waits apart
 *       while the records after it drain, then is given up; the task stays open, only its session
 *       is told what to do, the user gets no letter
 *   S12 an `api` close route in another letter case, held whole and run through the real routers
 * Only the Claude CLI is absent: the session's transcript is given through held-close-ships.ts's seam.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-close-replay-e2e'))
/** What Walnut tells a session (caller-notice.ts): recorded, then delivered as before. */
const told = vi.hoisted(() => [] as Array<{ sid: string; text: string }>)
vi.mock('../../src/core/sessions/session-send-core.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/sessions/session-send-core.js')>()
  return {
    ...real,
    deliverToSession: (async (session: { claudeSessionId?: string }, msg: { enqueueText?: string }, ...rest: unknown[]) => {
      told.push({ sid: String(session?.claudeSessionId ?? ''), text: String(msg?.enqueueText ?? '') })
      return (real.deliverToSession as (...a: unknown[]) => unknown)(session, msg, ...rest)
    }) as typeof real.deliverToSession,
  }
})
/** The sessions a close ended (session-tracker.ts completeTaskSessions), then ended as before. */
const ended = vi.hoisted(() => [] as Array<{ ids: string[]; actorSid?: string }>)
vi.mock('../../src/core/session-tracker.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-tracker.js')>()
  return {
    ...real,
    completeTaskSessions: (async (ids: string[], opts?: { actorSid?: string }) => {
      ended.push({ ids: [...ids], ...(opts?.actorSid ? { actorSid: opts.actorSid } : {}) })
      return real.completeTaskSessions(ids, opts)
    }) as typeof real.completeTaskSessions,
  }
})

import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, linkSession, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { createSessionRequest } from '../../src/core/session-requests.js'
import { shipsOf } from '../../src/core/usage-watch/ships.js'
import { listWatches } from '../../src/core/usage-watch/watches.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { _setHeldCloseReadersForTesting } from '../../src/core/offline-merge/held-close-ships.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { log } from '../../src/logging/index.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'
import type { SessionHistoryMessage } from '../../src/core/history-parse.js'
import { JHOME, cleanupJournalDirs, gatewayCall, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const HOST = 'devbox'

let server: HttpServer | null = null
let port = 0
let cwd = ''
let n = 0
/** Each session's transcript, as its host's Claude Code keeps it (only what the ship check reads). */
const transcripts = new Map<string, SessionHistoryMessage[]>()
/** Sessions whose transcript the host cannot find. */
const lostTranscripts = new Set<string>()

/** A task with a session of it that its record says runs on host devbox. */
async function withSession(title: string): Promise<{ taskId: string; sid: string }> {
  const taskId = (await addTask({ title: `${title} ${++n}`, project: 'Acme' })).task.id
  // At work since before any close below was made.
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS' }, { byPerson: true, fieldTimes: { at: new Date(Date.now() - 4 * 3_600_000).toISOString() } })
  const sid = `cafebabe-${String(n).padStart(4, '0')}-4999-8999-99999999999${n % 10}`
  await createSessionRecord(sid, taskId, 'Acme', cwd, { host: HOST, title, initialProcessStatus: 'idle' })
  await linkSession(taskId, sid)
  return { taskId, sid }
}

/** The daemon of host devbox for that session: its journal, and the calls the session made while the leader was away. */
function devbox(s: { taskId: string; sid: string }, madeAt = Date.now()) {
  const h = journalHost(journalTmpDir(), { now: madeAt }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host: HOST, sessions: [{ sid: s.sid, taskId: s.taskId, title: 'Docs' }], tasks: [{ id: s.taskId, title: 'Docs', phase: 'IN_PROGRESS', project: 'Acme' }] }))
  const held = (name: string, args: Record<string, unknown>) => {
    const r = h.host.holdWrite(JHOME, s.sid, 'tools.call', { name, args, callId: `oc-heldclosee2e${String(++n).padStart(3, '0')}_1` }, undefined, holdOptionsOf('nobody_leads'))
    expect(r, `${name}: ${JSON.stringify(r)}`).toMatchObject({ ok: true, result: { held: true } })
  }
  // The session's close, through this daemon's own away answer.
  const close = async (args: Record<string, unknown>) => {
    const r = await gatewayCall(h.host, s.sid, 'task_complete', { id: s.taskId, ...args })
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, result: { held: true, closes: s.taskId } })
    // Nothing reads COMPLETE on the host meanwhile.
    expect(((await gatewayCall(h.host, s.sid, 'task_get', { id: s.taskId })) as { result: { task: { phase: string } } }).result.task.phase).toBe('IN_PROGRESS')
  }
  // Any close, as the gateway asks it before any door could take the call (daemon-standalone.ts sendGatewayRequest).
  const gatewayHold = (name: string, args: Record<string, unknown>) => {
    const own = h.host.holdOwnClose(JHOME, s.sid, 'tools.call', { name, args, callId: `oc-heldclosee2e${String(++n).padStart(3, '0')}_1` })
    expect(own, JSON.stringify(own)).toMatchObject({ taskId: s.taskId, held: { ok: true, result: { held: true, closes: s.taskId } } })
  }
  // Any other call of the session, through this daemon's own away answer.
  const write = (name: string, args: Record<string, unknown>) => gatewayCall(h.host, s.sid, name, args)
  const records = () => h.journal.records(JHOME) as unknown as OfflineRecord[]
  return { held, close, gatewayHold, write, records }
}

/** One drain of `records` from host devbox, as the leader back takes it. */
async function drain(records: OfflineRecord[]) {
  const info = vi.spyOn(log.session, 'info')
  let given = false
  try {
    const result = await runOfflineHandover({
      hostKey: HOST,
      send: async (cmd) => {
        if (cmd !== 'offline.drain') return { ok: true }
        if (given) return { ok: true, records: [] }
        given = true
        return { ok: true, records }
      },
    })
    const order = info.mock.calls.map(([m, d]) => {
      const msg = String(m)
      const op = String((d as { op?: unknown } | undefined)?.op ?? '')
      return msg === 'offline handover: a held write was delivered' ? `held ${op}` : msg === 'offline handover: a held close was run as its session' ? `close ${op}` : ''
    }).filter(Boolean)
    return { result, order }
  } finally { info.mockRestore() }
}

async function setConfig(body: unknown): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(res.status, await res.clone().text()).toBe(200)
}

/** The notice the session got for a close that was not applied (caller-notice.ts), once it is sent. */
async function noticeTo(sid: string): Promise<string> {
  let text = ''
  await vi.waitFor(() => {
    const t = told.find((x) => x.sid === sid && x.text.includes('task_complete'))
    if (!t) throw new Error(`${sid} was not told`)
    text = t.text
  }, { timeout: 10_000, interval: 50 })
  return text
}

// Each land its own tool call id: a key recorded for one task is never another's (held-close-ships.ts).
const land = (sid: string, at: number) => transcripts.set(sid, [
  { role: 'assistant', text: 'Landing now.', timestamp: new Date(at).toISOString(), tools: [{ name: 'Bash', input: { command: 'walnut-dev land' }, toolUseId: `toolu_land_${sid.replace(/-/g, '')}`, result: 'land: main now holds the commit' }] },
])

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'held-close-cwd-'))
  _setHeldCloseReadersForTesting({ stretch: async (w) => ({ rows: transcripts.get(w.sid) ?? [], found: !lostTranscripts.has(w.sid), covers: true }) })
  _setHandoverBackoffForTesting([60_000])
  await setConfig({ experimental: { real_use_watch: true } })
}, 120_000)

afterAll(async () => {
  _setHeldCloseReadersForTesting(null)
  _setHandoverBackoffForTesting(null)
  cleanupJournalDirs()
  try { await stopServer() } catch { /* best effort */ }
  try { fs.rmSync(cwd, { recursive: true, force: true }) } catch { /* gone */ }
}, 60_000)

describe('a session\'s close of its own task held while the leader was away, run by the leader once back', () => {
  it('his message after the close reopens the task, though the close runs only now; one from before it leaves it closed', async () => {
    // The close counts from when the session asked for it (the phase's own time on the row, which
    // outlives a restart between the two records), never from the drain.
    const HOUR = 3_600_000
    for (const [wroteAgo, phase] of [[1 * HOUR, 'NEED_ACTION'], [3 * HOUR, 'COMPLETE']] as const) {
      const s = await withSession('Weed the beds')
      const askedAt = Date.now() - 2 * HOUR
      const d = devbox(s, askedAt)
      await d.close({ result: 'Weeded' })
      const his = { seq: 9_000 + n, at: Date.now() - wroteAgo, kind: 'resume', sid: s.sid, taskId: s.taskId, messageId: `qm-after-close-${n}`, person: true, words: 'and the path' } as OfflineRecord
      expect((await drain(d.records())).result).toMatchObject({ replayed: 1, failed: 0 })
      const closed = await getTask(s.taskId)
      expect(closed.phase).toBe('COMPLETE')
      expect(Date.parse(closed.field_at!.phase!), 'the close is stamped when it was asked for').toBe(askedAt)
      expect((await drain([his])).result).toMatchObject({ replayed: 1, failed: 0 })
      expect(await getTask(s.taskId)).toMatchObject({ phase })
      expect((await getTask(s.taskId)).unread ?? false).toBe(phase === 'NEED_ACTION')
    }
  })

  it('his message drained before the close: the same two ends, and a close he wrote after is not run, its session told', async () => {
    const HOUR = 3_600_000
    // The session still lives here (no close ended it), so its task stays at work.
    for (const [wroteAgo, phase] of [[1 * HOUR, 'IN_PROGRESS'], [3 * HOUR, 'COMPLETE']] as const) {
      const s = await withSession('Weed the paths')
      const d = devbox(s, Date.now() - 2 * HOUR)
      await d.close({ result: 'Weeded' })
      const his = { seq: 9_500 + n, at: Date.now() - wroteAgo, kind: 'resume', sid: s.sid, taskId: s.taskId, messageId: `qm-before-close-${n}`, person: true, words: 'and the path' } as OfflineRecord
      expect((await drain([his])).result).toMatchObject({ replayed: 1, failed: 0 })
      const { result } = await drain(d.records())
      expect(result).toMatchObject(phase === 'COMPLETE' ? { replayed: 1, failed: 0 } : { replayed: 0, skipped: 1, failed: 0 })
      expect((await getTask(s.taskId)).phase).toBe(phase)
    }
  })

  it('S1 (the incident): the held watch replays first, then the close passes the gate; COMPLETE with its result and score, its session ended', async () => {
    const s = await withSession('Ship the docs')
    land(s.sid, Date.now() - 20 * 60_000)
    const d = devbox(s)
    d.held('usage_watch', { action: 'set', targets: ['op:thread_update'], check_after: '24h' })
    await d.close({ result: 'Shipped the docs page', evidence: ['docs/page.md'], score: { function: 8, ux: 7, ui: 9 } })
    // Before the leader is back, its own copy reads the task open.
    expect((await getTask(s.taskId)).phase).toBe('IN_PROGRESS')
    const { result, order } = await drain(d.records())
    expect(result).toMatchObject({ replayed: 2, failed: 0 })
    expect(order).toEqual(['held usage_watch', 'close task_complete'])
    const task = await getTask(s.taskId)
    expect(task.phase).toBe('COMPLETE')
    expect(task.result_report).toMatchObject({ result: 'Shipped the docs page' })
    expect(task.review_score).toBeTruthy()
    expect(JSON.stringify(task.review_score)).toContain('"function":8')
    expect(listWatches({ taskId: s.taskId }).length).toBe(1)
    expect(shipsOf(s.taskId).map((x) => x.how)).toEqual(['walnut-dev land'])
    await vi.waitFor(() => expect(ended.some((e) => e.ids.includes(s.sid))).toBe(true), { timeout: 10_000, interval: 50 })
    expect(told.filter((t) => t.sid === s.sid)).toEqual([])
  }, 60_000)

  it('S3: a land the session ran while away, known only from its transcript: closed at replay and recorded as unwatched, the ship known first', async () => {
    const s = await withSession('Land the page')
    land(s.sid, Date.now() - 10 * 60_000)
    expect(shipsOf(s.taskId)).toEqual([])
    const d = devbox(s)
    await d.close({ result: 'Landed the page' })
    const { result } = await drain(d.records())
    expect(result).toMatchObject({ replayed: 1, failed: 0 })
    expect((await getTask(s.taskId)).phase).toBe('COMPLETE')
    expect(shipsOf(s.taskId).map((x) => x.how)).toEqual(['walnut-dev land'])
    await vi.waitFor(() => expect(listWatches({ taskId: s.taskId }).map((w) => w.state)).toEqual(['unwatched']), { timeout: 10_000, interval: 50 })
  }, 60_000)

  it('S4: an unanswered request to the task refuses the replayed close as online', async () => {
    const asker = await withSession('Lead')
    const s = await withSession('Worker')
    // A request sent on top of its brief (it has the queue row it went out as, session-requests.ts).
    await createSessionRequest({ fromSessionId: asker.sid, toSessionId: s.sid, toTaskId: s.taskId, text: 'Check the export, then reply.', messageId: `msg-acme-export-${n}` })
    const d = devbox(s)
    await d.close({ result: 'Export checked' })
    const { result } = await drain(d.records())
    expect(result).toMatchObject({ replayed: 0, failed: 1 })
    expect((await getTask(s.taskId)).phase).not.toBe('COMPLETE')
    expect(await noticeTo(s.sid)).toContain('unanswered_request')
  }, 60_000)

  it('S4: work that runs on (a trigger on its own work) refuses the replayed close as online', async () => {
    const s = await withSession('Deploy watch')
    const { createRoutine } = await import('../../src/core/routines/routines-core.js')
    await createRoutine({
      name: 'Acme live check', enabled: true, schedule: { kind: 'every', everyMs: 600_000 },
      check: { run: `echo '{"fire": false}'`, host: '__local__' },
      executor: { type: 'session', config: { target: s.taskId, prompt: 'The deploy is live: look at it.' } }, ownWork: true,
    } as never, undefined, { callerSid: s.sid })
    const d = devbox(s)
    await d.close({ result: 'Deployed' })
    expect((await drain(d.records())).result).toMatchObject({ replayed: 0, failed: 1 })
    expect((await getTask(s.taskId)).phase).not.toBe('COMPLETE')
    expect(await noticeTo(s.sid)).toContain('it still watches something')
  }, 60_000)

  it('S9: the task closed by a person before the leader replays: the close runs as online (its score kept, no report rewritten), nothing reopened, nobody told, no letter', async () => {
    const s = await withSession('Closed meanwhile')
    const d = devbox(s)
    await d.close({ result: 'Done here', score: { function: 9, ux: 8, ui: 8 } })
    await updateTask(s.taskId, { phase: 'COMPLETE' })
    const { listLetters } = await import('../../src/core/human-inbox/store.js')
    const letters = (await listLetters()).letters.length
    const { result, order } = await drain(d.records())
    expect(result).toMatchObject({ replayed: 1, failed: 0 })
    expect(order).toEqual(['close task_complete'])
    const task = await getTask(s.taskId)
    expect(task.phase).toBe('COMPLETE')
    // As online on a task already complete (task-v1.ts): the reviewer's score is kept, no report is written.
    expect(JSON.stringify(task.review_score)).toContain('"function":9')
    expect(task.result_report?.result).toBeUndefined()
    expect(told.filter((x) => x.sid === s.sid)).toEqual([])
    expect((await listLetters()).letters.length).toBe(letters)
  }, 60_000)

  it('S11: a transcript the host cannot find: the close waits apart while the records after it drain, then is given up; the task stays open, only its session is told what to do, no letter', async () => {
    const s = await withSession('Ships unknown')
    lostTranscripts.add(s.sid)
    const d = devbox(s)
    await d.close({ result: 'Shipped it' })
    // A later write of the same task by the same session, through the daemon's own away answer.
    expect(await d.write('task_update', { id: s.taskId, description: 'The page is drafted.' })).toMatchObject({ ok: true })
    const { listLetters } = await import('../../src/core/human-inbox/store.js')
    const letters = (await listLetters()).letters.length
    const first = await drain(d.records())
    // Round 2 review, N1: the close no longer stops the drain; the record after it is applied.
    expect(first.result).toMatchObject({ failed: 0 })
    expect(first.order).toEqual([])
    const meanwhile = await getTask(s.taskId)
    expect(meanwhile.description).toBe('The page is drafted.')
    expect(meanwhile.phase).toBe('IN_PROGRESS')
    expect(told.filter((x) => x.sid === s.sid)).toEqual([])
    // No tries left: given up.
    _setHandoverBackoffForTesting([])
    try {
      const last = await drain(d.records())
      expect(last.result).toMatchObject({ replayed: 0, failed: 1 })
    } finally { _setHandoverBackoffForTesting([60_000]) }
    expect((await getTask(s.taskId)).phase).toBe('IN_PROGRESS')
    const text = await noticeTo(s.sid)
    expect(text).toContain('These were NOT applied')
    expect(text).toContain('its transcript was not found')
    expect(text).toContain('its close was not run and the task stays open')
    expect(text).toContain('complete it again now that the Walnut server answers')
    // The user's inbox holds only what needs him: the session makes this close again itself.
    expect((await listLetters()).letters.length).toBe(letters)
  }, 60_000)

  it('S12: an `api` close route in another letter case is held whole and run through the real routers as that session', async () => {
    const s = await withSession('Shouted route')
    const d = devbox(s)
    d.gatewayHold('api', { method: 'POST', path: `/api/V1/Tasks/${s.taskId}/Complete`, body: { result: 'Closed through the route' } })
    expect(d.records().filter((r) => r.kind === 'task-fields')).toEqual([])
    const { result, order } = await drain(d.records())
    expect(result).toMatchObject({ replayed: 1, failed: 0 })
    expect(order).toEqual(['close api'])
    expect((await getTask(s.taskId)).phase).toBe('COMPLETE')
  }, 60_000)
})

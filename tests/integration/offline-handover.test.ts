/**
 * The server half of the offline host (docs/plan/daemon-first-hosts.md) against
 * a REAL server (startServer({ port: 0, dev: true }) over a temp home):
 *   1. buildHostSlice: a host's copy lists this Walnut's sessions there, their
 *      tasks with parents and children, and only the pending requests whose two
 *      parties both run there;
 *   2. runOfflineHandover: request rows are imported, settles applied, queued
 *      writes replayed through the op registry (a second write for the same task
 *      is not lost to the first one's own timestamp), a write the task outlived is
 *      skipped, a peer message into a COMPLETE task reopens it, and the journal is
 *      acked up to the last record.
 * The daemon side is a recorder standing in for the drain/ack RPCs.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { never, timersArmed } from '../helpers/wall-clock-cures.js'

const prevDisableSearch = process.env.WALNUT_DISABLE_SEARCH
process.env.WALNUT_DISABLE_SEARCH = '1'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-offline-handover'))
// The unapplied-write notice is a real delivery; record it instead of letting it
// resume a CLI in the test home.
const delivered = vi.hoisted(() => [] as Array<{ sid: string; text: string }>)
vi.mock('../../src/core/sessions/session-send-core.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/sessions/session-send-core.js')>()),
  deliverToSession: async (target: { claudeSessionId: string }, opts: { enqueueText: string }) => {
    delivered.push({ sid: target.claudeSessionId, text: opts.enqueueText })
    return { delivery: 'queued' as const }
  },
}))

// A Threads filing that throws, for chosen message ids only (the handover files best effort).
const filingFaults = vi.hoisted(() => ({ throwFor: new Set<string>() }))
vi.mock('../../src/core/org/delivered-send-filing.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/org/delivered-send-filing.js')>()
  return {
    ...real,
    fileDeliveredSend: async (...a: Parameters<typeof real.fileDeliveredSend>) => {
      if (filingFaults.throwFor.has(a[0].messageId)) throw new Error('the thread store is locked (injected)')
      return real.fileDeliveredSend(...a)
    },
  }
})

// A host write the server never answers, for chosen task ids only (the backoff and
// give-up cases); every other replay goes to the real op executor.
const opFaults = vi.hoisted(() => ({ unreachable: new Set<string>() }))
vi.mock('../../src/ops/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/ops/index.js')>()
  return {
    ...real,
    executeOp: async (...a: Parameters<typeof real.executeOp>) => opFaults.unreachable.has(String((a[1] as Record<string, unknown> | undefined)?.id ?? ''))
      ? { ok: false as const, unreachable: true as const, message: 'fetch failed (injected)' }
      : real.executeOp(...a),
  }
})

import { startServer, stopServer } from '../../src/web/server.js'
import { closeDb } from '../../src/core/task-db.js'
import { buildHostSlice } from '../../src/core/host-slice.js'
import { runOfflineHandover, runningHandover, waitForOfflineHandovers, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { createSessionRequest, getSessionRequest, settleNotified } from '../../src/core/session-requests.js'
import { updateTaskRaw } from '../../src/core/task-manager.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'
import { WALNUT_HOME } from '../../src/constants.js'

let server: HttpServer
let port = 0
const root = (): string => `http://127.0.0.1:${port}`

async function api(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${root()}${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  expect(res.ok, `${method} ${path} → ${res.status} ${await res.clone().text()}`).toBe(true)
  return res.json() as Promise<Record<string, unknown>>
}

async function newTask(title: string, extra: Record<string, unknown> = {}): Promise<string> {
  const body = await api('POST', '/api/tasks', { title, project: 'Acme', source: 'local', ...extra })
  return (body.task as { id: string }).id
}

async function task(id: string): Promise<Record<string, unknown>> {
  return (await api('GET', `/api/tasks/${id}`)).task as Record<string, unknown>
}

const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'
const X = 'cccccccc-3333-4333-8333-333333333333'
const L = 'dddddddd-4444-4444-8444-444444444444'

let parent = ''
let child = ''
let grandchild = ''
let elsewhere = ''
let localTask = ''

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  parent = await newTask('Parent work')
  child = await newTask('Child: build the page', { parent_task_id: parent })
  grandchild = await newTask('Grandchild: write the tests', { parent_task_id: child })
  elsewhere = await newTask('Work on another box')
  localTask = await newTask('Work on this Mac')
  await createSessionRecord(A, parent, 'Acme', '/work', { host: 'devbox', title: 'Parent work' })
  await createSessionRecord(B, child, 'Acme', '/work', { host: 'devbox', title: 'Child: build the page' })
  await createSessionRecord(X, elsewhere, 'Acme', '/work', { host: 'otherbox', title: 'Work on another box' })
  await createSessionRecord(L, localTask, 'Acme', '/work', { title: 'Work on this Mac' })
}, 60_000)

// Every test drains host 'devbox' on a connection of its own, and there is one handover per
// host: a call while one runs joins it. A drain the test before left running (its retry, its
// conflict letter) or a retry it left armed took the next test's call, so that test's own
// records were never drained (R25, 2026-11-06: pending 2, nothing applied). Each test starts
// with none running and none armed.
beforeEach(async () => {
  for (let job = runningHandover('devbox'); job; job = runningHandover('devbox')) await job.catch(() => {})
  _setHandoverBackoffForTesting(null)
})

afterAll(async () => {
  await stopServer().catch(() => {})
  closeDb()
  if (prevDisableSearch === undefined) delete process.env.WALNUT_DISABLE_SEARCH
  else process.env.WALNUT_DISABLE_SEARCH = prevDisableSearch
})

describe('buildHostSlice', () => {
  it('holds this host\'s sessions, their tasks with parents and children, and the requests with a party here', async () => {
    const sameHost = await createSessionRequest({ fromSessionId: A, toSessionId: B, toTaskId: child, text: 'status?' })
    const crossHost = await createSessionRequest({ fromSessionId: A, toSessionId: X, toTaskId: elsewhere, text: 'and you?' })
    const slice = await buildHostSlice('devbox')
    expect(slice.home).toBe(WALNUT_HOME)
    expect(slice.host).toBe('devbox')
    expect(slice.sessions.map((s) => s.sid).sort()).toEqual([A, B])
    expect(slice.sessions.find((s) => s.sid === B)).toMatchObject({ taskId: child, title: 'Child: build the page' })
    const ids = slice.tasks.map((t) => t.id)
    expect(ids).toEqual(expect.arrayContaining([parent, child, grandchild]))
    expect(ids).not.toContain(elsewhere)
    expect(slice.tasks.find((t) => t.id === child)).toMatchObject({ parent_task_id: parent, project: 'Acme' })
    // A cross-host request names the other party's host, so its answer can travel
    // through the leader while this server is away; one with no party here stays out.
    const unrelated = await createSessionRequest({ fromSessionId: X, toSessionId: L, toTaskId: localTask, text: 'not yours' })
    const again = await buildHostSlice('devbox')
    expect(again.requests.map((r) => r.id).sort()).toEqual([sameHost.id, crossHost.id].sort())
    expect(again.requests.find((r) => r.id === sameHost.id)).not.toHaveProperty('toHost')
    expect(again.requests.find((r) => r.id === crossHost.id)).toMatchObject({ toHost: 'otherbox' })
    expect(again.requests.find((r) => r.id === crossHost.id)).not.toHaveProperty('fromHost')
    expect(again.requests.map((r) => r.id)).not.toContain(unrelated.id)

    const local = await buildHostSlice('__local__')
    expect(local.host).toBe('local')
    expect(local.sessions.map((s) => s.sid)).toEqual([L])
    // Same content, same hash: an unchanged copy is never re-sent.
    expect((await buildHostSlice('devbox')).hash).toBe(again.hash)
  })

  it('one daemon reached by several aliases gets one copy of all their sessions, named for the first alias', async () => {
    // 2026-11-20: `newdev` (found in ~/.ssh/config) and `clouddev` reach one daemon; each link sent a
    // copy of its own alias's sessions, and the daemon kept whichever came last (newdev: none of them).
    const both = await buildHostSlice(['devbox', 'otherbox'])
    expect(both.host).toBe('devbox')
    expect(both.sessions.map((s) => s.sid).sort()).toEqual([A, B, X].sort())
    expect(both.tasks.map((t) => t.id)).toEqual(expect.arrayContaining([parent, child, elsewhere]))
    // Either order of the other aliases builds the same copy, so the daemon is never sent two.
    expect((await buildHostSlice(['devbox', 'otherbox'])).hash).toBe(both.hash)
    expect((await buildHostSlice(['devbox'])).sessions.map((s) => s.sid).sort()).toEqual([A, B])
  })

  it('ships every queueable scalar (an unset one as its empty value) and the field times, so an away write has a known base', async () => {
    await api('PATCH', `/api/v1/tasks/${grandchild}`, { priority: 'important' })
    const t = (await buildHostSlice('devbox')).tasks.find((x) => x.id === grandchild)!
    // No clock is '' in the copy: an away park then carries base '', never 'unknown'.
    expect(t).toMatchObject({ priority: 'important', wait_until: '', due_date: '', focus_tier: expect.any(String), pinned: expect.any(Boolean), unread: expect.any(Boolean), tags: expect.any(Array), depends_on: [] })
    expect(t.field_at?.priority).toEqual(expect.any(String))
    // An empty folder, parent and description too: an away write on one has base '', never 'unknown'.
    const all = (await buildHostSlice('devbox')).tasks
    for (const x of all) expect([typeof x.group_id, typeof x.parent_task_id, typeof x.description]).toEqual(['string', 'string', 'string'])
    expect(all.some((x) => x.parent_task_id === '' && x.group_id === '')).toBe(true)
  })

  it('marks the sessions the server would never wake for a trigger, so the host does not resume them either', async () => {
    const sid = (n: number) => `eeeeeee${n}-5555-4555-8555-55555555555${n}`
    // One session per task: each case on a task of its own.
    const t = async (n: number) => newTask(`Watch a review ${n}`)
    await createSessionRecord(sid(1), await t(1), 'Acme', '/work', { host: 'resumebox', title: 'stopped' })
    await createSessionRecord(sid(2), await t(2), 'Acme', '/work', { host: 'resumebox', title: 'broke itself' })
    await createSessionRecord(sid(3), await t(3), 'Acme', '/work', { host: 'resumebox', title: 'host went down' })
    await createSessionRecord(sid(4), await t(4), 'Acme', '/work', { host: 'resumebox', title: 'another agent' })
    await updateSessionRecord(sid(1), { process_status: 'stopped' })
    await updateSessionRecord(sid(2), { process_status: 'error', errorKind: 'terminal' })
    await updateSessionRecord(sid(3), { process_status: 'error', errorKind: 'infra' })
    await updateSessionRecord(sid(4), { process_status: 'stopped', engine: 'codex' })
    const slice = await buildHostSlice('resumebox')
    const flag = (n: number) => slice.sessions.find((s) => s.sid === sid(n))?.noResume
    expect([flag(1), flag(2), flag(3), flag(4)]).toEqual([undefined, true, undefined, true])
  })
})

describe('runOfflineHandover', () => {
  it('imports rows, applies settles, replays writes, skips an outlived write, reopens on a peer message, and acks', async () => {
    const serverRow = await createSessionRequest({ fromSessionId: A, toSessionId: B, toTaskId: child, text: 'server asked this' })
    const now = Date.now()
    const leafBefore = await task(grandchild)
    // A queued write the server refuses at replay: a task made its own parent.
    const blocked = await newTask('Refused at replay')
    const blockedBefore = await task(blocked)
    const done = await newTask('Already finished')
    await api('POST', `/api/v1/tasks/${done}/complete`)
    expect((await task(done)).phase).toBe('COMPLETE')
    // The parent changes AFTER the host queued its write for it.
    const staleAt = now - 60_000
    await api('PUT', `/api/tasks/${parent}/description`, { content: 'edited on the phone meanwhile' })

    const records: OfflineRecord[] = [
      { seq: 1, at: now, kind: 'row', row: {
        id: 'rq-0000000000aa', fromSessionId: A, toSessionId: B, toTaskId: child, preview: 'offline ask',
        status: 'replied', createdAt: new Date(now).toISOString(), deadlineAt: now + 3_600_000, settledAt: new Date(now).toISOString(),
      } },
      { seq: 2, at: now, kind: 'settle', requestId: serverRow.id, status: 'replied' },
      { seq: 3, at: now, kind: 'op', op: 'task_update', args: { id: grandchild, title: 'Grandchild: tests written' }, callerSid: B, base: String(leafBefore.updated_at) },
      { seq: 4, at: now + 1, kind: 'op', op: 'task_complete', args: { id: grandchild }, callerSid: B, base: String(leafBefore.updated_at) },
      { seq: 5, at: staleAt, kind: 'op', op: 'task_update', args: { id: parent, description: 'stale offline edit' }, callerSid: A, base: new Date(staleAt - 1000).toISOString() },
      // Sent after the task was completed: one from before the close leaves it closed.
      { seq: 6, at: Date.now() + 1, kind: 'delivery', fromSessionId: A, toSessionId: B, toTaskId: done, messageId: 'qm-offline-1' },
      { seq: 7, at: Date.now(), kind: 'op', op: 'task_update', args: { id: blocked, parent_task_id: blocked }, callerSid: B, base: String(blockedBefore.updated_at) },
    ]
    const calls: Array<{ cmd: string; params: Record<string, unknown> }> = []
    let drained = false
    const result = await runOfflineHandover({
      hostKey: 'devbox',
      send: async (cmd, params = {}) => {
        calls.push({ cmd, params })
        if (cmd === 'offline.drain') {
          if (drained) return { ok: true, records: [] }
          drained = true
          return { ok: true, records, more: false }
        }
        return { ok: true, remaining: 0 }
      },
    })

    expect(result).toMatchObject({ records: 7, imported: 1, settled: 1, replayed: 2, skipped: 1, failed: 1 })
    expect(calls.filter((c) => c.cmd === 'offline.ack').map((c) => c.params)).toEqual([{ home: WALNUT_HOME, upTo: 7 }])
    expect(calls.every((c) => c.cmd === 'offline.ack' || c.params.home === WALNUT_HOME)).toBe(true)

    expect(await getSessionRequest('rq-0000000000aa')).toMatchObject({ status: 'replied', fromSessionId: A })
    expect(await getSessionRequest(serverRow.id)).toMatchObject({ status: 'replied' })
    expect(await task(grandchild)).toMatchObject({ title: 'Grandchild: tests written', phase: 'COMPLETE' })
    expect((await task(parent)).description).toBe('edited on the phone meanwhile')
    expect((await task(done)).phase).toBe('IN_PROGRESS')
    expect((await task(blocked)).parent_task_id).toBeFalsy()
    // Each session that was told "saved" hears which of its changes did not land.
    const bySid = new Map(delivered.map((d) => [d.sid, d.text]))
    expect(bySid.get(A)).toContain(`task_update ${parent}: the task changed after this change was queued`)
    expect(bySid.get(B)).toContain(`task_update ${blocked}: `)
    expect(bySid.get(B)).toContain('Walnut API error (self_parent)')
    expect(bySid.get(B)).toMatch(/^<walnut-message kind="notification" from="Walnut"/)
  })

  it('a delivery into a lead that handed its project over leaves it complete, and its session hears who leads now', async () => {
    // 2026-10-26: the host delivered a peer's message to a lead two minutes after it handed its
    // project over (this Mac was away), and the drain reopened it with no word of the handover:
    // two leads then followed one ask, and both waited on the user.
    const oldLead = await newTask('Seeds lead', { project: 'Seeds' })
    const vpLead = await newTask('Garden lead', { project: 'Garden' })
    await updateTaskRaw(oldLead, { org_role: 'lead' })
    await updateTaskRaw(vpLead, { org_role: 'lead', org_leads: ['Seeds'] })
    const S = '5eed1ead-0001-4001-8001-000000000001'
    await createSessionRecord(S, oldLead, 'Seeds', '/work', { host: 'devbox', title: 'Seeds lead' })
    await api('POST', `/api/v1/tasks/${oldLead}/complete`)
    const drainOnce = (messageId: string, to = S, toTaskId = oldLead, from = A) => {
      let drained = false
      return async (cmd: string) => {
        if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
        if (drained) return { ok: true, records: [] }
        drained = true
        return { ok: true, records: [
          { seq: 1, at: Date.now(), kind: 'delivery', fromSessionId: from, toSessionId: to, toTaskId, messageId },
          { seq: 2, at: Date.now(), kind: 'delivery', fromSessionId: from, toSessionId: to, toTaskId, messageId: `${messageId}-b` },
        ], more: false }
      }
    }
    // The host's copy names the lead that took over, so a send to the old one is refused there too.
    const slice = await buildHostSlice('devbox')
    expect(slice.tasks.find((t) => t.id === oldLead)?.handed_over_to).toMatchObject({ id: vpLead, title: 'Garden lead' })
    expect(slice.tasks.find((t) => t.id === vpLead)?.handed_over_to).toBeUndefined()
    const before = delivered.length
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-old-lead') as never })
    expect((await task(oldLead)).phase).toBe('COMPLETE')
    const told = delivered.slice(before).filter((d) => d.sid === S)
    // Two deliveries, one note.
    expect(told).toHaveLength(1)
    expect(told[0]!.text).toContain('While the Walnut server was away, your host delivered you a message')
    expect(told[0]!.text).toContain(`You no longer lead Seeds: the user put it under "Garden lead" (${vpLead})`)
    expect(told[0]!.text).toContain('outcome="handed-over"')
    expect(delivered.slice(before).some((d) => d.sid === A)).toBe(false)

    // A message from the lead that took over is not an ask to pass back to it: no note. Another
    // project it took (one session per task, so another lead), so the once-a-while rule is not what holds it.
    const shedLead = await newTask('Shed lead', { project: 'Shed' })
    await updateTaskRaw(shedLead, { org_role: 'lead' })
    await updateTaskRaw(vpLead, { org_leads: ['Seeds', 'Shed'] })
    const V = '5eed1ead-0003-4003-8003-000000000003'
    const S3 = '5eed1ead-0004-4004-8004-000000000004'
    await createSessionRecord(V, vpLead, 'Garden', '/work', { host: 'devbox', title: 'Garden lead' })
    await createSessionRecord(S3, shedLead, 'Shed', '/work', { host: 'devbox', title: 'Shed lead' })
    await api('POST', `/api/v1/tasks/${shedLead}/complete`)
    const fromSuccessor = delivered.length
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-from-vp', S3, shedLead, V) as never })
    expect((await task(shedLead)).phase).toBe('COMPLETE')
    expect(delivered.slice(fromSuccessor)).toHaveLength(0)

    // A lead that leads its project reopens on a peer's message as any task, and hears nothing of the kind.
    const pondLead = await newTask('Pond lead', { project: 'Pond' })
    await updateTaskRaw(pondLead, { org_role: 'lead' })
    const S2 = '5eed1ead-0002-4002-8002-000000000002'
    await createSessionRecord(S2, pondLead, 'Pond', '/work', { host: 'devbox', title: 'Pond lead' })
    await api('POST', `/api/v1/tasks/${pondLead}/complete`)
    const again = delivered.length
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-own-lead', S2, pondLead) as never })
    expect((await task(pondLead)).phase).toBe('IN_PROGRESS')
    expect(delivered.slice(again)).toHaveLength(0)
  })

  it('a person\'s message a host delivered while no server led is filed in the lead\'s Threads, under his Follow up\'s thread', async () => {
    // offline-host-core.ts deliverHuman keeps his words and the thread on the record; an older host's record has neither.
    process.env.WALNUT_THREAD_JOIN_SECS = '0'
    try {
      const { ensureProjectLead } = await import('../../src/core/org/org-store.js')
      const threads = await import('../../src/core/org/threads-store.js')
      const lead = (await ensureProjectLead('Orchard')).id
      const S = '0c4a2d11-0005-4005-8005-000000000005'
      await createSessionRecord(S, lead, 'Orchard', '/work', { host: 'devbox', title: 'Orchard lead' })
      const { updateThread } = await import('../../src/core/org/threads-model.js')
      /** The lead's own write at a time of its own (the store's doors write at now). */
      const leadWrites = (id: string, reply: string, atMs: number) => threads.writeThreadsFor(lead, (cur) => ({ file: updateThread(cur, id, { state: 'answered', reply }, `task:${lead}`, new Date(atMs).toISOString()).file, out: null }))
      const opened = await threads.fileThreadMessage(lead, { text: 'Prune the apple trees', via: 'chat', at: new Date(Date.now() - 900_000).toISOString() })
      await leadWrites(opened.thread.id, 'Pruned them.', Date.now() - 600_000)
      // The same order with the lead's answer to it taken before the drain (thread-late.ts): that card stays answered.
      const plums = await threads.fileThreadMessage(lead, { text: 'Net the plum tree', via: 'chat', at: new Date(Date.now() - 900_000).toISOString() })
      await leadWrites(plums.thread.id, 'Netted it.', Date.now() - 600_000)
      await leadWrites(plums.thread.id, 'Netted it and pegged the net down.', Date.now() - 30_000)
      const plumsBefore = (await threads.readThreads(lead)).threads.find((x) => x.id === plums.thread.id)!
      const sentAt = Date.now() - 60_000
      let drained = 0
      const send = async (cmd: string) => {
        if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
        if (drained++) return { ok: true, records: [] }
        return { ok: true, records: [
          { seq: 1, at: sentAt, kind: 'delivery', fromSessionId: '', toSessionId: S, messageId: 'qm-alone-orchard1', words: 'the pears too', threadId: opened.thread.id },
          { seq: 2, at: sentAt + 1000, kind: 'resume', sid: S, taskId: lead, messageId: 'qm-alone-orchard2', words: 'Order new stakes' },
          // An older host's record: no words, nothing filed, as before.
          { seq: 3, at: sentAt + 2000, kind: 'delivery', fromSessionId: '', toSessionId: S, messageId: 'qm-alone-orchard3' },
          { seq: 4, at: sentAt, kind: 'delivery', fromSessionId: '', toSessionId: S, messageId: 'qm-alone-orchard4', words: 'peg it down', threadId: plums.thread.id },
        ], more: false }
      }
      await runOfflineHandover({ hostKey: 'devbox', send } as never)
      const list = (await threads.readThreads(lead)).threads
      const t = list.find((x) => x.id === opened.thread.id)!
      expect(t.messages.at(-1)).toMatchObject({ via: 'follow-up', text: 'the pears too', at: new Date(sentAt).toISOString() })
      expect(t.state).toBe('working')
      expect(list.find((x) => x.messages.some((m) => m.text === 'Order new stakes'))!.messages).toEqual([expect.objectContaining({ via: 'chat' })])
      expect(list).toHaveLength(3)
      const p = list.find((x) => x.id === plums.thread.id)!
      expect(p).toMatchObject({ state: 'answered', updatedAt: plumsBefore.updatedAt, reply: plumsBefore.reply })
      expect(p.messages.map((m) => m.text)).toEqual(['Net the plum tree', 'peg it down'])
      // Drained again (the Mac crashed before its ack): one message each.
      drained = 0
      await runOfflineHandover({ hostKey: 'devbox', send } as never)
      const again = (await threads.readThreads(lead)).threads
      expect(again.flatMap((x) => x.messages).filter((m) => m.text === 'the pears too')).toHaveLength(1)
      expect(again.flatMap((x) => x.messages).filter((m) => m.text === 'Order new stakes')).toHaveLength(1)
    } finally {
      delete process.env.WALNUT_THREAD_JOIN_SECS
    }
  })

  it('a Threads filing that throws neither fails the record nor skips its own effects: the task reopens, the next record applies', async () => {
    const { ensureProjectLead } = await import('../../src/core/org/org-store.js')
    const threads = await import('../../src/core/org/threads-store.js')
    const lead = (await ensureProjectLead('Vineyard')).id
    const S = '0c4a2d11-0006-4006-8006-000000000006'
    await createSessionRecord(S, lead, 'Vineyard', '/work', { host: 'devbox', title: 'Vineyard lead' })
    const worker = await newTask('Tie the vines', { project: 'Vineyard' })
    const W = '0c4a2d11-0007-4007-8007-000000000007'
    await createSessionRecord(W, worker, 'Vineyard', '/work', { host: 'devbox', title: 'Tie the vines' })
    await api('POST', `/api/v1/tasks/${worker}/complete`)
    filingFaults.throwFor.add('qm-alone-vine1')
    const acked: number[] = []
    let drained = 0
    const send = async (cmd: string, p?: Record<string, unknown>) => {
      // v1 acks up to a seq (offline.ack upTo), v2 by seqs.
      if (cmd === 'offline.ack') { acked.push(typeof p?.upTo === 'number' ? p.upTo : Math.max(...((p?.seqs as number[]) ?? [0]))); return { ok: true, remaining: 0 } }
      if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
      if (drained++) return { ok: true, records: [] }
      return { ok: true, records: [
        { seq: 1, at: Date.now(), kind: 'delivery', fromSessionId: '', toSessionId: W, messageId: 'qm-alone-vine1', words: 'use the soft twine' },
        { seq: 2, at: Date.now() - 1000, kind: 'resume', sid: S, taskId: lead, messageId: 'qm-alone-vine2', words: 'Order more posts' },
      ], more: false }
    }
    try {
      await runOfflineHandover({ hostKey: 'devbox', send } as never)
    } finally {
      filingFaults.throwFor.delete('qm-alone-vine1')
    }
    expect(Math.max(...acked), 'both records acked: the throw held nothing').toBe(2)
    // The delivery's own effect ran: his message reopened the completed task, as online.
    expect((await task(worker)).phase).not.toBe('COMPLETE')
    expect((await threads.readThreads(lead)).threads.flatMap((x) => x.messages).filter((m) => m.text === 'Order more posts')).toHaveLength(1)
  })

  it('his words in the box of a thing a close left him, delivered by a host alone: that thing is over once the record drains', async () => {
    const id = await newTask('Pear bed', { project: 'Orchard' })
    const S = '0c4a2d11-0026-4026-8026-000000000026'
    await createSessionRecord(S, id, 'Orchard', '/work', { host: 'devbox', title: 'Pear bed' })
    const at = new Date(Date.now() - 120_000).toISOString(), box = 'hold-0a1b2c3d4e5f'
    await updateTaskRaw(id, { result_report: { status: 'done', at, owed: { items: ['order the netting', 'oil the hinge'], ask: 'order the netting', at, by: 'test', item_ids: { 'order the netting': box, 'oil the hinge': 'hold-111111111111' } } } } as never)
    let drained = 0
    const send = async (cmd: string) => {
      if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
      if (drained++) return { ok: true, records: [] }
      return { ok: true, records: [{ seq: 1, at: Date.now() - 60_000, kind: 'delivery', fromSessionId: '', toSessionId: S, messageId: 'qm-alone-pear1', person: true, words: 'Ordered', threadAsk: box }], more: false }
    }
    await runOfflineHandover({ hostKey: 'devbox', send } as never)
    expect((await task(id)).result_report?.owed).toMatchObject({ items: ['oil the hinge'], ended: [{ item: 'order the netting', by: 'human', row: 'qm-alone-pear1' }] })
  })

  it("a host's replayed delivery is the program's by the sender it recorded, complete or not", async () => {
    // core/sessions/plugin-run.ts programRunDelivery: `external` (a job online) is the program's in any
    // program run; no sender and no person's mark ('', a job's follower.send) is the program's in a
    // plugin's run only; a session's is the program's only when its own task is a program run.
    const res = await fetch(`${root()}/api/v1/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-walnut-caller-sid': 'external' },
      body: JSON.stringify({ title: 'Ticket 7', project: 'Acme', tags: ['walnut:plugin-run'] }),
    })
    expect(res.status).toBe(201)
    const run = ((await res.json()) as { task: { id: string } }).task.id
    const imported = await newTask('Imported run 8', { tags: ['walnut:external-sessions', 'walnut:program-run'] })
    const R = '0ff1ce00-0007-4007-8007-000000000007'
    const I = '0ff1ce00-0008-4008-8008-000000000008'
    await createSessionRecord(R, run, 'Acme', '/work', { host: 'devbox', title: 'Ticket 7' })
    await createSessionRecord(I, imported, 'Acme', '/work', { host: 'devbox', title: 'Imported run 8' })
    let seq = 0
    const drainOnce = (messageId: string, from: string, to: string, toTaskId: string) => {
      let drained = false
      return async (cmd: string) => {
        if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
        if (drained) return { ok: true, records: [] }
        drained = true
        return { ok: true, records: [{ seq: ++seq, at: Date.now(), kind: 'delivery', fromSessionId: from, toSessionId: to, toTaskId, messageId }], more: false }
      }
    }
    const tags = async (id: string) => ((await task(id)).tags as string[] | undefined) ?? []
    // Complete, a job's message online-shaped (`external`): reopened, still the program's.
    await api('POST', `/api/v1/tasks/${run}/complete`)
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-job', 'external', R, run) as never })
    expect((await task(run)).phase).toBe('IN_PROGRESS')
    expect(await tags(run)).toEqual(['walnut:plugin-run'])
    // Not complete, no sender and no person's mark into the plugin's run: the phase stays, and it is still the program's.
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-follower', '', R, run) as never })
    expect(await tags(run)).toEqual(['walnut:plugin-run'])
    // No sender into an imported program run: someone else's, adopted as on main.
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-follower-2', '', I, imported) as never })
    expect(await tags(imported)).toEqual([])
    // The session of another run of the program: the program's too (two runs sharing a finding).
    const res2 = await fetch(`${root()}/api/v1/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-walnut-caller-sid': 'external' },
      body: JSON.stringify({ title: 'Ticket 9', project: 'Acme', tags: ['walnut:plugin-run'] }),
    })
    expect(res2.status).toBe(201)
    const sibling = ((await res2.json()) as { task: { id: string } }).task.id
    const R2 = '0ff1ce00-0009-4009-8009-000000000009'
    await createSessionRecord(R2, sibling, 'Acme', '/work', { host: 'devbox', title: 'Ticket 9' })
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-sibling', R2, R, run) as never })
    expect(await tags(run)).toEqual(['walnut:plugin-run'])
    // A regular task's session's message into the plugin's run: another task's, which never makes a
    // program's run a regular task (only a person's does); the phase stays.
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce('qm-offline-peer', A, R, run) as never })
    expect((await task(run)).phase).toBe('IN_PROGRESS')
    expect(await tags(run)).toEqual(['walnut:plugin-run'])
  })

  it('a person\'s message a host delivered while no server led makes the plugin\'s run his, whether its session was live or stopped', async () => {
    // The mark is the online judgment (send-sent-by.ts routeIsPerson), kept by offline-host-core.ts deliverHuman;
    // `words` alone says the same on a record from a host older than the mark. A plugin job's send has neither.
    let n = 0
    const newRun = async (o: { complete?: boolean } = {}) => {
      n++
      const res = await fetch(`${root()}/api/v1/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-walnut-caller-sid': 'external' },
        body: JSON.stringify({ title: `Order ${n}`, project: 'Acme', tags: ['walnut:plugin-run'] }),
      })
      expect(res.status).toBe(201)
      const id = ((await res.json()) as { task: { id: string } }).task.id
      const sid = `0ff1ce00-00a${n}-400a-800a-00000000000a`
      await createSessionRecord(sid, id, 'Acme', '/work', { host: 'devbox', title: `Order ${n}` })
      if (o.complete) await api('POST', `/api/v1/tasks/${id}/complete`)
      return { id, sid }
    }
    const tags = async (id: string) => ((await task(id)).tags as string[] | undefined) ?? []
    let seq = 500
    const drain = async (records: Array<Record<string, unknown>>) => {
      let drained = false
      await runOfflineHandover({ hostKey: 'devbox', send: (async (cmd: string) => {
        if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
        if (drained) return { ok: true, records: [] }
        drained = true
        return { ok: true, records: records.map((r) => ({ seq: ++seq, at: Date.now(), ...r })), more: false }
      }) as never })
    }
    const live = await newRun()
    const older = await newRun()
    const liveDone = await newRun({ complete: true })
    const stopped = await newRun()
    const stoppedDone = await newRun({ complete: true })
    const answered = await newRun()
    const jobAnswered = await newRun()
    const jobLive = await newRun()
    const jobStopped = await newRun({ complete: true })
    const d = (r: { sid: string }, id: string, more: Record<string, unknown>) => ({ kind: 'delivery', fromSessionId: '', toSessionId: r.sid, messageId: id, ...more })
    const s = (r: { id: string; sid: string }, id: string, more: Record<string, unknown>) => ({ kind: 'resume', sid: r.sid, taskId: r.id, messageId: id, ...more })
    // These two answered before the host's journal drained: a program's run is handed back read.
    const { applySessionPhase } = await import('../../src/core/phase.js')
    const { noteTurnEnd } = await import('../../src/core/sessions/turn-ends.js')
    for (const r of [answered, jobAnswered]) {
      await applySessionPhase(r.id, 'session:turn-start', 'test', { sessionId: r.sid })
      await noteTurnEnd(r.sid, Date.now())
      await applySessionPhase(r.id, 'session:result', 'test', { sessionId: r.sid })
      expect(await task(r.id)).toMatchObject({ phase: 'NEED_ACTION', unread: false })
    }
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    // Three days stopped: nothing looks at such a session again, so its task is never left at work for it.
    for (const r of [stopped, stoppedDone, jobStopped]) await updateSessionRecord(r.sid, { process_status: 'stopped', last_status_change: new Date(Date.now() - 3 * 86_400_000).toISOString() })
    const failed = await newRun()
    await updateSessionRecord(failed.sid, { process_status: 'error', errorMessage: 'gone' })
    const { completeTask, updateTask } = await import('../../src/core/task-manager.js')
    // What happened to a task after he wrote an hour ago: he parked it, he closed it, the idle sweep closed it.
    const parked = await newRun()
    await updateTask(parked.id, { phase: 'WAITING' })
    const closedByHim = await newRun()
    await completeTask(closedByHim.id, { byPerson: true })
    const swept = await newRun()
    await completeTask(swept.id, { source: 'program-run-idle' })
    for (const r of [parked, closedByHim, swept]) await updateSessionRecord(r.sid, { process_status: 'stopped' })
    const hourAgo = Date.now() - 3_600_000
    await drain([
      // The mark alone: the host dropped the oldest words, never the mark.
      d(live, 'qm-person-1', { person: true }),
      d(older, 'qm-person-2', { words: 'look at the north gate too' }),
      d(liveDone, 'qm-person-3', { person: true, words: 'one more thing' }),
      s(stopped, 'qm-person-4', { person: true, words: 'start again please' }),
      s(stoppedDone, 'qm-person-5', { person: true, words: 'start again please' }),
      d(answered, 'qm-person-6', { at: Date.now() - 3_600_000, person: true, words: 'an hour ago' }),
      d(jobAnswered, 'qm-job-3', { at: Date.now() - 3_600_000 }),
      s(failed, 'qm-person-7', { person: true }),
      s(parked, 'qm-person-8', { at: hourAgo, person: true }),
      s(closedByHim, 'qm-person-9', { at: hourAgo, person: true }),
      s(swept, 'qm-person-10', { at: hourAgo, person: true }),
      d(jobLive, 'qm-job-1', {}),
      s(jobStopped, 'qm-job-2', {}),
    ])
    for (const r of [live, older, liveDone, stopped, stoppedDone, answered, failed, parked, closedByHim, swept]) expect(await tags(r.id), r.sid).toEqual([])
    // A run complete when he wrote works again; the answer to him that ended before the drain is his to read.
    expect((await task(liveDone.id)).phase).toBe('IN_PROGRESS')
    expect(await task(answered.id)).toMatchObject({ phase: 'NEED_ACTION', unread: true })
    // A session that reads ended here was started for him there: handed back unread at once.
    for (const r of [stopped, stoppedDone, failed, swept]) expect(await task(r.id), r.sid).toMatchObject({ phase: 'NEED_ACTION', unread: true })
    // What he did after he wrote stands.
    expect((await task(parked.id)).phase).toBe('WAITING')
    expect((await task(closedByHim.id)).phase).toBe('COMPLETE')
    // A job's own message, live or as the resume of its stopped session: still the program's.
    expect(await task(jobAnswered.id)).toMatchObject({ phase: 'NEED_ACTION', unread: false })
    for (const r of [jobLive, jobStopped, jobAnswered]) expect(await tags(r.id), r.sid).toEqual(['walnut:plugin-run'])
    expect((await task(jobStopped.id)).phase).toBe('COMPLETE')
  })

  it('a queued park carrying the retired wait_report lands; a refusal is the caller\'s, a Walnut failure carries its session', async () => {
    // 2026-10-05 21:40Z: a session started before wait_report was retired parked
    // its task while the server was away; the replay refused the whole write for
    // that one field, the park was lost, and the log line became a card with no
    // way to retire (no session, no task named).
    const { log } = await import('../../src/logging/index.js')
    const { recoveryKeyOf } = await import('../../src/core/notifications/log-error-bridge.js')
    const errors = vi.spyOn(log.session, 'error')
    const warns = vi.spyOn(log.session, 'warn')
    try {
      const parked = await newTask('Parked while the server was away')
      const parkedBefore = await task(parked)
      const refused = await newTask('Refused at replay, again')
      const refusedBefore = await task(refused)
      delivered.length = 0
      const now = Date.now()
      const records: OfflineRecord[] = [
        { seq: 1, at: now, kind: 'op', op: 'task_update', callerSid: B, base: String(parkedBefore.updated_at),
          args: { id: parked, phase: 'WAITING', wait_until: '2d', wait_report: 'PR 123 is pushed; waiting on review.' } },
        { seq: 2, at: now, kind: 'op', op: 'task_update', callerSid: B, base: String(refusedBefore.updated_at),
          args: { id: refused, parent_task_id: refused } },
        // A record Walnut itself cannot apply (malformed on the wire).
        { seq: 3, at: now, kind: 'op', op: 'task_update', callerSid: A, args: undefined as never },
      ]
      let drained = false
      const result = await runOfflineHandover({
        hostKey: 'devbox',
        send: async (cmd) => {
          if (cmd !== 'offline.drain') return { ok: true, remaining: 0 }
          if (drained) return { ok: true, records: [] }
          drained = true
          return { ok: true, records }
        },
      })

      expect(result).toMatchObject({ records: 3, replayed: 1, failed: 2 })
      const after = await task(parked)
      expect(after.phase).toBe('WAITING')
      expect(Date.parse(String(after.wait_until)) - now).toBeGreaterThan(47 * 3_600_000)
      // The park is not among the changes its session is told did not land.
      expect(delivered.map((d) => d.text).join('\n')).not.toContain(parked)

      const handoverErrors = errors.mock.calls.filter(([msg]) => String(msg).startsWith('offline handover'))
      const handoverWarns = warns.mock.calls.filter(([msg]) => String(msg).startsWith('offline handover'))
      // The server's refusal is the answer the same call gets online: a warn
      // naming the write, never an error card.
      expect(handoverWarns).toContainEqual(['offline handover: queued write refused', expect.objectContaining({
        host: 'devbox', op: 'task_update', taskId: refused, callerSid: B, error: expect.stringContaining('self_parent'),
      })])
      expect(handoverErrors.map(([, meta]) => (meta as { seq: number }).seq)).toEqual([3])
      // Walnut's own failure names its session (the card's deep link), and its
      // lifecycle is the drain's: the host's next drain with nothing waiting
      // retires it (src/core/offline-merge/drain-recovery.ts).
      const [msg, meta] = handoverErrors[0]
      expect(meta).toMatchObject({ host: 'devbox', kind: 'op', sessionId: A })
      expect(recoveryKeyOf({ subsystem: 'session', message: String(msg), meta: meta as Record<string, unknown> })).toBe('host:devbox:offline-drain')
    } finally {
      errors.mockRestore()
      warns.mockRestore()
    }
  })

  it('a row this server already settled is never reopened by an import', async () => {
    const row = await createSessionRequest({ fromSessionId: A, toSessionId: B, toTaskId: child, text: 'q' })
    const { settleNotified } = await import('../../src/core/session-requests.js')
    await settleNotified(row.id, 'completed')
    const r = await runOfflineHandover({
      hostKey: 'devbox',
      send: (() => {
        let n = 0
        return async (cmd: string) => cmd === 'offline.drain' && n++ === 0
          ? { ok: true, records: [{ seq: 1, at: Date.now(), kind: 'row', row: { ...row, toSessionId: B, status: 'pending' } }] }
          : { ok: true, records: [] }
      })(),
    })
    expect(r.imported).toBe(0)
    expect(await getSessionRequest(row.id)).toMatchObject({ status: 'notified' })
  })

  it('a host\'s late answer reaches a row the server settled without one: its row and its copy settle read replied', async () => {
    // 2026-11-22: the turn end's notice settled it notified first; the host's answer came after.
    const own = await createSessionRequest({ fromSessionId: A, toSessionId: B, toTaskId: child, text: 'host owns this' })
    const copy = await createSessionRequest({ fromSessionId: A, toSessionId: B, toTaskId: child, text: 'host holds a copy' })
    await settleNotified(own.id, 'completed')
    await settleNotified(copy.id, 'timeout')
    const at = new Date().toISOString()
    const records = [
      { seq: 1, at: Date.now(), kind: 'row', row: { ...own, status: 'replied', settledAt: at } },
      { seq: 2, at: Date.now(), kind: 'settle', requestId: copy.id, status: 'replied' },
    ] as unknown as OfflineRecord[]
    let n = 0
    const r = await runOfflineHandover({
      hostKey: 'devbox',
      send: async (cmd) => cmd === 'offline.drain' && n++ === 0 ? { ok: true, records } : { ok: true, records: [] },
    })
    expect(r).toMatchObject({ imported: 1, settled: 1 })
    expect(await getSessionRequest(own.id)).toMatchObject({ status: 'replied', lateFrom: 'notified' })
    expect(await getSessionRequest(copy.id)).toMatchObject({ status: 'replied', lateFrom: 'expired' })
  })

  it('a review score journalled with an offline reply lands on the replier\'s task, once, and never over a newer one', async () => {
    const reviewer = await newTask('Review: offline score')
    const row = await createSessionRequest({ fromSessionId: A, toSessionId: B, toTaskId: reviewer, text: 'score it' })
    const copyRow = await createSessionRequest({ fromSessionId: A, toSessionId: B, toTaskId: reviewer, text: 'and this one' })
    const t0 = Date.now()
    const records = [
      { seq: 1, at: t0, kind: 'row', row: { ...row, status: 'replied', settledAt: new Date(t0).toISOString() },
        score: { function: 8, ux: 7.5, ui: 9, at: new Date(t0).toISOString(), taskId: reviewer } },
      // An older one (a copy settled earlier on its clock) never replaces the newer score.
      { seq: 2, at: t0, kind: 'settle', requestId: copyRow.id, status: 'replied',
        score: { function: 3, ux: 3, ui: 3, at: new Date(t0 - 60_000).toISOString(), taskId: reviewer } },
    ] as unknown as OfflineRecord[]
    const drainOnce = () => {
      let n = 0
      return async (cmd: string) => cmd === 'offline.drain' && n++ === 0 ? { ok: true, records } : { ok: true, records: [] }
    }
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce() })
    const kept = (await task(reviewer)).review_score as Record<string, unknown>
    expect(kept).toMatchObject({ function: 8, ux: 7.5, ui: 9, at: new Date(t0).toISOString(), via: 'reply', request_id: row.id })
    // A replay of the same journal (an ack lost) changes nothing.
    await runOfflineHandover({ hostKey: 'devbox', send: drainOnce() })
    expect((await task(reviewer)).review_score).toEqual(kept)
  })

  it('a notice waits for a running handover, and never longer than its bound', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const job = runOfflineHandover({
      hostKey: 'slowbox',
      send: async (cmd) => { if (cmd === 'offline.drain') await gate; return { ok: true, records: [] } },
    })
    let waited = false
    const waiting = waitForOfflineHandovers(5_000).then(() => { waited = true })
    await new Promise((r) => setTimeout(r, 50))
    expect(waited).toBe(false)
    release()
    await waiting
    await job
    expect(waited).toBe(true)
    // A handover that never ends: only the notice's own 200 ms bound can let it go on.
    const stuck = runOfflineHandover({ hostKey: 'stuckbox', send: () => never() })
    const armed = await timersArmed(() => waitForOfflineHandovers(200))
    expect(armed.outcome.status).toBe('fulfilled')
    expect(armed.delays).toContain(200)
    void stuck
  })
})

// -- Journal v2 (docs/plan/walnut-replica-servers-impl.md section 5, "Mac drain v2") --

describe('runOfflineHandover over journal v2', () => {
  /** A daemon stand-in that keeps every record not acked by seq, and hands them out again. */
  function v2Daemon(initial: Array<Record<string, unknown> & { seq: number }>) {
    const pending = new Map(initial.map((r) => [r.seq, r]))
    const calls: Array<{ cmd: string; params: Record<string, unknown> }> = []
    const conn = {
      hostKey: 'devbox',
      journalV2: true,
      alive: () => true,
      send: async (cmd: string, params: Record<string, unknown> = {}) => {
        calls.push({ cmd, params })
        if (cmd === 'offline.drain') return { ok: true, records: [...pending.values()].sort((a, b) => a.seq - b.seq), more: false, now: Date.now() }
        if (cmd === 'offline.ack') { for (const s of (params.seqs as number[]) ?? []) pending.delete(s); return { ok: true, remaining: pending.size } }
        return { ok: true }
      },
    }
    return { conn, pending, calls }
  }
  const v2 = (seq: number, taskId: string, fields: Record<string, { base: unknown; value: unknown }>, over: Record<string, unknown> = {}) =>
    ({ v: 2, seq, at: Date.now(), kind: 'task-fields', opId: `op-int-${seq}-${Math.random().toString(16).slice(2, 10)}`, rev: 1, actor: { kind: 'session', sid: B }, op: 'task_update', taskId, fields, ...over })
  const until = async (cond: () => boolean, ms = 10_000): Promise<void> => {
    const end = Date.now() + ms
    while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)) }
  }

  it('a close the host queued with a review score lands with the score kept on the task, as an online close keeps it', async () => {
    const t1 = await newTask('Review: queued close with a score')
    const before = await task(t1)
    const scoredAt = new Date(Date.now() - 5_000).toISOString()
    const d = v2Daemon([
      v2(1, t1, { phase: { base: String(before.phase), value: 'COMPLETE' } }, { op: 'task_complete', score: { function: 9, ux: 8.5, ui: 9, at: scoredAt, taskId: t1 } }),
    ])
    await runOfflineHandover(d.conn)
    const after = await task(t1)
    expect(after.phase).toBe('COMPLETE')
    expect(after.review_score).toMatchObject({ function: 9, ux: 8.5, ui: 9, at: scoredAt, via: 'complete' })

    // A close the task no longer needs (it was closed here meanwhile) still keeps the score it carried.
    const t2 = await newTask('Review: closed here before the replay')
    const b2 = await task(t2)
    await api('POST', `/api/v1/tasks/${t2}/complete`, {})
    expect((await task(t2)).phase).toBe('COMPLETE')
    const d2 = v2Daemon([
      v2(1, t2, { phase: { base: String(b2.phase), value: 'COMPLETE' } }, { op: 'task_complete', score: { function: 7, ux: 8, ui: 9, at: scoredAt, taskId: t2 } }),
    ])
    await runOfflineHandover(d2.conn)
    expect((await task(t2)).review_score).toMatchObject({ function: 7, ux: 8, ui: 9, at: scoredAt })
  })

  it('a run he closed from his phone through a host, after he wrote to it, stays closed whichever record drains first; a session\'s close does not hold his message back', async () => {
    const { createDevice, listDeviceRecords } = await import('../../src/core/device-auth.js')
    await createDevice('closing-phone', 'phone')
    const deviceId = (await listDeviceRecords()).find((x) => x.name === 'closing-phone')!.id
    const { updateTaskRaw } = await import('../../src/core/task-manager.js')
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js')
    const HOUR = 3_600_000
    let n = 0
    for (const [closer, first, ends] of [['phone', 'message', 'COMPLETE'], ['phone', 'close', 'COMPLETE'], ['session', 'close', 'NEED_ACTION']] as const) {
      n++
      const id = await newTask(`Closing order ${n}`)
      const sid = `0ff1ce00-00c${n}-400a-800a-00000000000a`
      await updateTaskRaw(id, { tags: ['walnut:plugin-run'], phase: 'IN_PROGRESS' }, { pluginRunMarker: true, fieldTimes: { at: new Date(Date.now() - 3 * HOUR).toISOString() } })
      await createSessionRecord(sid, id, 'Acme', '/work', { host: 'devbox', title: `Closing order ${n}` })
      await updateSessionRecord(sid, { process_status: 'stopped' })
      const actor = closer === 'phone' ? { kind: 'device', deviceId, name: 'closing-phone' } : { kind: 'session', sid }
      const close = v2(1, id, { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } }, { op: 'task_complete', opId: `op-closing-${n}`, at: Date.now() - HOUR, actor })
      const message = { seq: 1, at: Date.now() - 2 * HOUR, kind: 'resume', sid, taskId: id, messageId: `qm-closing-${n}`, person: true }
      for (const r of first === 'message' ? [message, close] : [close, message]) await runOfflineHandover(v2Daemon([r as never]).conn)
      const t = await task(id)
      expect(t, `closed by the ${closer}, the ${first} first`).toMatchObject({ phase: ends, ...(ends === 'COMPLETE' ? { completed_by_person: true } : { unread: true }) })
      expect((t.tags as string[] | undefined) ?? []).toEqual([])
    }
  })

  it('v2 records apply beside old v1 records, the drain names its kinds, and acks by exact seqs', async () => {
    const t1 = await newTask('v1 and v2 together')
    const before = await task(t1)
    const d = v2Daemon([
      { seq: 1, at: Date.now(), kind: 'op', op: 'task_update', args: { id: t1, title: 'v1 title' }, callerSid: B, base: String(before.updated_at) },
      v2(2, t1, { priority: { base: String(before.priority ?? 'none'), value: 'immediate' } }),
    ])
    await runOfflineHandover(d.conn)
    expect(await task(t1)).toMatchObject({ title: 'v1 title', priority: 'immediate' })
    const drain = d.calls.find((c) => c.cmd === 'offline.drain')!
    // `note`: a note written while this Mac was away (WP11); `session`: a new ask a host
    // started while this Mac was away (WP12, apply-session.ts); `session-meta`,
    // `inbox-state`, `chat-turn`, `memory`, `note-move`, `note-attachment`,
    // `conversation-edit`, `inbox-reply`: the cloud companion's (apply-session-meta.ts,
    // apply-inbox-state.ts, apply-chat-turn.ts, apply-memory.ts, apply-note-move.ts,
    // apply-note-attachment.ts, apply-conversation-edit.ts, apply-inbox-reply.ts); `session-send-direct`:
    // a send the companion delivered without this Mac (apply-session-send-direct.ts); `session-act`: what a
    // person did to a session through it (apply-session-act.ts); `approval-answer`: the person's answer on the phone to an ask
    // this Mac holds (apply-approval-answer.ts); `start-given`: a start the companion gave to a machine
    // (given-starts.ts); `task-create-keyed`: a create asked private or under a key, and
    // what follows it (offline-journal-core.ts lineKindOf).
    expect(drain.params).toEqual({ home: WALNUT_HOME, kinds: ['task-fields', 'task-create', 'task-move', 'board', 'device-revoke', 'note', 'session', 'session-meta', 'inbox-state', 'chat-turn', 'memory', 'note-move', 'note-attachment', 'conversation-edit', 'letter', 'inbox-reply', 'inbox-reply-pictures', 'inbox-reply-direct', 'agent-memory', 'start-asked', 'start-dropped', 'session-send-direct', 'session-act', 'approval-answer', 'start-given', 'task-create-keyed'] })
    // `now`: the Mac's clock as it acks (a host replica's overlay compares a manifest's asOf on it).
    expect(d.calls.filter((c) => c.cmd === 'offline.ack').map((c) => c.params)).toEqual([{ home: WALNUT_HOME, seqs: [1, 2], now: expect.any(Number) }])
    expect(d.pending.size).toBe(0)
  })

  it('a record that throws stops the batch (later records wait), is retried with backoff 3 times, then given up with the later records of its task', async () => {
    _setHandoverBackoffForTesting([40, 40, 40])
    const stuck = await newTask('Never answered')
    const other = await newTask('Unrelated, after it')
    const stuckBefore = await task(stuck)
    opFaults.unreachable.add(stuck)
    try {
      const d = v2Daemon([
        { seq: 1, at: Date.now(), kind: 'op', op: 'task_update', args: { id: stuck, title: 'lost?' }, callerSid: B, base: String(stuckBefore.updated_at) },
        v2(2, stuck, { priority: { base: 'none', value: 'immediate' } }),
        v2(3, other, { priority: { base: 'none', value: 'backlog' } }),
      ])
      await runOfflineHandover(d.conn)
      // The first attempt failed: nothing after it moved.
      expect(d.pending.size).toBe(3)
      expect((await task(other)).priority).not.toBe('backlog')
      await until(() => d.pending.size === 0)
      await runOfflineHandover(d.conn)
      const drains = d.calls.filter((c) => c.cmd === 'offline.drain').length
      expect(drains).toBeGreaterThanOrEqual(4)
      expect((await task(other)).priority).toBe('backlog')
      expect((await task(stuck)).priority).not.toBe('immediate')
      const { readConflictLog, conflictDir } = await import('../../src/core/offline-merge/conflict-log.js')
      const fs = await import('node:fs')
      const entries = fs.readdirSync(conflictDir()).flatMap((f) => readConflictLog(f.replace(/\.json$/, ''))?.entries ?? [])
      expect(entries.filter((e) => e.taskId === stuck && e.kind === 'given-up').map((e) => e.seq).sort()).toEqual([1, 2])
    } finally {
      opFaults.unreachable.delete(stuck)
      _setHandoverBackoffForTesting(null)
    }
  }, 30_000)

  it('a v1 record queued after a v2 record of the same task (an old Mac led between them) applies after it: the drain\'s own write is not a newer edit (R25)', async () => {
    const t = await newTask('Rolled back between two writes')
    const before = await task(t)
    const at = Date.now()
    const d = v2Daemon([
      v2(1, t, { title: { base: 'Rolled back between two writes', value: 'the newer Mac\'s title' } }, { at: at - 2_000 }),
      { seq: 2, at: at - 1_000, kind: 'op', op: 'task_update', args: { id: t, title: 'the old Mac\'s later title' }, callerSid: B, base: String(before.updated_at) },
    ])
    await runOfflineHandover(d.conn)
    expect(d.pending.size).toBe(0)
    // In seq order, each once: the later write wins.
    expect((await task(t)).title).toBe('the old Mac\'s later title')
  })

  it('a RefusedWrite is lettered at once; an unknown kind is left unacked', async () => {
    const t = await newTask('Refused v2')
    const { listLetters, getLetter } = await import('../../src/core/human-inbox/store.js')
    const lettersBefore = (await listLetters()).letters
    // A person's write (a paired phone) the Mac refuses is the user's to see; the same refusal of
    // a session's write goes back to that session alone (letter.ts refusedBySession), no letter.
    const { createDevice, listDeviceRecords } = await import('../../src/core/device-auth.js')
    await createDevice('refused-v2-phone')
    const deviceId = (await listDeviceRecords()).find((d) => d.name === 'refused-v2-phone')!.id
    const phone = { actor: { kind: 'device', deviceId, name: 'refused-v2-phone' } }
    const d = v2Daemon([
      v2(1, t, { title: { base: 'Refused v2', value: 'x' }, cwd: { base: '', value: '/srv/marina' } }, phone),
      { seq: 2, at: Date.now(), kind: 'session-from-the-future', opId: 'op-future-0000001' },
      v2(3, t, { priority: { base: 'none', value: 'important' } }),
      v2(4, t, { cwd: { base: '', value: '/srv/other' } }),
    ])
    await runOfflineHandover(d.conn)
    expect([...d.pending.keys()]).toEqual([2])
    expect((await task(t))).toMatchObject({ title: 'Refused v2', priority: 'important' })
    const letters = (await listLetters()).letters
    expect(letters.length).toBe(lettersBefore.length + 1)
    const added = letters.filter((letter) => !lettersBefore.some((prior) => prior.id === letter.id))
    const detail = await getLetter(added[0]!.id)
    // Field-level refusal details belong to the formatted body, not the short summary.
    expect(detail?.body).toContain('cwd')
    // The session's refused cwd (seq 4) is in no letter body or envelope.
    expect(JSON.stringify(detail)).not.toContain('/srv/other')
  })

  it('a record this Mac applied whose ack never reached the host (killed after apply, R14) is drained again on the next connect and lands once, by the applied-ops ledger', async () => {
    // A Board with a thread: a post is the write the ledger alone keeps from landing twice
    // (the drain posts under an id of its own; a create also has created_by_op).
    await api('PUT', `/api/v1/tasks/${parent}/board`, { html: '<h1>Drill</h1><walnut-thread id="drill" title="Drill"></walnut-thread>' })
    const posts = async () => (((await api('GET', `/api/v1/tasks/${parent}/board`)).threads as Record<string, Array<{ text: string }>> | undefined)?.drill ?? [])
      .filter((m) => m.text === 'Posted while the Mac was away, drained twice')
    const madeId = `${Date.now().toString(36)}-0f1e2d3c4b5a6978`
    const recs = [
      { v: 2, seq: 1, at: Date.now(), kind: 'board', opId: 'op-int-redrain-post1', rev: 1, actor: { kind: 'session', sid: B }, op: 'board_post', args: { task: parent, thread: 'drill', text: 'Posted while the Mac was away, drained twice' }, postId: 'bm-host-0011223344556677' },
      { v: 2, seq: 2, at: Date.now(), kind: 'task-create', opId: 'op-int-redrain-made1', rev: 1, actor: { kind: 'session', sid: B }, taskId: madeId, fields: { title: 'Made away, drained twice' }, placement: { project: 'Acme' } },
    ]
    // The host's journal: the first ack is lost (the Mac died right after it applied the batch).
    const pending = new Map(recs.map((r) => [r.seq, r]))
    const calls: Array<{ cmd: string; params: Record<string, unknown> }> = []
    let lostAcks = 1
    const conn = {
      hostKey: 'devbox', journalV2: true, alive: () => true,
      send: async (cmd: string, params: Record<string, unknown> = {}) => {
        calls.push({ cmd, params })
        if (cmd === 'offline.drain') return { ok: true, records: [...pending.values()].sort((a, b) => a.seq - b.seq), more: false, now: Date.now() }
        if (cmd === 'offline.ack') {
          if (lostAcks-- > 0) throw new Error('the link to the host dropped before the ack')
          for (const s of (params.seqs as number[]) ?? []) pending.delete(s)
          return { ok: true, remaining: pending.size }
        }
        return { ok: true }
      },
    }
    await expect(runOfflineHandover(conn)).rejects.toThrow(/dropped before the ack/)
    // Applied once, and still on the host: nothing was acked.
    expect(await posts()).toHaveLength(1)
    expect(pending.size).toBe(2)
    const { lookupJournaled } = await import('../../src/core/offline-merge/ledger.js')
    for (const r of recs) expect(lookupJournaled({ hostKey: 'devbox', home: WALNUT_HOME, opId: r.opId, rev: 1 }), r.opId).toMatchObject({ outcome: 'applied' })
    // The next connect drains the same two records again: the ledger skips both, and acks them.
    const second = await runOfflineHandover(conn)
    expect(second).toMatchObject({ records: 2, replayed: 0 })
    expect(pending.size).toBe(0)
    expect(calls.filter((c) => c.cmd === 'offline.ack').map((c) => c.params.seqs)).toEqual([[1, 2], [1, 2]])
    expect(await posts()).toHaveLength(1)
    const all = (await api('GET', '/api/tasks')).tasks as Array<{ title: string }>
    expect(all.filter((t) => t.title === 'Made away, drained twice')).toHaveLength(1)
  })
})

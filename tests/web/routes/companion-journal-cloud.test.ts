/**
 * Stage 3a of docs/plan/walnut-companion-unified-replica.md on a real CLOUD_MODE
 * server: a task write the companion takes while the Mac is away goes into its
 * journal v2 (core/companion-journal.ts), and the Mac drains it through
 * `POST /bridge/journal` (web/routes/bridge-journal.ts) with the real client
 * (cloud-ingest.ts postToCloudJournal: machine token, gzip).
 *
 * Pinned:
 *   - the door: only the Mac's machine credential passes; the three commands answer
 *     a host daemon's shapes; a bad call is refused, not thrown;
 *   - before the Mac ever drained (no `drains.json`), an away write is queued as
 *     before: a Mac that never drained the journal gets nothing in it;
 *   - after a drain named `task-fields`: an away field write is a journal record
 *     (base and value by field), not a queue file; a second one coalesces;
 *   - order per task: a task with a queued op keeps to the queue; a task with a
 *     record keeps to the journal, and an op the journal cannot take (an appended
 *     note) waits in the queue until the Mac acked the record, then flushes;
 *   - a copy round from the Mac does not undo a journaled write (the row is held);
 *   - slice 3c: an inbox flag the Mac did not take is an `inbox-state` record (a queued
 *     change of the same flag goes); after the ack it stays on the box's inbox until
 *     the copy passes the Mac's clock;
 *   - slice 3d: a task born here while the Mac is away is a `task-create` record (the id
 *     this box minted, its fields, its project), and an edit of it joins the journal
 *     behind it; before the Mac drained, both are queued as before;
 *   - slice 3b: a session metadata patch the Mac did not answer is a `session-meta`
 *     record by the same rules (its session's queued patches first; a patch queued
 *     behind its records waits for the ack);
 *   - the trigger asks the Mac (`server.journal.due`) only while records wait,
 *     unless asked to always; then it asks on until the Mac has read;
 *   - the journal and the kinds the Mac drains survive a restart of the module;
 *   - a task answered while its op still waits for a Mac that just left survives one too:
 *     the Mac's next copy keeps its row, and the op goes to the Mac once.
 *
 * The relay to the Mac (v1-control-relay.ts callPrimaryControl) is the real one,
 * with no bridge connected, except where a case swaps in an answering Mac.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-companion-journal-cloud', { CLOUD_MODE: true }))

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))

// The relay to the Mac: the real one unless a case answers for the Mac.
type Relay = typeof import('../../../src/web/routes/v1-control-relay.js')['callPrimaryControl']
let relayOverride: Relay | null = null
const relayCalls: Array<{ action: string; params: Record<string, unknown> | undefined }> = []
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => {
  const real = await orig<typeof import('../../../src/web/routes/v1-control-relay.js')>()
  return {
    ...real,
    callPrimaryControl: ((action, sid, params, timeoutMs) => {
      relayCalls.push({ action, params })
      return relayOverride ? relayOverride(action, sid, params, timeoutMs) : real.callPrimaryControl(action, sid, params, timeoutMs)
    }) as Relay,
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { isCreatedByKey, taskIdForKey } from '../../../src/core/task-create-key.js'
import { PRIMARY_ONLY_UPDATE_FIELDS } from '../../../src/core/leader/primary-task-fields.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { _resetDeviceAuthForTesting } from '../../../src/core/device-auth.js'
import { _resetCloudIngestForTesting, postToCloudJournal, postToCloudReplica } from '../../../src/core/cloud-ingest.js'
import { syncTaskReplica } from '../../../src/core/replication/task-replica.js'
import { APPLIED_V2_KINDS } from '../../../src/core/offline-merge/apply-v2.js'
import {
  _resetCompanionJournalForTesting, companionJournalRecords, companionJournalTaskIds, drainCompanionJournal, macDrains, tellMacJournalDue,
} from '../../../src/core/companion-journal.js'
import { _resetKnownTaskRowsForTesting, flushTaskQueue, listQueuedOps, undeliveredTaskOps } from '../../../src/core/task-queue.js'
import { _resetTaskReplicaStoreForTesting } from '../../../src/core/replication/task-replica-store.js'
import { enqueueSessionPatch, flushControlQueue } from '../../../src/core/control-queue.js'
import { CONTROL_QUEUE_DIR, HUMAN_INBOX_QUEUE_DIR } from '../../../src/constants.js'
import { humanInboxPaths, sendLetter } from '../../../src/core/human-inbox/store.js'
import type { Task } from '../../../src/core/types.js'

let server: HttpServer
let port = 0
const sha = (t: string) => crypto.createHash('sha256').update(t, 'utf-8').digest('hex')
const tok = () => crypto.randomBytes(16).toString('hex')
const T = { local: tok(), phone: tok(), otherMachine: tok() }
const NOW = '2026-10-21T08:00:00.000Z'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const A = 'mjrn01-aaaa'
const B = 'mjrn02-bbbb'
const D = 'mjrn04-dddd'
function task(id: string, title: string): Task {
  return { id, title, status: 'todo', phase: 'TODO', priority: 'none', project: 'Acme', source: 'local', session_ids: [], description: '', summary: '', note: '', created_at: NOW, updated_at: NOW } as Task
}
let macRows: Task[] = [task(A, 'Acme alpha'), task(B, 'Acme beta')]
const round = () => syncTaskReplica({
  view: async () => ({ tasks: macRows, registry: { projects: { Acme: { source: 'local' as const, order_index: 0 } }, task_groups: {}, custom_tiers: [] } }),
  post: postToCloudReplica,
})

async function call(p: string, init: RequestInit = {}, token = T.phone): Promise<{ status: number; body: Record<string, any> }> {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  })
  return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, any> }
}
const door = (cmd: string, params: Record<string, unknown>, token = T.local) =>
  call('/bridge/journal', { method: 'POST', body: JSON.stringify({ cmd, params }) }, token)

async function waitFor<V>(fn: () => Promise<V | null | undefined | false> | V | null | undefined | false, what: string, ms = 10_000): Promise<V> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v as V
    await sleep(50)
  }
  throw new Error(`timed out waiting for ${what}`)
}
const queuedFor = async (id: string) => (await listQueuedOps()).filter((o) => (o.type === 'update' || o.type === 'create') && o.task.id === id)
const recordsFor = (id: string) => companionJournalRecords().filter((r) => r.taskId === id)
const createTask = async (body: Record<string, unknown>): Promise<Task> => {
  const r = await call('/api/tasks', { method: 'POST', body: JSON.stringify(body) })
  expect(r.status).toBe(201)
  return r.body.task as Task
}
let X = ''
let C = ''
const patch = (id: string, body: Record<string, unknown>) => call(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
// Slice 3b: session metadata.
const S1 = 'sess-acme-one'
const S2 = 'sess-acme-two'
const patchSession = (sid: string, body: Record<string, unknown>) => call(`/api/v1/sessions/${sid}`, { method: 'PATCH', body: JSON.stringify(body) })
async function queuedPatches(sid: string): Promise<Array<{ opId: string; patch: Record<string, unknown> }>> {
  let names: string[] = []
  try { names = (await fs.readdir(CONTROL_QUEUE_DIR)).filter((n) => n.endsWith('.json')).sort() } catch { return [] }
  const out = []
  for (const n of names) {
    const op = JSON.parse(await fs.readFile(path.join(CONTROL_QUEUE_DIR, n), 'utf8'))
    if (op.sessionId === sid) out.push(op)
  }
  return out
}
const sessionRecords = (sid: string) => companionJournalRecords().filter((r) => r.kind === 'session-meta' && r.sid === sid)
// Slice 3c: inbox flags, on a letter git sync brought to the box.
let L = ''
const flagFiles = async (): Promise<Array<Record<string, unknown>>> => {
  let names: string[] = []
  try { names = (await fs.readdir(HUMAN_INBOX_QUEUE_DIR)).filter((n) => n.endsWith('.json')).sort() } catch { return [] }
  return Promise.all(names.map(async (n) => JSON.parse(await fs.readFile(path.join(HUMAN_INBOX_QUEUE_DIR, n), 'utf8'))))
}
const flagRecords = () => companionJournalRecords().filter((r) => r.kind === 'inbox-state')
const setFlag = (action: 'read' | 'pin' | 'archive', body: Record<string, boolean>) => call(`/api/v1/human-inbox/${L}/${action}`, { method: 'POST', body: JSON.stringify(body) })
const inboxLetter = async () => ((await call('/api/v1/human-inbox')).body.letters as Array<{ id: string; read: boolean; pinned: boolean }>).find((l) => l.id === L)

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const now = new Date().toISOString()
  await fs.writeFile(path.join(WALNUT_HOME, 'auth.json'), JSON.stringify({ devices: [
    { name: 'my-phone', id: 'd00000000000000c3', tokenHash: sha(T.phone), createdAt: now },
    { name: 'bridge-local', id: 'd00000000000000d4', tokenHash: sha(T.local), createdAt: now, kind: 'machine' },
    { name: 'bridge-devbox', id: 'd00000000000000e5', tokenHash: sha(T.otherMachine), createdAt: now, kind: 'machine' },
  ] }), { mode: 0o600 })
  L = (await sendLetter({ subject: 'Acme weekly digest', type: 'review', markdown: '# Digest', sender: { sessionId: 'sess-box', host: 'workstation' } })).id
  _resetDeviceAuthForTesting()
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  bridgeCfg = { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: T.local }
  _resetCloudIngestForTesting()
  await round()
}, 60_000)

afterAll(async () => {
  relayOverride = null
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the door', () => {
  it('only the Mac\'s machine credential passes', async () => {
    expect((await door('offline.drain', { kinds: ['task-fields'] }, '')).status).toBe(401)
    expect((await door('offline.drain', { kinds: ['task-fields'] }, tok())).status).toBe(401)
    expect((await door('offline.drain', { kinds: ['task-fields'] }, T.phone)).status).toBe(403)
    expect((await door('offline.drain', { kinds: ['task-fields'] }, T.otherMachine)).status).toBe(403)
    // None of those taught the box a kind.
    expect(macDrains('task-fields')).toBe(false)
    await expect(fs.stat(path.join(WALNUT_HOME, 'cache', 'journal', 'drains.json'))).rejects.toThrow()
  })

  it('a bad call is refused with a code, never thrown', async () => {
    expect(await door('offline.nope', {})).toEqual({ status: 400, body: { ok: false, error: 'unknown command', code: 'bad_request' } })
    expect(await door('offline.ack', {})).toEqual({ status: 400, body: { ok: false, error: 'offline.ack: missing seqs', code: 'bad_request' } })
    const blob = await door('offline.blob', { sha: 'not-a-sha', offset: 0 })
    expect(blob.status).toBe(200)
    expect(blob.body).toMatchObject({ ok: false })
    expect(typeof blob.body.code).toBe('string')
  })
})

describe('the Mac away, before it ever drained the journal', () => {
  it('a field write is queued as before, not journaled', async () => {
    const r = await patch(A, { title: 'Acme alpha, edited away' })
    expect(r.status).toBe(200)
    const [op] = await waitFor(async () => { const q = await queuedFor(A); return q.length ? q : null }, 'the edit of A to be queued')
    expect(op).toMatchObject({ type: 'update', fields: { title: { base: 'Acme alpha', value: 'Acme alpha, edited away' } } })
    expect(companionJournalRecords()).toEqual([])
  })

  it('each read of the journal says how many task writes wait in the queue beside it', async () => {
    const queued = (await listQueuedOps()).length
    expect(queued).toBeGreaterThan(0)
    expect(await undeliveredTaskOps()).toBe(queued)
    expect((await drainCompanionJournal(null)).taskQueue).toBe(queued)
  })

  it('a new task is queued as before, not journaled', async () => {
    X = (await createTask({ title: 'Acme kickoff, from the phone', project: 'Acme' })).id
    const [op] = await waitFor(async () => { const q = await queuedFor(X); return q.length ? q : null }, 'the create of X to be queued')
    expect(op).toMatchObject({ type: 'create', task: { id: X, title: 'Acme kickoff, from the phone' } })
    expect(companionJournalRecords()).toEqual([])
  })

  it('an inbox flag is queued as before, not journaled', async () => {
    const r = await setFlag('read', { read: true })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ queued: true, letter: { id: L, read: true } })
    expect((await flagFiles()).map((e) => `${e.field}:${e.value}:${e.state}`)).toEqual(['read:true:pending'])
    expect(flagRecords()).toEqual([])
  })

  it('a session change is queued as before, not journaled', async () => {
    const r = await patchSession(S1, { title: 'Acme one, renamed away' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ queued: true, session: { title: 'Acme one, renamed away' } })
    expect((await queuedPatches(S1)).map((o) => o.patch)).toEqual([{ title: 'Acme one, renamed away' }])
    expect(sessionRecords(S1)).toEqual([])
  })
})

describe('the Mac drained once: away writes go into the journal', () => {
  it('a drain answers a daemon\'s shape and keeps the kinds the Mac named', async () => {
    const r = await postToCloudJournal('offline.drain', { home: '/Users/someone/.open-walnut', kinds: [...APPLIED_V2_KINDS] })
    expect(r).toMatchObject({ ok: true, records: [], more: false })
    expect(typeof r.now).toBe('number')
    expect(r.taskQueue).toBe((await listQueuedOps()).length)
    expect(macDrains('task-fields')).toBe(true)
    const saved = JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'cache', 'journal', 'drains.json'), 'utf8'))
    expect(saved.kinds).toEqual([...APPLIED_V2_KINDS].sort())
  })

  it('a field write of a task with nothing queued is a journal record, by field', async () => {
    const r = await patch(B, { title: 'Acme beta, edited away' })
    expect(r.status).toBe(200)
    const [rec] = await waitFor(() => { const x = recordsFor(B); return x.length ? x : null }, 'the edit of B in the journal')
    expect(rec).toMatchObject({ kind: 'task-fields', op: 'task_update', taskId: B, fields: { title: { base: 'Acme beta', value: 'Acme beta, edited away' } } })
    expect(typeof rec.opId).toBe('string')
    expect(rec.actor).toBeUndefined()
    expect(await queuedFor(B)).toEqual([])
  })

  it('a second write of the same task joins its record', async () => {
    expect((await patch(B, { priority: 'important' })).status).toBe(200)
    const recs = await waitFor(() => { const x = recordsFor(B); return x.some((r) => (r.fields as Record<string, unknown>).priority) ? x : null }, 'the second edit of B in the journal')
    expect(recs).toHaveLength(1)
    expect(recs[0].fields).toMatchObject({ title: { value: 'Acme beta, edited away' }, priority: { value: 'important' } })
    expect(await queuedFor(B)).toEqual([])
  })

  it('a task with a queued op keeps to the queue (the Mac applies its writes in order)', async () => {
    expect((await patch(A, { priority: 'important' })).status).toBe(200)
    await waitFor(async () => (await queuedFor(A)).length === 2, 'the second edit of A to be queued')
    expect(recordsFor(A)).toEqual([])
  })

  it('an appended note of a journaled task waits in the queue behind its record', async () => {
    const r = await call(`/api/v1/tasks/${B}/notes`, { method: 'POST', body: JSON.stringify({ content: 'Watered the beds' }) })
    expect(r.status).toBeLessThan(300)
    const [op] = await waitFor(async () => { const q = await queuedFor(B); return q.length ? q : null }, 'the note of B to be queued')
    expect(op).toMatchObject({ type: 'update', append: { note: expect.stringContaining('Watered the beds') } })
    expect(recordsFor(B)).toHaveLength(1)
  })

  it('a session change (slice 3b) is a session-meta record; a session with a queued patch keeps to the queue', async () => {
    const r = await patchSession(S2, { title: 'Acme two, renamed away', human_note: 'Ask about the seed list', expectedHash: sha('').slice(0, 12) })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ queued: true, session: { title: 'Acme two, renamed away' } })
    expect(sessionRecords(S2).map((x) => x.patch)).toEqual([{ title: 'Acme two, renamed away', human_note: 'Ask about the seed list' }])
    // The note it was made from goes beside the patch (an older Mac refuses a patch with a field it does not know).
    expect(sessionRecords(S2)[0]).toMatchObject({ noteFrom: { text: '', hash: sha('').slice(0, 12) } })
    expect(await queuedPatches(S2)).toEqual([])
    expect((await patchSession(S1, { human_note: 'Second note' })).status).toBe(200)
    expect((await queuedPatches(S1)).map((o) => o.patch)).toEqual([{ title: 'Acme one, renamed away' }, { human_note: 'Second note' }])
    expect(sessionRecords(S1)).toEqual([])
    // A second change of a journaled session joins the journal.
    expect((await patchSession(S2, { output_mode: 'compact' })).status).toBeLessThan(500)
  })

  it('an inbox flag (slice 3c) is an inbox-state record; a newer one of a queued flag takes its place', async () => {
    const pin = await setFlag('pin', { pinned: true })
    expect(pin.body).toMatchObject({ queued: true, letter: { id: L, pinned: true, read: true } })
    expect(flagRecords().map((r) => `${r.letterId === L}:${r.field}:${r.value}`)).toEqual(['true:pinned:true'])
    expect(typeof flagRecords()[0].madeAt).toBe('number')
    // The read flag was queued: the newer change goes into the journal, the queued one goes.
    const unread = await setFlag('read', { read: false })
    expect(unread.body).toMatchObject({ queued: true, letter: { id: L, read: false, pinned: true } })
    expect(flagRecords().map((r) => `${r.field}:${r.value}`)).toEqual(['pinned:true', 'read:false'])
    expect(await flagFiles()).toEqual([])
    // The list (the git copy) shows both, with the changes on top.
    expect(await inboxLetter()).toMatchObject({ read: false, pinned: true })
  })

  it('a copy round from the Mac does not undo the journaled write', async () => {
    await round()
    const b = await call(`/api/tasks/${B}`)
    expect(b.body.task).toMatchObject({ title: 'Acme beta, edited away', priority: 'important' })
    expect([...companionJournalTaskIds()]).toEqual([B])
  })

  it('a task born here (slice 3d) is a task-create record; its edit joins the journal behind it', async () => {
    const t = await createTask({ title: 'Acme launch plan', project: 'Acme', priority: 'important', description: 'Draft from the phone' })
    C = t.id
    const [rec] = await waitFor(() => { const x = recordsFor(C); return x.length ? x : null }, 'the create of C in the journal')
    expect(rec).toMatchObject({ kind: 'task-create', taskId: C, placement: { project: 'Acme' }, fields: { title: 'Acme launch plan', priority: 'important', description: 'Draft from the phone' } })
    // Never a born default: the Mac's create makes those.
    expect(rec.fields).not.toHaveProperty('status')
    expect(rec.fields).not.toHaveProperty('phase')
    expect(await queuedFor(C)).toEqual([])
    expect((await patch(C, { title: 'Acme launch plan, v2' })).status).toBe(200)
    const recs = await waitFor(() => { const x = recordsFor(C); return x.length === 2 ? x : null }, 'the edit of C behind its create')
    expect(recs.map((r) => r.kind)).toEqual(['task-create', 'task-fields'])
    expect(recs[1].fields).toMatchObject({ title: { base: 'Acme launch plan', value: 'Acme launch plan, v2' } })
    expect(await queuedFor(C)).toEqual([])
    // A copy round from the Mac (it has no C yet) keeps the row.
    await round()
    expect((await call(`/api/tasks/${C}`)).body.task).toMatchObject({ title: 'Acme launch plan, v2' })
  })
})

describe('the trigger', () => {
  it('asks the Mac only while records wait (or when told to always); no bridge is no answer', async () => {
    relayCalls.length = 0
    expect(await tellMacJournalDue('test')).toBe(false)
    expect(relayCalls.map((c) => c.action)).toEqual(['server.journal.due'])
    expect(relayCalls[0].params).toEqual({ records: companionJournalRecords().length })
    expect(companionJournalRecords().length).toBeGreaterThan(1)
  })
})

describe('the Mac comes back', () => {
  it('the queue sends what it holds, except the op behind a record; the ack lets it go', async () => {
    const applied: string[] = []
    relayOverride = (async (action, _sid, params) => {
      if (action === 'server.tasks.apply') {
        const op = (params as { op: { opId: string; type: string; task?: { id: string } } }).op
        applied.push(`${op.task?.id}:${op.opId}`)
        return { ok: true, result: { applied: true, reason: 'updated' } }
      }
      // The inbox is read from the box's copy here (the Mac's own inbox relay is not under test).
      if (action.startsWith('server.human-inbox')) return { ok: false, failure: { kind: 'bridge_offline', message: 'not under test', notSent: true } }
      return { ok: true, result: { started: true } }
    }) as Relay
    try {
      await flushTaskQueue()
      expect(applied.map((a) => a.split(':')[0])).toEqual([A, X, A])
      expect(await queuedFor(A)).toEqual([])
      expect(await queuedFor(X)).toEqual([])
      expect(await queuedFor(B)).toHaveLength(1)

      // The session queue: S1's patches go, in order; a patch of S2 left behind its records waits.
      const sentPatches: Array<{ sid: string; patch: unknown }> = []
      const inner = relayOverride!
      relayOverride = (async (action, sid, params, t) => {
        if (action === 'patch') { sentPatches.push({ sid, patch: params }); return { ok: true, result: { session: {} } } }
        return inner(action, sid, params, t)
      }) as Relay
      await enqueueSessionPatch(S2, { title: 'Acme two, queued behind' })
      await flushControlQueue()
      expect(sentPatches).toEqual([
        { sid: S1, patch: { title: 'Acme one, renamed away' } },
        { sid: S1, patch: { human_note: 'Second note', note_from: {} } },
      ])
      expect(await queuedPatches(S1)).toEqual([])
      expect(await queuedPatches(S2)).toHaveLength(1)

      // The Mac answers now, and S2's changes are still held for it: a patch the phone makes of
      // S2 is kept behind them, never relayed past them (the Mac takes them by arrival, so the
      // held older one would win). S1 holds nothing, so its patch goes to the Mac.
      const now = await patchSession(S2, { title: 'Acme two, renamed when back' })
      expect(now.status).toBe(200)
      expect(now.body).toMatchObject({ queued: true, session: { title: 'Acme two, renamed when back' } })
      expect((await patchSession(S1, { title: 'Acme one, renamed when back' })).status).toBe(200)
      expect(sentPatches.slice(2)).toEqual([{ sid: S1, patch: { title: 'Acme one, renamed when back' } }])
      expect((await queuedPatches(S2)).map((o) => o.patch)).toEqual([{ title: 'Acme two, queued behind' }, { title: 'Acme two, renamed when back' }])

      // The Mac drains the journal (the handover's two calls).
      const drained = await postToCloudJournal('offline.drain', { home: '/Users/someone/.open-walnut', kinds: [...APPLIED_V2_KINDS] })
      const kinds = drained.records.map((r: { kind: string; taskId?: string; sid?: string }) => `${r.kind}:${r.taskId ?? r.sid}`)
      expect(kinds).toEqual([`task-fields:${B}`, `session-meta:${S2}`, `session-meta:${S2}`, 'inbox-state:undefined', 'inbox-state:undefined', `task-create:${C}`, `task-fields:${C}`])
      // A redrain before the ack hands the same records (frozen, as on a host).
      const seqs = drained.records.map((r: { seq: number }) => r.seq)
      const again = await postToCloudJournal('offline.drain', { home: '/x', kinds: [...APPLIED_V2_KINDS] })
      expect(again.records.map((r: { seq: number }) => r.seq)).toEqual(seqs)
      const macNow = Date.now() + 5_000
      expect(await postToCloudJournal('offline.ack', { home: '/x', seqs, now: macNow })).toMatchObject({ ok: true, remaining: 0 })
      expect(companionJournalRecords()).toEqual([])
      // The flags the Mac took stay on the inbox until the copy passes the Mac's clock.
      expect((await flagFiles()).map((e) => `${e.field}:${e.value}:${e.state}:${e.storeUpdatedAt}`).sort())
        .toEqual([`pinned:true:applied:${new Date(macNow).toISOString()}`, `read:false:applied:${new Date(macNow).toISOString()}`])
      expect(await inboxLetter()).toMatchObject({ read: false, pinned: true })
      const idx = JSON.parse(await fs.readFile(humanInboxPaths.indexFile, 'utf8'))
      idx.letters = idx.letters.map((l: Record<string, unknown>) => (l.id === L ? { ...l, read: false, pinned: true } : l))
      idx.lastUpdated = new Date(macNow + 1).toISOString()
      await fs.writeFile(humanInboxPaths.indexFile, JSON.stringify(idx))
      expect(await inboxLetter()).toMatchObject({ read: false, pinned: true })
      expect(await flagFiles()).toEqual([])
      await waitFor(async () => (await queuedPatches(S2)).length === 0, 'the patches of S2 to leave the queue')
      expect(sentPatches.filter((p) => p.sid === S2)).toEqual([
        { sid: S2, patch: { title: 'Acme two, queued behind' } },
        { sid: S2, patch: { title: 'Acme two, renamed when back' } },
      ])

      // The note held behind it goes now.
      await waitFor(async () => (await queuedFor(B)).length === 0, 'the note of B to leave the queue')
      expect(applied.filter((a) => a.startsWith(`${B}:`))).toHaveLength(1)
    } finally {
      relayOverride = null
    }
  })

  it('with nothing waiting the trigger does not ask, unless told to always', async () => {
    relayCalls.length = 0
    relayOverride = (async () => ({ ok: true, result: { started: true } })) as Relay
    try {
      expect(await tellMacJournalDue('sweep')).toBe(false)
      expect(relayCalls).toEqual([])
      expect(await tellMacJournalDue('bridge-connected', true)).toBe(true)
      expect(relayCalls.map((c) => c.action)).toEqual(['server.journal.due'])
    } finally {
      relayOverride = null
      await drainCompanionJournal(null)
    }
  })

  it('a Mac that took the ask and did not read is asked again until it has; one too old for it is not', async () => {
    const answers = (a: Awaited<ReturnType<Relay>>) => { relayOverride = (async () => a) as Relay }
    relayCalls.length = 0
    try {
      // Taken, and its read broke off there; then the link was cut in the middle of an ask.
      answers({ ok: true, result: { started: true } })
      expect(await tellMacJournalDue('bridge-connected', true)).toBe(true)
      answers({ ok: false, failure: { kind: 'bridge_offline', message: 'timed out' } })
      expect(await tellMacJournalDue('bridge-activity')).toBe(false)
      answers({ ok: true, result: { started: true } })
      expect(await tellMacJournalDue('sweep')).toBe(true)
      expect(relayCalls).toHaveLength(3)
      // It reads, with nothing there: no more asks.
      expect(await postToCloudJournal('offline.drain', { home: WALNUT_HOME, kinds: [...APPLIED_V2_KINDS] })).toMatchObject({ ok: true })
      expect(await tellMacJournalDue('sweep')).toBe(false)
      expect(relayCalls).toHaveLength(3)

      answers({ ok: false, failure: { kind: 'needs_upgrade', message: 'Unknown control action: server.journal.due' } })
      expect(await tellMacJournalDue('bridge-connected', true)).toBe(false)
      expect(await tellMacJournalDue('sweep')).toBe(false)
      expect(relayCalls).toHaveLength(4)
    } finally {
      relayOverride = null
    }
  })
})

describe('a restart', () => {
  it('the journal and the kinds the Mac drains are read back from disk', async () => {
    expect((await patch(B, { title: 'Acme beta, edited again' })).status).toBe(200)
    await waitFor(() => recordsFor(B).length === 1, 'the third edit of B in the journal')
    _resetCompanionJournalForTesting()
    expect(macDrains('task-fields')).toBe(true)
    expect(recordsFor(B)).toHaveLength(1)
    expect(recordsFor(B)[0].fields).toMatchObject({ title: { base: 'Acme beta, edited away', value: 'Acme beta, edited again' } })
  })

  it('a task text saved with the version it was made from is judged here, and goes to the Mac with that text', async () => {
    const save = (content: string, from: string) => call(`/api/v1/tasks/${B}/description`, { method: 'PUT', body: JSON.stringify({ content, expectedHash: sha(from).slice(0, 12) }) })
    expect(await save('Ask for a quote', '')).toMatchObject({ status: 200, body: { contentHash: sha('Ask for a quote').slice(0, 12) } })
    const rec = await waitFor(() => recordsFor(B).find((r) => (r.fields as Record<string, unknown>).description), 'the description of B in the journal')
    expect(rec.fields).toMatchObject({ description: { base: '', value: 'Ask for a quote' } })
    expect(await save('mine', 'an older text')).toMatchObject({
      status: 409, body: { error: { code: 'conflict' }, currentHash: sha('Ask for a quote').slice(0, 12), serverContent: 'Ask for a quote' },
    })
  })

  it('a task answered while its op waits for a Mac that just left is not lost', async () => {
    let answer: (r: Awaited<ReturnType<Relay>>) => void = () => {}
    const waiting = new Promise<Awaited<ReturnType<Relay>>>((r) => { answer = r })
    relayOverride = (async (action) => (action === 'server.tasks.apply'
      ? waiting
      : { ok: false, failure: { kind: 'bridge_offline', message: 'the Mac is away', notSent: true } })) as Relay
    try {
      const { id } = await createTask({ title: 'Acme offsite, made as the Mac left', project: 'Acme' })
      expect(recordsFor(id)).toEqual([])
      // The restart: what this process kept in memory is gone, the disk is all there is.
      _resetKnownTaskRowsForTesting()
      _resetTaskReplicaStoreForTesting()
      _resetCompanionJournalForTesting()
      // The Mac does not answer yet: the 60 s sweep that comes now sends nothing and keeps the op. (Left on the
      // answer the old process waits for, a sweep in this window hung on it, and the one below only joined it:
      // red on a slow runner, 2026-12-25.)
      relayOverride = (async () => ({ ok: false, failure: { kind: 'bridge_offline', message: 'the Mac is away', notSent: true } })) as Relay
      await flushTaskQueue()
      expect(await queuedFor(id)).toHaveLength(1)
      // The Mac is back with a row of its own, and its copy has no such task.
      macRows = [...macRows, task(D, 'Acme delta')]
      await round()
      expect((await call(`/api/tasks/${D}`)).status).toBe(200)
      expect((await call(`/api/tasks/${id}`)).body.task).toMatchObject({ title: 'Acme offsite, made as the Mac left' })
      const applied: string[] = []
      relayOverride = (async (action, _sid, params) => {
        if (action === 'server.tasks.apply') applied.push((params as { op: { task: { id: string } } }).op.task.id)
        return { ok: true, result: { applied: true, reason: 'created' } }
      }) as Relay
      await waitFor(async () => { await flushTaskQueue(); return applied.includes(id) }, 'the op to reach the Mac')
      expect(applied.filter((x) => x === id)).toEqual([id])
      expect(await queuedFor(id)).toEqual([])
    } finally {
      answer({ ok: true, result: { applied: false, reason: 'unchanged' } })
      relayOverride = null
    }
  })
})

describe('what a journal record does not carry', () => {
  const awayMac = (async () => ({ ok: false, failure: { kind: 'bridge_offline', message: 'the Mac is away', notSent: true } })) as Relay

  it('a task made local only keeps that mark on its way to the Mac: the whole row waits in the queue, no record of it', async () => {
    relayOverride = awayMac
    try {
      expect(macDrains('task-create')).toBe(true)
      const body = { title: 'Garden seed questions', project: 'Garden' }
      const made = await call('/api/v1/tasks', { method: 'POST', body: JSON.stringify({ ...body, local: true }) })
      expect(made.status).toBe(201)
      const { id } = made.body.task
      const [op] = await waitFor(async () => { const q = await queuedFor(id); return q.length ? q : null }, 'the create in the queue')
      expect(op).toMatchObject({ type: 'create', task: { sync_hold: { state: 'chosen', by: 'user' } } })
      expect(recordsFor(id)).toEqual([])
      // Every other create goes into the journal as before.
      const plain = await createTask({ ...body, title: 'Garden watering' })
      await waitFor(() => recordsFor(plain.id).length === 1, 'the plain create in the journal')
      expect(recordsFor(plain.id)[0]).toMatchObject({ notLocal: true })
      const lead = await createTask({ ...body, title: 'Garden shed lead', director: 'yes' })
      await waitFor(async () => (await queuedFor(lead.id)).length === 1, 'the director\'s create in the queue')
      expect((await queuedFor(lead.id))[0]).toMatchObject({ task: { director: 'yes' } })
      // A task that names it waits behind it, and so does the one that names that task: never ahead in the journal.
      const child = await createTask({ ...body, title: 'Garden seed follow up', parent_task_id: id })
      const last = await createTask({ ...body, title: 'Garden seed check', depends_on: [child.id] })
      await waitFor(async () => (await queuedFor(last.id)).length === 1, 'the tasks that name it in the queue')
      expect([child.id, last.id].flatMap(recordsFor)).toEqual([])
      const sentOrder: string[] = []
      relayOverride = (async (action, _sid, params) => {
        if (action === 'server.tasks.apply') sentOrder.push((params as { op: { task: { id: string } } }).op.task.id)
        return { ok: true, result: { applied: true, reason: 'created' } }
      }) as Relay
      await waitFor(async () => { await flushTaskQueue(); return sentOrder.includes(last.id) }, 'the queue to reach the Mac')
      expect(sentOrder.filter((x) => [id, child.id, last.id].includes(x))).toEqual([id, child.id, last.id])
      // One that names a task whose record the Mac has not taken joins the journal behind it.
      relayOverride = awayMac
      const under = await createTask({ ...body, title: 'Acme picnic food', parent_task_id: plain.id })
      await waitFor(() => recordsFor(under.id).length === 1, 'the subtask of the journaled task in the journal')
      // And one that cannot ride the journal waits for that record, though the Mac answers.
      const kept = await createTask({ ...body, title: 'Acme picnic budget', parent_task_id: plain.id, director: 'no' })
      await waitFor(async () => (await queuedFor(kept.id)).length === 1, 'the whole row in the queue')
      sentOrder.length = 0
      relayOverride = (async (_a, _s, params) => { const t = (params as { op?: { task?: { id: string } } })?.op?.task; if (t) sentOrder.push(t.id); return { ok: true, result: { applied: true } } }) as Relay
      await flushTaskQueue()
      expect(sentOrder).not.toContain(kept.id)
      expect(await queuedFor(kept.id)).toHaveLength(1)
    } finally { relayOverride = null }
  })

  it('a create asked under a key keeps the key\'s mark on its way: the whole row, by which the Mac knows the task a host made of the same key', async () => {
    relayOverride = awayMac
    try {
      const body = JSON.stringify({ title: 'Garden bed one', project: 'Garden', idempotency_key: 'garden:bed-1' })
      const made = await call('/api/v1/tasks', { method: 'POST', body })
      expect(made.status).toBe(201)
      const id = taskIdForKey('garden:bed-1')
      expect(made.body.task.id).toBe(id)
      const [op] = await waitFor(async () => { const q = await queuedFor(id); return q.length ? q : null }, 'the create in the queue')
      const mark = (op as { task: { created_by_op?: string } }).task.created_by_op
      expect(isCreatedByKey(mark)).toBe(true)
      expect(op).toMatchObject({ type: 'create' })
      expect(recordsFor(id)).toEqual([])
      expect((await call('/api/v1/tasks', { method: 'POST', body })).body).toMatchObject({ reused: true, task: { id } })
    } finally { relayOverride = null }
  })

  it('a task moved under one just made and moved back out: the Mac hears of both, in that order', async () => {
    const child = await createTask({ title: 'Acme moved about', project: 'Acme' })
    await postToCloudJournal('offline.drain', { home: '/x', kinds: [...APPLIED_V2_KINDS] })
      .then((d) => postToCloudJournal('offline.ack', { home: '/x', seqs: d.records.map((r: { seq: number }) => r.seq), now: Date.now() }))
    expect(recordsFor(child.id)).toEqual([])
    let made: () => void = () => {}
    const held = new Promise<void>((resolve) => { made = resolve })
    const sent: string[] = []
    let bystander = false
    relayOverride = (async (action, _sid, params) => {
      if (action !== 'server.tasks.apply') return { ok: true, result: { started: true } }
      const op = (params as { op: { type: string; task: Task } }).op
      if (op.task?.title === 'Acme bystander') bystander = true
      if (!['Acme new parent', 'Acme moved about'].includes(op.task.title)) return { ok: true, result: { applied: true } } // queued by a test before
      if (op.type === 'create') await held
      sent.push(op.type === 'create' ? `create ${op.task.title}` : `${op.task.title} under ${op.task.parent_task_id || 'nothing'}`)
      return { ok: true, result: { applied: true } }
    }) as Relay
    try {
      const parent = await createTask({ title: 'Acme new parent', project: 'Acme' })
      expect((await patch(child.id, { parent_task_id: parent.id })).status).toBe(200)
      expect((await patch(child.id, { parent_task_id: '' })).status).toBe(200)
      // A write made after both moves reaches the Mac: they had their chance to go ahead of the create.
      await createTask({ title: 'Acme bystander', project: 'Acme' })
      await waitFor(() => bystander, 'a later write to reach the Mac')
      expect(sent).toEqual([])
      made()
      await waitFor(() => sent.length >= 3, 'the create and both moves to reach the Mac')
      expect(sent).toEqual(['create Acme new parent', `Acme moved about under ${parent.id}`, 'Acme moved about under nothing'])
    } finally { made(); relayOverride = null }
  })

  it('an update naming a field the Mac never takes from here is refused, and nothing of it is written', async () => {
    for (const field of Object.keys(PRIMARY_ONLY_UPDATE_FIELDS)) {
      const value = field === 'director' ? 'no' : field === 'cwd' ? '/srv/acme' : true
      const r = await patch(B, { title: 'Not kept', [field]: value })
      expect(r, field).toMatchObject({ status: 501, body: { code: 'not_supported_cloud' } })
    }
    expect((await call(`/api/tasks/${B}`)).body.task.title).not.toBe('Not kept')
  })
})

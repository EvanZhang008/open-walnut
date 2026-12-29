/**
 * A thread a session opened on its host while the leader was away, and wrote on by the id the host gave it
 * (offline-host-core.ts threadMarks), replayed by the REAL server when it is back: it is there under that
 * id once, with what was written on it, in order, and a second drain of the same records changes nothing.
 * No other caller can name the id of a thread it opens.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-thread-id-replay-e2e'))
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'
import { JHOME, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const SID = 'cafebabe-7777-4777-8777-777777777781'
const ASK_SID = 'cafebabe-7777-4777-8777-777777777782'
const HOST = 'devbox'

let server: HttpServer | null = null
let api = ''
let leadId = ''
let cwd = ''
let n = 0

/** One host's journal, with the held calls of a session in it (its real holdWrite). */
function hostWith(calls: Array<[string, (id: string) => Record<string, unknown>]>, who = { sid: SID, taskId: leadId, title: 'Docs lead' }): { records: OfflineRecord[]; threadId: string } {
  const h = journalHost(journalTmpDir(), { now: Date.now() }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host: HOST, sessions: [who], tasks: [{ id: who.taskId, title: who.title, phase: 'IN_PROGRESS', project: 'Acme' }] } as never))
  let threadId = ''
  for (const [name, args] of calls) {
    const callId = `oc-heldid${String(++n).padStart(4, '0')}_e2e1`
    const held = h.host.holdWrite(JHOME, who.sid, 'tools.call', { name, args: args(threadId), callId }, undefined, holdOptionsOf('nobody_leads')) as { result?: { threadId?: string } } | null
    expect(held, name).toMatchObject({ ok: true, result: { held: true, op: name } })
    if (held?.result?.threadId) threadId = held.result.threadId
  }
  return { records: h.journal.records(JHOME).filter((r) => r.kind === 'op') as unknown as OfflineRecord[], threadId }
}

async function drain(records: OfflineRecord[]): Promise<number> {
  let sent = false
  const r = await runOfflineHandover({
    hostKey: HOST,
    send: async (cmd) => {
      if (cmd !== 'offline.drain') return { ok: true }
      if (sent) return { ok: true, records: [] }
      sent = true
      return { ok: true, records }
    },
  })
  return r.replayed
}
const stored = async () => (await readThreads(leadId)).threads

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  api = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  leadId = (await addTask({ title: 'Docs lead', project: 'Acme', source: 'local', org_role: 'lead' } as never)).task.id
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'held-id-cwd-'))
  await createSessionRecord(SID, leadId, 'Acme', cwd, { host: HOST, title: 'Docs lead', initialProcessStatus: 'idle' })
  _setHandoverBackoffForTesting([60_000])
}, 120_000)
afterAll(async () => {
  _setHandoverBackoffForTesting(null)
  cleanupJournalDirs()
  try { await stopServer() } catch { /* best effort */ }
  if (cwd) fs.rmSync(cwd, { recursive: true, force: true })
})

it.each([
  ['its own finding', { title: 'Docs site parking page', text: 'The parking page is missing.', from: 'node', state: 'wip' }],
  ['his chat', { title: 'Docs site map', tldr: 'The map he asked for', from: 'chat' }],
])('a thread opened from %s and written on away is there once under its id, in order; a second drain changes nothing', async (_label, open) => {
  const { records, threadId } = hostWith([
    ['thread_create', () => open],
    ['thread_update', (id) => ({ id, reply: 'First draft is up.', state: 'wip' })],
    ['thread_update', (id) => ({ id, reply: 'The page is written and linked.', state: 'done' })],
  ])
  expect(threadId).toMatch(/^th-[a-f0-9]{12}$/)
  // On the record, never in the call: an older server reads the same call as ever.
  expect((records[0] as { args: Record<string, unknown> }).args).toEqual(open)
  expect(records[0]).toMatchObject({ newThread: threadId, forTask: leadId })
  const before = (await stored()).length
  expect(await drain(records)).toBe(3)
  const after = await stored()
  expect(after).toHaveLength(before + 1)
  expect(after.find((t) => t.id === threadId)).toMatchObject({ title: open.title, state: 'answered', reply: 'The page is written and linked.' })
  await drain(records)
  expect(await stored()).toEqual(after)
}, 60_000)

it('an id another thread has is not used twice: the thread opens under one of the store\'s own', async () => {
  const { records } = hostWith([['thread_create', () => ({ title: 'Docs footer', text: 'The footer is old.', from: 'node', state: 'wip' })]])
  const taken = (await import('../../src/core/org/threads-model.js')).newThreadId()
  const { openNodeThread } = await import('../../src/core/org/threads-store.js')
  await openNodeThread(leadId, { title: 'Docs header', text: 'Another session\'s.', from: 'node', state: 'working', id: taken }, `task:${leadId}`)
  expect(await drain([{ ...records[0]!, newThread: taken } as OfflineRecord])).toBe(1)
  const all = await stored()
  expect(all.filter((t) => t.id === taken).map((t) => t.title)).toEqual(['Docs header'])
  expect(all.filter((t) => t.title === 'Docs footer')).toHaveLength(1)
}, 60_000)

it('no live caller can name the id of a thread it opens', async () => {
  const asked = 'th-cccccccccccc'
  const r = await fetch(`${api}/api/v1/tasks/${leadId}/threads/open`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
    body: JSON.stringify({ title: 'Docs sidebar', text: 'The sidebar is long.', from: 'node', state: 'working', id: asked, newThread: asked, threadId: asked }),
  })
  expect(r.status).toBe(201)
  expect((await stored()).some((t) => t.id === asked)).toBe(false)
}, 60_000)

it('a decision a task with Threads off opened away keeps its id too: its session reads it by that id, and a second drain opens no other', async () => {
  const { getConfig, saveConfig } = await import('../../src/core/config-manager.js')
  const config = await getConfig()
  await saveConfig({ ...config, experimental: { ...config.experimental, ask_threads: true } } as never)
  const askId = (await addTask({ title: 'Docs host', project: 'Acme', source: 'local' } as never)).task.id
  await createSessionRecord(ASK_SID, askId, 'Acme', cwd, { host: HOST, title: 'Docs host', initialProcessStatus: 'idle' })
  const { records, threadId } = hostWith([
    ['thread_create', () => ({ title: 'Move the docs to the new host?', text: 'The old one ends in May.', from: 'node', state: 'needs', user_kind: 'user_own', user_kind_why: 'It is his own site.', options: [{ label: 'Move' }, { label: 'Stay' }] })],
  ], { sid: ASK_SID, taskId: askId, title: 'Docs host' })
  expect(await drain(records)).toBe(1)
  const now = (await readThreads(askId)).threads
  expect(now.map((t) => t.id)).toEqual([threadId])
  const read = await fetch(`${api}/api/v1/tasks/${askId}/threads/${threadId}`, { headers: { 'x-walnut-caller-sid': ASK_SID } })
  expect(read.status).toBe(200)
  expect((await read.json() as { thread: unknown }).thread).toMatchObject({ id: threadId, title: 'Move the docs to the new host?' })
  await drain(records)
  expect((await readThreads(askId)).threads).toEqual(now)
}, 60_000)

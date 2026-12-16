/**
 * A node can put a thread's first title back, through the real thread_update route (experiment
 * threads_reply_is_card; src/core/org/thread-latest-write.ts titleKept, src/web/routes/org-threads-v1.ts
 * titleKeptFor). 2026-12-15: a merged line's title replaced the first one, and the node's fix back to
 * the first title was refused. Here the wrong title is written straight into the store as that write
 * left it; then a session's thread_update with the first title goes through, the title it holds is
 * no refusal, and a third title is refused as before. Only the CLI is absent. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-title-first'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { TITLE_KEPT } from '../../src/core/org/thread-latest-write.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import '../../src/ops/index.js'

const LEAD_SID = '55555555-4444-4333-8222-bbbbbbbbbbbb'
let base = ''
let leadId = ''

async function op(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await executeOp(name, { task: leadId, ...args }, { apiBase: `${base}/api/v1`, callerSid: LEAD_SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: Record<string, unknown> }).result
}
const stored = async (id: string): Promise<OrgThread> => (await readThreads(leadId)).threads.find((t) => t.id === id)!

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(replyIsCardNow()).toBe(true), { timeout: 5000 })
  leadId = (await ensureProjectLead('Allotment')).id
  await createSessionRecord(LEAD_SID, leadId, 'Allotment', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
}, 90_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a node puts a thread\'s first title back through thread_update', () => {
  it('opened with A, wrongly retitled B: A goes through, B again is no refusal, C is refused', async () => {
    const opened = await op('thread_create', { title: 'Compost bin order', text: 'The garden centre has two bin sizes.', from: 'node', state: 'answered', reply: 'The 300 litre bin fits the corner.' })
    const id = (opened.thread as { id: string }).id
    expect(await stored(id)).toMatchObject({ title: 'Compost bin order', titleFirst: 'Compost bin order' })
    const taken = (await stored(id)).titleTaken
    expect(taken).toBeTruthy()

    // The 12-15 write: another title on the thread, its first one still stored.
    await writeThreadsFor(leadId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, title: 'Shed door paint' } : t)) }, out: null }))
    expect((await stored(id)).title).toBe('Shed door paint')

    const third = await op('thread_update', { id, title: 'Rain barrel' })
    expect(third.title_kept).toBe(TITLE_KEPT)
    expect((await stored(id)).title).toBe('Shed door paint')

    const same = await op('thread_update', { id, title: 'Shed door paint' })
    expect(same.title_kept).toBeUndefined()

    const back = await op('thread_update', { id, title: 'Compost bin order' })
    expect(back.title_kept).toBeUndefined()
    expect(await stored(id)).toMatchObject({ title: 'Compost bin order', titleFirst: 'Compost bin order', titleTaken: taken })

    const after = await op('thread_update', { id, title: 'Rain barrel' })
    expect(after.title_kept).toBe(TITLE_KEPT)
    expect((await stored(id)).title).toBe('Compost bin order')
  })
})

/**
 * Any title a session writes through the real thread_update route lands, as often as it renames
 * (2026-12-21, the user: freedom first; until then a session's first title was kept and later ones
 * were answered `title_kept`). Only the CLI is absent. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-title-any'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { threadsOnNow } from '../../src/core/org/keeps-threads.js'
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
  await vi.waitFor(() => expect(threadsOnNow()).toBe(true), { timeout: 5000 })
  leadId = (await ensureProjectLead('Allotment')).id
  await createSessionRecord(LEAD_SID, leadId, 'Allotment', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
}, 90_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a session renames its thread through thread_update', () => {
  it('opened with A, renamed B then C: each lands, none is answered title_kept', async () => {
    const opened = await op('thread_create', { request: { title: 'Say where this stands' }, title: 'Compost bin order', text: 'The garden centre has two bin sizes.', from: 'node', state: 'answered', reply: 'The 300 litre bin fits the corner.' })
    const id = (opened.thread as { id: string }).id
    for (const title of ['Shed door paint', 'Rain barrel', 'Compost bin order']) {
      const r = await op('thread_update', { id, title })
      expect(r.title_kept).toBeUndefined()
      expect((await stored(id)).title).toBe(title)
    }
    expect((await stored(id)) as unknown as Record<string, unknown>).not.toHaveProperty('titleTaken')
  })
})

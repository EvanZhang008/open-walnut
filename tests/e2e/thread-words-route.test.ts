/**
 * His title and description over PATCH /api/v1/tasks/:id/threads/:thread (src/web/routes/org-threads-v1.ts):
 * they are no news (the card's change time and last writer stay: thread-latest-write.ts onlyWordsMoved),
 * and once the thread is merged into another they are refused, never written on that one
 * (thread-id-place.ts refuseMergedWords). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-words-route'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, readThreads } from '../../src/core/org/threads-store.js'

let base = ''
let lead = ''
const patch = (id: string, body: unknown) => fetch(`${base}/api/v1/tasks/${lead}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const open = (title: string) => openNodeThread(lead, { title, text: `${title}: what is left to do?`, from: 'node', state: 'answered', reply: `${title} is done.`, description: `Why ${title}.` }, `task:${lead}`)
const stored = async (id: string) => (await readThreads(lead)).threads.find((t) => t.id === id)!

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead('Garden')).id
})
afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his words on a thread', () => {
  it('are written, and move neither its change time nor its writer; a change of more does', async () => {
    const t = await open('Seed trays')
    const was = await stored(t.id)
    expect((await patch(t.id, { title: 'Seed trays by the door' })).status).toBe(200)
    expect((await patch(t.id, { description: 'He keeps them out of the rain.' })).status).toBe(200)
    expect(await stored(t.id)).toMatchObject({ title: 'Seed trays by the door', description: 'He keeps them out of the rain.', by: was.by, updatedAt: was.updatedAt })
    expect((await patch(t.id, { title: 'Seed trays inside', state: 'working' })).status).toBe(200)
    expect((await stored(t.id)).by).toBe('human')
  })

  it('are refused once it is merged into another, which keeps its own', async () => {
    const [from, into] = [await open('Potting soil'), await open('Watering cans')]
    const own = (await stored(into.id))!.description
    expect(own).toMatch(/^Why Watering cans\./)
    expect((await patch(from.id, { merge_into: into.id })).status).toBe(200)
    for (const body of [{ title: 'Potting soil, two bags' }, { description: 'For the beans.' }]) {
      const res = await patch(from.id, body)
      expect(res.status).toBe(409)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('thread_merged')
    }
    expect(await stored(into.id)).toMatchObject({ title: 'Watering cans', description: own })
  })
})

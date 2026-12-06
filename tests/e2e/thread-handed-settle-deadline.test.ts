/**
 * The states read answers inside ONE deadline however many nodes it reads (2026-12-06, review round 2
 * of the hand-off box, finding 4): before each node's threads are read, its old hand-off rows are read
 * against the request records (thread-handed-settle.ts settleHandedHolds); the route runs those checks
 * a few at once under one deadline for the whole read (org-threads-v1.ts settledFirst), never one
 * deadline per node, and past it answers with what is stored.
 *
 * What's real: server, task store, threads store. Slowed: the request records' read. Invented data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-handed-settle-deadline'))

const SLOW_MS = 1200
let reads = 0
vi.mock('../../src/core/session-requests.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-requests.js')>()
  return {
    ...real,
    listAllSessionRequests: async () => { reads++; await new Promise((r) => setTimeout(r, SLOW_MS)); return real.listAllSessionRequests() },
  }
})

const started: string[] = []
vi.mock('../../src/core/org/thread-handed-settle.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/org/thread-handed-settle.js')>()
  return { ...real, settleHandedHolds: (taskId: string) => { started.push(taskId); return real.settleHandedHolds(taskId) } }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'

const NODES = 12
const leads: string[] = []
let base = ''
const T0 = Date.now()
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString()

/** A node whose card holds an old hand-off row (no requests named, not settled): its check reads the records. */
const card = (taskId: string, k: number) => ({
  version: 1, taskId, threads: [{
    id: `th-0d${String(k).padStart(2, '0')}0001`, title: `Mill ${k}`, titled: true, state: 'working', tasks: ['task-mill'],
    createdAt: iso(3_600_000), updatedAt: iso(3_000_000), by: `task:${taskId}`,
    messages: [{ id: `tm-0d${String(k).padStart(2, '0')}000101`, at: iso(3_600_000), text: 'when does the mill turn again?', via: 'chat',
      answer: { text: 'Handed to the mill task.', at: iso(3_540_000), part: true, interim: true, handedTo: ['task-mill'], sid: `sess-mill-${k}` } }],
  }],
})

beforeAll(async () => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  for (let k = 0; k < NODES; k++) {
    const id = (await ensureProjectLead(`Mill ${k}`)).id
    leads.push(id)
    await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(card(id, k)))
  }
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { brief_off: true } }) })
  expect(put.status).toBe(200)
}, 90_000)

afterAll(async () => { await stopServer() })

describe('the states read and its settle checks', () => {
  it(`answers ${NODES} nodes inside one deadline while every record read takes ${SLOW_MS} ms`, async () => {
    reads = 0
    const res = await fetch(`${base}/api/v1/thread-states?ids=${leads.join(',')}`)
    expect(res.status).toBe(200)
    const body = await res.json() as { on: boolean; states: Record<string, { state: string }> }
    expect(body.on).toBe(true)
    // What is stored answers for every node: none is left out for a check that ran late.
    expect(Object.keys(body.states).sort()).toEqual([...leads].sort())
    // Which path ran, told by the record reads started when it answered, not by a clock: every read
    // takes 1.2 s, so inside one 1.5 s deadline 4 at once start 8 (two rounds) and the rest never
    // start; a deadline per node would read all 12 first; one at a time would start only 2.
    expect(reads).toBeGreaterThanOrEqual(4)
    expect(reads).toBeLessThan(NODES)
  }, 60_000)

  it('the next read starts with the nodes the last one did not reach (checked longest ago first)', async () => {
    const first = new Set(started)
    expect(first.size).toBeLessThan(NODES)
    started.length = 0
    const res = await fetch(`${base}/api/v1/thread-states?ids=${leads.join(',')}`)
    expect(res.status).toBe(200)
    const missed = leads.filter((id) => !first.has(id))
    expect(started.slice(0, missed.length).sort()).toEqual(missed.sort())
  }, 60_000)
})

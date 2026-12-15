/**
 * GET /api/v1/threads/:id/holder on a real Threads store (JSON files of made-up garden threads), with
 * every remote host away and a slow walk (2026-12-15, a walk on the deployed build: 503 for threads
 * that exist in 4 of 5 rounds, on a server whose other hosts were all unreachable).
 *
 * What it holds:
 *  - hosts away: no function of the host pool (providers/daemon-connection.ts) is called by a lookup;
 *    each would throw the host's link failure. A thread this server holds is found without any host.
 *  - a slow walk: each parse of a node's threads takes a few milliseconds more (a busy server), and
 *    the thread sits on the last of hundreds of nodes. The old walk (thread-popup.ts locateThread)
 *    parsed every node in turn and passed the 3 s deadline: 503 busy. The lookup now parses only the
 *    node whose stored text names the id (core/org/thread-holder-find.ts), so it answers 200.
 *  - an id no thread has parses no node at all, and a thread found once is asked of its node first.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-holder-find'))

const probe = vi.hoisted(() => ({ down: false, hostCalls: [] as string[], parses: [] as string[], parseMs: 0 }))

// Every remote host away: while a lookup runs, any call into the host pool fails as a host link does.
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => {
  const m = await orig<Record<string, unknown>>()
  const { markLinkFailure } = await import('../../../src/providers/link-failure.js')
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(m)) {
    out[k] = typeof v === 'function' && !/^[A-Z]/.test(k)
      ? (...args: unknown[]) => {
        if (!probe.down) return (v as (...a: unknown[]) => unknown)(...args)
        probe.hostCalls.push(k)
        throw markLinkFailure(new Error(`host away: ${k}`), 'no-link')
      }
      : v
  }
  return out
})
// A slow walk: each parse of a node's threads waits a little (a busy server's event loop).
vi.mock('../../../src/core/org/threads-store.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/org/threads-store.js')>()
  return {
    ...m,
    readThreads: async (id: string) => {
      probe.parses.push(id)
      if (probe.parseMs) await new Promise((r) => setTimeout(r, probe.parseMs))
      return m.readThreads(id)
    },
  }
})
// The holders are tasks that exist (the deleted task's answer: thread-holder-v1.test.ts).
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listTasksByIds: async (ids: string[]) => ids.map((id) => ({ id })),
}))

const { emptyThreads, fileMessage } = await import('../../../src/core/org/threads-model.js')
const { threadsJsonFile } = await import('../../../src/core/org/threads-sync.js')
const { threadHolderV1Router } = await import('../../../src/web/routes/thread-holder-v1.js')
const { _forgetThreadHoldersForTesting } = await import('../../../src/core/org/thread-holder-find.js')
const { threadTaskIds } = await import('../../../src/core/org/threads-store.js')
const { useThreadsDb } = await import('../../../src/core/org/threads-backend.js')
// The modules a lookup loads, loaded now as on a running server: a cold load of them takes seconds
// on a busy test machine and would count against the route's deadline.
await import('../../../src/core/task-manager.js')
const app = express().use('/api/v1', threadHolderV1Router)

const NODES = 400
const node = (n: number) => `task-bed-${String(n).padStart(4, '0')}`
/** The thread on the node a walk reaches last, and on the one it reaches first (the store's own order). */
const last = { id: '', node: '' }
const first = { id: '', node: '' }

const ids = new Map<string, string>()

beforeAll(async () => {
  for (let n = 0; n < NODES; n++) {
    let f = emptyThreads(node(n))
    for (let k = 0; k < 4; k++) {
      f = fileMessage(f, { text: `Which bed should tray ${k} of row ${n} go to?`, images: [], via: 'follow-up', at: '2026-12-01T00:00:00.000Z', key: `k-${n}-${k}` } as never).file
    }
    const file = threadsJsonFile(node(n))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(f))
    ids.set(node(n), f.threads[f.threads.length - 1]!.id)
  }
  const order = await threadTaskIds()
  expect(order).toHaveLength(NODES)
  Object.assign(last, { node: order[NODES - 1], id: ids.get(order[NODES - 1]!) })
  Object.assign(first, { node: order[0], id: ids.get(order[0]!) })
  await useThreadsDb()
  // Past the window in which a just-written file is read again on every read (json-kept.ts RACY_MS).
  await new Promise((r) => setTimeout(r, 300))
}, 60_000)

afterEach(() => {
  probe.down = false
  probe.hostCalls = []
  probe.parses = []
  probe.parseMs = 0
  _forgetThreadHoldersForTesting()
})

describe('the holder of a thread this server keeps', () => {
  it('is found with every remote host away, and no host is asked', async () => {
    probe.down = true
    const res = await request(app).get(`/api/v1/threads/${first.id}/holder`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.task_id).toBe(first.node)
    expect(probe.hostCalls).toEqual([])
  })

  it('a slow walk over hundreds of nodes still answers 200 within the deadline, parsing only its node', async () => {
    probe.down = true
    probe.parseMs = 10 // 400 nodes x 10 ms: a walk that parses every node passes the 3 s deadline
    // A 200 is the answer within the deadline: past it the route answers 503 busy.
    const res = await request(app).get(`/api/v1/threads/${last.id}/holder`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toMatchObject({ thread_id: last.id, task_id: last.node })
    expect(probe.parses).toEqual([last.node])
    expect(probe.hostCalls).toEqual([])
  }, 20_000)

  it('an id no thread has parses no node; a thread found once is asked of its node first', async () => {
    const res = await request(app).get('/api/v1/threads/th-0000000bad00/holder')
    expect(res.status).toBe(404)
    expect(res.body.error.code).toBe('no_thread')
    expect(probe.parses).toEqual([])
    await request(app).get(`/api/v1/threads/${last.id}/holder`).expect(200)
    probe.parses = []
    expect((await request(app).get(`/api/v1/threads/${last.id}/holder`).expect(200)).body.task_id).toBe(last.node)
    expect(probe.parses).toEqual([last.node])
  })
})

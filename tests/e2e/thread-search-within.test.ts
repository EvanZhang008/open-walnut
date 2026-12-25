/**
 * One agent's Threads view searches its own threads alone (experiment threads_search): `within=` on
 * /api/search names the view's node (every thread it keeps, closed ones too) and the threads of tasks
 * below it the view lists (`<node>/<thread>`). The scope is applied on the server, in the thread
 * index's own lanes (hybrid-search `refPrefixes`), so another agent's matching thread never comes
 * back; without the parameter the answer is the global thread search, as an older client gets it.
 *
 * Real: server, threads store, thread index, routes. Mocked: constants.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-search-within'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { fileThreadMessage, patchThread } from '../../src/core/org/threads-store.js'

let server: Server
let port = 0
let garden = ''
let orchard = ''
let gardenCompost = ''
let gardenClosed = ''
let orchardCompost = ''
let orchardOther = ''

interface Row { type: string; thread?: { node: string; threadId: string; closed: boolean } }

async function get(p: string): Promise<{ status: number; json: { results?: Row[]; error?: string } }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`)
  return { status: res.status, json: await res.json().catch(() => ({})) as { results?: Row[]; error?: string } }
}

async function hits(q: string, within?: string): Promise<string[]> {
  const scope = within === undefined ? '' : `&within=${encodeURIComponent(within)}`
  const r = await get(`/api/search?q=${encodeURIComponent(q)}&types=thread&semanticWaitMs=0${scope}`)
  expect(r.status).toBe(200)
  return (r.json.results ?? []).filter((x) => x.type === 'thread').map((x) => `${x.thread!.node}/${x.thread!.threadId}`).sort()
}

const file = async (node: string, text: string) =>
  (await fileThreadMessage(node, { text, via: 'chat', at: new Date().toISOString() })).thread.id

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const put = await fetch(`http://127.0.0.1:${port}/api/config`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_search: true } }),
  })
  expect(put.status).toBe(200)
  garden = (await ensureProjectLead('Garden')).id
  orchard = (await ensureProjectLead('Orchard')).id
  gardenCompost = await file(garden, 'Should the compost heap be turned before the frost?')
  gardenClosed = await file(garden, 'Is the old compost bin worth mending?')
  await patchThread(garden, gardenClosed, { close: 'dropped' }, 'human')
  orchardCompost = await file(orchard, 'Can the apple prunings go on the compost pile?')
  orchardOther = await file(orchard, 'Which compost suits the pear saplings?')
  // Every thread indexed before the cases read it.
  await vi.waitFor(async () => expect((await hits('compost')).length).toBe(4), { timeout: 20_000, interval: 100 })
}, 120_000)

afterAll(async () => {
  await stopServer()
})

describe('thread search within one Threads view', () => {
  it('without within, every agent\'s threads come back (an older client\'s answer)', async () => {
    expect(await hits('compost')).toEqual([
      `${garden}/${gardenCompost}`, `${garden}/${gardenClosed}`, `${orchard}/${orchardCompost}`, `${orchard}/${orchardOther}`,
    ].sort())
  })

  it('a node keeps its own threads, closed ones included, and never another agent\'s', async () => {
    expect(await hits('compost', garden)).toEqual([`${garden}/${gardenCompost}`, `${garden}/${gardenClosed}`].sort())
  })

  it('a node/thread item adds that one thread of a task below, not its other threads', async () => {
    expect(await hits('compost', `${garden},${orchard}/${orchardCompost}`)).toEqual([
      `${garden}/${gardenCompost}`, `${garden}/${gardenClosed}`, `${orchard}/${orchardCompost}`,
    ].sort())
  })

  it('a scope with no match finds nothing rather than everything', async () => {
    expect(await hits('compost', 'task-with-no-threads')).toEqual([])
  })

  it('refuses a scope item that is not a node or node/thread', async () => {
    const bad = await get(`/api/search?q=compost&types=thread&within=${encodeURIComponent('a/b/c')}`)
    expect(bad.status).toBe(400)
    expect(bad.json.error).toMatch(/within/)
    const empty = await get('/api/search?q=compost&types=thread&within=')
    expect(empty.status).toBe(400)
  })
})

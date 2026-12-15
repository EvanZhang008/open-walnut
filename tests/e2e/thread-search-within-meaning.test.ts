/**
 * One agent's Threads view finds its own threads by meaning (`within=` on /api/search, experiment
 * threads_search), even when every other agent's threads are nearer to the words he typed: the
 * recall by meaning reads the view's own documents (hybrid-search scoped-recall.ts), never the
 * index's 150 nearest filtered after (2026-12-09 review: one agent's paraphrase match was almost
 * never among them).
 *
 * The thread index gets the lib tests' fake embedder (every query embeds to [127, 0, 0, 0]) in
 * place of the shared index's, so each document's vector sets its cosine: 160 documents of another
 * node point the query's way, this view's threads half way, and no document holds the query's words.
 *
 * Real: server, threads store, thread index, routes, the embed worker protocol. Mocked: constants,
 * the embedding model (the fake worker).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-search-within-meaning'))
vi.mock('../../src/lib/hybrid-search/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/hybrid-search/index.js')>()
  const fake = { modelId: 'fake/unit-x', dims: 4, workerPath: new URL('../lib/fixtures/fake-embed-worker.cjs', import.meta.url).pathname }
  return {
    ...actual,
    // The thread index embeds with the fake worker of its own; every other index is as it is.
    createSearchIndex: (options: Parameters<typeof actual.createSearchIndex>[0]) => actual.createSearchIndex(
      options.dbPath.endsWith('thread-search.sqlite') ? { ...options, borrowEmbedder: undefined, embedder: fake } : options,
    ),
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { fileThreadMessage } from '../../src/core/org/threads-store.js'
import { getThreadSearchIndex } from '../../src/core/search/thread-search-index.js'
import { createWriter } from '../../src/lib/hybrid-search/writer.js'

let server: Server
let port = 0
let garden = ''
let gardenHeap = ''
let gardenBin = ''

interface Row { type: string; thread?: { node: string; threadId: string } }

async function hits(q: string, within?: string, semanticWaitMs = 5000): Promise<string[]> {
  const scope = within === undefined ? '' : `&within=${encodeURIComponent(within)}`
  const res = await fetch(`http://127.0.0.1:${port}/api/search?q=${encodeURIComponent(q)}&types=thread&semanticWaitMs=${semanticWaitMs}${scope}`)
  expect(res.status).toBe(200)
  const json = await res.json() as { results?: Row[] }
  return (json.results ?? []).filter((x) => x.type === 'thread').map((x) => `${x.thread!.node}/${x.thread!.threadId}`).sort()
}

const file = async (node: string, text: string) =>
  (await fileThreadMessage(node, { text, via: 'chat', at: new Date().toISOString() })).thread.id

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  // Its documents below are written into the thread index directly: no first pass (its forced sweep of every
  // node the index holds) runs under the test on the server's 15 s clock.
  server = await startServer({ port: 0, dev: true, searchFirstPassDelayMs: null })
  port = (server.address() as { port: number }).port
  const put = await fetch(`http://127.0.0.1:${port}/api/config`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_search: true } }),
  })
  expect(put.status).toBe(200)
  garden = (await ensureProjectLead('Garden')).id
  gardenHeap = await file(garden, 'Should the compost heap be turned before the frost?')
  gardenBin = await file(garden, 'Is the old compost bin worth mending?')
  await vi.waitFor(async () => expect((await hits('compost', undefined, 0)).length).toBe(2), { timeout: 20_000, interval: 100 })

  // 160 documents of a node that keeps no threads file (no sync rewrites them), nearer to every query
  // than this view's threads; then each document's vector, set by hand.
  const index = getThreadSearchIndex()
  for (let i = 0; i < 160; i++) {
    index.upsert({ kind: 'thread', ref: `node-elsewhere/th-${i}/opener`, title: `Seed packets ${i}`, summary: 'Sort the seed tin by month.', updatedAt: Date.now() })
  }
  const w = createWriter(index.db)
  const docs = index.db.prepare('SELECT id, ref FROM doc').all() as Array<{ id: number; ref: string }>
  for (const d of docs) w.writeVectors(d.id, [new Int8Array(d.ref.startsWith(`${garden}/`) ? [90, 90, 0, 0] : [127, 0, 0, 0])])
}, 120_000)

afterAll(async () => {
  await stopServer()
})

describe('thread search within one Threads view, by meaning', () => {
  it('every agent\'s search finds the nearer documents, none of this view\'s', async () => {
    expect(await hits('quince jelly')).not.toEqual(expect.arrayContaining([`${garden}/${gardenHeap}`]))
  })

  it('the view\'s own search finds its threads by meaning alone', async () => {
    expect(await hits('quince jelly', garden)).toEqual([`${garden}/${gardenHeap}`, `${garden}/${gardenBin}`].sort())
  })
})

/**
 * A follower holds no thread index (src/core/search/thread-search-index.ts): its search copy is of
 * the shared index alone. Asked for `thread`, the companion's console takes the forward its copy
 * already uses for what it leaves out (core/companion-forward.ts forwardUnkept, the leader while
 * it answers); when that answers here, the answer holds no thread row and says it is partial, naming
 * threads. A search that does not ask for threads is never forwarded for them. The leader with the
 * switch on says, the same way, when finding threads by meaning still lags (no backfill drained).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-search-thread-follower'))

const role = vi.hoisted(() => ({ follower: true }))
vi.mock('../../../src/core/server-role.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/server-role.js')>()
  return { ...actual, isFollower: () => role.follower, followerKind: () => (role.follower ? 'companion' : null) }
})
const forwarded = vi.hoisted(() => ({ urls: [] as string[] }))
vi.mock('../../../src/core/companion-forward.js', () => ({
  // The leader is away: the forward hands the call back to answer here.
  forwardUnkept: (req: { originalUrl: string }, _res: unknown, here: () => void) => { forwarded.urls.push(req.originalUrl); here() },
}))
// The copy keeps every file kind: only threads are left out.
vi.mock('../../../src/replica/search-kept.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/replica/search-kept.js')>(),
  searchLeavesOut: async () => false,
}))

import express from 'express'
import request from 'supertest'
import { searchRouter } from '../../../src/web/routes/search.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { resetSearchV2IndexForTests } from '../../../src/core/search/wiring.js'
import { resetThreadSearchIndexForTests } from '../../../src/core/search/thread-search-index.js'
import { updateConfig } from '../../../src/core/config-manager.js'

function createApp() {
  const app = express()
  app.use(express.json())
  app.use('/api/search', searchRouter)
  app.use(errorHandler)
  return app
}

beforeEach(async () => {
  forwarded.urls = []
  role.follower = true
  // Keyword only: no embed worker in a route test.
  process.env.WALNUT_SEARCH_V2_SEMANTIC = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(async () => {
  delete process.env.WALNUT_SEARCH_V2_SEMANTIC
  resetSearchV2IndexForTests()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a follower asked for threads', () => {
  it('forwards to the leader, and answering here finds no thread and says it is partial', async () => {
    const res = await request(createApp()).get('/api/search?q=apple%20harvest&types=thread&semanticWaitMs=0')
    expect(res.status).toBe(200)
    expect(forwarded.urls).toEqual(['/api/search?q=apple%20harvest&types=thread&semanticWaitMs=0'])
    expect(res.body.results.filter((r: { type: string }) => r.type === 'thread')).toEqual([])
    // Named for what it leaves out: threads, not notes, memory or skills.
    expect(res.body.partial.why).toBe('threads_not_here')
    expect(res.body.partial.message).toMatch(/threads/)
  })

  it('a search without threads is not forwarded for them', async () => {
    const res = await request(createApp()).get('/api/search?q=apple%20harvest&types=task&semanticWaitMs=0')
    expect(res.status).toBe(200)
    expect(forwarded.urls).toEqual([])
    expect(res.body.partial).toBeUndefined()
  })

  it('the leader with the switch on says when finding threads by meaning still lags', async () => {
    role.follower = false
    await updateConfig({ experimental: { threads_search: true } } as never)
    try {
      const res = await request(createApp()).get('/api/search?q=apple%20harvest&types=thread&semanticWaitMs=0')
      expect(res.status).toBe(200)
      expect(forwarded.urls).toEqual([])
      // No thread backfill ran in this process: by meaning is not ready.
      expect(res.body.partial.why).toBe('threads_meaning_pending')
      const tasksOnly = await request(createApp()).get('/api/search?q=apple%20harvest&types=task&semanticWaitMs=0')
      expect(tasksOnly.body.partial).toBeUndefined()
    } finally {
      await updateConfig({ experimental: { threads_search: false } } as never)
      resetThreadSearchIndexForTests()
    }
  })

  it('the leader is never forwarded', async () => {
    role.follower = false
    const res = await request(createApp()).get('/api/search?q=apple%20harvest&types=thread&semanticWaitMs=0')
    expect(res.status).toBe(200)
    expect(forwarded.urls).toEqual([])
    expect(res.body.partial).toBeUndefined()
  })
})

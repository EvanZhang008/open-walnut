/**
 * The search result memo (core/search.ts, 20 s) and thread writes (experiment threads_search).
 *
 * A thread write emits no task or session event, so the memo kept answering from before it: a thread
 * opened right after a search was not found by the same query for about 20 s (measured 2026-12-09).
 * The thread index's sync now tells the memo (search/thread-index-written.ts), which drops the
 * answers that hold thread rows; a search of tasks alone keeps its memo.
 *
 * Real: the search wiring, both index files, the threads store, the search module. Mocked: constants.
 * The guard below reads the source: every write of the thread index tells the memo.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-search-result-cache'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus } from '../../../src/core/event-bus.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { addObserveTap } from '../../../src/core/observability/metrics.js'
import { ensureProjectLead } from '../../../src/core/org/org-store.js'
import { fileThreadMessage } from '../../../src/core/org/threads-store.js'
import { cacheKeyHasThreads, search, searchResultCacheKey } from '../../../src/core/search.js'
import { startSearchV2Wiring, type SearchV2Wiring } from '../../../src/core/search/wiring.js'
import { THREAD_DOC_KIND } from '../../../src/core/search/thread-docs.js'
import { getThreadSearchIndex } from '../../../src/core/search/thread-search-index.js'

const OLD_FLAG = process.env.WALNUT_SEARCH_RESULT_CACHE
let wiring: SearchV2Wiring | null = null
/** The memo's answer to each search, in order ('hit' or 'miss'). */
const memo: string[] = []
const offTap = addObserveTap((name, _value, labels) => {
  if (name === 'search.result_cache' && labels?.result) memo.push(labels.result)
})

async function searchAndRead(q: string, types: ('task' | 'thread')[]) {
  const rows = await search(q, { types })
  return { rows, memo: memo.at(-1) }
}

const threadDocs = () => getThreadSearchIndex().docCounts().byKind[THREAD_DOC_KIND] ?? 0

beforeAll(async () => {
  // The memo is off under vitest by default; this test is about it.
  process.env.WALNUT_SEARCH_RESULT_CACHE = '1'
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_search: true } } as never)
})

afterAll(async () => {
  offTap()
  await wiring?.stop()
  if (OLD_FLAG === undefined) delete process.env.WALNUT_SEARCH_RESULT_CACHE
  else process.env.WALNUT_SEARCH_RESULT_CACHE = OLD_FLAG
})

describe('the search memo and thread writes', () => {
  it('a thread written after a search is found by the same search at once; a task-only search stays memoized', async () => {
    wiring = startSearchV2Wiring(bus, { firstPassDelayMs: null })
    const lead = await ensureProjectLead('Herb garden')
    await fileThreadMessage(lead.id, {
      text: 'Should the thyme be cut back before the first frost?',
      via: 'chat', at: new Date().toISOString(), newThreadId: 'th-thyme0000001',
    } as never)
    await vi.waitFor(() => expect(threadDocs()).toBe(1), { timeout: 20_000, interval: 100 })

    const first = await searchAndRead('thyme', ['thread'])
    expect(first.memo).toBe('miss')
    expect(first.rows.filter((r) => r.type === 'thread')).toHaveLength(1)
    // The memo holds it: the repeat is answered from it.
    expect((await searchAndRead('thyme', ['thread'])).memo).toBe('hit')
    expect((await searchAndRead('thyme', ['task'])).memo).toBe('miss')

    // An agent opens a second thread on the same words, inside the memo's 20 s.
    await fileThreadMessage(lead.id, {
      text: 'Is the thyme bed ready for its mulch?',
      via: 'chat', at: new Date().toISOString(), newThreadId: 'th-thyme0000002',
    } as never)
    await vi.waitFor(() => expect(threadDocs()).toBe(2), { timeout: 20_000, interval: 100 })

    const again = await searchAndRead('thyme', ['thread'])
    expect(again.memo).toBe('miss')
    const found = again.rows.filter((r) => r.type === 'thread')
    expect(new Set(found.map((r) => r.thread?.threadId)).size).toBe(2)
    expect(found.some((r) => r.snippet.includes('mulch'))).toBe(true)
    expect((await searchAndRead('thyme', ['task'])).memo).toBe('hit')
  }, 60_000)

  it('names the keys that hold thread rows by their type set, not by their query', () => {
    expect(cacheKeyHasThreads(searchResultCacheKey('thyme', ['task', 'thread'], 20))).toBe(true)
    expect(cacheKeyHasThreads(searchResultCacheKey('thyme', ['thread'], 60))).toBe(true)
    expect(cacheKeyHasThreads(searchResultCacheKey('thread', ['task', 'session'], 20))).toBe(false)
  })
})

describe('guard: every write of the thread index tells the memo', () => {
  const ROOT = path.resolve(__dirname, '../../..')
  const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
  function sources(dir: string): string[] {
    const out: string[] = []
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) out.push(...sources(p))
      else if (p.endsWith('.ts')) out.push(p)
    }
    return out
  }
  const body = (src: string, start: string) => {
    const at = src.indexOf(start)
    expect(at, start).toBeGreaterThanOrEqual(0)
    const next = src.indexOf('\nexport ', at + 1)
    return src.slice(at, next < 0 ? undefined : next)
  }

  it('only the node sync removes thread documents, and it tells after its writes', () => {
    const removers = sources('src').filter((f) => /\.remove\(THREAD_DOC_KIND/.test(read(f)))
    expect(removers).toEqual([path.join('src', 'core', 'search', 'thread-index.ts')])
    const sync = body(read(removers[0]), 'export async function syncThreadNodes(')
    expect(sync).toMatch(/\.remove\(THREAD_DOC_KIND/)
    expect(sync.lastIndexOf('noteThreadIndexWritten()')).toBeGreaterThan(sync.lastIndexOf('onNodeTurn('))
  })

  it('every holder of the thread index handle writes through the node sync, the backfill or the search lane', () => {
    // A new caller of getThreadSearchIndex() that upserts on its own would leave the memo stale.
    const callers = sources('src').filter((f) => read(f).includes('getThreadSearchIndex()'))
    expect(callers.sort()).toEqual([
      path.join('src', 'core', 'search', 'thread-index.ts'),
      path.join('src', 'core', 'search', 'thread-search-index.ts'),
    ])
    const tsi = read(path.join('src', 'core', 'search', 'thread-search-index.ts'))
    expect(body(tsi, 'export async function removeThreadSearchIndex(')).toContain('noteThreadIndexWritten()')
    expect(body(tsi, 'function open(')).toContain('noteThreadIndexWritten()')
    expect(read(path.join('src', 'core', 'search.ts'))).toMatch(/onThreadIndexWritten\(/)
  })
})

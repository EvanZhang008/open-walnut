/**
 * Thread documents never move the ranking of any other search (experiment threads_search).
 *
 * Every document of an index counts in its corpus statistics (term rarity, the df gate, the
 * vocabulary the spelling lanes read), so threads written into the shared index moved every task,
 * memory and session result (measured 2026-12-09 on a copy of real data: two top-8 losses in one
 * query class). Threads live in an index of their own (src/core/search/thread-search-index.ts).
 *
 * The proof: a shared index of invented task, session and memory documents; the full ordered result
 * (refs, scores, every component) of a dozen default-kind queries; then 300 threads filed through the
 * product's own path (the threads store, the search wiring's live sync, its sweep), found by a thread
 * search; the same queries answer byte for byte the same, and the shared index holds no thread.
 * Timestamps sit in the future so recency is exactly 1 in both readings.
 *
 * Real: the search wiring, both index files, the threads store, the search module. Mocked: constants.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-index-isolation'))

import { MEMORY_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { bus } from '../../../src/core/event-bus.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { ensureProjectLead } from '../../../src/core/org/org-store.js'
import { fileThreadMessage } from '../../../src/core/org/threads-store.js'
import { search } from '../../../src/core/search.js'
import { getSearchV2Index, searchV2Lane, startSearchV2Wiring, upsertSearchV2File, type SearchV2Wiring } from '../../../src/core/search/wiring.js'
import { THREAD_DOC_KIND } from '../../../src/core/search/thread-docs.js'
import { getThreadSearchIndex } from '../../../src/core/search/thread-search-index.js'

const FUTURE = Date.now() + 10 * 365 * 86_400_000
const PLANTS = ['tomato', 'basil', 'rose', 'apple', 'pear', 'carrot', 'garlic', 'lavender', 'mint', 'squash']
const CHORES = ['pruning', 'mulch', 'compost', 'watering', 'seedlings', 'frost cover', 'trellis', 'aphids']

const QUERIES = [
  'tomato pruning', 'basil seedlings', 'rose aphids', 'apple tree mulch', 'compost bin turning',
  'frost cover for squash', 'garlic planting depth', 'lavender trellis', 'mint watering schedule',
  'pear harvest', 'carrot seedlings thinning', 'greenhouse',
]
const LANES = [['task'], ['session'], ['memory', 'note', 'skill']]

async function seedShared(): Promise<void> {
  const index = getSearchV2Index()
  let n = 0
  for (const plant of PLANTS) {
    for (const chore of CHORES) {
      n++
      index.upsert({ kind: 'task', ref: `task-${n}`, title: `${chore} the ${plant}`, summary: `Plan the ${chore} for the ${plant} bed`, note: `Notes on ${plant}: ${chore} before the greenhouse opens.`, updatedAt: FUTURE + n })
      if (n % 2 === 0) index.upsert({ kind: 'session', ref: `sess-${n}`, title: `Session on ${plant}`, note: `We talked about ${chore} and the ${plant} rows, then the greenhouse.`, updatedAt: FUTURE + n })
    }
  }
  // Memory through the product's file path; the file's mtime is the doc's time, and the start's
  // file sweep leaves a doc whose mtime did not move.
  await fs.mkdir(MEMORY_DIR, { recursive: true })
  for (const [i, plant] of PLANTS.entries()) {
    const file = path.join(MEMORY_DIR, `garden-${plant}.md`)
    await fs.writeFile(file, `# ${plant}\n\nThe ${plant} likes ${CHORES[i % CHORES.length]} in spring.\n`)
    await fs.utimes(file, new Date(FUTURE), new Date(FUTURE + i))
    await upsertSearchV2File('memory', file)
  }
}

async function reading(): Promise<string> {
  const out: unknown[] = []
  for (const q of QUERIES) {
    for (const kinds of LANES) {
      const hits = await searchV2Lane(q, { kinds, limit: 40, semanticDeadlineMs: 0 })
      out.push(q, kinds, hits.map((h) => [h.kind, h.ref, h.score, h.components, h.semantic]))
    }
  }
  return JSON.stringify(out)
}

let wiring: SearchV2Wiring | null = null

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_search: true } } as never)
})

afterAll(async () => {
  await wiring?.stop()
})

describe('thread documents and the shared index', () => {
  it('300 threads filed through the product leave every default-kind result byte-identical', async () => {
    // The wiring runs as on a server; the three leads that keep the threads are tasks of the shared
    // index like any other, indexed before the first reading.
    wiring = startSearchV2Wiring(bus)
    const leads = [await ensureProjectLead('North'), await ensureProjectLead('South'), await ensureProjectLead('West')]
    await seedShared()
    await vi.waitFor(() => {
      for (const lead of leads) expect(getSearchV2Index().getDoc('task', lead.id)).not.toBeNull()
    }, { timeout: 20_000, interval: 100 })
    const before = await reading()
    const sharedDocs = getSearchV2Index().docCounts()
    expect(sharedDocs.docs).toBeGreaterThan(100)

    let filed = 0
    for (const [li, lead] of leads.entries()) {
      for (let i = 0; i < 100; i++) {
        const plant = PLANTS[(i + li) % PLANTS.length]
        const chore = CHORES[i % CHORES.length]
        await fileThreadMessage(lead.id, {
          text: `When is the ${chore} of the ${plant} due, and does the greenhouse matter?`,
          via: 'chat', at: new Date().toISOString(), newThreadId: `th-iso${li}${String(i).padStart(7, '0')}`,
        } as never)
        filed++
      }
    }
    expect(filed).toBe(300)
    await vi.waitFor(() => expect(getThreadSearchIndex().docCounts().byKind[THREAD_DOC_KIND] ?? 0).toBe(300), { timeout: 20_000, interval: 100 })
    // Found by a thread search, so the documents are real and searchable.
    const rows = await search('lavender trellis greenhouse', { types: ['thread'], semanticDeadlineMs: 0 })
    expect(rows.filter((r) => r.type === 'thread').length).toBeGreaterThan(0)

    expect(getSearchV2Index().docCounts()).toEqual(sharedDocs)
    expect(getSearchV2Index().docCounts().byKind[THREAD_DOC_KIND]).toBeUndefined()
    expect(await reading()).toBe(before)
  }, 60_000)

  it('a shared index that holds thread documents has them removed by the sweep', async () => {
    const shared = getSearchV2Index()
    shared.upsert({ kind: THREAD_DOC_KIND, ref: 'stray-node/th-stray0000001/opener', title: 'Stray thread', summary: 'Left by an older build', updatedAt: FUTURE })
    expect(shared.docCounts().byKind[THREAD_DOC_KIND]).toBe(1)
    const { purgeSharedThreadDocs } = await import('../../../src/core/search/thread-index.js')
    expect(await purgeSharedThreadDocs(shared)).toBe(1)
    expect(shared.docCounts().byKind[THREAD_DOC_KIND]).toBeUndefined()
  })
})

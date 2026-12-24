/**
 * The real search wiring while the server sheds memory and a follower embeds for it
 * (search-embed-leader.ts, a follower that answers from this process): the backfill gives new docs
 * vectors with no model here, and a doc nobody may read is passed over, then looked at again by the
 * next pass, not by the hourly full one.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventBus } from '../../src/core/event-bus.js'
import { applyPressureReading, _resetMemoryPressureForTest } from '../../src/core/memory-pressure.js'
import { createSearchEmbedLeader } from '../../src/core/replication/search-embed-leader.js'
import type { ReplicaTarget } from '../../src/core/replication/replica-targets.js'
import { setSearchEmbedElsewhere } from '../../src/core/search/embed-elsewhere.js'
import { getSearchV2Index, resetSearchV2IndexForTests, startSearchV2Wiring, type SearchV2Wiring } from '../../src/core/search/wiring.js'
import { resetUserActivityForTest } from '../../src/core/self-update/idle-gate.js'
import { log } from '../../src/logging/index.js'
import { pumpFakeTimers } from '../helpers/fake-timer-pump.js'

const MINUTE = 60_000
const DIMS = 384
const vecOf = (text: string): Int8Array => new Int8Array(DIMS).map((_, i) => ((text.charCodeAt(i % text.length) * (i + 7)) % 120) + 1)
const saved = { semantic: process.env.WALNUT_SEARCH_V2_SEMANTIC, model: process.env.WALNUT_SEARCH_V2_EMBED_MODEL, argv1: process.argv[1] }
const restore = (key: string, value: string | undefined) => { if (value === undefined) delete process.env[key]; else process.env[key] = value }

let wiring: SearchV2Wiring | null = null
let unset: () => void = () => {}
let dir = ''
beforeEach(() => {
  // The worker the wiring looks for beside the entry (wiring.ts embedWorkerCandidates): a tree with no
  // dist build has none, and the index then takes no vectors at all. No model runs here, so it is never asked.
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-embed-elsewhere-'))
  const worker = path.join(dir, 'lib', 'hybrid-search', 'embed-worker.js')
  fs.mkdirSync(path.dirname(worker), { recursive: true })
  fs.copyFileSync(new URL('../lib/fixtures/busy-embed-worker.cjs', import.meta.url).pathname, worker)
  process.argv[1] = path.join(dir, 'cli.js')
  process.env.WALNUT_SEARCH_V2_SEMANTIC = '1'
  process.env.WALNUT_SEARCH_V2_EMBED_MODEL = 'e5-small'
  resetSearchV2IndexForTests()
  _resetMemoryPressureForTest()
  resetUserActivityForTest()
  for (const level of ['info', 'warn', 'debug'] as const) {
    vi.spyOn(log.memory, level).mockImplementation(() => {})
    vi.spyOn(log.web, level).mockImplementation(() => {})
  }
})
afterEach(async () => {
  await wiring?.stop()
  wiring = null
  unset()
  vi.useRealTimers()
  vi.restoreAllMocks()
  _resetMemoryPressureForTest()
  resetSearchV2IndexForTests()
  restore('WALNUT_SEARCH_V2_SEMANTIC', saved.semantic)
  restore('WALNUT_SEARCH_V2_EMBED_MODEL', saved.model)
  process.argv[1] = saved.argv1!
  fs.rmSync(dir, { recursive: true, force: true })
})

it('new docs get vectors from the follower, and one it may not read waits for the pass after it may', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  let mayRead = false
  const texts: string[] = []
  const companion: ReplicaTarget = {
    id: 'companion', kind: 'companion', label: 'companion', available: async () => true,
    post: async (payload) => {
      texts.push(...payload.texts as string[])
      return { ok: true, reply: { ok: true, vectors: (payload.texts as string[]).map((t) => Buffer.from(vecOf(t)).toString('base64')) } }
    },
  }
  unset = setSearchEmbedElsewhere(createSearchEmbedLeader({
    targets: () => [companion], statuses: () => [{ id: 'companion', state: 'ready', cpus: 8, totalMb: 16_000 }], off: async () => false,
    filterFor: async () => ({ mayHold: (key) => mayRead || !key.includes('private') }),
    storedPassages: async () => [{ kind: 'task', ref: 'known', text: 'known here', vec: vecOf('known here') }],
    takesBackground: async () => true, home: '/nowhere',
  }))
  const index = getSearchV2Index()
  const at = Date.now()
  index.upsert({ kind: 'task', ref: 'open-1', title: 'Rotate the marina keys', updatedAt: at - 1_000 })
  index.upsert({ kind: 'task', ref: 'open-2', title: 'Order lamp oil', updatedAt: at - 2_000 })
  index.upsert({ kind: 'task', ref: 'private-1', title: 'A birthday surprise', updatedAt: at - 5 * 24 * 60 * MINUTE })
  const vectored = () => (index.db.prepare('SELECT ref FROM doc WHERE id IN (SELECT doc_id FROM doc_vec) ORDER BY ref').all() as Array<{ ref: string }>).map((r) => r.ref)
  const passes = vi.spyOn(index, 'releasePassageWorker')

  wiring = startSearchV2Wiring(new EventBus())
  applyPressureReading('warn')
  // A pass ends by releasing the passage worker.
  await pumpFakeTimers(() => passes.mock.calls.length > 0, 20 * MINUTE)
  expect(vectored()).toEqual(['open-1', 'open-2'])
  expect(texts.join('\n')).not.toContain('birthday')
  expect(index.embedForOthers.suspended()).toBe(true)
  expect(index.embedShortTexts.running()).toEqual({ query: false, passage: false })

  // Its docs are older than the next pass's floor: only what the first pass said still waits brings it down to them.
  mayRead = true
  await pumpFakeTimers(() => vectored().length === 3, 15 * MINUTE)
  expect(vectored()).toEqual(['open-1', 'open-2', 'private-1'])
}, 60_000)

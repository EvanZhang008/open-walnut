/**
 * A doc that still changes waits for its vectors (src/core/search/settle.ts), and the pass that went
 * past it comes back (index.ts backfillVectors `stillChanging`, wiring.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventBus } from '../../../src/core/event-bus.js'
import { _resetMemoryPressureForTest, applyPressureReading } from '../../../src/core/memory-pressure.js'
import { createSearchEmbedLeader } from '../../../src/core/replication/search-embed-leader.js'
import type { ReplicaTarget } from '../../../src/core/replication/replica-targets.js'
import { backfillBatchLogFields } from '../../../src/core/search/backfill-log.js'
import { setSearchEmbedElsewhere } from '../../../src/core/search/embed-elsewhere.js'
import { docStillChanging, SETTLE_MS } from '../../../src/core/search/settle.js'
import {
  getSearchV2Index, resetSearchV2IndexForTests, SESSION_REEMBED_MIN_INTERVAL_MS, startSearchV2Wiring, type SearchV2Wiring,
} from '../../../src/core/search/wiring.js'
import { useOwnEmbedWorker } from '../../helpers/own-embed-worker.js'
import { resetUserActivityForTest } from '../../../src/core/self-update/idle-gate.js'
import { log } from '../../../src/logging/index.js'
import { pumpFakeTimers } from '../../helpers/fake-timer-pump.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** 05:00 UTC of some day. */
const FIVE = Date.UTC(2026, 11, 23, 5)

describe('docStillChanging', () => {
  it('a doc waits for an hour after its last change', () => {
    expect(docStillChanging({ id: 1, updatedAt: FIVE - 1 }, FIVE)).toBe(true)
    expect(docStillChanging({ id: 1, updatedAt: FIVE - SETTLE_MS + 1 }, FIVE)).toBe(true)
    expect(docStillChanging({ id: 1, updatedAt: FIVE - SETTLE_MS }, FIVE)).toBe(false)
    expect(docStillChanging({ id: 1, updatedAt: FIVE + HOUR }, FIVE)).toBe(false) // a clock that ran ahead
    // Shorter, and a session at work reads as rested between two writes of its doc.
    expect(SETTLE_MS).toBeGreaterThan(SESSION_REEMBED_MIN_INTERVAL_MS)
  })

  it('a doc that never rests is let through in one hour of every day, and not all in the same one', () => {
    const hours = new Map<number, number>()
    for (let id = 1; id <= 240; id++) {
      const open = Array.from({ length: 48 }, (_, h) => h).filter((h) => !docStillChanging({ id, updatedAt: FIVE + h * HOUR }, FIVE + h * HOUR + MINUTE))
      expect(open).toHaveLength(2)
      expect(open[1]! - open[0]!).toBe(24)
      hours.set(open[0]!, (hours.get(open[0]!) ?? 0) + 1)
    }
    expect([...hours.values()]).toEqual(Array.from({ length: 24 }, () => 10))
  })
})

describe('the wiring', () => {
  const DIMS = 384
  const vecOf = (text: string): Int8Array => new Int8Array(DIMS).map((_, i) => ((text.charCodeAt(i % text.length) * (i + 7)) % 120) + 1)
  const saved = { semantic: process.env.WALNUT_SEARCH_V2_SEMANTIC, model: process.env.WALNUT_SEARCH_V2_EMBED_MODEL }
  const restore = (key: string, value: string | undefined): void => { if (value === undefined) delete process.env[key]; else process.env[key] = value }
  const lines: Array<[string, Record<string, unknown>]> = []
  let wiring: SearchV2Wiring | null = null
  let unset: () => void = () => {}

  let dropWorker: () => void = () => {}
  beforeEach(() => {
    dropWorker = useOwnEmbedWorker()
    process.env.WALNUT_SEARCH_V2_SEMANTIC = '1'
    process.env.WALNUT_SEARCH_V2_EMBED_MODEL = 'e5-small'
    resetSearchV2IndexForTests()
    _resetMemoryPressureForTest()
    resetUserActivityForTest()
    lines.length = 0
    for (const level of ['info', 'warn', 'debug'] as const) {
      vi.spyOn(log.memory, level).mockImplementation(((msg: string, data?: Record<string, unknown>) => { lines.push([msg, data ?? {}]) }) as never)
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
    dropWorker()
  })

  it('passes over a doc that still changes, embeds one passage docs at once, and takes the other when it has rested', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: FIVE })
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
      filterFor: async () => ({ mayHold: () => true }),
      storedPassages: async () => [{ kind: 'task', ref: 'known', text: 'known here', vec: vecOf('known here') }],
      takesBackground: async () => true, home: '/nowhere',
    }))
    const index = getSearchV2Index()
    const long = Array.from({ length: 12 }, (_, i) => `part ${i} ${'cedar lantern window '.repeat(20)}`).join('\n\n')
    // Its own hour is not this one or the next two.
    while (index.docCounts().docs % 24 < 12) index.upsert({ kind: 'note', ref: `filler-${index.docCounts().docs}`, title: 'filler', updatedAt: FIVE - 9 * 24 * HOUR })
    const at = Date.now()
    // Rested in ten minutes. By then the floor of a pass is five minutes before the pass before it, far
    // above this doc, and the next full pass is most of an hour away.
    const changed = at - SETTLE_MS + 10 * MINUTE
    index.upsert({ kind: 'task', ref: 'busy', title: 'Rotate the marina keys', note: long, updatedAt: changed })
    index.upsert({ kind: 'task', ref: 'short', title: 'Order lamp oil', updatedAt: at })
    index.upsert({ kind: 'task', ref: 'rested', title: 'Paint the pier', note: long, updatedAt: at - 2 * HOUR })
    const vectored = (): string[] => (index.db.prepare(`SELECT ref FROM doc WHERE kind = 'task' AND id IN (SELECT doc_id FROM doc_vec WHERE seq = 0) ORDER BY ref`).all() as Array<{ ref: string }>).map((r) => r.ref)
    const passes = vi.spyOn(index, 'releasePassageWorker')

    wiring = startSearchV2Wiring(new EventBus())
    applyPressureReading('warn')
    await pumpFakeTimers(() => passes.mock.calls.length > 0, 20 * MINUTE)
    // The pass ended with the doc still waiting: the passage worker is given back meanwhile.
    expect(vectored()).toEqual(['rested', 'short'])
    expect(texts.join('\n')).not.toContain('marina')
    const said = (msg: string): Array<Record<string, unknown>> => lines.filter(([m]) => m === msg).map(([, data]) => data)
    expect(said('search-v2 vector backfill batch').some((d) => d.settling === 1)).toBe(true)
    expect(said('search-v2 vector backfill drained')[0]).toMatchObject({ settling: 1 })

    // What the first pass said it went past brings the floor of the next ones down to it.
    await pumpFakeTimers(() => vectored().length === 3, 30 * MINUTE)
    expect(vectored()).toEqual(['busy', 'rested', 'short'])
    expect(Date.now() - changed).toBeGreaterThanOrEqual(SETTLE_MS)
  }, 60_000)
})

it('the batch line says how many docs waited, and nothing when none did', () => {
  const result = { embedded: 1, drained: false, cursor: null, docs: 3, passages: 2 }
  const ctx = { phase: 'all' as const, passEmbedded: 1, fullPass: false }
  expect(backfillBatchLogFields(result, 5, { ...ctx, settling: 4 })).toMatchObject({ settling: 4 })
  expect(backfillBatchLogFields(result, 5, { ...ctx, settling: 0 })).not.toHaveProperty('settling')
})

/**
 * A follower embeds for the leader (the wire: search-embed-wire.ts), with the embedder of its own copy.
 *
 * Its own user comes first. A query runs on the query worker, a few at a time. Passages run on the
 * passage worker (another process, at a lower priority: wiring.ts), one batch at a time, one text per
 * inference (several in one change each other's vectors: 0.90 at worst on 20 texts), and only while nobody searches here: a query that came within the last moments refuses
 * a batch and ends one between two texts. On a small box the answer also asks the leader to rest as
 * long as the batch took (`restMs`), so half its CPU time stays free. Nothing waits in a queue: with
 * no room it answers `embed_busy`. No text is logged.
 */
import os from 'node:os'
import type { SearchIndex } from '../../lib/hybrid-search/index.js'
import { embedFailureKind } from '../../lib/hybrid-search/embedder.js'
import { memoryPressureShedding } from '../memory-pressure.js'
import type { ReplicaStepResult } from './kind.js'
import { HEADROOM_MB, MODEL_FOOTPRINT_MB } from './search-replica-wire.js'
import { embedRequestOf, sameSpace, vectorToWire, type EmbedRefusal } from './search-embed-wire.js'

/** Queries of the leader's embedded or waiting at once (typing makes one every half second). */
export const MAX_QUERIES = 4
/** No passage starts this soon after a query (the search index's own backfill waits as long). */
export const QUERY_QUIET_MS = 2_500
/** A batch ends after the text that crosses this, so an answer is never minutes away. */
export const PASSAGE_BATCH_MS = 10_000
const DEFAULT_QUERY_WAIT_MS = 5_000
const MAX_QUERY_WAIT_MS = 30_000
/** What the passage worker holds with the default model: 1.17 GB loaded (embed-worker.ts), more in a run. */
export const PASSAGE_FOOTPRINT_MB = 1_700
/** Passages need a second copy of the model beside the query worker's. */
export const PASSAGE_MIN_TOTAL_MB = MODEL_FOOTPRINT_MB + PASSAGE_FOOTPRINT_MB + HEADROOM_MB

export interface FollowerEmbedDeps {
  /** This box's copy, open and on; null when it is off. */
  index: () => Promise<SearchIndex | null>
  totalMb?: () => number
  cpus?: () => number
  shedding?: () => boolean
  now?: () => number
}

/** How long the leader leaves this box alone after a batch: a worker uses two CPUs (embed-worker.ts). */
export function restAfterBatchMs(cpus: number, batchMs: number): number {
  if (cpus <= 2) return batchMs
  return cpus <= 4 ? Math.round(batchMs / 3) : 0
}

function refuse(error: EmbedRefusal, more: Record<string, unknown> = {}): ReplicaStepResult {
  return { ok: false, status: error === 'bad_texts' || error === 'search_copy_off' ? 400 : 409, error, ...more }
}

export function createFollowerEmbed(deps: FollowerEmbedDeps): (body: Record<string, unknown>) => Promise<ReplicaStepResult> {
  const now = deps.now ?? Date.now
  const totalMb = deps.totalMb ?? (() => Math.round(os.totalmem() / (1024 * 1024)))
  const cpus = deps.cpus ?? (() => os.cpus().length)
  const shedding = deps.shedding ?? memoryPressureShedding
  let queries = 0
  let batchRunning = false

  async function query(index: SearchIndex, text: string, waitMs: number): Promise<ReplicaStepResult> {
    if (queries >= MAX_QUERIES) return refuse('embed_busy', { retryMs: 500 })
    queries++
    const since = now()
    const cold = !index.embedShortTexts.running().query
    try {
      const vec = await index.embedForOthers.query(text, Math.min(waitMs, MAX_QUERY_WAIT_MS))
      // Late: the model is loading, and the next ask finds it loaded.
      if (!vec) return refuse('embed_busy', { retryMs: 1_000, ...(cold ? { cold: true } : {}) })
      return { ok: true, vectors: [vectorToWire(vec)], ms: now() - since, ...(cold ? { cold: true } : {}) }
    } finally {
      queries--
    }
  }

  async function passages(index: SearchIndex, texts: string[]): Promise<ReplicaStepResult> {
    if (totalMb() < PASSAGE_MIN_TOTAL_MB) return refuse('embed_no_memory', { totalMb: totalMb(), needMb: PASSAGE_MIN_TOTAL_MB })
    const searchedAgo = () => (queries > 0 ? 0 : now() - index.embedForOthers.lastQueryAt())
    if (batchRunning) return refuse('embed_busy', { retryMs: 1_000 })
    if (searchedAgo() < QUERY_QUIET_MS) return refuse('embed_busy', { retryMs: QUERY_QUIET_MS - searchedAgo() })
    batchRunning = true
    const since = now()
    const cold = !index.embedShortTexts.running().passage
    const vectors: string[] = []
    try {
      for (const text of texts) {
        if (vectors.length > 0 && (searchedAgo() < QUERY_QUIET_MS || now() - since >= PASSAGE_BATCH_MS || shedding())) break
        vectors.push(vectorToWire(await index.embedForOthers.passage(text)))
      }
    } catch (err) {
      // What it made is the leader's to keep; a text that fails first is refused. No worker took it
      // (closed after crashes in a row, or not built): that is this box, not the text.
      if (vectors.length === 0) {
        return refuse(shedding() || index.embedForOthers.suspended() ? 'embed_shedding'
          : embedFailureKind(err) === 'unavailable' ? 'embed_unavailable' : 'embed_failed')
      }
    } finally {
      batchRunning = false
    }
    const ms = now() - since
    const restMs = restAfterBatchMs(cpus(), ms)
    return { ok: true, vectors, ms, ...(cold ? { cold: true } : {}), ...(restMs > 0 ? { restMs } : {}) }
  }

  return async (body) => {
    const req = embedRequestOf(body)
    if (!req) return refuse('bad_texts')
    const index = await deps.index()
    if (!index) return refuse('search_copy_off')
    const space = index.embedForOthers.space()
    if (!space) return refuse('embed_unavailable')
    if (!sameSpace(req.space, space)) return refuse('embed_other_model', { model: space.model })
    if (shedding() || index.embedForOthers.suspended()) return refuse('embed_shedding')
    return req.role === 'query' ? query(index, req.texts[0]!, req.waitMs ?? DEFAULT_QUERY_WAIT_MS) : passages(index, req.texts)
  }
}

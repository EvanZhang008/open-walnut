/**
 * The search copy's `embed` step (kind 'search' on /bridge/replica): a follower that holds the copy
 * embeds texts for the leader, with the model its copy's vectors are in. The leader's side is
 * search-embed-leader.ts, the follower's search-embed-follower.ts.
 *
 *   {op:'embed', role:'query'|'passage', space, texts, waitMs?} -> {vectors:[base64 int8], ms, cold?, restMs?}
 *
 * `space` is everything that makes two vectors comparable (hybrid-search embed-elsewhere.ts). Texts go
 * without the model's prefixes: the follower's embedder adds its own, which `space` says are the same.
 * A passage answer may hold fewer vectors than texts (the first ones): its time was up, or its own
 * user searched. An older follower answers `400 unknown_op`.
 */
import type { EmbedSpace } from '../../lib/hybrid-search/embed-elsewhere.js'

export type EmbedRole = 'query' | 'passage'

export const EMBED_MAX_TEXTS = 16
/** The embedder cuts a text there itself (hybrid-search embedder.ts MAX_EMBED_CHARS). */
export const EMBED_MAX_CHARS = 2_000

/** Why a follower did not embed. */
export type EmbedRefusal =
  /** Its copy is off (the setting, its memory, another model). */
  | 'search_copy_off'
  /** Its embedder makes vectors of another space. */
  | 'embed_other_model'
  /** It has no model to run (its library is missing). */
  | 'embed_unavailable'
  /** It gave its own model back for memory pressure. */
  | 'embed_shedding'
  /** Too little memory for a second model beside its query worker (passages only). */
  | 'embed_no_memory'
  /** No room right now: too many asks, or its own user is searching (`retryMs`). */
  | 'embed_busy'
  | 'embed_failed'
  | 'bad_texts'

const FIELDS = ['model', 'dims', 'dtype', 'pooling', 'queryPrefix', 'passagePrefix'] as const satisfies readonly (keyof EmbedSpace)[]

export function sameSpace(a: unknown, b: EmbedSpace): boolean {
  return !!a && typeof a === 'object' && FIELDS.every((f) => (a as Record<string, unknown>)[f] === b[f])
}

export interface EmbedRequest { role: EmbedRole; space: unknown; texts: string[]; waitMs?: number }

/** The step's request, or null for anything malformed or past the bounds. */
export function embedRequestOf(body: Record<string, unknown>): EmbedRequest | null {
  const { role, texts, waitMs } = body
  if (role !== 'query' && role !== 'passage') return null
  if (!Array.isArray(texts) || texts.length === 0 || texts.length > (role === 'query' ? 1 : EMBED_MAX_TEXTS)) return null
  if (!texts.every((t): t is string => typeof t === 'string' && t.length > 0 && t.length <= EMBED_MAX_CHARS)) return null
  return { role, space: body.space, texts, ...(typeof waitMs === 'number' && waitMs > 0 ? { waitMs } : {}) }
}

export function vectorToWire(vec: Int8Array): string {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength).toString('base64')
}

/** The answer's vectors, or null unless there are 1 to `asked` of them, each `dims` long. */
export function vectorsFromWire(raw: unknown, asked: number, dims: number): Int8Array[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > asked) return null
  const out: Int8Array[] = []
  for (const v of raw) {
    if (typeof v !== 'string') return null
    const bytes = Buffer.from(v, 'base64')
    if (bytes.length !== dims) return null
    out.push(new Int8Array(bytes)) // a copy: a small Buffer is a view into a shared pool
  }
  return out
}

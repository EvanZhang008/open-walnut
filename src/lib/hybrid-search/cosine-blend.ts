/**
 * How much a doc's cosine adds to its keyword score (index.ts searchSemantic), and the same amount
 * put on one scale for answers that are merged (shareCosineScale).
 *
 * e5-family cosines live in a compressed band (~0.7-0.95), so the raw value barely discriminates:
 * it is normalized within the pool, like the bm25 components. Min-max normalization amplifies
 * WHATEVER span the pool has to the full weight; on a pool of near-duplicates (an exact-identifier
 * query where every candidate is about the same component) that stretches semantic noise and
 * overrides recency, the only signal that ranks such a pool. So the amount is scaled by how much
 * cosine information the pool really holds.
 */

/** Cosine blend weight: the same additive stack as the keyword components. */
export const W_COSINE = 0.20;
/** Pool cosine span at which the rescore earns its full weight. Below this
 *  the candidates are semantically indistinguishable and the min-max
 *  stretch would amplify noise (measured: Qwen3 spans run 0.15-0.4 on
 *  mixed pools, well under 0.1 on same-topic near-duplicate pools). */
export const SPAN_REF = 0.15;

/** What each cosine of a pool adds to its doc's score, before the doc's kind weight. */
export function cosineBlend(cosines: Iterable<number>): (cos: number | undefined) => number {
  let min = Infinity;
  let max = -Infinity;
  for (const cos of cosines) {
    if (cos < min) min = cos;
    if (cos > max) max = cos;
  }
  const span = max - min;
  const confidence = Math.min(1, span / SPAN_REF);
  // A missing vector means UNKNOWN similarity, not zero: a doc whose vectors were just dropped by an
  // upsert (the freshest doc in the pool) must not be scored as maximally irrelevant. Neutral 0.5,
  // also used when every cosine ties (span 0 carries no information).
  return (cos) => W_COSINE * confidence * (cos === undefined || span <= 0 ? 0.5 : (cos - min) / span);
}

interface BlendedHit {
  score: number;
  kindWeight: number;
  components: { cosine?: number; cosineAdded?: number };
}

/**
 * Hits of several searches of one query, their cosine amounts put on one scale, in place. Each
 * search normalized its own pool, so the note nearest the query and the task nearest it both got the
 * whole weight however far apart they are. A search that was not rescored (its worker was late)
 * counts as unknown similarity, as a doc without vectors does, never as the least similar.
 */
export function shareCosineScale(hits: readonly BlendedHit[]): void {
  const cosines = hits.flatMap((h) => (h.components.cosine === undefined ? [] : [h.components.cosine]));
  if (cosines.length === 0) return;
  const amount = cosineBlend(cosines);
  for (const h of hits) {
    const added = amount(h.components.cosine);
    const change = added - (h.components.cosineAdded ?? 0);
    if (change !== 0) h.score += h.kindWeight * change;
    h.components.cosineAdded = added;
  }
}

/**
 * The index lanes of one global search (tasks, sessions, files), their scores on one scale.
 *
 * Each lane is its own search of the index, so that no kind can crowd another out of the candidates.
 * Each also used to score on its own scale: bm25 as a share of the lane's best row, the cosine
 * between the lane's least and most similar. Merged, the best note of a query and its best task
 * both scored full, however much better the task matched. So every lane of the request scores
 * against the best row of them all, as one search over all their kinds would, and their cosines
 * share one scale too (tests/core/search-merged-scale.test.ts): the merge compares like with like.
 * Measured on 76 saved searches of a real index, 2026-12-24: the answer's reciprocal ranks sum to
 * 20.9 (was 15.7), and to 21.2 (was 18.1) with the search by meaning.
 * Threads are not in it: they live in an index of their own, whose bm25 is no share of this one's.
 */
import { shareCosineScale } from '../../lib/hybrid-search/cosine-blend.js';
import type { SearchType } from '../search-types.js';
import type { SearchV2Hit } from './search-lane.js';

/** The kinds of the index each lane reads. Threads have an index of their own (thread-search-index.ts). */
const LANE_KINDS = {
  task: ['task'],
  session: ['session'],
  memory: ['memory', 'note', 'skill'],
} as const;
type LaneType = keyof typeof LANE_KINDS;

/**
 * Runs the lanes `types` names, in this order, and hands back a reader of each one's hits. A lane
 * that failed throws when it is read, so its own fallback runs and the others keep their rows.
 */
export async function mergedLanes(
  types: readonly SearchType[],
  lane: (kinds: readonly string[], scaleKinds?: readonly string[]) => Promise<SearchV2Hit[]>,
): Promise<(type: LaneType) => SearchV2Hit[]> {
  const asked = (Object.keys(LANE_KINDS) as LaneType[]).filter((t) => types.includes(t));
  const scaleKinds = asked.length > 1 ? asked.flatMap((t) => LANE_KINDS[t]) : undefined;
  const answers = new Map<LaneType, { hits: SearchV2Hit[] } | { error: unknown }>();
  for (const type of asked) {
    try {
      answers.set(type, { hits: await lane(LANE_KINDS[type], scaleKinds) });
    } catch (error) {
      answers.set(type, { error });
    }
  }
  if (scaleKinds) {
    shareCosineScale([...answers.values()].flatMap((a) => ('hits' in a ? a.hits : [])));
  }
  return (type) => {
    const answer = answers.get(type);
    if (!answer) return [];
    if ('error' in answer) throw answer.error;
    return answer.hits;
  };
}

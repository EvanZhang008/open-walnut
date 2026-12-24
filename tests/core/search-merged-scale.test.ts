/**
 * The scores global search merges are on one scale (src/core/search/merged-lanes.ts): a row scores the
 * same whichever lanes run beside it, so the page compares a task with a note like with like. 2026-12-24:
 * each lane scored against its own best row, and a task first among tasks came 63rd in the page.
 *
 * Every kind of the index and every lane global search asks for is walked, so a new kind or lane
 * that scores on a scale of its own fails here.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { cosineBlend, shareCosineScale } from '../../src/lib/hybrid-search/cosine-blend.js';
import { mergedLanes } from '../../src/core/search/merged-lanes.js';
import { searchLaneOn } from '../../src/core/search/search-lane.js';
import { SEARCH_V2_KIND_WEIGHTS } from '../../src/core/search/wiring.js';

/** The clock every search here reads: the rows carry fixed dates. */
const NOW = Date.parse('2026-12-20T00:00:00Z');
const KINDS = Object.keys(SEARCH_V2_KIND_WEIGHTS);
const FILLER = 'The crate rides the pallet and the dock crew stacks it before the round. ';
const QUERIES = ['cook rice', 'where is the cook rice task', 'rice cooker timer settings', 'weekly timer settings'];

let index: SearchIndex | undefined;
afterEach(() => { index?.close(); index = undefined; });

/** In each kind: filler rows, one long row that holds the words apart, and a short row about them. */
function seeded(): SearchIndex {
  index = createSearchIndex({ dbPath: ':memory:', kinds: SEARCH_V2_KIND_WEIGHTS });
  const at = Date.parse('2026-12-01');
  for (const kind of KINDS) {
    for (let i = 0; i < 12; i++) index.upsert({ kind, ref: `${kind}-pad-${i}`, title: `unrelated row ${i}`, note: FILLER.repeat(3) + i, updatedAt: at });
    index.upsert({
      kind, ref: `${kind}-long`, title: 'Weekly log',
      note: `${FILLER.repeat(40)}We cook. ${FILLER.repeat(40)}The rice came late, where is the timer? ${FILLER.repeat(40)}Settings and a task.`,
      updatedAt: at,
    });
  }
  index.upsert({ kind: 'task', ref: 'cook-rice', title: 'Cook Rice', summary: 'Set the timer of the RiceCooker.', updatedAt: at });
  return index;
}

describe('a row scores the same whichever lanes run beside it', () => {
  it.each(QUERIES)('%s: every kind searched alone scores as the whole index does', (query) => {
    const idx = seeded();
    const whole = new Map(idx.search(query, { limit: 500, now: NOW }).map((h) => [`${h.kind}:${h.ref}`, h.score]));
    let compared = 0;
    for (const kind of KINDS) {
      for (const h of idx.search(query, { kinds: [kind], scaleKinds: KINDS, limit: 500, now: NOW })) {
        expect(h.score, `${kind}:${h.ref}`).toBeCloseTo(whole.get(`${h.kind}:${h.ref}`)!, 10);
        compared++;
      }
    }
    expect(compared).toBe(whole.size);
    expect(compared).toBeGreaterThan(KINDS.length);
  });

  it('the merged lanes put the task the query names above a long note of every other kind', async () => {
    const idx = seeded();
    const read = await mergedLanes(['task', 'session', 'memory'],
      (kinds, scaleKinds) => searchLaneOn(idx, 'cook rice timer', { kinds: [...kinds], scaleKinds: scaleKinds && [...scaleKinds], limit: 80 }), 'shared');
    const rows = (['task', 'session', 'memory'] as const).flatMap((t) => read(t)).sort((a, b) => b.score - a.score);
    expect(rows[0]!.ref).toBe('cook-rice');
    // The best row of a lane is not full marks by being its lane's best.
    expect(rows[0]!.score - rows.find((r) => r.kind === 'note')!.score).toBeGreaterThan(0.2);
  });
});

describe('the scale is the request\'s own', () => {
  it('a kind the request does not ask for sets no score of it', async () => {
    const idx = seeded();
    idx.upsert({ kind: 'note', ref: 'stub', title: 'cook rice timer', updatedAt: NOW });
    const asked: Array<readonly string[] | undefined> = [];
    const read = await mergedLanes(['task', 'session'], (kinds, scaleKinds) => {
      asked.push(scaleKinds);
      return searchLaneOn(idx, 'cook rice timer', { kinds: [...kinds], scaleKinds: scaleKinds && [...scaleKinds], limit: 80 });
    }, 'shared');
    expect(asked).toEqual([['task', 'session'], ['task', 'session']]);
    expect(read('task')[0]!.components.bm25Strict).toBe(1);
  });

  it('one lane alone keeps its own scale', async () => {
    const asked: unknown[] = [];
    await mergedLanes(['task'], async (_kinds, scaleKinds) => { asked.push(scaleKinds); return []; }, 'shared');
    expect(asked).toEqual([undefined]);
  });

  it('the lanes\' cosines are put on one scale before they are read', async () => {
    const row = (ref: string, kind: string, cosine: number) => ({
      kind, ref, title: ref, text: ref, updatedAt: NOW, score: 0.4 + 0.2, kindWeight: 1,
      components: { bm25Strict: 0, bm25Relaxed: 0, coverage: 1, exactIdent: 0, selfIdent: 0, recency: 0, cosine, cosineAdded: 0.2 },
    });
    // Each its lane's most similar row, so each got the whole weight; only the task is near the query.
    const read = await mergedLanes(['task', 'session'], async (kinds) =>
      [kinds[0] === 'task' ? row('near', 'task', 0.9) : row('far', 'session', 0.3)], 'shared');
    expect(read('task')[0]!.score).toBeCloseTo(0.6, 10);
    expect(read('session')[0]!.score).toBeCloseTo(0.4, 10);
  });
});

describe('the cosines of several searches share one scale', () => {
  const hit = (score: number, kindWeight: number, cosine?: number, pool: number[] = []) => {
    const added = cosine === undefined ? undefined : cosineBlend(pool)(cosine);
    return { score: score + kindWeight * (added ?? 0), kindWeight, components: { cosine, cosineAdded: added } };
  };

  it('scores as one search over both pools does', () => {
    const near = [0.9, 0.7];
    const far = [0.5, 0.3];
    const hits = [hit(0.4, 1, 0.9, near), hit(0.4, 1, 0.7, near), hit(0.4, 0.9, 0.5, far), hit(0.4, 0.9, 0.3, far)];
    expect(hits[2]!.components.cosineAdded).toBeCloseTo(hits[0]!.components.cosineAdded!, 10); // each its lane's best
    shareCosineScale(hits);
    const amount = cosineBlend([...near, ...far]);
    [0.9, 0.7, 0.5, 0.3].forEach((cos, i) => {
      expect(hits[i]!.score).toBeCloseTo(0.4 + hits[i]!.kindWeight * amount(cos), 10);
    });
  });

  it('a lane that was not rescored counts as unknown, and none rescored changes nothing', () => {
    const late = hit(0.4, 1);
    shareCosineScale([hit(0.4, 1, 0.9, [0.9, 0.5]), hit(0.4, 1, 0.5, [0.9, 0.5]), late]);
    expect(late.score).toBeCloseTo(0.4 + cosineBlend([0.9, 0.5])(undefined), 10);
    const plain = hit(0.4, 1);
    shareCosineScale([plain]);
    expect(plain.score).toBe(0.4);
  });
});

it('a lane that failed throws when it is read, and the others keep their rows', async () => {
  const idx = seeded();
  const read = await mergedLanes(['task', 'session'], (kinds, scaleKinds) => {
    if (kinds.includes('session')) return Promise.reject(new Error('late'));
    return searchLaneOn(idx, 'cook rice', { kinds: [...kinds], scaleKinds: scaleKinds && [...scaleKinds], limit: 80 });
  }, 'shared');
  expect(read('task').length).toBeGreaterThan(0);
  expect(() => read('session')).toThrow('late');
  expect(read('memory')).toEqual([]);
});

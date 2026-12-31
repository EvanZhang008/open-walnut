/**
 * A trigger never tells its session again about an item it already told, however long the script
 * keeps reporting it.
 *
 * 2026-11-16: a pipeline watch reported three open issues on every run, as items the daemon had
 * delivered days before. Two holes let them come back:
 *  1. A seen id was stamped only when first delivered, so an id the script kept reporting aged out
 *     after SEEN_TTL_MS (or fell out of the SEEN_MAX newest) and was delivered again as new.
 *  2. The fire's `input` dropped a line about a seen item only when the line held the item's id;
 *     the script wrote "[clear] <short id> <title>", so the old issues' lines rode along in the
 *     text of every fire and read as delivered again.
 * Pure: the rules both daemon twins run (the source twin loads them as its sidecar).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  parseCheckStdout, decideCheck, applyCheckOutcome, emptyHostState, inputForNewItems, pruneSeen,
  SEEN_TTL_MS, SEEN_MAX, MAX_FIRES_PER_DAY_DEFAULT, CHECK_ITEMS_CAP,
  type TriggerDef, type TriggerHostState, type CheckDecision,
} from '../../src/providers/trigger-check-core.js';

const NOW = Date.parse('2026-10-16T21:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const def: TriggerDef = { id: 'watch-1', name: 'pipeline watch', everyMs: 15 * 60_000, check: { run: 'true' } };

function parsed(out: unknown) {
  const p = parseCheckStdout(JSON.stringify(out));
  if (!p.ok) throw new Error(p.error);
  return p.output;
}

/** One check run, as the daemon does it: decide, then record. */
function run(state: TriggerHostState, out: unknown, at: number) {
  const output = parsed(out);
  const decision = decideCheck(def, output, state, at);
  const fire = applyCheckOutcome(state, output, decision, at, 1);
  return { decision, fire };
}

describe('an id the script keeps reporting stays seen', () => {
  it('a standing item reported every run for 45 days is delivered once, never again', () => {
    const state = emptyHostState(NOW);
    const standing = { id: 'clear|web-app|build|macos|abc123@2026-10-16T21:00:00Z', title: '[clear] web-app build on macos failed' };
    const first = run(state, { fire: true, items: [standing] }, NOW);
    expect(first.fire?.items.map((i) => i.id)).toEqual([standing.id]);
    // Every 6 hours for 45 days the script reports it again; sometimes beside a new item, so the
    // trigger fires and prunes. The old code dropped the id at day 30 and fired it again.
    let fires = 1;
    for (let at = NOW + 6 * 3600_000, n = 0; at <= NOW + 45 * DAY; at += 6 * 3600_000, n++) {
      const items = n % 7 === 0 ? [{ id: `change-${n}`, title: `[change] new thing ${n}` }, standing] : [standing];
      const { fire } = run(state, { fire: true, items }, at);
      if (fire) {
        fires++;
        expect(fire.items.map((i) => i.id), `day ${Math.round((at - NOW) / DAY)}`).not.toContain(standing.id);
      }
      expect(state.seen[standing.id], 'its stamp follows the run that last reported it').toBe(at);
    }
    expect(fires).toBeGreaterThan(1);
  });

  it('a standing item is not pushed out of the SEEN_MAX newest by newer ones', () => {
    const state = emptyHostState(NOW);
    const standing = { id: 'open|docs-site|outage|xyz' };
    run(state, { fire: true, items: [standing] }, NOW);
    // SEEN_MAX newer ids, each delivered later, while the script still reports the standing one.
    let at = NOW;
    for (let i = 0; i < SEEN_MAX + 5; i += CHECK_ITEMS_CAP) {
      at += 60_000;
      const batch = Array.from({ length: CHECK_ITEMS_CAP }, (_, k) => ({ id: `item-${i + k}` }));
      state.budget = { used: 0, atMs: at }; // the budget is not what this test is about
      run(state, { fire: true, items: [...batch, standing] }, at);
    }
    expect(Object.keys(state.seen).length).toBeLessThanOrEqual(SEEN_MAX);
    expect(standing.id in state.seen, 'still remembered').toBe(true);
    state.budget = { used: 0, atMs: at + 60_000 };
    expect(run(state, { fire: true, items: [standing] }, at + 60_000).decision).toEqual({ kind: 'quiet', reason: 'all-seen' });
  });

  it('an id the script stopped reporting still ages out', () => {
    const state = emptyHostState(NOW);
    run(state, { fire: true, items: [{ id: 'gone-1' }, { id: 'kept-1' }] }, NOW);
    run(state, { fire: true, items: [{ id: 'kept-1' }] }, NOW + 20 * DAY);
    pruneSeen(state, NOW + 31 * DAY);
    expect(state.seen['gone-1']).toBeUndefined();
    expect(state.seen['kept-1']).toBe(NOW + 20 * DAY);
  });

  it('a stamp a clock that ran ahead left is brought back to now, so the id can still age out', () => {
    const state = emptyHostState(NOW);
    run(state, { fire: true, items: [{ id: 'a' }] }, NOW + 365 * DAY);
    run(state, { fire: true, items: [{ id: 'a' }] }, NOW);
    expect(state.seen.a).toBe(NOW);
    run(state, { fire: true, items: [{ id: 'b' }] }, NOW + 31 * DAY);
    expect(state.seen.a, 'not reported for 31 days: forgotten').toBeUndefined();
  });

  // The class: every outcome of a run that read the script's items. A new outcome added to
  // CheckDecision, or a new path that skips the refresh, fails here.
  const DECISIONS = ['fire', 'fire-truncated', 'fire-false', 'all-seen', 'rate-limited'] as const;
  type Case = (typeof DECISIONS)[number];
  const setUp: Record<Case, (state: TriggerHostState, seenItem: { id: string }) => { out: unknown; expect: Partial<CheckDecision> }> = {
    fire: (_s, it) => ({ out: { fire: true, items: [{ id: 'brand-new' }, it] }, expect: { kind: 'fire' } }),
    'fire-truncated': (_s, it) => ({
      out: { fire: true, items: [...Array.from({ length: CHECK_ITEMS_CAP + 3 }, (_, i) => ({ id: `n-${i}` })), it] },
      expect: { kind: 'fire', truncated: true } as Partial<CheckDecision>,
    }),
    'fire-false': (_s, it) => ({ out: { fire: false, items: [it] }, expect: { kind: 'quiet', reason: 'fire-false' } }),
    'all-seen': (_s, it) => ({ out: { fire: true, items: [it] }, expect: { kind: 'quiet', reason: 'all-seen' } }),
    'rate-limited': (s, it) => {
      s.budget = { used: MAX_FIRES_PER_DAY_DEFAULT, atMs: NOW + DAY };
      return { out: { fire: true, items: [{ id: 'held-new' }, it] }, expect: { kind: 'quiet', reason: 'rate-limited' } };
    },
  };

  it.each(DECISIONS)('the %s outcome stamps the seen ids the script still reports', (name) => {
    const state = emptyHostState(NOW);
    const seenItem = { id: 'standing-0001' };
    run(state, { fire: true, items: [seenItem] }, NOW);
    const later = NOW + DAY;
    const c = setUp[name](state, seenItem);
    const { decision } = run(state, c.out, later);
    expect(decision).toMatchObject(c.expect);
    expect(state.seen[seenItem.id]).toBe(later);
  });

  it('the table above covers every quiet reason CheckDecision has', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/trigger-check-core.ts'), 'utf8');
    const union = /kind: 'quiet'; reason: ([^}]+)\}/.exec(src)?.[1] ?? '';
    const reasons = [...union.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
    expect(reasons.length).toBeGreaterThan(0);
    for (const r of reasons) expect(DECISIONS as readonly string[], `quiet reason "${r}" has a case`).toContain(r);
  });
});

describe('a line about a seen item leaves the input, by its id alone', () => {
  const water = { id: 'bed|north|water', title: '[dry] north bed needs water' };
  const seen = [
    { id: 'bed|south|weeds', title: '[weeds] south bed has weeds by the path' },
    { id: 'shed|roof|leak', title: '[leak] shed roof drips over the workbench' },
  ];

  it('the fire carries the new item\'s line and the script\'s own words, not the lines of the seen ids', () => {
    const state = emptyHostState(NOW);
    for (const s of seen) state.seen[s.id] = NOW - 5 * DAY;
    const input = [
      'Tools are in the shed', `${water.id} north bed needs water`, `${seen[0]!.id} south bed has weeds by the path`,
      '  last note: pulled half of them', `${seen[1]!.id} shed roof drips`, 'Detail: beds.py show <id>',
    ].join('\n');
    const { fire } = run(state, { fire: true, items: [water, ...seen], input }, NOW);
    expect(fire?.items.map((i) => i.id)).toEqual([water.id]);
    expect(fire?.input).toBe(['Tools are in the shed', `${water.id} north bed needs water`, 'Detail: beds.py show <id>'].join('\n'));
  });

  it('a new item worded like a seen one keeps its line', () => {
    const line = 'south bed has weeds by the path';
    expect(inputForNewItems(line, [{ id: 'bed|south|weeds|2', title: '[weeds] south bed has weeds by the path' }], seen)).toBe(line);
  });

  it('a line naming a new id stays beside a seen one; a short seen id proves nothing', () => {
    expect(inputForNewItems(`${water.id} after ${seen[0]!.id}`, [water], seen)).toBe(`${water.id} after ${seen[0]!.id}`);
    expect(inputForNewItems('12 beds in all', [water], [{ id: '12' }])).toBe('12 beds in all');
    expect(inputForNewItems(seen[0]!.id, [water], seen)).toBeUndefined();
  });
});

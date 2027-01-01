/**
 * A trigger never tells its session again about an item it already told, however long the script
 * keeps reporting it.
 *
 * A script may report standing items on every run. Two rules keep them from coming back:
 *  1. A seen id is stamped on every run that reports it, not only when first delivered. Otherwise
 *     it ages out after SEEN_TTL_MS (or falls out of the SEEN_MAX newest) and is delivered as new.
 *  2. The fire's `input` drops the line of a seen item by the item's id, never by its wording: a new
 *     item may be worded like an old one, and its line must stay.
 * Pure: the rules both daemon twins run (the source twin loads them as its sidecar).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  parseCheckStdout, decideCheck, applyCheckOutcome, emptyHostState, inputForNewItems, inputLinesWarning, shortItemId, pruneSeen,
  SEEN_TTL_MS, SEEN_MAX, MAX_FIRES_PER_DAY_DEFAULT, CHECK_ITEMS_CAP,
  type TriggerDef, type TriggerHostState, type CheckDecision,
} from '../../src/providers/trigger-check-core.js';

const NOW = Date.parse('2026-10-16T21:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const def: TriggerDef = { id: 'watch-1', name: 'garden watch', everyMs: 15 * 60_000, check: { run: 'true' } };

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
    const standing = { id: 'clear|bakery|oven|rye|abc123@2026-10-16T21:00:00Z', title: '[clear] bakery oven timer for rye stopped' };
    const first = run(state, { fire: true, items: [standing] }, NOW);
    expect(first.fire?.items.map((i) => i.id)).toEqual([standing.id]);
    // Every 6 hours for 45 days the script reports it again; sometimes beside a new item, so the
    // trigger fires and prunes. An id dropped at day 30 would fire again.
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
    const standing = { id: 'open|library|returns-box|xyz' };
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
    expect(inputForNewItems(line, [{ id: 'bed|south|weeds|2', title: '[weeds] south bed has weeds by the path' }], seen)).toContain(line);
  });

  it('a line naming a new id stays beside a seen one; a short seen id proves nothing', () => {
    expect(inputForNewItems(`${water.id} after ${seen[0]!.id}`, [water], seen)?.split('\n')[0]).toBe(`${water.id} after ${seen[0]!.id}`);
    expect(inputForNewItems('12 beds in all', [water], [{ id: '12' }])).toContain('12 beds in all');
    expect(inputForNewItems(seen[0]!.id, [water], seen)).toBeUndefined();
  });
});

// The class: a script whose lines carry a title, a short number or a part of the id. Nothing in such a
// line tells an old item from a new one, so the fire says which items are old, and a test run warns.
describe('a line that may be about an old item never reaches the AI without the old items named', () => {
  const old = { id: 'note:tulips-r1', title: 'The tulips are planted' };
  const fresh = { id: 'note:roses-r1', title: 'The roses need a stake' };
  const short = (id: string) => id.slice(5, -3);
  const TEXTS: Record<string, string[]> = {
    'titles alone': [old.title, fresh.title],
    'a part of the id': [`${short(old.id)}: ${old.title}`, `${short(fresh.id)}: ${fresh.title}`],
    'row numbers': [`#12 ${old.title}`, `#13 ${fresh.title}`],
    'the id on the new line only': [old.title, `${fresh.id} ${fresh.title}`],
    'both on one line': [`${old.id} ${old.title}; ${fresh.id} ${fresh.title}`],
  };

  it.each(Object.keys(TEXTS))('%s: every line stays in its place, and the old item is named under them', (name) => {
    const input = TEXTS[name]!.join('\n');
    const state = emptyHostState(NOW);
    run(state, { fire: true, items: [old], input: 'the first run' }, NOW);
    const { fire } = run(state, { fire: true, items: [old, fresh], input }, NOW + DAY);
    expect(fire?.items.map((i) => i.id)).toEqual([fresh.id]);
    const [body, note] = fire!.input!.split('\n\n');
    expect(body).toBe(input);
    expect(note).toContain(`reported again in this one: ${old.id} (${old.title}).`);
    expect(note).toContain('whole id on its line');
    expect(note).not.toContain(fresh.id);
  });

  it('fires read for the first time in one message: the note says an earlier fire, never that it was read', () => {
    const state = emptyHostState(NOW);
    run(state, { fire: true, items: [old], input: old.title }, NOW);
    const { fire } = run(state, { fire: true, items: [old, fresh], input: TEXTS['titles alone']!.join('\n') }, NOW + DAY);
    expect(fire?.input).toContain('already in an earlier fire');
    expect(fire?.input).not.toMatch(/told to you|not news|is old/);
  });

  it('whole ids on the lines: nothing is added, with a heading or a told item left out of the text too', () => {
    const line = (it: typeof old) => `${it.id} ${it.title}`;
    const head = 'Two notes on the beds:';
    expect(inputForNewItems(`${head}\n${line(old)}\n${line(fresh)}`, [fresh], [old])).toBe(`${head}\n${line(fresh)}`);
    expect(inputForNewItems(line(fresh), [fresh], [old])).toBe(line(fresh));
    expect(inputForNewItems(`${line(fresh)}\n  by the wall`, [fresh], [{ id: '12' }])).toBe(`${line(fresh)}\n  by the wall`);
  });

  it('a long list of old items is named in part, with the count of the rest', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `note:${1000 + i}`, title: 'x'.repeat(500) }));
    const got = inputForNewItems('a heading', [fresh], many)!;
    expect(got).toContain('and 295 more');
    expect(got.length).toBeLessThan(1000);
  });

  it('an id Walnut shortened is known by the whole one; any other fullId is no name', () => {
    const whole = `note:${'tulips/'.repeat(40)}end`;
    const long = { id: shortItemId(whole), fullId: whole };
    expect(inputForNewItems(`${whole} planted\n${fresh.id} stake`, [fresh], [long])).toBe(`${fresh.id} stake`);
    for (const fullId of ['12', [], {}, '']) {
      expect(inputForNewItems('12 beds need water', [fresh], [{ ...old, fullId } as typeof old])).toContain('12 beds need water\n');
    }
  });

  it('a test run warns of items with no id on a line, before any was told, and never of a right or a cut text', () => {
    const warn = (out: unknown) => { const p = parseCheckStdout(JSON.stringify(out)); if (!p.ok) throw new Error(p.error); return inputLinesWarning(p); };
    for (const name of ['titles alone', 'a part of the id', 'row numbers']) {
      expect(warn({ fire: true, items: [old, fresh], input: TEXTS[name]!.join('\n') }), name).toContain('2 of its 2 item(s)');
    }
    expect(warn({ fire: true, items: [{ id: '12' }], input: '12 tulips' })).toContain('6 characters');
    expect(warn({ fire: true, items: [old, fresh], input: `${fresh.id} ${fresh.title}` })).toBeUndefined();
    expect(warn({ fire: true, items: [old] })).toBeUndefined();
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `note:${1000 + i}` }));
    expect(warn({ fire: true, items: many, input: many.map((m) => `${m.id} ${'x'.repeat(70)}`).join('\n') })).toBeUndefined();
  });

  it('what a script\'s author reads asks for the id on the line, and offers the title nowhere', () => {
    const root = path.resolve(__dirname, '../..');
    const flat = (f: string) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\s+/g, ' ');
    const skill = flat('src/data/skills/walnut-trigger/SKILL.md'), plan = flat('docs/plan/walnut-trigger.md');
    expect(skill).toContain("never by its title, so write each item's line with its whole id in it");
    expect(plan).toContain('never by its title');
    // An example that prints items as text shows their ids there: scripts are written from it.
    const printed = fs.readFileSync(path.join(root, 'src/data/skills/walnut-trigger/SKILL.md'), 'utf8').split('\n').filter((l) => /"input":.*join\(/.test(l));
    expect(printed.length).toBeGreaterThan(0);
    for (const l of printed) expect(l).toMatch(/\["id"\]/);
    for (const doc of [skill, plan]) expect(doc).not.toMatch(/\bid\b[^.]{0,60}\bor (by )?(its|the) title/);
  });
});

/** A check trigger that goes to another host takes what it has seen along, and is never left off (trigger-host-move.ts). */
import { describe, it, expect, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('trigger-host-move'));

import { heldForMove, holdForMove, moveTriggerMemory, type TriggerHostLink } from '../../../src/core/routines/trigger-host-move.js';

const STATE = { state: { seen: { a: 1 } }, digest: 'd1' };
function link(name: string, calls: string[], answer: (cmd: string) => Record<string, unknown>, caps = true): TriggerHostLink {
  return {
    hasCapability: () => caps,
    send: async (cmd) => { calls.push(`${name}:${cmd}:${heldForMove('t1') ? 'held' : 'free'}`); return answer(cmd); },
    pushTriggersNow: async () => { calls.push(`${name}:push:${heldForMove('t1') ? 'held' : 'free'}`); },
  };
}
const move = (from: TriggerHostLink | null, to: TriggerHostLink | null, release = holdForMove('t1')) =>
  moveTriggerMemory('t1', 'old', 'new', release, { link: async (h) => (h === 'old' ? from : to), sleep: async () => {} });

describe('moveTriggerMemory', () => {
  it('the old host drops it, hands over its memory, the new host takes it, and only then is it armed there', async () => {
    const calls: string[] = [];
    const out = await move(link('old', calls, () => ({ ok: true, supported: true, ...STATE })), link('new', calls, () => ({ ok: true, seeded: true })));
    expect(out).toBe('carried');
    expect(calls).toEqual(['old:push:held', 'old:triggers.state.snapshot:held', 'new:triggers.state.seed:held', 'old:push:free', 'new:push:free']);
  });

  it('a check still running or a fire not taken yet is waited for', async () => {
    const calls: string[] = [];
    let n = 0;
    const out = await move(link('old', calls, () => (n++ < 3 ? { ok: true, supported: false, reason: 'pending_fires' } : { ok: true, supported: true, ...STATE })), link('new', calls, () => ({ ok: true, seeded: true })));
    expect(out).toBe('carried');
    expect(n).toBe(4);
  });

  it('whatever fails, the trigger is armed on its new host: never left off', async () => {
    const cases: Array<[string, TriggerHostLink | null, (calls: string[]) => TriggerHostLink]> = [
      ['the old host is away', null, (c) => link('new', c, () => ({ ok: true, seeded: true }))],
      ['the old host is too old', link('old', [], () => ({}), false), (c) => link('new', c, () => ({ ok: true }))],
      ['the snapshot throws', link('old', [], () => { throw new Error('link down'); }), (c) => link('new', c, () => ({ ok: true }))],
      ['the new host refuses the memory', link('old', [], () => ({ ok: true, supported: true, ...STATE })), (c) => link('new', c, () => ({ ok: true, seeded: false, reason: 'digest_mismatch' }))],
      ['the new host keeps another memory of it', link('old', [], () => ({ ok: true, supported: true, ...STATE })), (c) => link('new', c, () => ({ ok: true, seeded: false, reason: 'state_exists' }))],
    ];
    for (const [why, from, to] of cases) {
      const calls: string[] = [];
      expect(await move(from, to(calls)), why).toBe('lost');
      expect(heldForMove('t1'), why).toBe(false);
      expect(calls.at(-1), why).toBe('new:push:free');
    }
  });

  it('two moves of one trigger run one after the other, and the first to end leaves the second its hold', async () => {
    const calls: string[] = [];
    const a = holdForMove('t1');
    const b = holdForMove('t1');
    const yes = () => ({ ok: true, supported: true, seeded: true, ...STATE });
    const first = move(link('old', calls, yes), link('new', calls, yes), a);
    const second = move(link('new', calls, yes), link('old', calls, yes), b);
    await Promise.all([first, second]);
    expect(calls.slice(0, 5)).toEqual(['old:push:held', 'old:triggers.state.snapshot:held', 'new:triggers.state.seed:held', 'old:push:held', 'new:push:held']);
    expect(heldForMove('t1')).toBe(false);
    a();
    expect(heldForMove('t1')).toBe(false);
  });

  it('a save that failed ends the hold', () => {
    const release = holdForMove('t1');
    expect(heldForMove('t1')).toBe(true);
    release();
    expect(heldForMove('t1')).toBe(false);
  });
});

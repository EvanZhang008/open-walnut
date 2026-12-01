/**
 * A boot loads the dictation models only when the person is here (core/stt/boot-prewarm.ts).
 *
 * 2026-12-01 on the Mac: each overnight deploy loaded the 2.5 GB speech model at boot for its
 * 30-minute idle life, with nobody there to dictate.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { AWAY_AFTER_MS } from '../../src/core/org/away-after.js';
import { _cancelBootPrewarmForTesting, prewarmAtBoot } from '../../src/core/stt/boot-prewarm.js';

const NOW = Date.parse('2026-12-01T04:00:00Z');
const heartbeat = () => bus.emit(EventNames.TIME_BANKED, { records: [{ ts: new Date(NOW).toISOString(), durationMs: 1000, kind: 'active' }] }, []);
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => _cancelBootPrewarmForTesting());

describe('the boot prewarm waits for the person', () => {
  it('loads at once when the person was active within the away age', async () => {
    let loads = 0;
    const r = await prewarmAtBoot({ lastSeenAt: async () => NOW - 60_000, prewarm: async () => { loads += 1; }, now: () => NOW });
    expect(r).toBe('now');
    expect(loads).toBe(1);
    heartbeat();
    await settle();
    expect(loads).toBe(1);
  });

  it('a boot while the person is away loads nothing until their first activity, then once', async () => {
    let loads = 0;
    const r = await prewarmAtBoot({ lastSeenAt: async () => NOW - AWAY_AFTER_MS - 1, prewarm: async () => { loads += 1; }, now: () => NOW });
    expect(r).toBe('deferred');
    await settle();
    expect(loads).toBe(0);
    heartbeat();
    await settle();
    expect(loads).toBe(1);
    heartbeat();
    await settle();
    expect(loads).toBe(1);
  });

  it('never seen, or the activity read fails, counts as away', async () => {
    for (const lastSeenAt of [async () => null, async () => { throw new Error('store busy'); }]) {
      let loads = 0;
      expect(await prewarmAtBoot({ lastSeenAt, prewarm: async () => { loads += 1; }, now: () => NOW })).toBe('deferred');
      expect(loads).toBe(0);
      heartbeat();
      await settle();
      expect(loads).toBe(1);
    }
  });
});

/**
 * While the person is at work in Walnut, the vector backfill does not run and its worker is given back
 * (src/core/search/backfill-pacing.ts, wiring.ts personWaitMs at each call).
 *
 * The slow walk of before (a 15 s batch every 135 s) kept the passage worker, 1 to 2 GB, beside him
 * all day. Now no batch starts until he has been away for two minutes (the signal a live update waits
 * on, self-update/idle-gate.ts); then the CPU tiers pace it; memory pressure keeps its own minute, and
 * someone who never leaves gets a batch every three hours.
 *
 * The wiring is the real one on the isolated test home with backfillVectors scripted (keyword
 * only, no model), in fake time with a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/core/event-bus.js';
import { applyPressureReading, _resetMemoryPressureForTest, _setPressureHoldMsForTest } from '../../src/core/memory-pressure.js';
import { noteUserActivity, resetUserActivityForTest } from '../../src/core/self-update/idle-gate.js';
import { personActiveWaitMs, VEC_PERSON_AWAY_MS, VEC_PERSON_MAX_HOLD_MS } from '../../src/core/search/backfill-pacing.js';
import { getSearchV2Index, resetSearchV2IndexForTests, startSearchV2Wiring, type SearchV2Wiring } from '../../src/core/search/wiring.js';
import { log } from '../../src/logging/index.js';
import { pumpFakeTimers } from '../helpers/fake-timer-pump.js';

describe('personActiveWaitMs', () => {
  it('waits until he is away, and no longer than the longest hold after the last batch', () => {
    const now = 1_000_000_000_000;
    expect(personActiveWaitMs(now, null, now - 1_000)).toBe(0); // never seen
    expect(personActiveWaitMs(now, now - VEC_PERSON_AWAY_MS - 1, now - 1_000)).toBe(0); // away
    expect(personActiveWaitMs(now, now - 5_000, now - 1_000)).toBe(VEC_PERSON_AWAY_MS - 5_000 + 1);
    expect(personActiveWaitMs(now, now, now - VEC_PERSON_MAX_HOLD_MS + 1_000)).toBe(1_000);
    expect(personActiveWaitMs(now, now, now - VEC_PERSON_MAX_HOLD_MS)).toBe(0);
    // A clock that went back: an activity "in the future" is no one at work, a batch "in the future" holds no longer.
    expect(personActiveWaitMs(now, now + 3_600_000, now - 1_000)).toBe(0);
    expect(personActiveWaitMs(now, now, now + 3_600_000)).toBeLessThanOrEqual(VEC_PERSON_AWAY_MS + 1);
  });
});

describe('the wiring while he is at work', () => {
  let wiring: SearchV2Wiring | null = null;

  beforeEach(() => {
    resetSearchV2IndexForTests();
    _resetMemoryPressureForTest();
    _setPressureHoldMsForTest(1);
    resetUserActivityForTest();
    for (const level of ['info', 'warn', 'debug'] as const) vi.spyOn(log.memory, level).mockImplementation(() => {});
  });
  afterEach(async () => {
    await wiring?.stop();
    wiring = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
    _resetMemoryPressureForTest();
    resetUserActivityForTest();
    resetSearchV2IndexForTests();
  });

  it('runs no batch beside him and gives the worker back once; memory pressure keeps its minute; away, the CPU paces it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const index = getSearchV2Index();
    const calls: number[] = [];
    let n = 0;
    // Every call runs inference and leaves the walk open, so the pass never ends.
    vi.spyOn(index, 'backfillVectors').mockImplementation(async () => {
      calls.push(Date.now());
      n++;
      return { embedded: 1, drained: false, cursor: { updatedAt: 1, id: n }, scanned: 1, docs: 1, passages: 1 };
    });
    const release = vi.spyOn(index, 'releasePassageWorker').mockResolvedValue(true);
    vi.spyOn(index, 'suspendEmbedder').mockResolvedValue(undefined);
    vi.spyOn(index, 'resumeEmbedder').mockImplementation(() => {});
    wiring = startSearchV2Wiring(new EventBus());
    await pumpFakeTimers(() => calls.length >= 2, 2_000_000);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(release).not.toHaveBeenCalled();

    // He works: a heartbeat every 20 s (the page banks one every 30 s while he uses it).
    noteUserActivity(Date.now());
    const beat = setInterval(() => noteUserActivity(Date.now()), 20_000);
    const workFrom = calls.length;
    const cameAt = Date.now();
    await pumpFakeTimers(() => calls.length > workFrom || Date.now() - cameAt > 60 * 60_000, 3_700_000);
    expect(Date.now() - cameAt).toBeGreaterThan(60 * 60_000);
    expect(calls.length).toBe(workFrom);
    expect(release).toHaveBeenCalledTimes(1);

    // Memory pressure while he works: its minute, as before (the call holds, the model is away).
    applyPressureReading('warn');
    const pressFrom = calls.length;
    await pumpFakeTimers(() => calls.length >= pressFrom + 3, 2_000_000);
    const pressed = calls.slice(pressFrom);
    for (const gap of pressed.slice(1).map((t, i) => t - pressed[i]!)) {
      expect(gap).toBeGreaterThanOrEqual(60_000);
      expect(gap).toBeLessThan(VEC_PERSON_AWAY_MS);
    }
    applyPressureReading('normal', Date.now() + 10);

    // He leaves: once he is away, the CPU tiers pace the walk again (at most 60 s here).
    clearInterval(beat);
    const awayFrom = Date.now() + VEC_PERSON_AWAY_MS + 60_000;
    await pumpFakeTimers(() => calls.filter((t) => t > awayFrom).length >= 4, 2_000_000);
    const away = calls.filter((t) => t > awayFrom);
    expect(away.length).toBeGreaterThanOrEqual(4);
    for (const gap of away.slice(1).map((t, i) => t - away[i]!)) expect(gap).toBeLessThanOrEqual(60_000);
  }, 120_000);

  it('beside him, a follower that embeds for this machine goes on, and this machine does not', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const index = getSearchV2Index();
    const calls: Array<{ here: boolean; notHere: boolean }> = [];
    let atWork = true;
    vi.spyOn(index, 'elsewhere').mockReturnValue({ query: true, passages: true });
    vi.spyOn(index, 'backfillVectors').mockImplementation(async (o) => {
      calls.push({ here: atWork, notHere: o?.notHere === true });
      return { embedded: 1, drained: false, cursor: { updatedAt: 1, id: calls.length }, scanned: 1, docs: 1, passages: 1, passagesBy: { other: { passages: 1, ms: 1 } } };
    });
    vi.spyOn(index, 'releasePassageWorker').mockResolvedValue(true);
    noteUserActivity(Date.now());
    const beat = setInterval(() => noteUserActivity(Date.now()), 20_000);
    wiring = startSearchV2Wiring(new EventBus());
    await pumpFakeTimers(() => calls.length >= 5, 2_000_000);
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(calls.every((c) => c.notHere)).toBe(true);
    clearInterval(beat);
    atWork = false;
    await pumpFakeTimers(() => calls.at(-1)!.notHere === false, 2_000_000);
    expect(calls.at(-1)).toEqual({ here: false, notHere: false });
  }, 120_000);
});

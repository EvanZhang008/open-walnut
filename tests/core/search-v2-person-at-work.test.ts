/**
 * While the person is at work in Walnut, the vector backfill keeps its batches apart
 * (src/core/search/backfill-pacing.ts, wiring.ts personWaitMs at each call).
 *
 * The passage worker holds more than a core inside its batches, and the busiest CPU tier still ran
 * a 15 s batch every 25 s while he worked (2026-12-19). Now, while he used Walnut in
 * the last minute (the signal a live update waits on, self-update/idle-gate.ts), a batch that runs
 * inference starts at least two minutes after the last one; when he stops, the CPU tiers pace it
 * again; memory pressure keeps its own minute.
 *
 * The wiring is the real one on the isolated test home with backfillVectors scripted (keyword
 * only, no model), in fake time with a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/core/event-bus.js';
import { applyPressureReading, _resetMemoryPressureForTest, _setPressureHoldMsForTest } from '../../src/core/memory-pressure.js';
import { noteUserActivity, resetUserActivityForTest } from '../../src/core/self-update/idle-gate.js';
import { personActiveWaitMs, VEC_PERSON_ACTIVE_GAP_MS, VEC_PERSON_ACTIVE_MS } from '../../src/core/search/backfill-pacing.js';
import { getSearchV2Index, resetSearchV2IndexForTests, startSearchV2Wiring, type SearchV2Wiring } from '../../src/core/search/wiring.js';
import { log } from '../../src/logging/index.js';
import { pumpFakeTimers } from '../helpers/fake-timer-pump.js';

describe('personActiveWaitMs', () => {
  it('waits out the gap after the last inference only while he was here in the last minute', () => {
    const now = 1_000_000_000;
    expect(personActiveWaitMs(now, null, now - 1_000)).toBe(0); // never seen
    expect(personActiveWaitMs(now, now - VEC_PERSON_ACTIVE_MS - 1, now - 1_000)).toBe(0); // gone a minute
    expect(personActiveWaitMs(now, now - 5_000, null)).toBe(0); // no batch yet in this process
    expect(personActiveWaitMs(now, now, now - VEC_PERSON_ACTIVE_GAP_MS)).toBe(0); // the gap is up
    // The rest of the gap, but no longer than until he stops counting as here (the caller looks again then).
    expect(personActiveWaitMs(now, now, now - 100_000)).toBe(VEC_PERSON_ACTIVE_GAP_MS - 100_000);
    expect(personActiveWaitMs(now, now - 5_000, now - 1_000)).toBe(VEC_PERSON_ACTIVE_MS - 5_000 + 1);
    // A clock that went back: an activity "in the future" is no one at work, a batch "in the future" holds one gap at most.
    expect(personActiveWaitMs(now, now + 3_600_000, now - 1_000)).toBe(0);
    expect(personActiveWaitMs(now, now, now + 3_600_000)).toBeLessThanOrEqual(VEC_PERSON_ACTIVE_GAP_MS);
    // Under the passage worker's 5 min idle stop: no batch pays a model load for him.
    expect(VEC_PERSON_ACTIVE_GAP_MS).toBeLessThan(5 * 60_000);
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

  it('starts no new batch within two minutes of the last, then paces by the CPU again once he stops; memory pressure keeps its minute', async () => {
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
    vi.spyOn(index, 'releasePassageWorker').mockResolvedValue(true);
    vi.spyOn(index, 'suspendEmbedder').mockResolvedValue(undefined);
    vi.spyOn(index, 'resumeEmbedder').mockImplementation(() => {});
    wiring = startSearchV2Wiring(new EventBus());
    await pumpFakeTimers(() => calls.length >= 2, 2_000_000);
    expect(calls.length).toBeGreaterThanOrEqual(2);

    // He works: a heartbeat every 20 s (the page banks one every 30 s while he uses it).
    noteUserActivity(Date.now());
    const beat = setInterval(() => noteUserActivity(Date.now()), 20_000);
    const workFrom = calls.length;
    await pumpFakeTimers(() => calls.length >= workFrom + 4, 2_000_000);
    const atWork = calls.slice(workFrom - 1);
    expect(atWork.length).toBeGreaterThanOrEqual(5);
    const workGaps = atWork.slice(1).map((t, i) => t - atWork[i]!);
    for (const gap of workGaps) expect(gap).toBeGreaterThanOrEqual(VEC_PERSON_ACTIVE_GAP_MS);
    // Two minutes, not longer: the walk goes on while he works.
    for (const gap of workGaps.slice(1)) expect(gap).toBeLessThan(VEC_PERSON_ACTIVE_GAP_MS + 30_000);

    // Memory pressure while he works: its minute, as before (the call holds, the model is away).
    applyPressureReading('warn');
    const pressFrom = calls.length;
    await pumpFakeTimers(() => calls.length >= pressFrom + 3, 2_000_000);
    const pressed = calls.slice(pressFrom);
    for (const gap of pressed.slice(1).map((t, i) => t - pressed[i]!)) {
      expect(gap).toBeGreaterThanOrEqual(60_000);
      expect(gap).toBeLessThan(VEC_PERSON_ACTIVE_GAP_MS);
    }
    applyPressureReading('normal', Date.now() + 10);

    // He stops: once a minute has passed, the CPU tiers pace the walk again (at most 60 s here).
    clearInterval(beat);
    const stoppedAt = Date.now();
    await pumpFakeTimers(() => calls.filter((t) => t > stoppedAt + VEC_PERSON_ACTIVE_MS + VEC_PERSON_ACTIVE_GAP_MS).length >= 4, 2_000_000);
    const away = calls.filter((t) => t > stoppedAt + VEC_PERSON_ACTIVE_MS + VEC_PERSON_ACTIVE_GAP_MS);
    expect(away.length).toBeGreaterThanOrEqual(4);
    for (const gap of away.slice(1).map((t, i) => t - away[i]!)) expect(gap).toBeLessThanOrEqual(60_000);
  }, 120_000);
});

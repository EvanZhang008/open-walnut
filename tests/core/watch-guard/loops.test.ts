/** The heartbeat of the clocks: hung, stopped and failing are seen; a stop on purpose and sleep are not. */
import { beforeEach, describe, expect, it } from 'vitest';
import { LOOP_FAILS, LOOP_HUNG_MIN_MS, joinedLoops, loopFailed, loopFaults, resetWatchLoopsForTest, watchLoop } from '../../../src/core/watch-guard/loops.js';
import { LOOP_DOWN_METRIC } from '../../../src/core/watch-guard/loops.js';
import { BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js';

const MIN = 60_000;
let now = 0;
const clock = { now: () => now };
const down = (slept: (a: number, b: number) => number = () => 0) => loopFaults(now, slept).map((f) => `${f.id}:${f.kind}`);
beforeEach(() => { resetWatchLoopsForTest(); now = 1_000_000_000; });

describe('watch loops', () => {
  it('a pass that hangs is seen though the ticks beside it come and go', async () => {
    const beat = watchLoop('held-notices', MIN, clock);
    let release!: () => void;
    const hung = beat.pass(() => new Promise<void>((r) => { release = r; }));
    for (let i = 0; i < 16; i++) { now += MIN; await beat.pass(() => undefined); }
    expect(down()).toEqual(['held-notices:hung']);
    // The machine slept through it: no fault.
    expect(down(() => LOOP_HUNG_MIN_MS)).toEqual([]);
    release();
    await hung;
    expect(down()).toEqual([]);
  });

  it('a timer that stopped is seen; one stopped on purpose is not', async () => {
    const beat = watchLoop('real-use', MIN, clock);
    await beat.pass(() => undefined);
    now += 16 * MIN;
    expect(down()).toEqual(['real-use:stopped']);
    beat.stop();
    expect(down()).toEqual([]);
    expect(joinedLoops()).toEqual([]);
  });

  it('a loop that fails every time is seen, thrown or said, and one good pass ends it', async () => {
    const beat = watchLoop('host-down', MIN, clock);
    for (let i = 0; i < 18; i++) {
      await (i % 2 ? beat.pass(() => { throw new Error('no store'); }).catch(() => {}) : beat.pass(() => loopFailed('host-down', new Error('no store'), now)));
      if (i + 1 < LOOP_FAILS) expect(down()).toEqual([]);
      now += MIN;
    }
    expect(down()).toEqual(['host-down:failing']);
    expect(loopFaults(now, () => 0)[0]!.words).toContain('no store');
    await beat.pass(() => undefined);
    expect(down()).toEqual([]);
  });

  it('a stop of an older start never drops the newer one', () => {
    const first = watchLoop('battery', MIN, clock);
    watchLoop('battery', MIN, clock);
    first.stop();
    expect(joinedLoops()).toEqual(['battery']);
  });

  it('Walnut Health has one alarm per loop', () => {
    expect(BUILTIN_ALARMS.find((a) => a.id === LOOP_DOWN_METRIC)?.metric).toBe(`${LOOP_DOWN_METRIC}{loop=*}`);
  });
});

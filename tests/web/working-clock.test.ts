/**
 * The working lines' one clock (web/src/utils/working-clock.ts): each line told when its own second
 * turns (its start plus whole seconds), each told in a frame of its own, so no frame
 * changes every column (in WebKit four in one frame laid out the whole page every second). A frame
 * that does not come within NEXT_MS holds none back; a line never shows a stale second or skips one.
 * One timer, no frame between turns, nothing once the last line leaves, asleep while hidden, and
 * asleep while a page switch is in flight (a label committed in it starts the switch's render again).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type VisListener = () => void;

describe('working-clock', () => {
  let frames: Array<() => void>;
  let visibility: 'visible' | 'hidden';
  let visListeners: VisListener[];
  let mod: typeof import('../../web/src/utils/working-clock');
  let t0: number;
  /** A page switch in flight, and what waits for it to be over (press-served.ts, stood in for here). */
  let switching: boolean;
  let afterSwitch: Set<() => void>;
  const switchOver = () => { switching = false; const due = [...afterSwitch]; afterSwitch.clear(); for (const run of due) run(); };

  /** Draws one frame: runs the frame callbacks asked for so far. */
  const frame = () => { const now = frames; frames = []; for (const cb of now) cb(); };
  /** The second a line that started at `start` shows now. */
  const shown = (start: number) => Math.floor((Date.now() - start) / 1000);

  beforeEach(async () => {
    vi.useFakeTimers();
    t0 = Date.now();
    frames = [];
    visibility = 'visible';
    visListeners = [];
    vi.stubGlobal('document', {
      get visibilityState() { return visibility; },
      addEventListener: (name: string, cb: VisListener) => { if (name === 'visibilitychange') visListeners.push(cb); },
      removeEventListener: () => {},
    });
    const asked = new Map<number, () => void>();
    let id = 0;
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { const n = ++id; asked.set(n, cb); frames.push(() => { if (asked.delete(n)) cb(); }); return n; });
    vi.stubGlobal('cancelAnimationFrame', (n: number) => { asked.delete(n); });
    switching = false;
    afterSwitch = new Set();
    vi.resetModules();
    vi.doMock('../../web/src/utils/press-served', () => ({
      switchInFlight: () => switching,
      whenSwitchOver: (run: () => void) => { if (switching) afterSwitch.add(run); else run(); },
    }));
    mod = await import('../../web/src/utils/working-clock');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('lines that started together are told one a frame, each after its second turned', () => {
    const told: Array<[string, number]> = [];
    const offs = ['a', 'b', 'c', 'd'].map((n) => mod.subscribeWorkingSecond(t0, () => told.push([n, shown(t0)])));
    vi.advanceTimersByTime(1000);
    // Told in frames only, the first included: a line told just before a frame would share it.
    expect(told).toEqual([]);
    const perFrame: Array<Array<[string, number]>> = [];
    while (frames.length > 0) { frame(); perFrame.push(told.splice(0)); }
    expect(perFrame).toEqual([[['a', 1]], [['b', 1]], [['c', 1]], [['d', 1]]]);
    // No frame and no line between turns.
    vi.advanceTimersByTime(998);
    expect(frames).toHaveLength(0);
    expect(told).toEqual([]);
    offs.forEach((off) => off());
  });

  it('lines whose turns started apart are each told in the frame after their own second', () => {
    const told: Array<[string, number]> = [];
    mod.subscribeWorkingSecond(t0 - 300, () => told.push(['a', Date.now() - t0]));
    mod.subscribeWorkingSecond(t0 - 700, () => told.push(['b', Date.now() - t0]));
    vi.advanceTimersByTime(300);
    frame();
    vi.advanceTimersByTime(400);
    frame();
    expect(told).toEqual([['b', 300], ['a', 700]]);
    expect(frames).toHaveLength(0);
  });

  it('a frame that does not come holds no line back past NEXT_MS, and no second is skipped', () => {
    const told: Record<string, number[]> = { a: [], b: [], c: [] };
    for (const n of ['a', 'b', 'c']) mod.subscribeWorkingSecond(t0, () => told[n]!.push(shown(t0)));
    // No frame ever comes (a window out of sight): each still shows every second, NEXT_MS apart.
    vi.advanceTimersByTime(5000 + 3 * mod.NEXT_MS);
    expect(told).toEqual({ a: [1, 2, 3, 4, 5], b: [1, 2, 3, 4, 5], c: [1, 2, 3, 4, 5] });
  });

  it('ten lines at two frames a second: every line shows every second, none more than LATE_MS + NEXT_MS late', () => {
    const late: number[] = [];
    const told: Record<number, number[]> = {};
    for (let n = 0; n < 10; n++) {
      told[n] = [];
      mod.subscribeWorkingSecond(t0, () => { told[n]!.push(shown(t0)); late.push(Date.now() - (t0 + told[n]!.length * 1000)); });
    }
    for (let t = 0; t < 6000; t += 500) { vi.advanceTimersByTime(500); frame(); }
    for (let n = 0; n < 10; n++) expect(told[n], String(n)).toEqual([1, 2, 3, 4, 5, 6].slice(0, told[n]!.length));
    for (let n = 0; n < 10; n++) expect(told[n]!.length, String(n)).toBeGreaterThanOrEqual(5);
    expect(Math.max(...late)).toBeLessThanOrEqual(mod.LATE_MS + mod.NEXT_MS); // wall-clock-ok: vi.useFakeTimers drives Date.now here
  });

  it('a line that left before its turn is not told and costs no frame', () => {
    const told: string[] = [];
    mod.subscribeWorkingSecond(t0, () => told.push('a'));
    const offB = mod.subscribeWorkingSecond(t0, () => told.push('b'));
    mod.subscribeWorkingSecond(t0, () => told.push('c'));
    vi.advanceTimersByTime(1000);
    frame();
    offB();
    frame();
    expect(told).toEqual(['a', 'c']);
    expect(frames).toHaveLength(0);
  });

  it('the last line queued leaving takes its frame with it', () => {
    const told: string[] = [];
    mod.subscribeWorkingSecond(t0 - 500, () => told.push('a'));
    const offB = mod.subscribeWorkingSecond(t0, () => told.push('b'));
    vi.advanceTimersByTime(500);
    frame();
    expect(told).toEqual(['a']);
    vi.advanceTimersByTime(500);
    // b waits for a frame; it leaves first: the frame and its fallback go too.
    offB();
    frame();
    vi.advanceTimersByTime(mod.NEXT_MS);
    expect(told).toEqual(['a']);
    expect(frames).toHaveLength(0);
  });

  it('stops with its last line: no timer, no frame', () => {
    const offA = mod.subscribeWorkingSecond(t0, () => {});
    const offB = mod.subscribeWorkingSecond(t0, () => {});
    vi.advanceTimersByTime(1000);
    offA();
    offB();
    expect(vi.getTimerCount()).toBe(0);
    frame();
    expect(frames).toHaveLength(0);
  });

  it('sleeps while the tab is hidden and tells every line once when it is shown', () => {
    const told: Array<[string, number]> = [];
    mod.subscribeWorkingSecond(t0, () => told.push(['a', shown(t0)]));
    mod.subscribeWorkingSecond(t0, () => told.push(['b', shown(t0)]));
    visibility = 'hidden';
    vi.advanceTimersByTime(5500);
    expect(told).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    visibility = 'visible';
    for (const cb of visListeners) cb();
    frame();
    expect(told).toEqual([['a', 5]]);
    frame();
    expect(told).toEqual([['a', 5], ['b', 5]]);
  });

  it('sleeps while a page switch is in flight and tells every line once when it is over, a frame each', () => {
    const told: Array<[string, number]> = [];
    mod.subscribeWorkingSecond(t0, () => told.push(['a', shown(t0)]));
    mod.subscribeWorkingSecond(t0, () => told.push(['b', shown(t0)]));
    switching = true;
    vi.advanceTimersByTime(2500);
    frame();
    expect(told, 'no line is told while the switch renders').toEqual([]);
    expect(afterSwitch.size, 'the clock asked once to be told when it is over').toBe(1);
    switchOver();
    frame();
    expect(told).toEqual([['a', 2]]);
    frame();
    expect(told, 'each line once, with the second it is now').toEqual([['a', 2], ['b', 2]]);
    vi.advanceTimersByTime(1000);
    frame();
    frame();
    expect(told.slice(2)).toEqual([['a', 3], ['b', 3]]);
  });

  it('a switch that begins while lines wait their turn: none is told in it', () => {
    const told: string[] = [];
    mod.subscribeWorkingSecond(t0, () => told.push('a'));
    mod.subscribeWorkingSecond(t0, () => told.push('b'));
    vi.advanceTimersByTime(1000);
    frame();
    expect(told).toEqual(['a']);
    switching = true;
    frame();
    vi.advanceTimersByTime(400);
    expect(told, 'the line whose turn came inside the switch waits').toEqual(['a']);
    switchOver();
    frame();
    expect(told).toEqual(['a', 'b']);
  });

  it('at two frames a second every line still shows every second', () => {
    const told: Record<string, number[]> = { a: [], b: [], c: [], d: [] };
    for (const n of Object.keys(told)) mod.subscribeWorkingSecond(t0, () => told[n]!.push(shown(t0)));
    for (let t = 0; t < 4000; t += 500) { vi.advanceTimersByTime(500); frame(); }
    for (const n of Object.keys(told)) expect(told[n], n).toEqual([1, 2, 3, 4].slice(0, told[n]!.length));
    for (const n of Object.keys(told)) expect(told[n]!.length, n).toBeGreaterThanOrEqual(3);
  });

  it('hidden while lines wait their turn: none is told until the tab is shown', () => {
    const told: string[] = [];
    for (const n of ['a', 'b', 'c']) mod.subscribeWorkingSecond(t0, () => told.push(n));
    vi.advanceTimersByTime(1000);
    frame();
    expect(told).toEqual(['a']);
    visibility = 'hidden';
    frame();
    vi.advanceTimersByTime(3000);
    expect(told).toEqual(['a']);
    visibility = 'visible';
    for (const cb of visListeners) cb();
    frame();
    frame();
    expect(told.slice(0, 3)).toEqual(['a', 'b', 'c']);
  });

  it('hidden, a line leaves, shown: still one timer', () => {
    const offs = [0, 170, 340, 510].map((d) => mod.subscribeWorkingSecond(t0 - d, () => {}));
    visibility = 'hidden';
    vi.advanceTimersByTime(1500);
    offs[3]!();
    visibility = 'visible';
    for (const cb of visListeners) cb();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(300);
      frame();
      // The one clock timer, and at most the fallback of a line waiting its turn.
      expect(vi.getTimerCount()).toBeLessThanOrEqual(2);
    }
  });

  it('a clock set back holds no line for the length of the jump', () => {
    const told: number[] = [];
    mod.subscribeWorkingSecond(t0, () => told.push(Date.now()));
    vi.advanceTimersByTime(1000);
    frame();
    vi.setSystemTime(Date.now() - 600_000);
    vi.advanceTimersByTime(2000);
    frame();
    expect(told.length).toBeGreaterThanOrEqual(2);
  });

  it('all lines gone, then a new one: the clock starts again and sleeps again when hidden', () => {
    const off = mod.subscribeWorkingSecond(t0, () => {});
    off();
    const told: string[] = [];
    mod.subscribeWorkingSecond(Date.now(), () => told.push('x'));
    visibility = 'hidden';
    vi.advanceTimersByTime(2000);
    expect(told).toEqual([]);
    visibility = 'visible';
    for (const cb of visListeners) cb();
    frame();
    expect(told).toEqual(['x']);
  });
});

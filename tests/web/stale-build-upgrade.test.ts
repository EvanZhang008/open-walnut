/**
 * A page learns that the server serves another build than its own, says so, and hands it to the one
 * rule that may move a hidden page (web/src/utils/self-move.ts, tests/web/self-move.test.ts).
 *
 * 2026-09-03, Mac app: a click on a path flashed the page and opened nothing, as the page reloaded
 * under the click. 2026-09-09: a window ran a bundle six deploys old all evening, silently. So nothing here
 * reloads: it compares the builds (after the start, a reconnect, a push, every ten minutes in view),
 * tells the mover at once and the reader after three minutes, and an unknown changes nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getStaleBuild,
  initStaleBuildUpgrade,
  subscribeStaleBuild,
  type StaleBuildUpgradeDeps,
} from '../../web/src/utils/stale-assets';

class FakeStorage {
  private store = new Map<string, string>();
  get length() { return this.store.size; }
  key(i: number) { return [...this.store.keys()][i] ?? null; }
  getItem(k: string) { return this.store.get(k) ?? null; }
  setItem(k: string, v: string) { this.store.set(k, v); }
  removeItem(k: string) { this.store.delete(k); }
  clear() { this.store.clear(); }
}

/** Manual clock: every scheduled callback fires only when the test says so. */
class FakeTimers {
  private pending = new Map<number, { fn: () => void; ms: number }>();
  private nextId = 1;
  set = (fn: () => void, ms: number): unknown => {
    const id = this.nextId++;
    this.pending.set(id, { fn, ms });
    return id;
  };
  clear = (id: unknown): void => { this.pending.delete(id as number); };
  /** Fire every callback scheduled for exactly `ms`. */
  fire(ms: number): void {
    for (const [id, t] of [...this.pending]) {
      if (t.ms !== ms) continue;
      this.pending.delete(id);
      t.fn();
    }
  }
  /** How many callbacks are waiting on exactly `ms` — "was the clock restarted?". */
  countAt(ms: number): number {
    return [...this.pending.values()].filter((t) => t.ms === ms).length;
  }
  get size() { return this.pending.size; }
}

const SETTLE_MS = 5_000;
/** STALE_VISIBLE_PROMPT_MS: drift must persist this long before the human is told. */
const PROMPT_MS = 3 * 60_000;
/** PERIODIC_CHECK_MS: the re-check for a deploy that never bounced the WS. */
const PERIODIC_MS = 10 * 60_000;
/** MIN_FETCH_INTERVAL_MS: at most one /api/config from this module per minute. */
const MIN_FETCH_MS = 60_000;

/** The served() promise plus the async check body. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

interface Harness {
  teardown: () => void;
  timers: FakeTimers;
  reconnect: () => void;
  state: { running: string | null; served: string | null; hidden: boolean };
  /** What the rule that may move a hidden page was told, in order. */
  told: string[];
  /** Manual clock, so the fetch rate limit is a fact and not a race. */
  clock: { t: number };
  /** reconnect → settle → the served-bundle promise resolves. */
  reconnectAndSettle: () => Promise<void>;
}

function harness(over?: Partial<StaleBuildUpgradeDeps>): Harness {
  const timers = new FakeTimers();
  const clock = { t: 1_700_000_000_000 };
  const told: string[] = [];
  const state = { running: 'OLD' as string | null, served: 'NEW' as string | null, hidden: false };
  let onReconnect: (() => void) | null = null;

  const teardown = initStaleBuildUpgrade({
    running: () => state.running,
    served: () => Promise.resolve(state.served),
    hidden: () => state.hidden,
    onReconnect: (cb) => { onReconnect = cb; return () => { onReconnect = null; }; },
    setTimeout: timers.set,
    clearTimeout: timers.clear,
    now: () => clock.t,
    move: { behind: (running) => { told.push(`behind ${running}`); }, current: () => { told.push('current'); }, stop: () => { told.push('stop'); } },
    ...over,
  });

  const reconnect = () => onReconnect?.();
  return {
    teardown, timers, reconnect, state, clock, told,
    reconnectAndSettle: async () => {
      reconnect();
      timers.fire(SETTLE_MS);
      await flush();
    },
  };
}

let h: Harness;
beforeEach(() => { h = harness(); });
// The published drift is a MODULE store, so a test that leaves it set would leak
// into the next one. Teardown retracts it; calling it twice is a no-op.
afterEach(() => { h.teardown(); });

describe('the rule that may move a hidden page is told what the server serves', () => {
  it('another build: at once, in view or hidden, for the rule itself knows the difference', async () => {
    for (const hidden of [false, true]) {
      const t = harness();
      t.state.hidden = hidden;
      await t.reconnectAndSettle();
      expect(t.told).toEqual(['behind OLD']);
      t.teardown();
    }
  });

  it('the build it runs: current, so a wait under way ends', async () => {
    await h.reconnectAndSettle();
    h.state.served = 'OLD';
    h.clock.t += MIN_FETCH_MS;
    await h.reconnectAndSettle();
    expect(h.told).toEqual(['behind OLD', 'current']);
  });

  it('an UNKNOWN or a failed read tells it nothing: a reload on a guess is the bug, not the fix', async () => {
    for (const over of [{ running: () => null }, { served: () => Promise.resolve(null) }, { served: () => Promise.reject(new Error('offline')) }]) {
      const t = harness(over);
      t.state.hidden = true;
      await t.reconnectAndSettle();
      expect(t.told).toEqual([]);
      t.teardown();
    }
  });

  it('waits out the settle delay instead of hitting a seconds-old server', () => {
    h.reconnect();
    expect(h.told).toEqual([]);
  });

  it('teardown stops it, and drops every listener and timer', async () => {
    await h.reconnectAndSettle();
    h.teardown();
    expect(h.told.at(-1)).toBe('stop');
    expect(h.timers.size).toBe(0);
  });
});

describe('telling the human', () => {
  it('publishes the drift after three minutes on a visible tab', async () => {
    const seen = vi.fn();
    const unsubscribe = subscribeStaleBuild(seen);
    h.state.hidden = false;
    await h.reconnectAndSettle();
    expect(getStaleBuild(), 'silence first: not in the seconds a deploy lands').toBeNull();
    h.timers.fire(PROMPT_MS);
    expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEW' });
    expect(seen).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('retracts the prompt once the server serves what this tab runs', async () => {
    h.state.hidden = false;
    await h.reconnectAndSettle();
    h.timers.fire(PROMPT_MS);
    expect(getStaleBuild()).not.toBeNull();
    // A rollback, or a deploy of the very build this tab already runs.
    h.state.served = 'OLD';
    h.clock.t += MIN_FETCH_MS;
    await h.reconnectAndSettle();
    expect(getStaleBuild()).toBeNull();
  });

  it('a deploy storm keeps the original clock and never flashes the pill', async () => {
    h.state.hidden = false;
    await h.reconnectAndSettle();
    expect(h.timers.countAt(PROMPT_MS)).toBe(1);
    // Second deploy of the hour, before the three minutes are up. Re-arming here
    // would push the prompt out for as long as deploys keep landing.
    h.state.served = 'NEWER';
    h.clock.t += MIN_FETCH_MS;
    await h.reconnectAndSettle();
    expect(h.timers.countAt(PROMPT_MS), 'still the first clock').toBe(1);
    h.timers.fire(PROMPT_MS);
    expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEWER' });
    // Third deploy AFTER the pill is up: the label follows the server, but the
    // pill must not blink out and back in.
    h.state.served = 'NEWEST';
    h.clock.t += MIN_FETCH_MS;
    await h.reconnectAndSettle();
    expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEWEST' });
    expect(h.timers.countAt(PROMPT_MS), 'no second prompt armed on top of a live one').toBe(0);
  });

  it('re-checks on a timer, so a deploy that never bounces the WS is noticed', async () => {
    const served = vi.fn(() => Promise.resolve('NEW' as string | null));
    const t = harness({ served });
    try {
      // No reconnect at all: the socket stayed up straight through the deploy.
      t.clock.t += PERIODIC_MS;
      t.timers.fire(PERIODIC_MS);
      await flush();
      expect(served).toHaveBeenCalledTimes(1);
      t.timers.fire(PROMPT_MS);
      expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEW' });
      // …and the cycle re-arms rather than firing once and stopping.
      t.state.hidden = true;
      t.clock.t += PERIODIC_MS;
      t.timers.fire(PERIODIC_MS);
      await flush();
      expect(served, 'a hidden tab is nobody\'s problem this second').toHaveBeenCalledTimes(1);
      t.state.hidden = false;
      t.clock.t += PERIODIC_MS;
      t.timers.fire(PERIODIC_MS);
      await flush();
      expect(served).toHaveBeenCalledTimes(2);
    } finally {
      t.teardown();
    }
  });

  it('a page that starts on an older build is told without a reconnect', async () => {
    const served = vi.fn(() => Promise.resolve('NEW' as string | null));
    // Hidden: the start's check asks anyway.
    const t = harness({ served });
    try {
      t.state.hidden = true;
      expect(t.timers.countAt(SETTLE_MS), 'one check waits for the start to settle').toBe(1);
      t.timers.fire(SETTLE_MS);
      await flush();
      expect(served).toHaveBeenCalledTimes(1);
      expect(getStaleBuild(), 'the usual wait before the notice').toBeNull();
      t.timers.fire(PROMPT_MS);
      expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEW' });
    } finally {
      t.teardown();
    }
  });

  it('a reconnect while the start settles makes one check, and a page on the current build is told nothing', async () => {
    const served = vi.fn(() => Promise.resolve('OLD' as string | null));
    const t = harness({ served });
    try {
      t.reconnect();
      expect(t.timers.countAt(SETTLE_MS)).toBe(1);
      t.timers.fire(SETTLE_MS);
      await flush();
      expect(served).toHaveBeenCalledTimes(1);
      expect(t.timers.countAt(PROMPT_MS)).toBe(0);
      expect(getStaleBuild()).toBeNull();
    } finally {
      t.teardown();
    }
  });

  it('a read that fails or names no bundle is made again a minute later, until it is answered', async () => {
    const answers: Array<() => Promise<string | null>> = [
      () => Promise.reject(new Error('timeout')),
      () => Promise.resolve(null),
      () => Promise.resolve('NEW'),
    ];
    const served = vi.fn(() => answers.shift()!());
    // The page's start with the server stalled, in a hidden window, and no reconnect at all.
    const t = harness({ served });
    try {
      t.state.hidden = true;
      t.timers.fire(SETTLE_MS);
      await flush();
      for (const asked of [1, 2]) {
        expect(served).toHaveBeenCalledTimes(asked);
        expect(t.timers.countAt(MIN_FETCH_MS), `ask ${asked} got no answer: one more is waiting`).toBe(1);
        expect(t.timers.countAt(PROMPT_MS)).toBe(0);
        t.clock.t += MIN_FETCH_MS;
        t.timers.fire(MIN_FETCH_MS);
        await flush();
      }
      expect(served).toHaveBeenCalledTimes(3);
      expect(t.timers.countAt(MIN_FETCH_MS), 'answered: nothing more to ask').toBe(0);
      t.timers.fire(PROMPT_MS);
      expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEW' });
    } finally {
      t.teardown();
    }
  });

  it('a page that does not know its own build asks nothing, and nothing again later', async () => {
    const served = vi.fn(() => Promise.resolve('NEW' as string | null));
    const t = harness({ served });
    try {
      t.state.running = null;
      await t.reconnectAndSettle();
      expect(served).not.toHaveBeenCalled();
      expect(t.timers.countAt(MIN_FETCH_MS)).toBe(0);
    } finally {
      t.teardown();
    }
  });

  it('a reconnect that settles while a read is in flight is asked again, not dropped', async () => {
    let answer: (bundle: string | null) => void = () => {};
    const served = vi.fn(() => new Promise<string | null>((resolve) => { answer = resolve; }));
    const t = harness({ served });
    try {
      await t.reconnectAndSettle();
      expect(served).toHaveBeenCalledTimes(1);
      // A deploy lands and the socket bounces while the first read is still out.
      await t.reconnectAndSettle();
      expect(served).toHaveBeenCalledTimes(1);
      expect(t.timers.countAt(MIN_FETCH_MS)).toBe(1);
      // The read in flight answers with what the server served before the deploy.
      answer('OLD');
      await flush();
      expect(t.timers.countAt(PROMPT_MS)).toBe(0);
      t.clock.t += MIN_FETCH_MS;
      t.timers.fire(MIN_FETCH_MS);
      await flush();
      expect(served).toHaveBeenCalledTimes(2);
      answer('NEW');
      await flush();
      t.timers.fire(PROMPT_MS);
      expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEW' });
    } finally {
      t.teardown();
    }
  });

  it('asks the server at most once a minute, and defers the ask it skipped', async () => {
    const served = vi.fn(() => Promise.resolve('NEW' as string | null));
    const t = harness({ served });
    try {
      await t.reconnectAndSettle();
      expect(served).toHaveBeenCalledTimes(1);
      // A flapping socket reconnects again seconds later.
      t.clock.t += 5_000;
      await t.reconnectAndSettle();
      expect(served).toHaveBeenCalledTimes(1);
      // Deferred, not dropped: a deploy is exactly when the WS bounces, and
      // losing that check means ten more minutes on the old bundle.
      t.clock.t += MIN_FETCH_MS;
      t.timers.fire(MIN_FETCH_MS);
      await flush();
      expect(served).toHaveBeenCalledTimes(2);
    } finally {
      t.teardown();
    }
  });

  it('an offline second changes nothing — neither the pill nor the arming', async () => {
    let bundle: string | null = 'NEW';
    const t = harness({ served: () => Promise.resolve(bundle) });
    try {
      t.state.hidden = false;
      await t.reconnectAndSettle();
      t.timers.fire(PROMPT_MS);
      expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEW' });
      // The server is briefly unreachable. Claiming the tab is current here
      // would retract a pill that is still true.
      bundle = null;
      t.clock.t += MIN_FETCH_MS;
      await t.reconnectAndSettle();
      expect(getStaleBuild()).toEqual({ running: 'OLD', served: 'NEW' });
    } finally {
      t.teardown();
    }
  });

  it('teardown retracts the prompt', async () => {
    h.state.hidden = false;
    await h.reconnectAndSettle();
    h.timers.fire(PROMPT_MS);
    expect(getStaleBuild()).not.toBeNull();
    h.teardown();
    expect(getStaleBuild()).toBeNull();
    expect(h.timers.size).toBe(0);
  });
});

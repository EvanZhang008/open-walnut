/**
 * Host warmup: the startup connect of every explicitly configured remote host.
 *
 * The invariants under test are the ones that protect the user's machines: ONE
 * connect at a time (N parallel ssh ControlMasters + N daemon deploys is what
 * corporate SSH front-ends rate-limit), a pace between them, only hosts the user
 * asked Walnut to manage (never the ~/.ssh/config entries getConfig merges in),
 * and a failure that is recorded rather than thrown (a host asleep at boot is
 * the normal case, not an incident).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HostWarmup, hostWarmupGateReason, type HostWarmupCandidate } from '../../../src/core/hosts/host-warmup.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';

const NOW = new Date('2026-09-14T09:00:00Z').getTime();
const silent = { info: () => {}, warn: () => {} };

function host(key: string, extra: Partial<HostWarmupCandidate> = {}): HostWarmupCandidate {
  return { key, sshTarget: { hostname: `${key}.example.test` }, ...extra };
}

/** A connect that takes `ms` and tracks how many ran at once. */
function trackingConnect(ms = 1_000) {
  const order: string[] = [];
  let live = 0;
  let maxLive = 0;
  const fn = vi.fn(async (key: string) => {
    live++;
    maxLive = Math.max(maxLive, live);
    order.push(key);
    await new Promise((r) => setTimeout(r, ms));
    live--;
  });
  return { fn, order, get maxLive() { return maxLive; } };
}

describe('HostWarmup', () => {
  let warmup: HostWarmup | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    warmup?.stop();
    warmup = null;
    vi.useRealTimers();
  });

  it('waits out the startup delay, then connects hosts one at a time, paced', async () => {
    const connect = trackingConnect(1_000);
    warmup = new HostWarmup({
      startupDelayMs: 3_000, paceMs: 500, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox'), host('marina'), host('acme-1')],
      connect: connect.fn, isConnected: () => false, now: () => Date.now(),
    });
    warmup.start();

    await vi.advanceTimersByTimeAsync(2_900);
    expect(connect.fn).not.toHaveBeenCalled();   // startup delay honoured

    await vi.advanceTimersByTimeAsync(200);      // delay elapsed → first connect
    expect(connect.order).toEqual(['devbox']);

    await vi.advanceTimersByTimeAsync(1_200);    // 1000 connect + 500 pace: not yet
    expect(connect.order).toEqual(['devbox']);
    await vi.advanceTimersByTimeAsync(400);
    expect(connect.order).toEqual(['devbox', 'marina']);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(connect.order).toEqual(['devbox', 'marina', 'acme-1']);
    expect(connect.maxLive).toBe(1);             // NEVER two connects at once
    expect(warmup.snapshot()['acme-1']).toMatchObject({ state: 'done' });
  });

  it('skips __local__, disabled, discovered and already-connected hosts', async () => {
    const connect = trackingConnect(10);
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [
        host('__local__'),
        host('off', { enabled: false }),
        host('from-ssh-config', { discovered: true }),
        host('already'),
        host('devbox'),
      ],
      connect: connect.fn,
      isConnected: (key) => key === 'already',
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(connect.order).toEqual(['devbox']);
    const snap = warmup.snapshot();
    expect(snap['__local__'].state).toBe('skipped');
    expect(snap['off'].state).toBe('skipped');
    expect(snap['from-ssh-config'].state).toBe('skipped');
    expect(snap['already'].state).toBe('done');
    expect(snap['devbox'].state).toBe('done');
  });

  it('never dials the leading machine\'s own row, whoever asks (startup, resweep, a failed connect, a person\'s kick)', async () => {
    // leader/switch/own-host-row.ts: after a switch the new leader's config keeps a row for its own machine.
    const connect = trackingConnect(10);
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 60_000, log: silent,
      listHosts: async () => [host('cloud-box', { own: true, standing: true }), host('devbox')],
      connect: connect.fn, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await warmup.kick('cloud-box');
    warmup.connectFailed('cloud-box', 'ssh: connect to host cloud-box port 22: Connection refused');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(connect.order).toContain('devbox');
    expect(connect.order).not.toContain('cloud-box');
    expect(warmup.snapshot()['cloud-box'].state).toBe('skipped');
  });

  it('dials a host known only from ~/.ssh/config when Walnut runs a server there', async () => {
    // 2026-11-02: Auto placed the tunnel on a discovered dev box, nothing dialled it, and the
    // address went dark as soon as the Mac slept.
    const connect = trackingConnect(10);
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [
        host('from-ssh-config', { discovered: true }),
        host('carries-tunnel', { discovered: true, standing: true }),
        host('off-standing', { discovered: true, standing: true, enabled: false }),
      ],
      connect: connect.fn, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect.order).toEqual(['carries-tunnel']);
    expect(warmup.snapshot()['from-ssh-config'].state).toBe('skipped');
    expect(warmup.snapshot()['off-standing'].state).toBe('skipped');
  });

  it('records a failed connect with its message and keeps going', async () => {
    const seen: string[] = [];
    const connect = vi.fn(async (key: string) => {
      seen.push(key);
      if (key === 'devbox') throw new Error('Permission denied (publickey)');
    });
    const states: Array<[string, string]> = [];
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox'), host('marina')],
      connect, isConnected: () => false,
      onChange: (key, state) => { states.push([key, state]); },
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(seen).toEqual(['devbox', 'marina']);   // one failure does not stop the queue
    expect(warmup.snapshot()['devbox']).toMatchObject({
      state: 'failed', error: 'Permission denied (publickey)',
    });
    expect(warmup.snapshot()['marina'].state).toBe('done');
    // Every transition is announced, so the browser sees progress live.
    expect(states).toEqual([
      ['devbox', 'queued'], ['marina', 'queued'],
      ['devbox', 'running'], ['devbox', 'failed'],
      ['marina', 'running'], ['marina', 'done'],
    ]);
  });

  it('stop() mid-queue halts further connects and clears the timers', async () => {
    const connect = trackingConnect(100);
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 5_000, resweepIntervalMs: 60_000, log: silent,
      listHosts: async () => [host('devbox'), host('marina'), host('acme-1')],
      connect: connect.fn, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(200);       // devbox connected, parked in pace
    expect(connect.order).toEqual(['devbox']);

    warmup.stop();
    await vi.advanceTimersByTimeAsync(300_000);   // well past pace + resweep
    expect(connect.order).toEqual(['devbox']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('kick(host) re-warms exactly that host, even after it failed', async () => {
    let fail = true;
    const connect = vi.fn(async (key: string) => {
      if (key === 'devbox' && fail) throw new Error('no route to host');
    });
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox'), host('marina')],
      connect, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(warmup.snapshot()['devbox'].state).toBe('failed');
    connect.mockClear();

    fail = false;
    await warmup.kick('devbox');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['devbox']);  // marina untouched
    expect(warmup.snapshot()['devbox'].state).toBe('done');
  });

  it('kick() with no host re-lists and warms only the hosts that are not connected', async () => {
    const connected = new Set<string>();
    const connect = vi.fn(async (key: string) => { connected.add(key); });
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox'), host('marina')],
      connect, isConnected: (key) => connected.has(key),
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect).toHaveBeenCalledTimes(2);
    connect.mockClear();

    await warmup.kick();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect).not.toHaveBeenCalled();       // both already warm

    connected.delete('marina');                   // marina's tunnel died
    await warmup.kick();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['marina']);
  });

  it('the resweep timer re-warms only the hosts that are not connected', async () => {
    const connected = new Set<string>(['devbox']);
    const connect = vi.fn(async (key: string) => { connected.add(key); });
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 10_000, log: silent,
      listHosts: async () => [host('devbox'), host('marina')],
      connect, isConnected: (key) => connected.has(key),
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['marina']);
    connect.mockClear();

    connected.delete('devbox');
    await vi.advanceTimersByTimeAsync(10_500);    // resweep fires
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['devbox']);
  });

  it('start() twice is a no-op (no double queue, no double subscription)', async () => {
    const connect = vi.fn(async () => {});
    const listHosts = vi.fn(async () => [host('devbox')]);
    warmup = new HostWarmup({
      startupDelayMs: 50, paceMs: 1, resweepIntervalMs: 0, configQuietMs: 1, log: silent,
      listHosts, connect, isConnected: () => false,
    });
    const subscribe = vi.spyOn(bus, 'subscribe');
    warmup.start();
    warmup.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    // One subscription → one sweep per config change (a doubled one would list twice).
    listHosts.mockClear();
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'hosts' }, ['web-ui']);
    await vi.advanceTimersByTimeAsync(100);
    expect(listHosts).toHaveBeenCalledTimes(1);
  });

  it('stopping one instance does not silence another (subscriptions are per instance)', async () => {
    const connect = vi.fn(async () => {});
    const first = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, configQuietMs: 1, log: silent,
      listHosts: async () => [], connect, isConnected: () => false,
    });
    first.start();
    let added = false;
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, configQuietMs: 1, log: silent,
      listHosts: async () => (added ? [host('devbox')] : []), connect, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    // An in-process server restart: the old warmup goes, the new one must still
    // hear config changes (bus.unsubscribe is by NAME).
    first.stop();

    added = true;
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'hosts' }, ['web-ui']);
    await vi.advanceTimersByTimeAsync(100);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['devbox']);
  });

  it('a config:changed emit that never names this subscriber still triggers a kick', async () => {
    const connect = vi.fn(async () => {});
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      // Empty at boot; the "user just added a host" case.
      listHosts: async () => (added ? [host('devbox')] : []),
      connect, isConnected: () => false,
    });
    let added = false;
    warmup.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(connect).not.toHaveBeenCalled();

    added = true;
    // Exactly how PUT /api/config emits: destinations ['web-ui'] only, so this
    // only lands because the subscription is global + interest-filtered.
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'hosts' }, ['web-ui']);
    await vi.advanceTimersByTimeAsync(500);
    // Not yet: Settings autosaves 600ms after every keystroke, and a hostname
    // dialled mid-typing gets pinned in the connection pool under that alias.
    expect(connect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['devbox']);
  });

  it('a burst of config saves is ONE sweep, after the typing stops', async () => {
    const connect = vi.fn(async () => {});
    const listHosts = vi.fn(async () => [host('devbox')]);
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, configQuietMs: 2_000, log: silent,
      listHosts, connect, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    listHosts.mockClear();

    for (let i = 0; i < 5; i++) {
      bus.emit(EventNames.CONFIG_CHANGED, { key: 'hosts' }, ['web-ui']);
      await vi.advanceTimersByTimeAsync(600);      // one autosave per pause
    }
    expect(listHosts).not.toHaveBeenCalled();      // every save reset the quiet timer
    await vi.advanceTimersByTimeAsync(2_000);
    expect(listHosts).toHaveBeenCalledTimes(1);
  });

  it('kick(host) dials a ~/.ssh/config host the boot sweep skipped: a human asked for it', async () => {
    const connect = vi.fn(async () => {});
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('from-ssh-config', { discovered: true }), host('off', { enabled: false })],
      connect, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(connect).not.toHaveBeenCalled();
    expect(warmup.snapshot()['from-ssh-config'].state).toBe('skipped');

    await warmup.kick('from-ssh-config');
    await vi.advanceTimersByTimeAsync(100);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['from-ssh-config']);
    expect(warmup.snapshot()['from-ssh-config'].state).toBe('done');

    // Disabled stays disabled even when asked: the route says so instead.
    await warmup.kick('off');
    await vi.advanceTimersByTimeAsync(100);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('never stacks a connect on a host somebody else is already connecting', async () => {
    const connect = vi.fn(async () => {});
    const inFlight = new Set<string>(['devbox']);
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox'), host('marina')],
      connect, isConnected: () => false, isConnecting: (key) => inFlight.has(key),
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    // devbox is mid-reconnect (its own loop, no pool-level dedup): left alone.
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['marina']);
    expect(warmup.snapshot()['devbox']).toBeUndefined();

    // Queued first, THEN taken over by a picker click before its turn: dropped
    // from the queue rather than dialled twice.
    inFlight.clear();
    connect.mockClear();
    const slow = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('marina'), host('devbox')],
      connect: vi.fn(async (key: string) => {
        if (key === 'marina') { inFlight.add('devbox'); await new Promise((r) => setTimeout(r, 50)); }
        connect(key);
      }),
      isConnected: () => false, isConnecting: (key) => inFlight.has(key),
    });
    try {
      slow.start();
      await vi.advanceTimersByTimeAsync(500);
      expect(connect.mock.calls.map((c) => c[0])).toEqual(['marina']);
      expect(slow.snapshot()['devbox']).toBeUndefined();
    } finally { slow.stop(); }
  });

  // 2026-11-03: a machine removed from the host network left its reconnect loop dialling
  // the old machine; one that joined under the same name was never dialled.
  it('a dial of another machine under the name is not this host\'s: the host is dialled', async () => {
    const connect = vi.fn(async () => {});
    const seen: Array<[string, unknown]> = [];
    const now = { hostname: 'devbox-clean.walnut-net.invalid', via: 'net' as const, endpoint: 'e52b' };
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox-clean', { sshTarget: now })],
      connect, isConnected: () => false,
      // The pooled loop dials endpoint 60d5: in flight, but for another machine.
      isConnecting: (key, target) => { seen.push([key, target]); return (target as { endpoint?: string } | undefined)?.endpoint === '60d5'; },
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(seen[0]).toEqual(['devbox-clean', now]);
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['devbox-clean']);
  });

  it('a connect that resolves without a live connection is a failure, not done', async () => {
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox')],
      // getDaemonConnection resolving with the pooled instance while connect()
      // early-returned for somebody else's in-flight attempt.
      connect: async () => ({ connected: false }),
      isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(warmup.snapshot()['devbox']).toMatchObject({ state: 'failed' });
    expect(warmup.snapshot()['devbox'].error).toMatch(/without a live connection/);
  });

  it('backs off a host that keeps failing: every consecutive failure doubles its wait, capped', async () => {
    const connect = vi.fn(async () => { throw new Error('ssh: connect timed out'); });
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, resweepIntervalMs: 10_000, maxBackoffMs: 35_000, log: silent,
      listHosts: async () => [host('laptop')],
      connect, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(connect).toHaveBeenCalledTimes(1);          // boot (t≈0): fails, wait becomes 10s

    await vi.advanceTimersByTimeAsync(10_000);          // resweep at 10s: 10s elapsed ≥ 10s → dial
    expect(connect).toHaveBeenCalledTimes(2);          // fails again, wait becomes 20s
    await vi.advanceTimersByTimeAsync(10_000);          // resweep at 20s: only 10s since → skipped
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);          // resweep at 30s: 20s since → dial
    expect(connect).toHaveBeenCalledTimes(3);          // wait would be 40s, capped at 35s
    await vi.advanceTimersByTimeAsync(30_000);          // resweeps at 40/50/60s: 10/20/30s since → skipped
    expect(connect).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10_000);          // resweep at 70s: 40s since ≥ 35s cap → dial
    expect(connect).toHaveBeenCalledTimes(4);

    // A deliberate kick ignores the backoff and resets it to the base interval.
    await warmup.kick('laptop');
    await vi.advanceTimersByTimeAsync(100);
    expect(connect).toHaveBeenCalledTimes(5);          // t≈70.2s, fails: wait is 10s again
    await vi.advanceTimersByTimeAsync(20_000);          // resweep at 80s: 9.8s since → skipped; at 90s → dial
    expect(connect).toHaveBeenCalledTimes(6);
  });

  // 2026-11-16: home-pc came on at 08:05Z and nothing dialled it again for minutes; offline since
  // the night before, its resweep wait had grown toward the hour. A host-network machine costs no
  // login to try: it is tried every CHEAP_RESWEEP_MS, its wait capped at CHEAP_MAX_BACKOFF_MS.
  it('tries a host-network machine every minute or two, while an SSH host keeps the long resweep', async () => {
    let pcOn = false;
    const connect = vi.fn(async (key: string) => {
      if (key === 'home-pc' && pcOn) return;
      throw new Error(`${key} is not online`);
    });
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, log: silent,   // the default 10-minute SSH resweep
      listHosts: async () => [host('home-pc', { cheapDial: true }), host('laptop')],
      connect, isConnected: () => false,
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    const dials = (key: string) => connect.mock.calls.filter(([k]) => k === key).length;
    expect(dials('home-pc')).toBe(1);
    expect(dials('laptop')).toBe(1);
    // An hour off: tried every one to two minutes, never held off longer; the SSH host far less.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(dials('home-pc')).toBeGreaterThanOrEqual(30);
    expect(dials('laptop')).toBeLessThanOrEqual(4);
    // It comes on: linked within CHEAP_MAX_BACKOFF_MS plus one cheap sweep.
    pcOn = true;
    const before = dials('home-pc');
    await vi.advanceTimersByTimeAsync(HostWarmup.CHEAP_MAX_BACKOFF_MS + HostWarmup.CHEAP_RESWEEP_MS);
    expect(dials('home-pc')).toBeGreaterThan(before);
    expect(warmup.snapshot()['home-pc']).toMatchObject({ state: 'done' });
  });

  it('the minute sweep tells nothing about hosts that are connected', async () => {
    const changes: string[] = [];
    warmup = new HostWarmup({
      startupDelayMs: 1, paceMs: 1, log: silent,
      listHosts: async () => [host('home-pc', { cheapDial: true }), host('laptop')],
      connect: async () => {}, isConnected: () => true, onChange: (key) => { changes.push(key); },
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(100);
    const atBoot = changes.length;
    await vi.advanceTimersByTimeAsync(5 * HostWarmup.CHEAP_RESWEEP_MS);
    expect(changes.length).toBe(atBoot);
  });
});

describe('hostWarmupGateReason', () => {
  it('runs on a plain primary box', () => {
    expect(hostWarmupGateReason({ cloudMode: false, ephemeral: false, env: {}, config: {} })).toBeNull();
  });

  it('refuses in cloud mode, in an ephemeral sandbox, and under vitest', () => {
    expect(hostWarmupGateReason({ cloudMode: true, ephemeral: false, env: {} })).toBe('cloud mode');
    expect(hostWarmupGateReason({ cloudMode: false, ephemeral: true, env: {} })).toBe('ephemeral server');
    expect(hostWarmupGateReason({ cloudMode: false, ephemeral: false, env: { VITEST: 'true' } })).toBe('vitest');
  });

  it('honours both user off ramps', () => {
    expect(hostWarmupGateReason({
      cloudMode: false, ephemeral: false, env: { WALNUT_HOST_WARMUP: '0' },
    })).toBe('WALNUT_HOST_WARMUP=0');
    expect(hostWarmupGateReason({
      cloudMode: false, ephemeral: false, env: {}, config: { hosts_warmup: { enabled: false } },
    })).toBe('config hosts_warmup.enabled=false');
    expect(hostWarmupGateReason({
      cloudMode: false, ephemeral: false, env: {}, config: { hosts_warmup: { enabled: true } },
    })).toBeNull();
  });
});

/**
 * An expired SSH certificate or a missing agent is fixed OUTSIDE Walnut (a login
 * command), so nobody comes back to click Retry: the warmup re-dials those
 * hosts on its own at 1, 2, 5 minutes, then every 5 (hourly after 18 minutes
 * once left a renewed login unnoticed for up to an hour).
 */
describe('HostWarmup credential waits', () => {
  let warmup: HostWarmup | null = null;
  const MIN = 60_000;
  const CERT_EXPIRED = 'Permission denied (publickey).\nwalnut-ssh-evidence: cert-expired (SSH certificate expired at 2026-09-14 08:00)';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    warmup?.stop();
    warmup = null;
    vi.useRealTimers();
  });

  function credentialWarmup(fail: () => string | null, opts: { resweepIntervalMs?: number; discovered?: boolean } = {}) {
    const calls: number[] = [];
    const connect = vi.fn(async () => {
      calls.push(Date.now() - NOW);
      const err = fail();
      if (err) throw new Error(err);
    });
    warmup = new HostWarmup({
      startupDelayMs: 0, paceMs: 0, resweepIntervalMs: opts.resweepIntervalMs ?? 0, log: silent,
      listHosts: async () => [host('devbox', opts.discovered ? { discovered: true } : {})],
      connect, isConnected: () => false, now: () => Date.now(),
    });
    return { connect, calls };
  }

  it('the periodic resweep leaves a waiting host to the credential clock (one schedule, tiers advance once)', async () => {
    // Resweep every 30s: without the skip it dials at 30s, 90s, ... and every
    // failure there advanced the 1/2/5 counter a second time.
    const { calls } = credentialWarmup(() => CERT_EXPIRED, { resweepIntervalMs: 30_000 });
    warmup!.start();
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(18 * MIN);
    const gaps = calls.slice(1).map((t, i) => Math.round((t - calls[i]) / MIN));
    expect(gaps).toEqual([1, 2, 5, 5, 5]);
  });

  it('a host known only from ~/.ssh/config stops re-dialling after a day; a configured one keeps going', async () => {
    const { calls } = credentialWarmup(() => CERT_EXPIRED, { discovered: true });
    warmup!.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(0);                 // never dialled at boot
    await warmup!.kick('devbox');                  // one deliberate Retry
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(26 * 60 * MIN);
    const afterADay = calls.length;
    expect(calls[afterADay - 1]).toBeLessThanOrEqual(25 * 60 * MIN); // wall-clock-ok: vi.useFakeTimers: the dial times are the fake clock's
    expect(warmup!.credentialRetryAt('devbox')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10 * 60 * MIN);
    expect(calls).toHaveLength(afterADay);

    warmup!.stop();
    vi.setSystemTime(NOW);
    const configured = credentialWarmup(() => CERT_EXPIRED);
    warmup!.start();
    await vi.advanceTimersByTimeAsync(30 * 60 * MIN);
    expect(configured.calls.at(-1)).toBeGreaterThan(29 * 60 * MIN);
    expect(warmup!.credentialRetryAt('devbox')).toBeDefined();
  });

  it('a host known only from ~/.ssh/config that runs a server keeps re-dialling past a day', async () => {
    const calls: number[] = [];
    warmup = new HostWarmup({
      startupDelayMs: 0, paceMs: 0, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('devbox', { discovered: true, standing: true })],
      connect: async () => { calls.push(Date.now() - NOW); throw new Error(CERT_EXPIRED); },
      isConnected: () => false, now: () => Date.now(),
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(30 * 60 * MIN);
    expect(calls[0]).toBe(0);                      // dialled at boot, no click
    expect(calls.at(-1)).toBeGreaterThan(29 * 60 * MIN);
    expect(warmup.credentialRetryAt('devbox')).toBeDefined();
  });

  it('re-dials a cert_expired host at 1, 2, 5 minutes, then every 5, with no click', async () => {
    const { calls } = credentialWarmup(() => CERT_EXPIRED);
    warmup!.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(1);
    expect(warmup!.snapshot().devbox).toMatchObject({ state: 'failed', retryAt: NOW + MIN });
    expect(warmup!.credentialRetryAt('devbox')).toBe(NOW + MIN);

    await vi.advanceTimersByTimeAsync(1 * MIN);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(calls).toHaveLength(4);               // never faster than every 5 minutes
    await vi.advanceTimersByTimeAsync(1 * MIN);
    expect(calls).toHaveLength(5);
    // Two hours on, it still tries every 5 minutes: a login it cannot see waits 5 minutes at most.
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(calls).toHaveLength(29);
    const gaps = calls.slice(1).map((t, i) => Math.round((t - calls[i]) / MIN));
    expect(gaps.slice(0, 3)).toEqual([1, 2, 5]);
    expect(new Set(gaps.slice(3))).toEqual(new Set([5]));
  });

  it('a login done elsewhere reconnects on the next re-dial, and the waits stop', async () => {
    let fixed = false;
    const { calls } = credentialWarmup(() => (fixed ? null : 'Could not open a connection to your authentication agent.'));
    warmup!.start();
    await vi.advanceTimersByTimeAsync(10);
    fixed = true;                                  // the user ran their login command
    await vi.advanceTimersByTimeAsync(1 * MIN);
    expect(calls).toHaveLength(2);
    expect(warmup!.snapshot().devbox).toMatchObject({ state: 'done' });
    expect(warmup!.credentialRetryAt('devbox')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3 * 60 * MIN);
    expect(calls).toHaveLength(2);
  });

  it('other failures are not re-dialled on the credential clock', async () => {
    const { calls } = credentialWarmup(() => 'ssh: connect to host devbox port 22: Connection refused');
    warmup!.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(warmup!.snapshot().devbox.retryAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(calls).toHaveLength(1);
  });

  it('a human retry restarts the schedule at 1 minute; stop() disarms it', async () => {
    const { calls } = credentialWarmup(() => CERT_EXPIRED);
    warmup!.start();
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(3 * MIN);    // re-dials at 1 and 3 min: next wait would be 5
    expect(calls).toHaveLength(3);
    await warmup!.kick('devbox');
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(4);
    expect(warmup!.credentialRetryAt('devbox')).toBe(Date.now() - 10 + MIN);
    warmup!.stop();
    await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
    expect(calls).toHaveLength(4);
  });
});

describe('HostWarmup: one credential fix redials every waiting host (C59)', () => {
  const CERT = 'Permission denied (publickey).\nwalnut-ssh-evidence: cert-expired (SSH certificate expired at 2026-09-14 08:00)';
  let warmup: HostWarmup | null = null;
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { warmup?.stop(); warmup = null; vi.useRealTimers(); });

  it('when A connects after a credential wait, B (also waiting) is redialled once at once, not on its own clock', async () => {
    let renewed = false;
    const dials: Array<{ key: string; t: number }> = [];
    warmup = new HostWarmup({
      startupDelayMs: 0, paceMs: 0, resweepIntervalMs: 0, log: silent,
      listHosts: async () => [host('certa'), host('certb')],
      connect: async (key) => {
        dials.push({ key, t: Date.now() - NOW });
        // B's first attempt hangs 30s, so its own re-dial lands at 90s, after A's at 60s.
        if (key === 'certb' && dials.length === 2) await new Promise((r) => setTimeout(r, 30_000));
        if (!renewed) throw new Error(CERT);
      },
      isConnected: () => false, now: () => Date.now(),
    });
    warmup.start();
    await vi.advanceTimersByTimeAsync(30_010);
    expect(dials.map((d) => d.key)).toEqual(['certa', 'certb']);
    const bAt = warmup.credentialRetryAt('certb')!;
    expect(bAt - Date.now()).toBeGreaterThan(50_000);
    // The login happens outside Walnut; A's own 1-minute re-dial now succeeds.
    renewed = true;
    await vi.advanceTimersByTimeAsync(30_000);
    const afterA = dials.filter((d) => d.t >= 60_000);
    expect(afterA.map((d) => d.key)).toEqual(['certa', 'certb']);
    // B was dialled right after A, well before its own scheduled time.
    expect(afterA[1].t).toBeLessThan(bAt - NOW);
    expect(warmup.credentialRetryAt('certb')).toBeUndefined();
    // Exactly once: nothing else dials B later.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(dials.filter((d) => d.key === 'certb')).toHaveLength(2);
  });
});

// 2026-11-03: clouddev's first dial after a deploy timed out while its link settled, and
// nothing dialled it again for 1m45s (the failure cache held callers off for 60 s, the
// resweep comes every 10 minutes): every `walnut` call there failed meanwhile.
describe('HostWarmup: a failed connect is dialled again soon', () => {
  let warmup: HostWarmup | null = null;
  const TIMEOUT = 'daemon dir check on devbox did not finish (Remote command timed out after 15000ms)';
  const CERT_EXPIRED = 'Permission denied (publickey).\nwalnut-ssh-evidence: cert-expired (SSH certificate expired at 2026-09-14 08:00)';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    warmup?.stop();
    warmup = null;
    vi.useRealTimers();
  });

  /** A warmup whose connect fails while `fail()` says so, and reports each failure the way the pool does. */
  function soonWarmup(fail: () => string | null, opts: { discovered?: boolean; enabled?: boolean; connected?: () => boolean; resweepIntervalMs?: number } = {}) {
    const calls: number[] = [];
    const cleared: number[] = [];
    let w: HostWarmup;
    const connect = vi.fn(async (key: string) => {
      calls.push(Date.now() - NOW);
      const err = fail();
      if (err) { w.connectFailed(key, err); throw new Error(err); }
    });
    w = new HostWarmup({
      startupDelayMs: 0, paceMs: 0, resweepIntervalMs: opts.resweepIntervalMs ?? 0, log: silent,
      listHosts: async () => [host('devbox', { ...(opts.discovered ? { discovered: true } : {}), ...(opts.enabled === false ? { enabled: false } : {}) })],
      connect, isConnected: opts.connected ?? (() => false), now: () => Date.now(),
      clearFailure: () => { cleared.push(Date.now() - NOW); },
    });
    warmup = w;
    return { calls, cleared, warmup: w };
  }

  it('re-dials 10, 30 and 60 s after each failure, clearing the cached failure first, then leaves it to the resweep', async () => {
    const { calls, cleared, warmup: w } = soonWarmup(() => TIMEOUT);
    w.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([0]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([0, 10_000]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toEqual([0, 10_000, 40_000]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([0, 10_000, 40_000, 100_000]);
    expect(cleared).toEqual([10_000, 40_000, 100_000]);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls.length).toBe(4);
  });

  it('a failure someone else\'s dial met (a page read) is re-dialled the same way', async () => {
    const { calls, warmup: w } = soonWarmup(() => null);
    w.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([0]);
    // It dropped later and a caller's connect failed: the pool tells the warmup.
    const failedAt = Date.now() - NOW;
    w.connectFailed('devbox', TIMEOUT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([0, failedAt + 10_000]);
  });

  it('a refused sign-in is the credential clock\'s, never re-dialled soon', async () => {
    const { calls, warmup: w } = soonWarmup(() => null);
    w.start();
    await vi.advanceTimersByTimeAsync(1);
    w.connectFailed('devbox', CERT_EXPIRED);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(calls).toEqual([0]);
  });

  it('a host connected by then, or one Walnut does not manage, is not dialled', async () => {
    let up = false;
    const managed = soonWarmup(() => null, { connected: () => up });
    managed.warmup.start();
    await vi.advanceTimersByTimeAsync(1);
    managed.warmup.connectFailed('devbox', TIMEOUT);
    up = true;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(managed.calls).toEqual([0]);
    managed.warmup.stop();

    for (const opts of [{ discovered: true }, { enabled: false }]) {
      const found = soonWarmup(() => null, opts);
      found.warmup.start();
      await vi.advanceTimersByTimeAsync(1);
      found.warmup.connectFailed('devbox', TIMEOUT);
      await vi.advanceTimersByTimeAsync(11_000);
      expect(found.calls, JSON.stringify(opts)).toEqual([]);
      // Its cached failure stays too: every caller's dial would otherwise go out again at once.
      expect(found.cleared, JSON.stringify(opts)).toEqual([]);
      found.warmup.stop();
    }
  });

  it('the soon re-dials of one outage keep the resweep backoff where it was', async () => {
    const { calls, warmup: w } = soonWarmup(() => TIMEOUT, { resweepIntervalMs: 10 * 60_000 });
    w.start();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(calls).toEqual([0, 10_000, 40_000, 100_000]);
    // One failure's backoff (10 min from the first failure), not four failures' hour.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(calls.length).toBe(5);
    expect(calls[4]).toBeLessThanOrEqual(10 * 60_000 + 1_000); // wall-clock-ok: vi.useFakeTimers: the dial times are the fake clock's
  });

  it('a host already queued by another sweep is dialled once, counted as that dial', async () => {
    const { calls, cleared, warmup: w } = soonWarmup(() => TIMEOUT, { resweepIntervalMs: 10 * 60_000 });
    w.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([0]);
    // Its soon re-dial comes while a config sweep has it queued already: one dial, no early clear.
    const internals = w as unknown as { queued: Set<string>; sweep: (r: string, k?: string) => Promise<void> };
    internals.queued.add('devbox');
    await internals.sweep('soon', 'devbox');
    expect(cleared).toEqual([]);
    internals.queued.delete('devbox');
  });

  it('a host someone else connected starts its soon re-dials over', async () => {
    const { calls, warmup: w } = soonWarmup(() => TIMEOUT);
    w.start();
    await vi.advanceTimersByTimeAsync(101_000);
    expect(calls.length).toBe(4);
    // Spent; then a page read connects it, and it fails again later.
    w.connected('devbox');
    w.connectFailed('devbox', TIMEOUT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.length).toBe(5);
  });

  it('a host that connected starts over at 10 s the next time it fails', async () => {
    let failing = true;
    const { calls, warmup: w } = soonWarmup(() => (failing ? TIMEOUT : null));
    w.start();
    await vi.advanceTimersByTimeAsync(1);
    failing = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([0, 10_000]);
    const failedAt = Date.now() - NOW;
    w.connectFailed('devbox', TIMEOUT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual([0, 10_000, failedAt + 10_000]);
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  EventBus, bus, EventNames, type BusEvent,
  busRecoveryKey, setBusRecoveryPublisher, _resetBusRecoveryForTest, _failedBusPairsForTest, restoreFailedBusPairs,
} from '../../src/core/event-bus.js';

// ── Helper ──

function makeEvent(overrides: Partial<BusEvent> = {}): BusEvent {
  return {
    name: EventNames.TASK_CREATED,
    data: { id: 'test-1234' },
    destinations: ['*'],
    urgency: 'normal',
    timestamp: Date.now(),
    source: 'test',
    ...overrides,
  };
}

// ── EventBus ──

describe('EventBus', () => {
  let eventBus: EventBus;

  beforeEach(() => {
    eventBus = new EventBus();
  });

  it('subscribe and receive events — basic emit/subscribe flow', () => {
    const received: BusEvent[] = [];
    eventBus.subscribe('ui', (e) => received.push(e));

    eventBus.emit(EventNames.TASK_CREATED, { id: '1' }, ['ui']);

    expect(received).toHaveLength(1);
    expect(received[0].name).toBe(EventNames.TASK_CREATED);
    expect(received[0].data).toEqual({ id: '1' });
  });

  it('named subscriber routing — event only goes to subscribers in destinations', () => {
    const uiReceived: BusEvent[] = [];
    const agentReceived: BusEvent[] = [];

    eventBus.subscribe('ui', (e) => uiReceived.push(e));
    eventBus.subscribe('agent', (e) => agentReceived.push(e));

    eventBus.emit(EventNames.TASK_CREATED, { id: '1' }, ['ui']);

    expect(uiReceived).toHaveLength(1);
    expect(agentReceived).toHaveLength(0);
  });

  it('wildcard ["*"] destination broadcasts to all subscribers', () => {
    const uiReceived: BusEvent[] = [];
    const agentReceived: BusEvent[] = [];
    const loggerReceived: BusEvent[] = [];

    eventBus.subscribe('ui', (e) => uiReceived.push(e));
    eventBus.subscribe('agent', (e) => agentReceived.push(e));
    eventBus.subscribe('logger', (e) => loggerReceived.push(e));

    eventBus.emit(EventNames.SYSTEM_EVENT, { msg: 'hello' }, ['*']);

    expect(uiReceived).toHaveLength(1);
    expect(agentReceived).toHaveLength(1);
    expect(loggerReceived).toHaveLength(1);
  });

  it('unsubscribe removes subscriber — no more events received', () => {
    const received: BusEvent[] = [];
    eventBus.subscribe('ui', (e) => received.push(e));

    eventBus.emit(EventNames.TASK_CREATED, {}, ['ui']);
    expect(received).toHaveLength(1);

    eventBus.unsubscribe('ui');

    eventBus.emit(EventNames.TASK_CREATED, {}, ['ui']);
    expect(received).toHaveLength(1);
  });

  it('error isolation — one subscriber throwing does not prevent others from receiving', () => {
    const received: BusEvent[] = [];

    eventBus.subscribe('broken', () => {
      throw new Error('handler exploded');
    });
    eventBus.subscribe('healthy', (e) => received.push(e));

    eventBus.emit(EventNames.TASK_CREATED, {}, ['*']);

    expect(received).toHaveLength(1);
  });

  it('error isolation — async handler rejection does not affect others', async () => {
    const received: BusEvent[] = [];

    eventBus.subscribe('broken-async', () => Promise.reject(new Error('async boom')));
    eventBus.subscribe('healthy', (e) => received.push(e));

    eventBus.emit(EventNames.TASK_CREATED, {}, ['*']);

    expect(received).toHaveLength(1);
  });

  it('filter function — subscriber with filter only receives matching events', () => {
    const received: BusEvent[] = [];

    eventBus.subscribe(
      'filtered',
      (e) => received.push(e),
      (e) => e.name === EventNames.TASK_COMPLETED,
    );

    eventBus.emit(EventNames.TASK_CREATED, {}, ['filtered']);
    eventBus.emit(EventNames.TASK_COMPLETED, {}, ['filtered']);
    eventBus.emit(EventNames.TASK_UPDATED, {}, ['filtered']);

    expect(received).toHaveLength(1);
    expect(received[0].name).toBe(EventNames.TASK_COMPLETED);
  });

  it('multiple subscribers — same event delivered to multiple matching subscribers', () => {
    const sub1: BusEvent[] = [];
    const sub2: BusEvent[] = [];
    const sub3: BusEvent[] = [];

    eventBus.subscribe('sub1', (e) => sub1.push(e));
    eventBus.subscribe('sub2', (e) => sub2.push(e));
    eventBus.subscribe('sub3', (e) => sub3.push(e));

    eventBus.emit(EventNames.TASK_CREATED, {}, ['sub1', 'sub2', 'sub3']);

    expect(sub1).toHaveLength(1);
    expect(sub2).toHaveLength(1);
    expect(sub3).toHaveLength(1);
  });

  it('no matching subscribers — emit does not throw', () => {
    expect(() => {
      eventBus.emit(EventNames.TASK_CREATED, {}, ['nonexistent']);
    }).not.toThrow();
  });

  it('event properties — timestamp, source are set correctly', () => {
    const received: BusEvent[] = [];
    eventBus.subscribe('ui', (e) => received.push(e));

    const before = Date.now();
    eventBus.emit(EventNames.TASK_CREATED, { id: '1' }, ['ui'], {
      source: 'api',
      urgency: 'urgent',
    });
    const after = Date.now();

    const event = received[0];
    expect(event.source).toBe('api');
    expect(event.urgency).toBe('urgent');
    expect(event.timestamp).toBeGreaterThanOrEqual(before);
    expect(event.timestamp).toBeLessThanOrEqual(after);
    expect(event.destinations).toEqual(['ui']);
  });

  it('event defaults — urgency defaults to normal, source defaults to unknown', () => {
    const received: BusEvent[] = [];
    eventBus.subscribe('ui', (e) => received.push(e));

    eventBus.emit(EventNames.TASK_CREATED, {}, ['ui']);

    expect(received[0].urgency).toBe('normal');
    expect(received[0].source).toBe('unknown');
  });

  it('has() returns true for registered subscriber and false otherwise', () => {
    expect(eventBus.has('ui')).toBe(false);

    eventBus.subscribe('ui', () => {});

    expect(eventBus.has('ui')).toBe(true);

    eventBus.unsubscribe('ui');

    expect(eventBus.has('ui')).toBe(false);
  });

  it('clear() removes all subscribers', () => {
    eventBus.subscribe('a', () => {});
    eventBus.subscribe('b', () => {});
    eventBus.subscribe('c', () => {});

    expect(eventBus.has('a')).toBe(true);
    expect(eventBus.has('b')).toBe(true);
    expect(eventBus.has('c')).toBe(true);

    eventBus.clear();

    expect(eventBus.has('a')).toBe(false);
    expect(eventBus.has('b')).toBe(false);
    expect(eventBus.has('c')).toBe(false);
  });

  it('subscribe overwrites previous handler for the same name', () => {
    const first: BusEvent[] = [];
    const second: BusEvent[] = [];

    eventBus.subscribe('ui', (e) => first.push(e));
    eventBus.subscribe('ui', (e) => second.push(e));

    eventBus.emit(EventNames.TASK_CREATED, {}, ['ui']);

    expect(first).toHaveLength(0);
    expect(second).toHaveLength(1);
  });

  // ── interest-set: skip global subscribers on irrelevant high-frequency events ──

  it('interest — global subscriber only receives events whose name matches a prefix', () => {
    const received: BusEvent[] = [];
    eventBus.subscribe('narrow', (e) => received.push(e), {
      global: true,
      interest: ['task:'],
    });

    eventBus.emit(EventNames.SESSION_TEXT_DELTA, {}, ['main-ai']); // skipped (no match)
    eventBus.emit(EventNames.TASK_CREATED, {}, ['main-ai']);       // delivered (prefix match)
    eventBus.emit(EventNames.TASK_COMPLETED, {}, ['main-ai']);     // delivered

    expect(received.map(e => e.name)).toEqual([
      EventNames.TASK_CREATED,
      EventNames.TASK_COMPLETED,
    ]);
  });

  it('interest — exact event-name prefix matches only that event', () => {
    const received: BusEvent[] = [];
    eventBus.subscribe('exact', (e) => received.push(e), {
      global: true,
      interest: ['task:completed'],
    });

    eventBus.emit(EventNames.TASK_CREATED, {}, ['*']);
    eventBus.emit(EventNames.TASK_COMPLETED, {}, ['*']);

    expect(received).toHaveLength(1);
    expect(received[0].name).toBe(EventNames.TASK_COMPLETED);
  });

  it('interest — global subscriber WITHOUT interest still receives everything', () => {
    const received: BusEvent[] = [];
    eventBus.subscribe('catch-all', (e) => received.push(e), { global: true });

    eventBus.emit(EventNames.SESSION_TEXT_DELTA, {}, ['someone-else']);
    eventBus.emit(EventNames.TASK_CREATED, {}, ['someone-else']);

    expect(received).toHaveLength(2);
  });

  it('interest — startsWith is a substring match, so a partial prefix matches longer names', () => {
    // Documents the contract: 'session:status' (no full event name) matches
    // 'session:status-changed' because startsWith is prefix/substring, not segment-aware.
    // Callers must pick prefixes deliberately (use full event names for exact matches).
    const received: BusEvent[] = [];
    eventBus.subscribe('partial', (e) => received.push(e), {
      global: true,
      interest: ['session:status'],
    });

    eventBus.emit(EventNames.SESSION_STATUS_CHANGED, {}, ['*']);
    eventBus.emit(EventNames.SESSION_STARTED, {}, ['*']); // does NOT start with 'session:status'

    expect(received).toHaveLength(1);
    expect(received[0].name).toBe(EventNames.SESSION_STATUS_CHANGED);
  });

  it('interest — high-frequency streaming event skips a narrow global subscriber (handler never invoked)', () => {
    let invoked = 0;
    eventBus.subscribe('streaming-irrelevant', () => { invoked++; }, {
      global: true,
      interest: ['audio:'],
    });

    // Simulate a burst of streaming deltas — none should wake this subscriber.
    for (let i = 0; i < 100; i++) {
      eventBus.emit(EventNames.SESSION_TEXT_DELTA, { i }, ['main-ai']);
    }

    expect(invoked).toBe(0);
  });
});

// ── Subscriber-failure recovery ──
//
// A throwing subscriber logs at error level, which lands a card in the
// notification center — and that card described a CONDITION ("main-ai chokes on
// session:result") that is gone the moment the same pair dispatches cleanly. The
// live feed had a `subscriber "main-ai" threw` card long after its cause was
// fixed, because nothing ever retired it.
//
// The hard constraint: emit() is the hottest path in the app (tens of thousands of
// streaming deltas per session), so a healthy dispatch must cost nothing.

describe('bus subscriber-failure recovery', () => {
  let eventBus: EventBus;
  let signals: string[][];

  beforeEach(() => {
    eventBus = new EventBus();
    signals = [];
    _resetBusRecoveryForTest();
    setBusRecoveryPublisher((keys) => { signals.push(keys); });
  });

  afterEach(() => {
    setBusRecoveryPublisher(null);
  });

  it('busRecoveryKey names the (subscriber, event) pair', () => {
    expect(busRecoveryKey('main-ai', 'session:result')).toBe('bus:main-ai:session:result');
  });

  it('a SYNC throw is remembered, and the next clean dispatch recovers it', () => {
    let boom = true;
    eventBus.subscribe('main-ai', () => { if (boom) throw new Error('handler bug'); });

    eventBus.emit(EventNames.SESSION_RESULT, { x: 1 }, ['main-ai']);
    expect(_failedBusPairsForTest()).toEqual(['bus:main-ai:session:result']);
    expect(signals).toEqual([]);

    boom = false;
    eventBus.emit(EventNames.SESSION_RESULT, { x: 2 }, ['main-ai']);
    expect(signals).toEqual([['bus:main-ai:session:result']]);
    // Map cleaned: the pair is healthy, so there is nothing left to remember.
    expect(_failedBusPairsForTest()).toEqual([]);
  });

  it('recovers ONCE, not on every subsequent healthy dispatch', () => {
    let boom = true;
    eventBus.subscribe('main-ai', () => { if (boom) throw new Error('x'); });
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    boom = false;
    for (let i = 0; i < 50; i++) eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    expect(signals).toHaveLength(1);
  });

  it('an ASYNC rejection is remembered, and a later resolved handler recovers it', async () => {
    let boom = true;
    eventBus.subscribe('projector', async () => {
      if (boom) throw new Error('async bug');
    });

    eventBus.emit(EventNames.SESSION_RESULT, {}, ['projector']);
    await Promise.resolve(); await Promise.resolve();
    expect(_failedBusPairsForTest()).toEqual(['bus:projector:session:result']);

    boom = false;
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['projector']);
    await Promise.resolve(); await Promise.resolve();
    expect(signals).toEqual([['bus:projector:session:result']]);
  });

  it('an async handler is NOT counted as recovered before its promise settles', async () => {
    // The trap: the sync `return` of an async function happens immediately, so
    // treating "handler returned" as success would retire the card while the work
    // is still in flight — and then the rejection would re-add it a tick later.
    let release: (() => void) | null = null;
    let boom = true;
    eventBus.subscribe('slow', () => new Promise<void>((resolve, reject) => {
      release = () => (boom ? reject(new Error('late failure')) : resolve());
    }));

    eventBus.emit(EventNames.SESSION_RESULT, {}, ['slow']);
    expect(_failedBusPairsForTest()).toEqual([]);   // nothing decided yet
    expect(signals).toEqual([]);
    release!();
    await Promise.resolve(); await Promise.resolve();
    expect(_failedBusPairsForTest()).toEqual(['bus:slow:session:result']);

    boom = false;
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['slow']);
    expect(signals).toEqual([]);                   // still in flight → still no signal
    release!();
    await Promise.resolve(); await Promise.resolve();
    expect(signals).toEqual([['bus:slow:session:result']]);
  });

  it('tracks pairs INDEPENDENTLY — a different event or subscriber is a different condition', () => {
    let boom = true;
    eventBus.subscribe('main-ai', (e) => {
      if (boom && e.name === EventNames.SESSION_RESULT) throw new Error('x');
    });
    eventBus.subscribe('other', () => {});

    eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    // A clean dispatch of a DIFFERENT event to the same subscriber says nothing
    // about the failing one, so it must not retire its card.
    eventBus.emit(EventNames.TASK_UPDATED, {}, ['main-ai']);
    // …nor does a different subscriber handling the same event.
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['other']);
    expect(signals).toEqual([]);
    expect(_failedBusPairsForTest()).toEqual(['bus:main-ai:session:result']);

    boom = false;
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    expect(signals).toEqual([['bus:main-ai:session:result']]);
  });

  it('a pair the previous server left failing is retired by this one\'s next clean dispatch', () => {
    restoreFailedBusPairs([busRecoveryKey('main-ai', 'session:result'), 'plugin:acme', undefined]);
    expect(_failedBusPairsForTest()).toEqual(['bus:main-ai:session:result']);
    eventBus.subscribe('main-ai', () => {});
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    expect(signals).toEqual([['bus:main-ai:session:result']]);
  });

  it('HOT PATH: a box where nothing has ever failed records nothing and signals nothing', () => {
    eventBus.subscribe('stream', () => {}, { global: true });
    for (let i = 0; i < 2000; i++) eventBus.emit(EventNames.SESSION_TEXT_DELTA, { i }, ['*']);
    // No per-(subscriber × event) bookkeeping accumulates — the whole cost of a
    // healthy dispatch is one `.size === 0` check.
    expect(_failedBusPairsForTest()).toEqual([]);
    expect(signals).toEqual([]);
  });

  it('re-arms across repeated failure episodes', () => {
    let boom = true;
    eventBus.subscribe('main-ai', () => { if (boom) throw new Error('x'); });
    for (let episode = 0; episode < 3; episode++) {
      boom = true;
      eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
      boom = false;
      eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    }
    expect(signals).toHaveLength(3);
  });

  it('a throwing PUBLISHER never breaks the bus', () => {
    // Notification bookkeeping must never become the reason a dispatch fails.
    setBusRecoveryPublisher(() => { throw new Error('store exploded'); });
    let boom = true;
    const seen: number[] = [];
    eventBus.subscribe('main-ai', () => {
      if (boom) throw new Error('x');
      seen.push(1);
    });
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    boom = false;
    expect(() => eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai'])).not.toThrow();
    expect(seen).toHaveLength(1);
  });

  it('with no publisher wired, failures are still tracked but nothing is signalled', () => {
    setBusRecoveryPublisher(null);
    let boom = true;
    eventBus.subscribe('main-ai', () => { if (boom) throw new Error('x'); });
    eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai']);
    boom = false;
    expect(() => eventBus.emit(EventNames.SESSION_RESULT, {}, ['main-ai'])).not.toThrow();
    expect(_failedBusPairsForTest()).toEqual([]); // still cleaned up
  });
});

// ── Singleton ──

describe('bus singleton', () => {
  afterEach(() => {
    bus.clear();
  });

  it('is an instance of EventBus', () => {
    expect(bus).toBeInstanceOf(EventBus);
  });

  it('works as a shared event bus', () => {
    const received: BusEvent[] = [];
    bus.subscribe('test-sub', (e) => received.push(e));

    bus.emit(EventNames.SYSTEM_EVENT, { msg: 'singleton' }, ['test-sub']);

    expect(received).toHaveLength(1);
    expect(received[0].data).toEqual({ msg: 'singleton' });
  });
});

// ── EventNames ──

describe('EventNames', () => {
  it('contains expected event name constants', () => {
    expect(EventNames.TASK_CREATED).toBe('task:created');
    expect(EventNames.TASK_UPDATED).toBe('task:updated');
    expect(EventNames.TASK_COMPLETED).toBe('task:completed');
    expect(EventNames.AGENT_TEXT_DELTA).toBe('agent:text-delta');
    expect(EventNames.SYNC_PULLED).toBe('sync:pulled');
    expect(EventNames.SESSION_STARTED).toBe('session:started');
    expect(EventNames.CONFIG_CHANGED).toBe('config:changed');
  });
});


// ── The boot window: what a boot subscriber that comes late missed (2026-12-12: a session started at boot was lost) ──

describe('the boot window', () => {
  const BOOT = { bootReplay: true } as const;

  it('hands a late boot subscriber what was sent to it, in order, after its own setup', async () => {
    const b = new EventBus();
    b.beginBootWindow();
    b.emit(EventNames.SESSION_START, { taskId: 't1' } as never, ['session-runner']);
    b.emit(EventNames.SESSION_START, { taskId: 't2' } as never, ['session-runner']);
    expect(b.willReach('session-runner')).toBe(true);
    const got: string[] = [];
    b.subscribe('session-runner', (e) => { got.push((e.data as { taskId: string }).taskId); }, BOOT);
    expect(got).toEqual([]);
    await vi.waitFor(() => expect(got).toEqual(['t1', 't2']));
    b.emit(EventNames.SESSION_START, { taskId: 't3' } as never, ['session-runner']);
    expect(got).toEqual(['t1', 't2', 't3']);
    b.endBootWindow();
    expect(b.willReach('subagent-runner')).toBe(false);
  });

  it('an emit between the subscribe and its replay reaches it after the earlier ones, never before', async () => {
    const b = new EventBus();
    b.beginBootWindow();
    b.emit(EventNames.SESSION_START, { taskId: 'start' } as never, ['session-runner']);
    const got: string[] = [];
    b.subscribe('session-runner', (e) => { got.push((e.data as { taskId: string }).taskId); }, BOOT);
    // In the same tick, before the replay ran: a send for the session it has not started yet.
    b.emit(EventNames.SESSION_SEND, { taskId: 'send' } as never, ['session-runner']);
    expect(got).toEqual([]);
    await vi.waitFor(() => expect(got).toEqual(['start', 'send']));
  });

  it('a subscriber that does not ask for it gets live events only (a stream that sent its own snapshot)', async () => {
    const b = new EventBus();
    b.beginBootWindow();
    b.emit(EventNames.SESSION_TEXT_DELTA, { text: 'before' } as never, ['*']);
    const sse: string[] = [];
    const boot: string[] = [];
    b.subscribe('session-sse', (e) => { sse.push((e.data as { text: string }).text); }, { global: true, interest: ['session:'] });
    b.subscribe('boot-one', (e) => { boot.push((e.data as { text: string }).text); }, { global: true, interest: ['session:'], bootReplay: true });
    b.emit(EventNames.SESSION_TEXT_DELTA, { text: 'after' } as never, ['*']);
    await vi.waitFor(() => expect(boot).toEqual(['before', 'after']));
    expect(sse).toEqual(['after']);
  });

  it('hands a late global boot subscriber what its interest takes, and nothing twice', async () => {
    const b = new EventBus();
    b.beginBootWindow();
    b.emit(EventNames.TASK_COMPLETED, { task: { id: 'a' } } as never, ['web-ui']);
    b.emit(EventNames.TASK_CREATED, { task: { id: 'b' } } as never, ['web-ui']);
    const got: string[] = [];
    b.subscribe('dependency-unblock', (e) => { got.push(e.name); }, { global: true, interest: [EventNames.TASK_COMPLETED], bootReplay: true });
    await vi.waitFor(() => expect(got).toEqual([EventNames.TASK_COMPLETED]));
    b.emit(EventNames.TASK_COMPLETED, { task: { id: 'c' } } as never, ['web-ui']);
    expect(got).toEqual([EventNames.TASK_COMPLETED, EventNames.TASK_COMPLETED]);
  });

  it('a subscriber there before the window, or replaced, is handed nothing again; one that left gets only what it missed', async () => {
    const b = new EventBus();
    const early: string[] = [];
    b.subscribe('web-ui', (e) => { early.push(e.name); }, BOOT);
    b.beginBootWindow();
    b.emit(EventNames.TASK_CREATED, {} as never, ['web-ui']);
    b.subscribe('web-ui', (e) => { early.push(`again ${e.name}`); }, BOOT);
    b.emit(EventNames.TASK_UPDATED, {} as never, ['web-ui']);
    expect(early).toEqual([EventNames.TASK_CREATED, `again ${EventNames.TASK_UPDATED}`]);
    const back: string[] = [];
    b.subscribe('main-ai', (e) => { back.push((e.data as { n: number }).n.toString()); }, BOOT);
    b.emit('x:one', { n: 1 }, ['main-ai']);
    await vi.waitFor(() => expect(back).toEqual(['1']));
    b.unsubscribe('main-ai');
    b.emit('x:two', { n: 2 }, ['main-ai']);
    b.subscribe('main-ai', (e) => { back.push((e.data as { n: number }).n.toString()); }, BOOT);
    await vi.waitFor(() => expect(back).toEqual(['1', '2']));
    expect(early).toEqual([EventNames.TASK_CREATED, `again ${EventNames.TASK_UPDATED}`]);
  });

  it('keeps nothing once the boot is done, and a throwing boot closes it too', async () => {
    const b = new EventBus();
    b.beginBootWindow();
    b.emit(EventNames.SESSION_START, {} as never, ['session-runner']);
    b.endBootWindow();
    const got: string[] = [];
    b.subscribe('session-runner', (e) => { got.push(e.name); }, BOOT);
    b.emit(EventNames.SESSION_SEND, {} as never, ['session-runner']);
    expect(got).toEqual([EventNames.SESSION_SEND]);
    expect(b.willReach('subagent-runner')).toBe(false);
  });

  it('a handler that emits while the replay runs past a full window never reads a dropped event', async () => {
    const { BOOT_WINDOW_MAX_EVENTS } = await import('../../src/core/event-bus-boot-window.js');
    const b = new EventBus();
    b.beginBootWindow();
    for (let i = 0; i < BOOT_WINDOW_MAX_EVENTS; i++) b.emit('x:fill', { i }, ['main-ai']);
    let seen = 0;
    let emitted = 0;
    // Each one it is handed makes two more: the kept log is full, so the oldest go while it reads.
    b.subscribe('main-ai', () => { seen++; if (emitted < 3 * BOOT_WINDOW_MAX_EVENTS) { emitted += 2; b.emit('x:more', {}, ['main-ai']); b.emit('x:more', {}, ['main-ai']); } }, BOOT);
    await vi.waitFor(() => expect(emitted).toBe(3 * BOOT_WINDOW_MAX_EVENTS));
    // No throw from the replay (an uncaught exception would fail this file); it read what was kept, in order.
    await vi.waitFor(() => expect(seen).toBeGreaterThan(BOOT_WINDOW_MAX_EVENTS));
    b.endBootWindow();
  });

  it('streaming deltas have their own cap and never push out a lifecycle event', async () => {
    const { BOOT_WINDOW_MAX_DELTAS } = await import('../../src/core/event-bus-boot-window.js');
    const b = new EventBus();
    b.beginBootWindow();
    b.emit(EventNames.SESSION_RESULT, { n: 'result' } as never, ['main-ai']);
    for (let i = 0; i < BOOT_WINDOW_MAX_DELTAS * 4; i++) b.emit(EventNames.SESSION_TEXT_DELTA, { n: i } as never, ['main-ai']);
    const got: string[] = [];
    b.subscribe('main-ai', (e) => { got.push(e.name); }, BOOT);
    await vi.waitFor(() => expect(got.length).toBe(1 + BOOT_WINDOW_MAX_DELTAS));
    expect(got[0]).toBe(EventNames.SESSION_RESULT);
    b.endBootWindow();
  });

  it('only a subscriber the dropped events were for is said to have lost them', async () => {
    const { BOOT_WINDOW_MAX_DELTAS, BOOT_WINDOW_MAX_EVENTS } = await import('../../src/core/event-bus-boot-window.js');
    const { log } = await import('../../src/logging/index.js');
    const warn = vi.spyOn(log.bus, 'warn');
    try {
      const b = new EventBus();
      b.beginBootWindow();
      // Both caps passed: 3 deltas and 2 lifecycle events go, each for main-ai alone.
      for (let i = 0; i < BOOT_WINDOW_MAX_DELTAS + 3; i++) b.emit(EventNames.SESSION_TEXT_DELTA, {} as never, ['main-ai']);
      expect(warn).not.toHaveBeenCalled();
      for (let i = 0; i < BOOT_WINDOW_MAX_EVENTS + 1; i++) b.emit('x:fill', {}, ['main-ai']);
      b.emit(EventNames.CONFIG_CHANGED, {} as never, ['*']);
      const got: string[] = [];
      const take = (name: string) => () => { got.push(name); };
      b.subscribe('named-other', take('named-other'), BOOT);
      b.subscribe('global-other', take('global-other'), { global: true, interest: ['config:'], bootReplay: true });
      b.subscribe('global-stream', take('global-stream'), { global: true, interest: ['session:text'], bootReplay: true });
      b.subscribe('main-ai', take('main-ai'), BOOT);
      await vi.waitFor(() => expect(got.filter((n) => n === 'main-ai').length).toBe(BOOT_WINDOW_MAX_DELTAS + BOOT_WINDOW_MAX_EVENTS));
      expect(got).toContain('named-other');
      expect(got).toContain('global-other');
      const lost = warn.mock.calls.filter(([m]) => String(m).includes('missed boot events')).map(([, d]) => d);
      expect(lost).toEqual([
        { subscriber: 'global-stream', lost: 3, names: [EventNames.SESSION_TEXT_DELTA] },
        { subscriber: 'main-ai', lost: 5, names: [EventNames.SESSION_TEXT_DELTA, 'x:fill'] },
      ]);
      b.endBootWindow();
    } finally { warn.mockRestore(); }
  });
});

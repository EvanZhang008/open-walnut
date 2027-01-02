/**
 * session-supervision store — the shared state behind the auto-restart toggle and
 * the Stop button. Both Homepage session columns and the Ask Walnut slot mount the
 * same controls for the same session id, so the invariants no browser spec can see
 * are exactly these: one entry per sid (one poll, one truth), a mutation is never
 * overwritten by a GET that was already in flight, and a stop distinguishes
 * "requesting" from "waiting for the host" from "host confirmed".
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { SessionSupervision } from '@/api/sessions';
import { UNREACHABLE_READ_MESSAGE } from '@/utils/operation-error-words';

const api = vi.hoisted(() => ({
  fetchSessionSupervision: vi.fn<(sid: string) => Promise<SessionSupervision>>(),
  setSessionSupervision: vi.fn<(sid: string, enabled: boolean) => Promise<SessionSupervision>>(),
  terminateSession: vi.fn<(sid: string, opts?: { force?: boolean }) => Promise<{ status: 'terminated' | 'pending'; sessionId: string }>>(),
}));

vi.mock('@/api/sessions', () => api);

import {
  getSessionSupervision,
  subscribeSessionSupervision,
  refreshSessionSupervision,
  refreshSessionSupervisionSoon,
  changeSessionSupervision,
  stopSupervisedSession,
  stopNeedsConfirm,
  holdSessionSupervision,
  READ_FAILURE_GRACE_MS,
} from '@/stores/session-supervision-store';

type SupState = NonNullable<SessionSupervision['supervision']>['state'];

function sup(o: {
  enabled?: boolean;
  state?: SupState;
  stop?: 'pending' | 'confirmed' | 'failed' | null;
  generation?: number;
} = {}): SessionSupervision {
  const stop = o.stop ?? null;
  const enabled = o.enabled ?? false;
  return {
    available: true,
    startup: 'login',
    stopRequest: stop ? { id: 'stop-req-1', requestedAt: '2026-09-10T00:00:00.000Z', state: stop } : null,
    supervision: {
      enabled,
      state: o.state ?? (enabled ? 'watching' : 'disabled'),
      reason: null,
      generation: o.generation ?? 1,
      retryAt: null,
      updatedAt: 1_757_000_000_000,
    },
  };
}

// Deep clone at every API boundary crossing, so the store and the fixture never share objects that would hide a bug.
const clone = <T>(v: T): T => structuredClone(v);
const serveGet = (v: SessionSupervision) => api.fetchSessionSupervision.mockImplementation(async () => clone(v));
const servePut = (v: SessionSupervision) => api.setSessionSupervision.mockImplementation(async () => clone(v));
const serveStop = (status: 'terminated' | 'pending', sid: string) =>
  api.terminateSession.mockImplementation(async () => ({ status, sessionId: sid }));

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Advance microtasks only; never sleep in real time. */
const flush = async (n = 8): Promise<void> => { for (let i = 0; i < n; i++) await Promise.resolve(); };

const offs: Array<() => void> = [];

function reader(sid: string) {
  const r = {
    notified: 0,
    get snap() { return getSessionSupervision(sid); },
    off: () => {},
  };
  const off = subscribeSessionSupervision(sid, () => { r.notified++; });
  r.off = off;
  offs.push(off);
  return r;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks(); // also clears any *Once queue left over from the previous case
  serveGet(sup());
  servePut(sup());
  api.terminateSession.mockImplementation(async (sid) => ({ status: 'terminated', sessionId: sid }));
});

afterEach(() => {
  while (offs.length) offs.pop()!();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('session-supervision store — one entry per session id', () => {
  it('serves two subscribers of the SAME sid from one fetch and one snapshot object', async () => {
    const SID = 'sess-share-1';
    const g = deferred<SessionSupervision>();
    api.fetchSessionSupervision.mockReturnValueOnce(g.promise);
    const column = reader(SID);
    const askSlot = reader(SID);

    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    expect(column.snap.loading).toBe(true);
    expect(column.snap).toBe(askSlot.snap);

    g.resolve(clone(sup({ enabled: true })));
    await flush();

    expect(column.snap).toBe(askSlot.snap);
    expect(column.snap.value?.supervision?.enabled).toBe(true);
    expect(column.snap.loading).toBe(false);
    expect(column.snap.unavailable).toBe(false);
    expect(column.notified).toBe(1);
    expect(askSlot.notified).toBe(1);
  });

  // 2026-11-25: every open session panel drew its whole body again for every
  // 15 s poll, each handing it a new snapshot of the same answer.
  it('a poll that answers what is shown tells no one and keeps the snapshot', async () => {
    const SID = 'sess-poll-same';
    serveGet(sup({ enabled: true }));
    const panel = reader(SID);
    await flush();
    expect(panel.notified).toBe(1);
    const shown = panel.snap;
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    expect(panel.notified).toBe(1);
    expect(panel.snap).toBe(shown);
    // A real change still reaches it.
    serveGet(sup({ enabled: true, state: 'restarting' }));
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    expect(panel.notified).toBe(2);
    expect(panel.snap.value?.supervision?.state).toBe('restarting');
  });

  it('keeps different sids isolated, and an unsubscribed sid reads the empty snapshot', async () => {
    const A = 'sess-iso-a';
    const B = 'sess-iso-b';
    api.fetchSessionSupervision.mockImplementation(async (sid) =>
      clone(sid === A ? sup({ enabled: true }) : sup({ enabled: false, stop: 'pending' })));
    const a = reader(A);
    const b = reader(B);
    await flush();

    expect(api.fetchSessionSupervision.mock.calls.map((c) => c[0])).toEqual([A, B]);
    expect(a.snap.value?.supervision?.enabled).toBe(true);
    expect(a.snap.stopPending).toBe(false);
    expect(b.snap.value?.supervision?.enabled).toBe(false);
    expect(b.snap.stopPending).toBe(true);

    servePut(sup({ enabled: false, state: 'disabled', generation: 7 }));
    await changeSessionSupervision(A, false);
    expect(a.snap.value?.supervision?.generation).toBe(7);
    expect(b.snap.value?.supervision?.generation).toBe(1);
    expect(b.snap.stopPending).toBe(true);

    const never = getSessionSupervision('sess-never-mounted');
    expect(never.value).toBeNull();
    expect(never.loading).toBe(true);
    expect(never.unavailable).toBe(false);
  });
});

describe('session-supervision store — toggle (PUT)', () => {
  it('shows the requested value to both readers without claiming it took effect', async () => {
    const SID = 'sess-put-pending';
    serveGet(sup({ enabled: false }));
    const column = reader(SID);
    const askSlot = reader(SID);
    await flush();

    const put = deferred<SessionSupervision>();
    api.setSessionSupervision.mockReturnValueOnce(put.promise);
    const pending = changeSessionSupervision(SID, true);

    expect(column.snap.writing).toBe(true);
    expect(column.snap.requestedEnabled).toBe(true);
    expect(askSlot.snap).toBe(column.snap);
    // While awaiting confirmation it still reports the server's old value: it must not claim the change took effect.
    expect(column.snap.value?.supervision?.enabled).toBe(false);
    expect(column.snap.value?.supervision?.state).toBe('disabled');

    // A second click during the write (from another surface) must not send another PUT.
    await changeSessionSupervision(SID, false);
    expect(api.setSessionSupervision).toHaveBeenCalledTimes(1);

    put.resolve(clone(sup({ enabled: true, state: 'watching', generation: 2 })));
    await pending;

    expect(api.setSessionSupervision).toHaveBeenCalledWith(SID, true);
    expect(column.snap.requestedEnabled).toBeNull();
    expect(column.snap.writing).toBe(false);
    expect(column.snap.value?.supervision?.enabled).toBe(true);
    expect(column.snap.value?.supervision?.generation).toBe(2);
    expect(askSlot.snap).toBe(column.snap);
  });

  it('a failed PUT keeps the server value, survives a successful poll, and clears on the next mutation', async () => {
    const SID = 'sess-put-fail';
    serveGet(sup({ enabled: false }));
    const r = reader(SID);
    await flush();

    api.setSessionSupervision.mockRejectedValueOnce(new Error('503 supervisor busy'));
    await changeSessionSupervision(SID, true);

    expect(r.snap.error).toBe('503 supervisor busy');
    expect(r.snap.requestedEnabled).toBeNull();
    expect(r.snap.writing).toBe(false);
    expect(r.snap.value?.supervision?.enabled).toBe(false);
    // A failed PUT does not mean the host is unreachable.
    expect(r.snap.unavailable).toBe(false);

    await refreshSessionSupervision(SID);
    expect(r.snap.error).toBe('503 supervisor busy');
    expect(r.snap.unavailable).toBe(false);

    servePut(sup({ enabled: true, state: 'watching', generation: 3 }));
    await changeSessionSupervision(SID, true);
    expect(r.snap.error).toBeNull();
    expect(r.snap.value?.supervision?.enabled).toBe(true);
    expect(r.snap.value?.supervision?.generation).toBe(3);
  });

  it('a GET that was already in flight cannot overwrite the PUT that landed first', async () => {
    const SID = 'sess-stale-get';
    const g = deferred<SessionSupervision>();
    api.fetchSessionSupervision.mockReturnValueOnce(g.promise);
    const r = reader(SID);

    servePut(sup({ enabled: true, state: 'watching', generation: 5 }));
    await changeSessionSupervision(SID, true);
    expect(r.snap.value?.supervision?.generation).toBe(5);

    g.resolve(clone(sup({ enabled: false, state: 'disabled', generation: 1 })));
    await flush();

    expect(r.snap.value?.supervision?.enabled).toBe(true);
    expect(r.snap.value?.supervision?.generation).toBe(5);
    expect(r.snap.loading).toBe(false);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
  });

  it('defers a refresh requested during a write, then runs it exactly once afterwards', async () => {
    const SID = 'sess-defer-get';
    serveGet(sup({ enabled: false, generation: 1 }));
    const r = reader(SID);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);

    const put = deferred<SessionSupervision>();
    api.setSessionSupervision.mockReturnValueOnce(put.promise);
    const pending = changeSessionSupervision(SID, true);

    await refreshSessionSupervision(SID);
    await refreshSessionSupervision(SID);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);

    serveGet(sup({ enabled: true, state: 'watching', generation: 9 }));
    put.resolve(clone(sup({ enabled: true, state: 'checking', generation: 8 })));
    await pending;
    await flush();

    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    expect(r.snap.value?.supervision?.generation).toBe(9);
    expect(r.snap.writing).toBe(false);
  });
});

describe('session-supervision store — subscription lifecycle', () => {
  it('unsubscribing stops the poll and releases the entry; reopening fetches again', async () => {
    const SID = 'sess-reopen';
    serveGet(sup({ enabled: true, generation: 1 }));
    const first = reader(SID);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    const notifiedWhenClosed = first.notified;

    first.off();
    await vi.advanceTimersByTimeAsync(45_000);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    expect(first.notified).toBe(notifiedWhenClosed);
    // After release it returns to an empty snapshot: a reader that reopens sees loading, not a stale value someone else left.
    expect(getSessionSupervision(SID).value).toBeNull();
    expect(getSessionSupervision(SID).loading).toBe(true);

    serveGet(sup({ enabled: false, state: 'disabled', generation: 2 }));
    const second = reader(SID);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    await flush();
    expect(second.snap.value?.supervision?.generation).toBe(2);

    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(3);
  });

  it('a hold (a reader off its page) keeps the last state but runs no poll, and never stops a live reader', async () => {
    const SID = 'sess-hold';
    serveGet(sup({ enabled: true, generation: 1 }));
    const live = reader(SID);
    await flush();
    const unhold = holdSessionSupervision(SID);
    live.off();
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    // Only the live reader's first read: the hold alone asks nothing, and keeps what was read.
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    expect(getSessionSupervision(SID).value?.supervision?.generation).toBe(1);

    // Back on its page: a reader asks at once and polls again.
    serveGet(sup({ enabled: true, generation: 2 }));
    const back = reader(SID);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    expect(back.snap.value?.supervision?.generation).toBe(1);
    await flush();
    expect(back.snap.value?.supervision?.generation).toBe(2);

    // A second hold coming and going leaves the live reader's poll running.
    const other = holdSessionSupervision(SID);
    other();
    other(); // a second release of the same hold is a no-op
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(3);

    back.off();
    unhold();
    expect(getSessionSupervision(SID).value).toBeNull();
  });
});

describe('session-supervision store — stop', () => {
  it('separates requesting, waiting for the host, and host-confirmed', async () => {
    const SID = 'sess-stop-states';
    serveGet(sup({ enabled: true }));
    const r = reader(SID);
    await flush();

    const term = deferred<{ status: 'terminated' | 'pending'; sessionId: string }>();
    api.terminateSession.mockReturnValueOnce(term.promise);
    const stopping = stopSupervisedSession(SID, true);

    // 1) Request in flight
    expect(r.snap.stopping).toBe(true);
    expect(r.snap.writing).toBe(true);
    expect(r.snap.stopPending).toBe(false);

    // 2) Awaiting host confirmation
    serveGet(sup({ enabled: true, state: 'watching', stop: 'pending' }));
    term.resolve({ status: 'pending', sessionId: SID });
    await stopping;

    expect(api.terminateSession).toHaveBeenCalledWith(SID, { force: true });
    expect(r.snap.stopping).toBe(false);
    expect(r.snap.writing).toBe(false);
    expect(r.snap.stopPending).toBe(true);
    expect(r.snap.value?.stopRequest?.state).toBe('pending');

    // 3) Host confirmed
    serveGet(sup({ enabled: false, state: 'inactive', stop: 'confirmed' }));
    await refreshSessionSupervision(SID);
    expect(r.snap.stopPending).toBe(false);
    expect(r.snap.value?.stopRequest?.state).toBe('confirmed');
    expect(r.snap.value?.supervision?.state).toBe('inactive');
  });

  it('re-reads the record after a terminated stop and drops the pending flag', async () => {
    const SID = 'sess-stop-confirmed';
    serveGet(sup({ enabled: true, stop: 'pending' }));
    const r = reader(SID);
    await flush();
    expect(r.snap.stopPending).toBe(true);

    serveStop('terminated', SID);
    serveGet(sup({ enabled: false, state: 'inactive', stop: 'confirmed', generation: 4 }));
    await stopSupervisedSession(SID);

    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    expect(r.snap.stopPending).toBe(false);
    expect(r.snap.stopping).toBe(false);
    expect(r.snap.value?.supervision?.state).toBe('inactive');
    expect(r.snap.value?.supervision?.generation).toBe(4);
    expect(r.snap.error).toBeNull();
    expect(r.snap.unavailable).toBe(false);
  });

  it('keeps stopPending when the follow-up read cannot reach the host', async () => {
    const SID = 'sess-stop-offline';
    serveGet(sup({ enabled: true }));
    const r = reader(SID);
    await flush();

    serveStop('pending', SID);
    api.fetchSessionSupervision.mockRejectedValue(new Error('daemon unreachable'));
    await stopSupervisedSession(SID);
    // A failure right after a good read is held for the grace (a server restart), then shows.
    expect(r.snap.unavailable).toBe(false);
    await vi.advanceTimersByTimeAsync(READ_FAILURE_GRACE_MS + 2_000);
    await flush();

    expect(r.snap.stopPending).toBe(true);
    expect(r.snap.stopping).toBe(false);
    expect(r.snap.writing).toBe(false);
    expect(r.snap.unavailable).toBe(true);
    expect(r.snap.error).toBe('daemon unreachable');
    // The last known record is kept, so the UI does not go blank after one failed read.
    expect(r.snap.value?.supervision?.enabled).toBe(true);
  });

  it('a failed stop is not swallowed by the refresh that follows it, and clears only on the next mutation', async () => {
    const SID = 'sess-stop-fail';
    serveGet(sup({ enabled: true }));
    const r = reader(SID);
    await flush();

    api.terminateSession.mockRejectedValueOnce(new Error('terminate refused: 409 cron_owner'));
    await expect(stopSupervisedSession(SID)).rejects.toThrow(/cron_owner/);

    expect(r.snap.error).toBe('terminate refused: 409 cron_owner');
    expect(r.snap.stopping).toBe(false);
    expect(r.snap.writing).toBe(false);
    expect(r.snap.stopPending).toBe(false);
    // That successful refresh proves the host is reachable, but it must not swallow the stop failure.
    expect(r.snap.unavailable).toBe(false);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    expect(r.snap.error).toBe('terminate refused: 409 cron_owner');

    serveStop('pending', SID);
    serveGet(sup({ enabled: true, stop: 'pending' }));
    await stopSupervisedSession(SID);
    expect(r.snap.error).toBeNull();
    expect(r.snap.stopPending).toBe(true);
  });

  it('a GET already in flight when stop starts neither overwrites it nor replaces the mandatory re-read', async () => {
    const SID = 'sess-stop-stale-get';
    serveGet(sup({ enabled: true, stop: 'pending', generation: 9 }));
    const g = deferred<SessionSupervision>();
    api.fetchSessionSupervision.mockReturnValueOnce(g.promise);
    const r = reader(SID);

    serveStop('pending', SID);
    const stopping = stopSupervisedSession(SID);
    await flush();

    g.resolve(clone(sup({ enabled: true, state: 'watching', stop: null, generation: 1 })));
    await stopping;
    await flush();

    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    expect(r.snap.stopPending).toBe(true);
    expect(r.snap.value?.stopRequest?.state).toBe('pending');
    expect(r.snap.value?.supervision?.generation).toBe(9);
  });
});

describe('session-supervision store — read failures', () => {
  it('marks the session unavailable on a timed-out GET and recovers on the next poll', async () => {
    const SID = 'sess-get-timeout';
    api.fetchSessionSupervision.mockRejectedValueOnce(new Error('Request timed out after 8000ms'));
    const r = reader(SID);
    await flush();

    expect(r.snap.loading).toBe(false);
    expect(r.snap.unavailable).toBe(true);
    expect(r.snap.error).toBe('Request timed out after 8000ms');
    expect(r.snap.value).toBeNull();

    serveGet(sup({ enabled: true, generation: 2 }));
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();

    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    expect(r.snap.unavailable).toBe(false);
    expect(r.snap.error).toBeNull();
    expect(r.snap.value?.supervision?.enabled).toBe(true);
    expect(r.snap.value?.supervision?.generation).toBe(2);
  });

  it('a GET that timed out while the page was hidden says nothing of the host, and is asked again as the page is shown', async () => {
    const shown: Array<() => void> = [];
    const page = { visibilityState: 'hidden', addEventListener: (_type: string, cb: () => void) => { shown.push(cb); } };
    vi.stubGlobal('document', page);
    try {
      const late = () => new DOMException('The operation timed out.', 'TimeoutError');
      api.fetchSessionSupervision.mockRejectedValueOnce(late());
      const r = reader('sess-get-hidden');
      await flush();
      expect([r.snap.loading, r.snap.unavailable, r.snap.error]).toEqual([true, false, null]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);

      page.visibilityState = 'visible';
      // Late in view too: that one counts.
      api.fetchSessionSupervision.mockRejectedValueOnce(late());
      await vi.advanceTimersByTimeAsync(1);
      for (const cb of shown) cb();
      await flush();
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
      expect(r.snap.unavailable).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('session-supervision store \u2014 a server restart', () => {
  // 2026-11-03: every deploy flashed "Recovery status unavailable / Failed to fetch" on each open
  // session while the server restarted. A failure right after a good read keeps the last value,
  // asks again quickly, and only a failure that outlasts the grace shows.
  it('a few seconds of failing reads after a good one show nothing, and the next good read lands', async () => {
    const SID = 'sess-restart';
    serveGet(sup({ enabled: true }));
    const r = reader(SID);
    await flush();
    api.fetchSessionSupervision.mockRejectedValue(new TypeError('Failed to fetch'));
    await refreshSessionSupervision(SID);
    expect(r.snap.unavailable).toBe(false);
    expect(r.snap.error).toBeNull();
    await vi.advanceTimersByTimeAsync(1_500);
    await flush();
    expect(r.snap.unavailable).toBe(false);
    serveGet(sup({ enabled: true, generation: 3 }));
    await vi.advanceTimersByTimeAsync(1_500);
    await flush();
    expect(r.snap.unavailable).toBe(false);
    expect(r.snap.error).toBeNull();
    expect(r.snap.value?.supervision?.generation).toBe(3);
  });

  it('a failure that lasts past the grace shows as unavailable', async () => {
    const SID = 'sess-restart-long';
    serveGet(sup({ enabled: true }));
    const r = reader(SID);
    await flush();
    api.fetchSessionSupervision.mockRejectedValue(new TypeError('Failed to fetch'));
    await refreshSessionSupervision(SID);
    await vi.advanceTimersByTimeAsync(READ_FAILURE_GRACE_MS + 1_600);
    await flush();
    expect(r.snap.unavailable).toBe(true);
    // The browser's raw "Failed to fetch" reads as words a person can act on (operation-error-words.ts).
    expect(r.snap.error).toBe(UNREACHABLE_READ_MESSAGE);
  });

  // 2026-11-03: a host that did not answer made every poll a 500. The server now sends the last
  // state its host confirmed, marked stale: the store treats it as a failed read, never live state.
  it('a stale answer is held through the grace like a failed read, then shows unavailable with its last state', async () => {
    const SID = 'sess-stale';
    serveGet(sup({ enabled: true, generation: 2 }));
    const r = reader(SID);
    await flush();
    serveGet({ ...sup({ enabled: false, generation: 9 }), stale: true });
    await refreshSessionSupervision(SID);
    expect(r.snap.unavailable).toBe(false);
    expect(r.snap.value?.supervision?.generation).toBe(2);
    await vi.advanceTimersByTimeAsync(READ_FAILURE_GRACE_MS + 1_600);
    await flush();
    expect(r.snap.unavailable).toBe(true);
    expect(r.snap.error).toBeNull();
    expect(r.snap.value?.stale).toBe(true);
    serveGet(sup({ enabled: true, generation: 3 }));
    await refreshSessionSupervision(SID);
    expect(r.snap.unavailable).toBe(false);
    expect(r.snap.value?.supervision?.generation).toBe(3);
  });

  it('a stale first answer shows unavailable at once', async () => {
    const SID = 'sess-stale-first';
    serveGet({ ...sup({ enabled: true }), stale: true });
    const r = reader(SID);
    await flush();
    expect(r.snap.loading).toBe(false);
    expect(r.snap.unavailable).toBe(true);
    expect(r.snap.value?.supervision?.enabled).toBe(true);
  });
});

describe('session-supervision store: a burst of session events is one read', () => {
  it('reads once for the status changes of one send, and not at all with no reader', async () => {
    const SID = 'sess-burst-1';
    const col = reader(SID);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1); // the subscribe's own read
    // A send: queued, running, idle and the turn's end, 30 to 200 ms apart (four reads before).
    for (const gap of [0, 40, 120, 200]) { await vi.advanceTimersByTimeAsync(gap); refreshSessionSupervisionSoon(SID); }
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    expect(col.snap.loading).toBe(false);

    // The reader leaves with a read still waiting: it never goes out.
    refreshSessionSupervisionSoon(SID);
    col.off();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    // An event for a session nobody reads makes no entry and no read.
    refreshSessionSupervisionSoon('sess-nobody');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
  });

  // 2026-12-12, the send guard red in main's full runs: on a loaded runner a send's
  // end came as `stopped` three times, 10 to 300 ms apart, and the poll landed inside the send.
  it('a status repeated by the events after it asks for nothing, however far apart they come', async () => {
    const SID = 'sess-burst-2';
    serveGet(sup({ enabled: true }));
    reader(SID);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    refreshSessionSupervisionSoon(SID, 'running');
    await vi.advanceTimersByTimeAsync(300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    // The turn's end, its status sent again past the burst's quiet each time.
    for (const gap of [0, 260, 300]) { await vi.advanceTimersByTimeAsync(gap); refreshSessionSupervisionSoon(SID, 'stopped'); }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(3);
    // The next send's statuses are news again; an event with no status (a reconnect) always asks.
    refreshSessionSupervisionSoon(SID, 'running');
    await vi.advanceTimersByTimeAsync(300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(4);
    refreshSessionSupervisionSoon(SID);
    await vi.advanceTimersByTimeAsync(300);
    refreshSessionSupervisionSoon(SID, 'running');
    await vi.advanceTimersByTimeAsync(300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(6);
  });

  // 2026-12-12, the probe build's marks: a send's end came as `idle` then `stopped` 252 ms apart
  // (statusRevision 3 then 4), each a read of its own when the first one's quiet ended before the
  // second, beside the read for `running`: three for a session whose recovery is off.
  it('with recovery off and no stop in flight, a status change reads nothing, an error still reads', async () => {
    const SID = 'sess-recovery-off';
    reader(SID);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    for (const [gap, status] of [[0, 'running'], [400, 'idle'], [260, 'stopped'], [300, 'stopped']] as const) {
      await vi.advanceTimersByTimeAsync(gap);
      refreshSessionSupervisionSoon(SID, status);
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    refreshSessionSupervisionSoon(SID, 'error');
    await vi.advanceTimersByTimeAsync(300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    // Recovery turned on (another device; the poll brought it): its status changes read again.
    serveGet(sup({ enabled: true }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(3);
    refreshSessionSupervisionSoon(SID, 'running');
    await vi.advanceTimersByTimeAsync(300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(4);
  });

  // 2026-12-13: what an event says, not when it comes. A live process going from
  // running to idle and back changes nothing a read answers; only whether it is alive does. Any
  // quiet window has an edge: the probe's `idle` then `stopped` missed one read by 13 ms.
  describe('a status of the class the last asking one had asks for nothing', () => {
    const at = async (sid: string, steps: ReadonlyArray<readonly [number, string | undefined]>) => {
      for (const [gap, status] of steps) { await vi.advanceTimersByTimeAsync(gap); refreshSessionSupervisionSoon(sid, status); }
      await vi.advanceTimersByTimeAsync(1_000);
    };
    const open = async (sid: string) => {
      serveGet(sup({ enabled: true }));
      reader(sid);
      await flush();
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    };

    it('running, idle, then stopped 260 ms later: one read for running, one for stopped', async () => {
      await open('sess-class-turn-end');
      await at('sess-class-turn-end', [[0, 'running'], [400, 'idle'], [260, 'stopped']]);
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(3);
    });

    it('a live process going running and idle five times reads once', async () => {
      await open('sess-class-live');
      await at('sess-class-live', Array.from({ length: 10 }, (_, i) => [400, i % 2 ? 'idle' : 'running'] as const));
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    });

    it('stopped three times reads once', async () => {
      await open('sess-class-stopped');
      await at('sess-class-stopped', [[0, 'stopped'], [300, 'stopped'], [300, 'stopped']]);
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    });

    it('an error always reads, and so does an event with no status (a reconnect)', async () => {
      await open('sess-class-error');
      await at('sess-class-error', [[0, 'error'], [300, 'error']]);
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(3);
      await at('sess-class-error', [[0, undefined], [300, undefined]]);
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(5);
      // After a reconnect the next status asks again, whatever it is.
      await at('sess-class-error', [[0, 'running']]);
      expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(6);
    });
  });

  // 2026-12-13 (task ab0143cd, review of db6a1a83ec): what the event says of the stop and of the
  // host, not only of the process. A stop asked, withdrawn or failed on another device comes as a
  // status event whose process status did not change; a host back comes as one too.
  describe('a stop and a host that comes back are news whatever the status says', () => {
    const reads = () => api.fetchSessionSupervision.mock.calls.length;
    // `stop`: the event's stopRequestState, absent (undefined) when the record has no stop request.
    const event = async (sid: string, status: string | undefined, stop?: string) => {
      refreshSessionSupervisionSoon(sid, status, stop);
      await vi.advanceTimersByTimeAsync(300);
    };
    const open = async (sid: string, value: SessionSupervision) => {
      serveGet(value);
      reader(sid);
      await flush();
      expect(reads()).toBe(1);
    };

    for (const enabled of [false, true]) {
      it(`a stop asked on another device of an idle live session reads once (recovery ${enabled ? 'on' : 'off'})`, async () => {
        const SID = `sess-stop-elsewhere-${enabled}`;
        await open(SID, sup({ enabled }));
        await event(SID, 'idle');
        const before = reads();
        serveGet(sup({ enabled, stop: 'pending' }));
        await event(SID, 'idle', 'pending');
        expect(reads()).toBe(before + 1);
        expect(getSessionSupervision(SID).stopPending).toBe(true);
        await event(SID, 'idle', 'pending'); // the same stop again: the bar shows it already
        expect(reads()).toBe(before + 1);
      });
    }

    it('a stop that failed with the process status unchanged reads once', async () => {
      const SID = 'sess-stop-failed';
      await open(SID, sup({ enabled: true, stop: 'pending' }));
      await event(SID, 'running', 'pending');
      expect(reads()).toBe(2);
      serveGet(sup({ enabled: true, stop: 'failed' }));
      await event(SID, 'running', 'failed');
      expect(reads()).toBe(3);
      expect(getSessionSupervision(SID).stopPending).toBe(false);
    });

    it('a stop withdrawn by its asker reads once (recovery off)', async () => {
      const SID = 'sess-stop-withdrawn';
      await open(SID, sup({ stop: 'pending' }));
      await event(SID, 'idle', 'pending');
      const before = reads();
      serveGet(sup({ stop: 'failed' }));
      await event(SID, 'idle', 'failed');
      expect(reads()).toBe(before + 1);
    });

    it('a send with no stop reads nothing more: one read for running and idle, one for stopped', async () => {
      const SID = 'sess-send-no-stop';
      await open(SID, sup({ enabled: true }));
      for (const status of ['running', 'idle', 'running', 'idle', 'stopped', 'stopped']) await event(SID, status);
      expect(reads()).toBe(3);
    });

    it('while the host link is down every status event reads; a host with no recovery at all is still deduped', async () => {
      const SID = 'sess-host-down';
      const down: SessionSupervision = { available: false, startup: 'unavailable', stopRequest: null, supervision: null };
      await open(SID, down);
      await event(SID, 'running');
      expect(reads()).toBe(2);
      serveGet(sup({ enabled: true }));
      await event(SID, 'running'); // the host back: the answer it had was not one to keep
      expect(reads()).toBe(3);
      await event(SID, 'idle');
      expect(reads()).toBe(3);

      const SID2 = 'sess-on-demand';
      api.fetchSessionSupervision.mockClear();
      await open(SID2, { available: false, startup: 'on-demand', stopRequest: null, supervision: null });
      for (const status of ['running', 'idle', 'running']) await event(SID2, status);
      expect(reads()).toBe(2);
    });

    it('a status skipped while recovery was off is news after this page turns recovery on', async () => {
      const SID = 'sess-recovery-turned-on';
      await open(SID, sup());
      await event(SID, 'stopped'); // recovery off: nothing to read
      expect(reads()).toBe(1);
      servePut(sup({ enabled: true }));
      await changeSessionSupervision(SID, true);
      // A restart that failed, its only event `stopped`: read, though a `stopped` came before.
      await event(SID, 'stopped');
      expect(reads()).toBe(2);
    });

    it('a finished stop request that has not changed reads nothing more on later status events', async () => {
      const SID = 'sess-stop-finished';
      await open(SID, sup({ enabled: true, stop: 'confirmed' }));
      await event(SID, 'running', 'confirmed');
      expect(reads()).toBe(2);
      for (const status of ['idle', 'running', 'idle']) await event(SID, status, 'confirmed');
      expect(reads()).toBe(2);
    });

    // Recovery turned off and on again on another device, each brought by a read (the poll), while
    // the events between were skipped: the class asked before the first change is no repeat after.
    it('a read that changes how events are judged makes the next status news', async () => {
      const SID = 'sess-recovery-elsewhere';
      await open(SID, sup({ enabled: true }));
      await event(SID, 'stopped');
      expect(reads()).toBe(2);
      serveGet(sup());
      await refreshSessionSupervision(SID); // recovery off elsewhere
      await event(SID, 'running'); // skipped: recovery off
      serveGet(sup({ enabled: true }));
      await refreshSessionSupervision(SID); // on again elsewhere
      expect(reads()).toBe(4);
      await event(SID, 'stopped'); // a restart that failed: not a repeat of the first `stopped`
      expect(reads()).toBe(5);
    });
  });

  it('the poll reads 15 s after the last read, never in the middle of an event\'s reads', async () => {
    const SID = 'sess-poll-after';
    serveGet(sup({ enabled: true }));
    reader(SID);
    await flush();
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    refreshSessionSupervisionSoon(SID, 'running');
    await vi.advanceTimersByTimeAsync(300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    // 15 s after the subscribe's read: the event's read was 5 s ago, so the poll waits.
    await vi.advanceTimersByTimeAsync(4_800);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_300);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(api.fetchSessionSupervision).toHaveBeenCalledTimes(4);
  });
});

/**
 * 2026-12-25: the panel took any 409 of a stop as "confirm, then stop with force". A stop refused
 * because the machine that runs the session was still starting it (409 host_not_ready) opened the
 * box "Stop session and automatic recovery?" over the panel, and its button sent the same stop
 * again with force. Only the refusal that asks for it opens the box; the rest is said by the
 * stop's own error line.
 */
describe('which refusal of a stop asks the person to confirm it', () => {
  const refusal = (status: number, body: unknown) => Object.assign(new Error('refused'), { status, body });
  const WEB = path.resolve(__dirname, '../../web/src');

  it('only the refusal of a session that owns scheduled jobs, in either shape a route says it', () => {
    expect(stopNeedsConfirm(refusal(409, { error: 'cron_owner', message: 'This session owns scheduled jobs', sessionId: 'sid' }))).toBe(true);
    expect(stopNeedsConfirm(refusal(409, { error: { code: 'cron_owner', message: 'This session owns scheduled jobs' } }))).toBe(true);
  });

  it('never a stop refused because the session was still being started on its machine, nor any other failure', () => {
    // The server's own words for it (src/core/sessions/host-judged-controls.ts STOP_NOT_READY), as the web route answers them.
    expect(stopNeedsConfirm(refusal(409, { error: 'The host that runs this session is not ready to stop it yet, so nothing was stopped. Try again in a moment.', code: 'host_not_ready' }))).toBe(false);
    expect(stopNeedsConfirm(refusal(409, { error: { code: 'host_not_ready', message: 'not ready' } }))).toBe(false);
    expect(stopNeedsConfirm(refusal(409, { error: { code: 'stop_refused', message: 'refused' } }))).toBe(false);
    expect(stopNeedsConfirm(refusal(409, undefined))).toBe(false);
    expect(stopNeedsConfirm(refusal(500, { error: 'cron_owner' }))).toBe(false);
    expect(stopNeedsConfirm(new Error('Failed to fetch'))).toBe(false);
    expect(stopNeedsConfirm(null)).toBe(false);
  });

  it('the panel opens its confirm box only for that refusal (source)', () => {
    const src = fs.readFileSync(path.join(WEB, 'components/sessions/SessionPanel.tsx'), 'utf8');
    const at = src.indexOf('const handleTerminate');
    expect(at).toBeGreaterThan(0);
    const body = src.slice(at, src.indexOf('}, [sessionId, confirmDialog]);', at));
    expect(body).toMatch(/if \(stopNeedsConfirm\(err\)\) \{\s*const proceed = await confirmDialog\(/);
    expect(body).not.toMatch(/status === 409/);
  });

  it('every surface that sends a forced stop judges the refusal that way first (ratchet)', () => {
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out);
        else if (/\.tsx?$/.test(e.name)) out.push(p);
      }
      return out;
    };
    const FORCED = /\bstopSupervisedSession\([^)]*,\s*true\)/;
    const forced = walk(WEB).filter((f) => FORCED.test(fs.readFileSync(f, 'utf8')));
    expect(forced.map((f) => path.relative(WEB, f).split(path.sep).join('/'))).toEqual(['components/sessions/SessionPanel.tsx']);
    for (const f of forced) expect(fs.readFileSync(f, 'utf8'), f).toMatch(/\bstopNeedsConfirm\(/);
  });
});

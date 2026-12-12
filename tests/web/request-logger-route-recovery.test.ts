/**
 * The request logger's notification behavior — the nine-cards bug, end to end
 * through the real middleware (a fake req/res, not a whole server).
 *
 * Two contracts:
 *   1. A 5xx logs a STABLE message (normalized path, no latency, no query) plus a
 *      recoveryKey, so a repeat folds into ONE card that a later success can
 *      retire. The live feed had NINE `GET/PUT /api/ui-prefs → 500` cards for one
 *      condition because the old line embedded the duration.
 *   2. A <500 response signals recovery for a route that HAD failed — and does
 *      nothing at all otherwise. This runs on every request in the app, so the
 *      healthy path must not allocate, not publish, and not grow a map.
 *   3. 501 is the ONE exempt 5xx: it is this codebase's `not_supported_cloud`
 *      degradation (a deliberate answer, not a failure), so it logs at warn and
 *      is treated like a 4xx — never a card.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Request, Response } from 'express';
import { EventEmitter } from 'node:events';

import {
  requestLogger, setRouteRecoveryPublisher, _resetRouteHealthForTest, seedFailingRoutes,
} from '../../src/web/middleware/request-logger.js';
import { HANDLED_FAILURE_HEADER } from '../../src/web/middleware/handled-failure.js';
import { errorHandler } from '../../src/web/middleware/error-handler.js';
import { setErrorNotificationSink } from '../../src/logging/subsystem.js';
import { log } from '../../src/logging/index.js';
import { dedupFingerprintForTest } from '../../src/core/notifications/log-error-bridge.js';
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js';

interface Logged { subsystem: string; message: string; meta?: Record<string, unknown> }

let errorLogs: Logged[] = [];
let recoveries: string[][] = [];

/** A minimal req/res pair that drives the middleware's res.on('finish') path. */
function fire(method: string, url: string, status: number, durationMs = 0, headers: Record<string, string> = {}): void {
  const res = new EventEmitter() as unknown as Response & EventEmitter;
  (res as unknown as { statusCode: number }).statusCode = status;
  const sent: Record<string, string> = { ...headers };
  (res as unknown as Record<string, unknown>).setHeader = (name: string, value: string) => { sent[name.toLowerCase()] = value; return res; };
  (res as unknown as Record<string, unknown>).getHeader = (name: string) => sent[name.toLowerCase()];

  const [pathOnly, qs] = url.split('?');
  const query: Record<string, string> = {};
  for (const pair of (qs ?? '').split('&').filter(Boolean)) {
    const [k, v] = pair.split('=');
    query[k] = v ?? '';
  }
  const req = {
    method, originalUrl: url, path: pathOnly, query, headers: {},
  } as unknown as Request;

  // The middleware stamps `start = Date.now()` then reads it again in 'finish'.
  const real = Date.now;
  const t0 = real();
  vi.spyOn(Date, 'now').mockImplementation(() => t0);
  try {
    requestLogger(req, res, () => {});
    vi.spyOn(Date, 'now').mockImplementation(() => t0 + durationMs);
    res.emit('finish');
  } finally {
    vi.mocked(Date.now).mockRestore?.();
    Date.now = real;
  }
}

beforeEach(() => {
  // The test moves the wall clock by hand: the sleep ledger reads it awake, or each jump would be a sleep the logger takes out.
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() });
  errorLogs = [];
  recoveries = [];
  // Tap the SAME sink the notification bridge installs, so this asserts on what
  // the bridge would actually fingerprint rather than on a paraphrase of it.
  setErrorNotificationSink((payload) => { errorLogs.push(payload); });
  setRouteRecoveryPublisher((keys) => { recoveries.push(keys); });
});

afterEach(() => {
  __resetSleepLedgerForTest(null);
  setErrorNotificationSink(null);
  setRouteRecoveryPublisher(null);
  _resetRouteHealthForTest();
});

describe('5xx → one stable, keyed error record', () => {
  it('THE BUG: two 500s differing only in latency and query log the SAME message', () => {
    fire('GET', '/api/ui-prefs?keys=layout', 500, 23);
    fire('GET', '/api/ui-prefs?keys=columns', 500, 1204);

    expect(errorLogs).toHaveLength(2);
    // Identical message → identical dedup fingerprint → ONE folded card, not two.
    expect(errorLogs[0].message).toBe(errorLogs[1].message);
    expect(errorLogs[0].message).toBe('GET /api/ui-prefs → 500');
    // The pieces that used to split the card now ride the meta, which is outside
    // the bridge's DEDUP_META_KEYS allowlist.
    expect(errorLogs[0].message).not.toMatch(/ms|keys=/);
    expect(errorLogs[0].meta?.ms).toBe(23);
    expect(errorLogs[1].meta?.ms).toBe(1204);
  });

  it('carries the route condition key, so a later success can retire the card', () => {
    fire('PUT', '/api/ui-prefs', 500);
    expect(errorLogs[0].meta?.recoveryKey).toBe('route:PUT /api/ui-prefs');
  });

  it('folds every entity of one failing route onto one condition', () => {
    fire('PUT', '/api/tasks/1784686852150/phase', 500);
    fire('PUT', '/api/tasks/1784686852999/phase', 500);
    expect(errorLogs[0].message).toBe(errorLogs[1].message);
    expect(errorLogs[0].message).toBe('PUT /api/tasks/:id/phase → 500');
    expect(errorLogs[0].meta?.recoveryKey).toBe('route:PUT /api/tasks/:id/phase');
  });

  it('keeps the RAW url in the meta — normalizing must not lose the diagnosis', () => {
    fire('GET', '/api/ui-prefs?keys=layout', 500);
    expect(errorLogs[0].meta?.url).toBe('/api/ui-prefs?keys=layout');
  });

  it('a DESIGNED 501 never becomes an error card, but is still in the log at warn', () => {
    // 501 has exactly one meaning in this codebase: `not_supported_cloud`, the
    // cloud replica answering honestly that a capability lives on the primary box
    // (search-memory-v1, console-v1, console-extras-v1, …). The route WORKS. As an
    // error it minted red cards for normal replica behavior — and those cards then
    // rode git-sync into the primary's feed, describing a condition that cannot
    // exist there.
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    try {
      fire('GET', '/api/search-memory-v1', 501);
      expect(errorLogs).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('→ 501');
    } finally {
      warn.mockRestore();
    }
  });

  it('a 5xx the route marked as a HANDLED failure never becomes a card (N3-1): warn, like a 4xx', () => {
    // POST .../linked/update answers 502 when the user's own remote refuses the fetch and 504
    // when git outruns its deadline; the row already says so. A red card with "Ask AI to fix"
    // for a condition Walnut cannot fix was the second, louder report of the same thing.
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    try {
      fire('POST', '/api/plugin-runtime/acme-tracker/linked/update', 502, 40, { [HANDLED_FAILURE_HEADER]: '1' });
      fire('POST', '/api/plugin-sources/acme-plugins/update', 504, 60_000, { [HANDLED_FAILURE_HEADER]: '1' });
      expect(errorLogs).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(String(warn.mock.calls[0][0])).toContain('→ 502');
      // Any other header value, or none, keeps the incident path (on a status that is
      // Walnut's own fault; 502/503/504 are dependency statuses and warn regardless).
      fire('POST', '/api/plugin-runtime/acme-tracker/linked/update', 500, 40, { [HANDLED_FAILURE_HEADER]: 'yes' });
      fire('POST', '/api/plugin-runtime/acme-tracker/linked/update', 500);
      expect(errorLogs).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('a handled 5xx counts as the endpoint answering: it recovers a route that HAD failed', () => {
    fire('POST', '/api/plugin-sources/acme-plugins/update', 500);
    fire('POST', '/api/plugin-sources/acme-plugins/update', 502, 0, { [HANDLED_FAILURE_HEADER]: '1' });
    expect(recoveries).toEqual([['route:POST /api/plugin-sources/acme-plugins/update']]);
  });

  it('a 501 counts as the endpoint answering: it recovers a route that HAD failed', () => {
    fire('GET', '/api/search-memory-v1', 500);
    fire('GET', '/api/search-memory-v1', 501);
    expect(recoveries).toEqual([['route:GET /api/search-memory-v1']]);
  });

  it('a 500 (and any other non-dependency 5xx) still becomes a keyed card', () => {
    for (const status of [500, 505, 508]) {
      fire('GET', '/api/config', status);
    }
    expect(errorLogs).toHaveLength(3);
    expect(new Set(errorLogs.map((l) => l.meta?.recoveryKey)))
      .toEqual(new Set(['route:GET /api/config']));
  });

  it('502/503/504/507 report a DEPENDENCY, not the endpoint: warn, never a card', () => {
    // Every one of these statuses is set on purpose by a route saying what it
    // depends on is unavailable (a host link, the primary, a plugin upstream,
    // the disk guard). The dependency's own card says it once; the live feed
    // held `GET /api/v1/human-inbox/<id> → 503` red two days after the host
    // had reconnected, plus six `→ 507` cards for one full disk.
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    try {
      fire('GET', '/api/v1/human-inbox/lt-mumtlrw4-9c39f4', 503);
      fire('POST', '/api/plugins/mail/messages/x%3Ay/read', 502);
      fire('POST', '/api/plugin-sources/acme-plugins/update', 504);
      fire('POST', '/api/stt/save', 507);
      expect(errorLogs).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(4);
      expect(String(warn.mock.calls[0][0])).toContain('→ 503');
    } finally {
      warn.mockRestore();
    }
  });

  it('a dependency status counts as the endpoint answering: it recovers a route that HAD failed', () => {
    fire('GET', '/api/sessions/abcdef0123456789abcdef0123456789/plan', 500);
    fire('GET', '/api/sessions/abcdef0123456789abcdef0123456789/plan', 503);
    expect(recoveries).toEqual([['route:GET /api/sessions/:id/plan']]);
  });

  it('4xx NEVER creates an error record at all', () => {
    // These log at warn, which the sink does not receive — so a wall of 404s from
    // a stale frontend can never become a wall of red cards.
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      fire('GET', '/api/tasks/nope', status);
    }
    expect(errorLogs).toEqual([]);
  });

  it('2xx/3xx never create an error record', () => {
    fire('GET', '/api/tasks', 200);
    fire('GET', '/api/tasks', 304);
    expect(errorLogs).toEqual([]);
  });
});

/**
 * A THROWN 5xx is logged twice — by errorHandler (which has the exception) and
 * again by the request logger when the response finishes. Both must land on ONE
 * card, or every route that throws shows the user two identical rows.
 */
describe('errorHandler + requestLogger converge on one card', () => {
  /** Drive errorHandler with a thrown error, ignoring its response write. */
  function fireThrown(method: string, url: string, err: Error & { status?: number }): void {
    const res = {
      status: () => res, json: () => res,
    } as unknown as Response;
    const req = { method, originalUrl: url, reqId: 'abc123' } as unknown as Request;
    errorHandler(err, req, res, () => {});
  }

  it('the two producers hash IDENTICALLY for the same failing request', () => {
    fireThrown('POST', '/api/tasks?dryRun=1', new Error('sqlite is locked'));
    fire('POST', '/api/tasks?dryRun=1', 500, 340);
    expect(errorLogs).toHaveLength(2);
    // Same message…
    expect(errorLogs[0].message).toBe('POST /api/tasks → 500');
    expect(errorLogs[1].message).toBe(errorLogs[0].message);
    // …and, through the bridge's REAL fingerprint rule, the same dedup identity —
    // so the second folds into the first instead of opening a second card.
    // (`status` used to ride errorHandler's meta only, and it IS in the dedup
    // allowlist, so the two hashed differently and produced two rows.)
    expect(dedupFingerprintForTest(errorLogs[1] as never))
      .toBe(dedupFingerprintForTest(errorLogs[0] as never));
  });

  it('errorHandler keys a 5xx and carries the exception message as context', () => {
    fireThrown('PUT', '/api/tasks/1784686852150/phase', new Error('phase not allowed'));
    expect(errorLogs[0].message).toBe('PUT /api/tasks/:id/phase → 500');
    expect(errorLogs[0].meta?.recoveryKey).toBe('route:PUT /api/tasks/:id/phase');
    // `detail`, not `message` (which the log writer would spread over the line's
    // own message) and not `error` (in the bridge's dedup allowlist).
    expect(errorLogs[0].meta?.detail).toBe('phase not allowed');
    expect(errorLogs[0].meta?.url).toBe('/api/tasks/1784686852150/phase');
  });

  it('errorHandler folds two DIFFERENT causes on one endpoint into one condition', () => {
    // One row that shows the latest cause, not a growing list. The endpoint is the
    // condition; which exception it threw today is the body.
    fireThrown('POST', '/api/tasks', new Error('sqlite is locked'));
    fireThrown('POST', '/api/tasks', new Error('disk quota exceeded'));
    expect(dedupFingerprintForTest(errorLogs[1] as never))
      .toBe(dedupFingerprintForTest(errorLogs[0] as never));
  });

  it('a thrown 4xx is a client problem: warn, no key, no stack, never a card', () => {
    // The live feed's `POST /api/browser-logs → 400 ×11` came from here: the
    // body parser threw a 400 and this handler logged it at error.
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    try {
      const err = Object.assign(new Error('bad request'), { status: 400 });
      fireThrown('POST', '/api/tasks', err);
      expect(errorLogs).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toBe('POST /api/tasks → 400');
      const meta = warn.mock.calls[0][1] as Record<string, unknown>;
      expect(meta.recoveryKey).toBeUndefined();
      expect(meta.stack).toBeUndefined();
      expect(meta.detail).toBe('bad request');
    } finally {
      warn.mockRestore();
    }
  });

  it('a client that hung up mid-body (request aborted) is not even a warning', () => {
    // raw-body's createError(400, 'request aborted', { type: 'request.aborted' }):
    // the client is gone, nobody is owed an answer.
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(log.web, 'debug').mockImplementation(() => {});
    try {
      const err = Object.assign(new Error('request aborted'), { status: 400, type: 'request.aborted' });
      fireThrown('POST', '/api/browser-logs', err);
      expect(errorLogs).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledTimes(1);
      expect((debug.mock.calls[0][1] as Record<string, unknown>).type).toBe('request.aborted');
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });
});

describe('recovery edge on a healthy response', () => {
  it('500 then 200 on the same route publishes the recovery ONCE', () => {
    fire('GET', '/api/ui-prefs?keys=a', 500);
    expect(recoveries).toEqual([]);

    fire('GET', '/api/ui-prefs?keys=b', 200);
    expect(recoveries).toEqual([['route:GET /api/ui-prefs']]);

    // Steady healthy traffic afterwards must not keep signalling — each signal is
    // a locked read-modify-write of notifications.json.
    for (let i = 0; i < 100; i++) fire('GET', '/api/ui-prefs', 200);
    expect(recoveries).toHaveLength(1);
  });

  it('HOT PATH: a route that never failed never publishes anything', () => {
    for (let i = 0; i < 500; i++) fire('GET', `/api/tasks/${i}`, 200);
    expect(recoveries).toEqual([]);
  });

  it('SEEDED after a restart: a card from the previous process retires on the first healthy response', () => {
    // The memory is in-process. Without the seed, the 500 that made the card
    // happened in a process that is gone, so this 200 would find nothing failing
    // and publish nothing: the card outlived every deploy that way.
    seedFailingRoutes(['route:GET /api/sessions/:id/plan', 'session:abc', 'git']);
    fire('GET', '/api/sessions/aaaaaaaaaaaaaaaa/plan', 200);
    expect(recoveries).toEqual([['route:GET /api/sessions/:id/plan']]);
    // Once. And the non-route keys were not taken into the route memory.
    fire('GET', '/api/sessions/aaaaaaaaaaaaaaaa/plan', 200);
    expect(recoveries).toHaveLength(1);
  });

  it('a 4xx counts as recovered — the endpoint is reachable and reasoning again', () => {
    fire('POST', '/api/sessions/start-quick', 500);
    fire('POST', '/api/sessions/start-quick', 400);
    expect(recoveries).toEqual([['route:POST /api/sessions/start-quick']]);
  });

  it('does NOT recover a DIFFERENT route or a different method', () => {
    fire('GET', '/api/ui-prefs', 500);
    fire('PUT', '/api/ui-prefs', 200);          // same path, other method
    fire('GET', '/api/tasks', 200);             // other path
    expect(recoveries).toEqual([]);
    fire('GET', '/api/ui-prefs', 200);
    expect(recoveries).toEqual([['route:GET /api/ui-prefs']]);
  });

  it('recovers per-route when several are failing', () => {
    fire('GET', '/api/ui-prefs', 500);
    fire('PUT', '/api/ui-prefs', 500);
    fire('PUT', '/api/ui-prefs', 200);
    expect(recoveries).toEqual([['route:PUT /api/ui-prefs']]);
    fire('GET', '/api/ui-prefs', 200);
    expect(recoveries).toEqual([
      ['route:PUT /api/ui-prefs'],
      ['route:GET /api/ui-prefs'],
    ]);
  });

  it('re-arms: fail → recover → fail → recover', () => {
    for (let episode = 0; episode < 3; episode++) {
      fire('GET', '/api/flappy', 500);
      fire('GET', '/api/flappy', 200);
    }
    expect(recoveries).toHaveLength(3);
  });

  it('matches an entity-id request against the route that failed', () => {
    // The failure and the success are almost never the same entity, so the key
    // must collapse ids for the edge to be detected at all.
    fire('GET', '/api/sessions/aaaaaaaaaaaaaaaa/history?tail=400', 500);
    fire('GET', '/api/sessions/bbbbbbbbbbbbbbbb/history', 200);
    expect(recoveries).toEqual([['route:GET /api/sessions/:id/history']]);
  });

  it('with no publisher wired, a healthy response is a harmless no-op', () => {
    setRouteRecoveryPublisher(null);
    fire('GET', '/api/ui-prefs', 500);
    expect(() => fire('GET', '/api/ui-prefs', 200)).not.toThrow();
  });

  it('setRouteRecoveryPublisher clears the failing memory (a fresh server saw nothing)', () => {
    // Tests start several in-process servers; a leftover "failing" entry would make
    // the NEW server's first healthy response fire a recovery for a condition it
    // never observed.
    fire('GET', '/api/ui-prefs', 500);
    setRouteRecoveryPublisher((keys) => { recoveries.push(keys); });
    fire('GET', '/api/ui-prefs', 200);
    expect(recoveries).toEqual([]);
  });
});

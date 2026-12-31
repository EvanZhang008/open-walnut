/**
 * E2E tests for /api/calendar — real HTTP through startServer with a mock
 * CalendarSource injected via _setCalendarServiceForTest (only the EventKit
 * helper is mocked; service cache/write-through/bus wiring is real).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin'; });
import { vi } from 'vitest';
import fs from 'node:fs/promises';
import type { Server as HttpServer } from 'node:http';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME } from '../../../src/constants.js';
import { bus, EventNames, type BusEvent } from '../../../src/core/event-bus.js';
import { getConfig, updatePluginConfig } from '../../../src/core/config-manager.js';
import { CalendarService, _setCalendarServiceForTest, getCalendarService as getCalendarServiceForTest } from '../../../src/integrations/calendar/service.js';
import { CalendarHelperError } from '../../../src/core/calendar/sources/eventkit.js';
import { createMockCalendarSource, type MockCalendarState } from '../../helpers/mock-calendar-source.js';
import { startServer, stopServer } from '../../../src/web/server.js';

let server: HttpServer;
let port: number;
let state: MockCalendarState;
let busEvents: BusEvent[] = [];

function apiUrl(p: string): string {
  return `http://localhost:${port}${p}`;
}

function resetService(): CalendarService {
  const mock = createMockCalendarSource();
  state = mock.state;
  const service = new CalendarService(mock.source);
  _setCalendarServiceForTest(service);
  return service;
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  resetService(); // in place before startServer's getCalendarService().init()
  server = await startServer({ port: 0, dev: true });
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
  bus.subscribe('calendar-api-test', (e) => { busEvents.push(e); }, { global: true, interest: ['calendar:'] });
});

afterAll(async () => {
  bus.unsubscribe('calendar-api-test');
  _setCalendarServiceForTest(null);
  await stopServer();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

beforeEach(async () => {
  // Config outlives a service instance: every case starts with no single event hidden.
  await updatePluginConfig('calendar', { hidden_event_ids: [] });
  resetService();
  busEvents = [];
});

interface EventShape {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendarId: string;
  readonly?: boolean;
  status?: string;
  selfStatus?: string;
  hidden?: boolean;
}

describe('GET /api/calendar/events', () => {
  it('returns events overlapping the range only, with source status', async () => {
    const res = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    expect(res.status).toBe(200);
    const body = await res.json() as { events: EventShape[]; sources: { id: string; available: boolean }[] };
    const ids = body.events.map((e) => e.id).sort();
    // ev-outside (8/12) excluded; ev-canceled/ev-declined are in range and stay
    // in the payload — they are marked, not dropped.
    expect(ids).toEqual([
      'ev-canceled', 'ev-declined', 'ev-garden#1770000000', 'ev-holiday', 'ev-standup',
    ]);
    expect(body.sources[0]).toMatchObject({ id: 'eventkit', available: true, enabled: true });
    // tz-less local ISO contract
    for (const e of body.events) {
      expect(e.start).toMatch(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2})?$/);
    }
  });

  it('marks cancelled and declined events instead of dropping or hiding them', async () => {
    const res = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const body = await res.json() as { events: EventShape[] };
    const canceled = body.events.find((e) => e.id === 'ev-canceled');
    expect(canceled?.status).toBe('canceled');
    expect(canceled?.selfStatus).toBe('accepted');
    const declined = body.events.find((e) => e.id === 'ev-declined');
    expect(declined?.status).toBe('confirmed');
    expect(declined?.selfStatus).toBe('declined');
    // A plain personal event carries neither key rather than a bogus default.
    const standup = body.events.find((e) => e.id === 'ev-standup');
    expect(standup?.status).toBeUndefined();
    expect(standup?.selfStatus).toBeUndefined();
  });

  it('serves a repeat read from cache but re-fetches when fresh=1 is asked for', async () => {
    const url = '/api/calendar/events?from=2026-08-03&to=2026-08-09';
    await fetch(apiUrl(url));
    const afterFirst = state.calls.filter((c) => c.method === 'listEvents').length;
    expect(afterFirst).toBe(1);

    await fetch(apiUrl(url)); // inside the read TTL → no new source call
    expect(state.calls.filter((c) => c.method === 'listEvents')).toHaveLength(afterFirst);

    // Something changes behind Walnut's back (a meeting cancelled in Exchange).
    state.events = state.events.filter((e) => e.id !== 'ev-standup');
    const stale = await fetch(apiUrl(url)).then((r) => r.json()) as { events: EventShape[] };
    expect(stale.events.some((e) => e.id === 'ev-standup')).toBe(true); // still cached

    const fresh = await fetch(apiUrl(`${url}&fresh=1`)).then((r) => r.json()) as { events: EventShape[] };
    expect(fresh.events.some((e) => e.id === 'ev-standup')).toBe(false);
    expect(state.calls.filter((c) => c.method === 'listEvents').length).toBe(afterFirst + 1);
  });

  it('collapses concurrent reads of one window onto a single source fetch', async () => {
    const url = '/api/calendar/events?from=2026-08-03&to=2026-08-09';
    await Promise.all([fetch(apiUrl(url)), fetch(apiUrl(url)), fetch(apiUrl(url))]);
    expect(state.calls.filter((c) => c.method === 'listEvents')).toHaveLength(1);
  });

  it('asks the source to pull from remote accounts on an explicit refresh', async () => {
    await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09')); // prime a window
    state.calls.length = 0;
    await fetch(apiUrl('/api/calendar/refresh'), { method: 'POST' });
    const refreshCall = state.calls.find((c) => c.method === 'listEvents');
    expect(refreshCall?.args[2]).toEqual({ refresh: true });
  });

  it('rejects bad ranges with 400', async () => {
    for (const q of ['from=2026-08-09&to=2026-08-03', 'from=aug-3&to=2026-08-09', 'to=2026-08-09']) {
      const res = await fetch(apiUrl(`/api/calendar/events?${q}`));
      expect(res.status).toBe(400);
    }
  });

  it('degrades to empty events (not an error) when the source fails', async () => {
    state.failWith = new CalendarHelperError('Calendar access denied.', 'permission-denied');
    const res = await fetch(apiUrl('/api/calendar/events?from=2026-09-01&to=2026-09-07'));
    expect(res.status).toBe(200);
    const body = await res.json() as { events: unknown[]; sources: { available: boolean; reason?: string }[] };
    expect(body.events).toEqual([]);
    expect(body.sources[0].available).toBe(false);
    expect(body.sources[0].reason).toBe('permission-denied');
  });
});

describe('GET /api/calendar/sources', () => {
  it('lists calendars with readonly flags', async () => {
    const res = await fetch(apiUrl('/api/calendar/sources'));
    expect(res.status).toBe(200);
    const body = await res.json() as { calendars: { id: string; readonly: boolean }[] };
    expect(body.calendars).toHaveLength(3);
    expect(body.calendars.find((c) => c.id === 'cal-holidays')?.readonly).toBe(true);
  });
});

describe('PATCH /api/calendar/events/:id', () => {
  it('moves an event and write-through makes the next read see it', async () => {
    const res = await fetch(apiUrl('/api/calendar/events/ev-standup'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-04T14:00:00', end: '2026-08-04T14:30:00' }),
    });
    expect(res.status).toBe(200);
    const { event } = await res.json() as { event: EventShape };
    expect(event.start).toBe('2026-08-04T14:00:00');

    const read = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const body = await read.json() as { events: EventShape[] };
    expect(body.events.find((e) => e.id === 'ev-standup')?.start).toBe('2026-08-04T14:00:00');
  });

  it('resolves URL-encoded recurring-occurrence ids (# in id)', async () => {
    const res = await fetch(apiUrl(`/api/calendar/events/${encodeURIComponent('ev-garden#1770000000')}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-05T19:00:00', end: '2026-08-05T20:00:00' }),
    });
    expect(res.status).toBe(200);
    expect(state.calls.some((c) => c.method === 'updateEvent' && c.args[0] === 'ev-garden#1770000000')).toBe(true);
  });

  it('emits calendar:updated to web-ui after a write', async () => {
    await fetch(apiUrl('/api/calendar/events/ev-standup'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-04T10:00:00', end: '2026-08-04T10:30:00' }),
    });
    // async bus delivery
    await vi.waitFor(() => {
      const updated = busEvents.filter((e) => e.name === EventNames.CALENDAR_UPDATED);
      expect(updated.length).toBeGreaterThan(0);
      expect(updated[0].destinations).toContain('web-ui');
    }, { timeout: 10_000, interval: 10 });
  });

  it('maps readonly → 409, unknown id → 404, bad dates → 400', async () => {
    const readonly = await fetch(apiUrl('/api/calendar/events/ev-holiday'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-08', end: '2026-08-08' }),
    });
    expect(readonly.status).toBe(409);

    const missing = await fetch(apiUrl('/api/calendar/events/ev-nope'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-08T10:00:00', end: '2026-08-08T11:00:00' }),
    });
    expect(missing.status).toBe(404);

    const badDates = await fetch(apiUrl('/api/calendar/events/ev-standup'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-04T10:00:00Z', end: '2026-08-04T11:00:00' }),
    });
    expect(badDates.status).toBe(400); // tz suffix rejected
  });
});

describe('POST /api/calendar/events + DELETE', () => {
  it('creates on a writable calendar and the event shows up in reads', async () => {
    const res = await fetch(apiUrl('/api/calendar/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        calendarId: 'cal-work',
        title: 'Design review',
        start: '2026-08-06T15:00:00',
        end: '2026-08-06T16:00:00',
      }),
    });
    expect(res.status).toBe(201);
    const { event } = await res.json() as { event: EventShape };
    expect(event.title).toBe('Design review');
    expect(event.calendarId).toBe('cal-work');

    const read = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const body = await read.json() as { events: EventShape[] };
    expect(body.events.some((e) => e.id === event.id)).toBe(true);

    const del = await fetch(apiUrl(`/api/calendar/events/${event.id}`), { method: 'DELETE' });
    expect(del.status).toBe(200);
    const read2 = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const body2 = await read2.json() as { events: EventShape[] };
    expect(body2.events.some((e) => e.id === event.id)).toBe(false);
  });

  it('a 404 delete does NOT latch the source unavailable', async () => {
    // Regression: trackErrors stored the benign not-found as lastError, so a
    // double-delete (two tabs, stale chip) flipped available:false and
    // silently removed the Event tab + "New event…" until a manual refresh.
    const created = await fetch(apiUrl('/api/calendar/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        calendarId: 'cal-work',
        title: 'Double delete',
        start: '2026-08-06T10:00:00',
        end: '2026-08-06T10:30:00',
      }),
    });
    const { event } = await created.json() as { event: EventShape };
    expect((await fetch(apiUrl(`/api/calendar/events/${event.id}`), { method: 'DELETE' })).status).toBe(200);
    expect((await fetch(apiUrl(`/api/calendar/events/${event.id}`), { method: 'DELETE' })).status).toBe(404);

    const res = await fetch(apiUrl('/api/calendar/sources'));
    const { sources } = await res.json() as { sources: { available: boolean }[] };
    expect(sources[0].available).toBe(true);
  });

  it('refuses a relayed human confirmation before the source can open a dialog', async () => {
    const event = state.events.find((e) => e.id === 'ev-standup')!;
    Object.assign(event, { walnutCreated: false, hasAttendees: true, recurring: true });
    for (const method of ['DELETE', 'PATCH']) {
      const res = await fetch(apiUrl(`/api/calendar/events/ev-standup${method === 'DELETE' ? '?human_confirm=1' : ''}`), {
        method, headers: { 'Content-Type': 'application/json', 'x-walnut-origin': 'remote-http' },
        ...(method === 'PATCH' ? { body: JSON.stringify({ start: event.start, end: event.end, human_confirm: true }) } : {}),
      });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toContain('on the Mac');
    }
    expect(state.calls).toEqual([]);
  });

  it('rejects creates on read-only calendars (409) and incomplete bodies (400)', async () => {
    const readonly = await fetch(apiUrl('/api/calendar/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ calendarId: 'cal-holidays', title: 'X', start: '2026-08-07', end: '2026-08-07' }),
    });
    expect(readonly.status).toBe(409);

    const missing = await fetch(apiUrl('/api/calendar/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'no calendar', start: '2026-08-07T10:00:00' }),
    });
    expect(missing.status).toBe(400);
  });
});

describe('PUT /api/calendar/sources/eventkit', () => {
  it('enabled:false makes reads return empty and status say disabled', async () => {
    const put = await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(put.status).toBe(200);
    const { sources } = await put.json() as { sources: { enabled: boolean; reason?: string }[] };
    expect(sources[0].enabled).toBe(false);
    expect(sources[0].reason).toBe('disabled');

    const read = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const body = await read.json() as { events: unknown[] };
    expect(body.events).toEqual([]);

    // restore for other tests (config persists across resetService)
    await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
  });

  it('rejects a non-array hidden_calendar_ids', async () => {
    const res = await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden_calendar_ids: 'cal-work' }),
    });
    expect(res.status).toBe(400);
  });

  it('hiding a calendar filters its events from reads without a refetch, and unhiding restores them', async () => {
    // Prime the cache, then hide — the filter must apply to the CACHED window.
    await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const put = await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden_calendar_ids: ['cal-work'] }),
    });
    expect(put.status).toBe(200);

    const hidden = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const hiddenBody = await hidden.json() as { events: EventShape[] };
    expect(hiddenBody.events.some((e) => e.calendarId === 'cal-work')).toBe(false);
    expect(hiddenBody.events.some((e) => e.calendarId === 'cal-home')).toBe(true);

    // /sources reflects the hidden flag
    const sources = await fetch(apiUrl('/api/calendar/sources'));
    const sourcesBody = await sources.json() as { calendars: { id: string; hidden: boolean }[] };
    expect(sourcesBody.calendars.find((c) => c.id === 'cal-work')?.hidden).toBe(true);

    // unhide → events come back (cache kept them)
    await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden_calendar_ids: [] }),
    });
    const restored = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const restoredBody = await restored.json() as { events: EventShape[] };
    expect(restoredBody.events.some((e) => e.calendarId === 'cal-work')).toBe(true);
  });

  it('visible_calendar_ids allowlist shows ONLY listed calendars; null clears it', async () => {
    await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09')); // prime cache
    const put = await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible_calendar_ids: ['cal-home'] }),
    });
    expect(put.status).toBe(200);

    // Only the allowlisted calendar's events survive — applies to the CACHED window.
    const allow = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const allowBody = await allow.json() as { events: EventShape[] };
    expect(allowBody.events.length).toBeGreaterThan(0);
    expect(allowBody.events.every((e) => e.calendarId === 'cal-home')).toBe(true);

    // /sources marks everything outside the allowlist hidden.
    const sources = await fetch(apiUrl('/api/calendar/sources'));
    const sourcesBody = await sources.json() as { calendars: { id: string; hidden: boolean }[] };
    expect(sourcesBody.calendars.find((c) => c.id === 'cal-work')?.hidden).toBe(true);
    expect(sourcesBody.calendars.find((c) => c.id === 'cal-home')?.hidden).toBe(false);

    // Denylist still applies ON TOP of the allowlist.
    await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden_calendar_ids: ['cal-home'] }),
    });
    const both = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const bothBody = await both.json() as { events: EventShape[] };
    expect(bothBody.events).toEqual([]);

    // null clears the allowlist; empty denylist restores everything.
    await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible_calendar_ids: null, hidden_calendar_ids: [] }),
    });
    const restored = await fetch(apiUrl('/api/calendar/events?from=2026-08-03&to=2026-08-09'));
    const restoredBody = await restored.json() as { events: EventShape[] };
    expect(restoredBody.events.some((e) => e.calendarId === 'cal-work')).toBe(true);
    expect(restoredBody.events.some((e) => e.calendarId === 'cal-home')).toBe(true);
  });

  it('rejects a non-array visible_calendar_ids', async () => {
    const res = await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible_calendar_ids: 'cal-home' }),
    });
    expect(res.status).toBe(400);
  });

  it('emits calendar:updated when visibility changes so open views refresh', async () => {
    await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden_calendar_ids: ['cal-home'] }),
    });
    await vi.waitFor(() => {
      expect(busEvents.some((e) => e.name === EventNames.CALENDAR_UPDATED)).toBe(true);
    }, { timeout: 10_000, interval: 10 });
    // restore
    await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden_calendar_ids: [] }),
    });
  });
});

describe('PATCH /api/calendar/events/:id/visibility', () => {
  const RANGE = 'from=2026-08-03&to=2026-08-09';
  const GARDEN_EVENT = 'ev-garden#1770000000';

  function setVisibility(id: string, body: unknown, base = '/api/calendar'): Promise<Response> {
    return fetch(apiUrl(`${base}/events/${encodeURIComponent(id)}/visibility`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  async function readEvents(query = ''): Promise<EventShape[]> {
    const res = await fetch(apiUrl(`/api/calendar/events?${RANGE}${query}`));
    expect(res.status).toBe(200);
    return ((await res.json()) as { events: EventShape[] }).events;
  }

  async function persistedHiddenIds(): Promise<unknown> {
    const config = (await getConfig()) as { plugins?: Record<string, Record<string, unknown>> };
    return config.plugins?.calendar?.hidden_event_ids;
  }

  function sourceWrites(): string[] {
    return state.calls
      .map((c) => c.method)
      .filter((m) => m === 'updateEvent' || m === 'deleteEvent' || m === 'createEvent');
  }

  it('hides a read-only occurrence id in Walnut only, include_hidden marks it, and show restores it', async () => {
    await readEvents(); // the rendered view is what loaded the id
    const res = await setVisibility('ev-holiday', { hidden: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: 'ev-holiday', hidden: true, changed: true });

    expect((await readEvents()).some((e) => e.id === 'ev-holiday')).toBe(false);
    for (const flag of ['1', 'true']) {
      const marked = (await readEvents(`&include_hidden=${flag}`)).filter((e) => e.hidden);
      expect(marked.map((e) => e.id)).toEqual(['ev-holiday']);
    }
    expect(await persistedHiddenIds()).toEqual(['ev-holiday']);

    // The recurring occurrence arrives percent-encoded and is matched exactly.
    expect((await setVisibility(GARDEN_EVENT, { hidden: true }, '/api/plugins/calendar')).status).toBe(200);
    expect((await readEvents()).some((e) => e.id === GARDEN_EVENT)).toBe(false);
    expect(await persistedHiddenIds()).toEqual(['ev-holiday', GARDEN_EVENT]);

    const shown = await setVisibility('ev-holiday', { hidden: false });
    expect(await shown.json()).toMatchObject({ id: 'ev-holiday', hidden: false, changed: true });
    expect((await readEvents()).some((e) => e.id === 'ev-holiday')).toBe(true);
    expect(await persistedHiddenIds()).toEqual([GARDEN_EVENT]);

    expect(sourceWrites()).toEqual([]);
    expect(state.events.some((e) => e.id === 'ev-holiday')).toBe(true);
  });

  it('announces calendar:updated so open views drop the event live', async () => {
    await readEvents();
    busEvents = [];
    await setVisibility('ev-standup', { hidden: true });
    await vi.waitFor(() => {
      expect(busEvents.some((e) => e.name === EventNames.CALENDAR_UPDATED)).toBe(true);
    }, { timeout: 10_000, interval: 10 });
  });

  it('a repeated hide changes nothing, and concurrent hides keep both ids', async () => {
    await readEvents();
    const [a, b] = await Promise.all([
      setVisibility('ev-standup', { hidden: true }),
      setVisibility('ev-canceled', { hidden: true }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const again = await setVisibility('ev-standup', { hidden: true });
    expect(await again.json()).toMatchObject({ changed: false });
    expect(((await persistedHiddenIds()) as string[]).slice().sort()).toEqual(['ev-canceled', 'ev-standup']);
  });

  it('a new service keeps the hidden set once it has read config', async () => {
    await readEvents();
    await setVisibility('ev-standup', { hidden: true });
    await fetch(apiUrl('/api/calendar/refresh'), { method: 'POST' });
    expect((await readEvents()).some((e) => e.id === 'ev-standup')).toBe(false);

    const fresh = resetService();
    await fresh.reloadConfig(); // activate's init() does this for the real instance
    expect((await readEvents()).some((e) => e.id === 'ev-standup')).toBe(false);
    expect((await readEvents('&include_hidden=1')).find((e) => e.id === 'ev-standup')?.hidden).toBe(true);
  });

  it('a hidden calendar stays filtered even with include_hidden', async () => {
    await readEvents();
    await setVisibility('ev-standup', { hidden: true });
    await fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hidden_calendar_ids: ['cal-home'] }),
    });
    try {
      const events = await readEvents('&include_hidden=1');
      expect(events.some((e) => e.calendarId === 'cal-home')).toBe(false);
      expect(events.some((e) => e.hidden && e.calendarId === 'cal-home')).toBe(false);
      expect(events.find((e) => e.id === 'ev-standup')?.hidden).toBe(true);
    } finally {
      await fetch(apiUrl('/api/calendar/sources/eventkit'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden_calendar_ids: [] }),
      });
    }
  });

  it('rejects a bad body, an empty id and a bad include_hidden with 400', async () => {
    await readEvents();
    for (const body of [{}, { hidden: 'true' }, { hidden: 1 }, { hidden: null }, '{not json']) {
      expect((await setVisibility('ev-standup', body)).status).toBe(400);
    }
    expect((await setVisibility(' ', { hidden: true })).status).toBe(400);
    expect((await fetch(apiUrl(`/api/calendar/events?${RANGE}&include_hidden=yes`))).status).toBe(400);
    expect(await persistedHiddenIds()).toEqual([]);
  });

  it('proves an uncached id with one exact read and 404s an id that is not there', async () => {
    // Nothing is cached: each id is proven by the source's read-by-id, never a window scan.
    expect((await setVisibility('ev-standup', { hidden: true })).status).toBe(200);
    for (const id of ['ev-nope', 'ev-nope#1770000000']) {
      const missing = await setVisibility(id, { hidden: true });
      expect(missing.status).toBe(404);
      expect((await missing.json()) as { code: string }).toMatchObject({ code: 'not-found' });
    }
    expect(state.calls.map((c) => [c.method, c.args[0]])).toEqual([
      ['getEvent', 'ev-standup'],
      ['getEvent', 'ev-nope'],
      ['getEvent', 'ev-nope#1770000000'],
    ]);
    expect(await persistedHiddenIds()).toEqual(['ev-standup']);

    // Showing accepts any persisted id, loaded or not.
    await updatePluginConfig('calendar', { hidden_event_ids: ['ev-gone'] });
    const shown = await setVisibility('ev-gone', { hidden: false });
    expect(shown.status).toBe(200);
    expect(await persistedHiddenIds()).toEqual([]);
  });

  it('does not reach the event-update route', async () => {
    await readEvents();
    await setVisibility('ev-standup', { hidden: true });
    expect(state.calls.some((c) => c.method === 'updateEvent')).toBe(false);
    // The plain PATCH still updates and is not mistaken for a visibility call.
    const moved = await fetch(apiUrl('/api/calendar/events/ev-standup'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-04T11:00:00', end: '2026-08-04T11:30:00' }),
    });
    expect(moved.status).toBe(200);
    expect(state.calls.filter((c) => c.method === 'updateEvent').map((c) => c.args[0])).toEqual(['ev-standup']);
  });
});

describe('default calendar over REST', () => {
  const put = (body: unknown) =>
    fetch(apiUrl('/api/calendar/sources/eventkit'), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  const post = (body: unknown) =>
    fetch(apiUrl('/api/calendar/events'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  const persistedDefault = async () =>
    ((await getConfig()) as { plugins?: Record<string, Record<string, unknown>> }).plugins?.calendar?.default_calendar_id;
  const slot = { title: 'Focus block', start: '2026-08-06T09:00:00', end: '2026-08-06T10:00:00' };

  afterEach(async () => {
    await updatePluginConfig('calendar', { default_calendar_id: '' });
  });

  it('PUT saves a writable default, GET /sources reports and marks it, and POST without a calendar uses it', async () => {
    const saved = await put({ default_calendar_id: 'cal-home' });
    expect(saved.status).toBe(200);
    expect(await persistedDefault()).toBe('cal-home');

    const sources = await (await fetch(apiUrl('/api/calendar/sources'))).json() as {
      calendars: { id: string; default?: boolean }[]; defaultCalendar: Record<string, unknown>;
    };
    expect(sources.defaultCalendar).toEqual({ id: 'cal-home', configuredId: 'cal-home', title: 'Home', account: 'iCloud' });
    expect(sources.calendars.filter((c) => c.default).map((c) => c.id)).toEqual(['cal-home']);

    const created = await post(slot);
    expect(created.status).toBe(201);
    expect(((await created.json()) as { event: EventShape }).event.calendarId).toBe('cal-home');
    // The tool's spelling works here too, and an explicit calendar beats the default.
    const snake = await post({ ...slot, calendar_id: 'cal-work' });
    expect(((await snake.json()) as { event: EventShape }).event.calendarId).toBe('cal-work');
    const camel = await post({ ...slot, calendarId: 'cal-work' });
    expect(((await camel.json()) as { event: EventShape }).event.calendarId).toBe('cal-work');
  });

  it('PUT refuses an unknown or read-only calendar and writes nothing; null clears it', async () => {
    await put({ default_calendar_id: 'cal-home' });
    for (const [body, pattern] of [
      [{ default_calendar_id: 'cal-nope' }, /not a calendar on this Mac/],
      [{ default_calendar_id: 'cal-holidays' }, /read-only/],
      [{ default_calendar_id: 42 }, /must be a calendar id string/],
      // A bad default rejects the whole body: the visibility change beside it is not half-applied.
      [{ default_calendar_id: 'cal-nope', hidden_calendar_ids: ['cal-work'] }, /not a calendar/],
    ] as const) {
      const res = await put(body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(pattern);
    }
    expect(await persistedDefault()).toBe('cal-home');
    const cfg = (await getConfig()) as { plugins?: Record<string, Record<string, unknown>> };
    expect(cfg.plugins?.calendar?.hidden_calendar_ids ?? []).not.toContain('cal-work');

    expect((await put({ default_calendar_id: null })).status).toBe(200);
    expect(await persistedDefault()).toBe('');
    const sources = await (await fetch(apiUrl('/api/calendar/sources'))).json() as { defaultCalendar: Record<string, unknown> };
    expect(sources.defaultCalendar).toEqual({ id: null, configuredId: null });
  });

  it('POST without a calendar and without a usable default is a 400 that says why, with nothing created', async () => {
    const none = await post(slot);
    expect(none.status).toBe(400);
    expect(((await none.json()) as { error: string }).error).toMatch(/No default calendar is set/);

    // A default that went read-only after it was saved (written straight to config, as macOS would change it).
    await updatePluginConfig('calendar', { default_calendar_id: 'cal-holidays' });
    await getCalendarServiceForTest().reloadConfig();
    const ro = await post(slot);
    expect(ro.status).toBe(400);
    expect(((await ro.json()) as { error: string }).error).toMatch(/read-only/);
    const sources = await (await fetch(apiUrl('/api/calendar/sources'))).json() as { defaultCalendar: { id: unknown; warning?: string } };
    expect(sources.defaultCalendar.id).toBeNull();
    expect(sources.defaultCalendar.warning).toMatch(/read-only.*Settings → Calendar Accounts/);
    expect(state.calls.filter((c) => c.method === 'createEvent')).toEqual([]);
  });

  it('PATCH keeps an event on its own calendar even when the body names another', async () => {
    await put({ default_calendar_id: 'cal-home' });
    const res = await fetch(apiUrl('/api/calendar/events/ev-standup'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: '2026-08-04T14:00:00', end: '2026-08-04T14:30:00', calendarId: 'cal-home' }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { event: EventShape }).event.calendarId).toBe('cal-work');
    expect(state.calls.filter((c) => c.method === 'createEvent' || c.method === 'deleteEvent')).toEqual([]);
  });
});

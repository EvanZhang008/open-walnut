/**
 * A time's words are written once per instant (src/core/time-words.ts `written`): every thread card,
 * task row and hover title writes the same few times again on every draw, and the engine's date
 * formatting builds a new formatter on each call.
 *
 * 2026-12-11, his data on a dev copy: 2 minutes of the Org page under live traffic spent 6.9 s in
 * clockTime, fullTime and dayDate (CardBoxRow's foot and title, ThreadCard, SectionCard's title).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clockTime, dayDate, fullTime, pointInTime } from '../../web/src/utils/time';

const ZONE_WAS = process.env.TZ;
afterEach(() => {
  vi.restoreAllMocks();
  if (ZONE_WAS === undefined) delete process.env.TZ;
  else process.env.TZ = ZONE_WAS;
});

describe('time words written once per instant', () => {
  it('asks the engine once for a time drawn again', () => {
    const time = vi.spyOn(Date.prototype, 'toLocaleTimeString');
    const date = vi.spyOn(Date.prototype, 'toLocaleDateString');
    const at = '2026-12-09T21:40:12.000Z';
    const first = [clockTime(at), clockTime(at, { seconds: true }), fullTime(at), dayDate(at, { now: Date.parse('2026-12-11T12:00:00Z') })];
    const asked = time.mock.calls.length + date.mock.calls.length;
    expect(asked).toBeGreaterThan(0);
    for (let i = 0; i < 50; i++) {
      expect([clockTime(at), clockTime(at, { seconds: true }), fullTime(at), dayDate(at, { now: Date.parse('2026-12-11T12:00:00Z') })]).toEqual(first);
      pointInTime(at, { now: Date.parse('2026-12-11T12:00:00Z') });
    }
    expect(time.mock.calls.length + date.mock.calls.length, 'engine calls for the same instants drawn 50 more times').toBe(asked);
  });

  it('keeps each form apart: seconds, the year, the weekday', () => {
    const at = new Date(2025, 10, 20, 21, 40, 12);
    expect(clockTime(at)).toBe('9:40 PM');
    expect(clockTime(at, { seconds: true })).toBe('9:40:12 PM');
    expect(dayDate(at, { now: new Date(2025, 11, 1).getTime() })).toBe('Nov 20');
    expect(dayDate(at, { now: new Date(2026, 11, 1).getTime() })).toBe('Nov 20, 2025');
    expect(fullTime(at)).toBe('Thu, Nov 20, 2025, 9:40 PM');
  });

  it('writes the time again in a new time zone', () => {
    const at = '2026-12-09T21:40:00.000Z';
    process.env.TZ = 'UTC';
    expect(clockTime(at)).toBe('9:40 PM');
    expect(fullTime(at)).toBe('Wed, Dec 9, 2026, 9:40 PM');
    process.env.TZ = 'America/Los_Angeles';
    expect(clockTime(at)).toBe('1:40 PM');
    expect(fullTime(at)).toBe('Wed, Dec 9, 2026, 1:40 PM');
    process.env.TZ = 'Asia/Tokyo';
    expect(clockTime(at)).toBe('6:40 AM');
    expect(fullTime(at)).toBe('Thu, Dec 10, 2026, 6:40 AM');
  });
});

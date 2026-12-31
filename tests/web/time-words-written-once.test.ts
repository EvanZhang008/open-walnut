/**
 * A time's words are put together by hand (src/core/time-words.ts), never by the engine's date
 * formatting, which builds a new formatter on each call: every thread card, task row and hover title
 * writes a few times on every draw.
 *
 * A page that redraws under live traffic calls clockTime, fullTime and dayDate often enough for the
 * engine's formatters to take seconds of its time. Keeping the words per instant is not enough: when
 * a Board opens, each of its times is new to the page, so the first write must be cheap too.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clockTime, dayDate, fullTime, pointInTime } from '../../web/src/utils/time';

const ZONE_WAS = process.env.TZ;
afterEach(() => {
  vi.restoreAllMocks();
  if (ZONE_WAS === undefined) delete process.env.TZ;
  else process.env.TZ = ZONE_WAS;
});

describe('time words written without the engine\'s date formatting', () => {
  it('never asks the engine, for a time new to the page or drawn again', () => {
    const asked = [
      vi.spyOn(Date.prototype, 'toLocaleTimeString'), vi.spyOn(Date.prototype, 'toLocaleDateString'),
      vi.spyOn(Date.prototype, 'toLocaleString'), vi.spyOn(Intl, 'DateTimeFormat'),
    ];
    const now = Date.parse('2026-12-11T12:00:00Z');
    for (let i = 0; i < 50; i++) {
      const at = Date.parse('2026-12-09T21:40:12.000Z') + (i % 25) * 3_600_000;
      expect([clockTime(at), clockTime(at, { seconds: true }), fullTime(at), dayDate(at, { now }), pointInTime(at, { now })]).not.toContain('');
    }
    expect(asked.map((s) => s.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it('writes the words the engine writes, for every month, weekday, hour and a clock change', () => {
    const plain = (s: string) => s.replace(/[\u202f\u00a0]/g, ' ');
    for (const zone of ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Auckland']) {
      process.env.TZ = zone;
      // 700 steps of 13 h 7 min 11 s from early 2025: over a year, each hour and both clock changes.
      for (let i = 0; i < 700; i++) {
        const d = new Date(Date.UTC(2025, 0, 1) + i * 47_231_000);
        const said = `${zone} ${d.toISOString()}`;
        expect(clockTime(d), said).toBe(plain(d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })));
        expect(clockTime(d, { seconds: true }), said).toBe(plain(d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })));
        expect(dayDate(d, { dated: true, now: d.getTime() }), said).toBe(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
        expect(dayDate(d, { dated: true, now: Date.UTC(2030, 5, 1) }), said).toBe(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));
        expect(fullTime(d), said).toBe(`${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}, ${clockTime(d)}`);
      }
    }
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

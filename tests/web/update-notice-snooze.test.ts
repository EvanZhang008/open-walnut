/**
 * The update notice's ×: 30 minutes of quiet whatever lands, then only a newer update.
 */
import { describe, expect, it } from 'vitest';
import { isSnoozed, parseSnooze, pickNoticeLine, SNOOZE_MS } from '@/components/common/update-notice-snooze';

const T = 1_800_000_000_000;

describe('update notice snooze', () => {
  it('hides every update while the 30 minutes run', () => {
    const s = { identity: 'web:a', until: T + SNOOZE_MS };
    expect(isSnoozed(s, 'web:a', T)).toBe(true);
    expect(isSnoozed(s, 'web:b', T + SNOOZE_MS - 1)).toBe(true);
    expect(isSnoozed(s, 'app:1:2:3', T + 60_000)).toBe(true);
  });

  it('hides them from the press on, read on the minute clock, which stands behind it', () => {
    const s = { identity: 'web:a', until: T + SNOOZE_MS };
    for (const behind of [1, 59_999, 3 * 60_000]) expect(isSnoozed(s, 'web:b', T - behind), `${behind} ms behind`).toBe(true);
  });

  it('after them shows a newer update and keeps the dismissed one hidden', () => {
    const s = { identity: 'web:a', until: T + SNOOZE_MS };
    expect(isSnoozed(s, 'web:b', T + SNOOZE_MS)).toBe(false);
    expect(isSnoozed(s, 'web:a', T + SNOOZE_MS * 10)).toBe(true);
  });

  it('nothing dismissed hides nothing', () => {
    expect(isSnoozed(null, 'web:a', T)).toBe(false);
  });

  it('a clock set back far past the snooze does not hide a newer update for days', () => {
    const s = { identity: 'web:a', until: T + SNOOZE_MS };
    expect(isSnoozed(s, 'web:b', T - 3 * 86_400_000)).toBe(false);
    expect(isSnoozed(s, 'web:a', T - 3 * 86_400_000)).toBe(true);
  });

  describe('which line shows', () => {
    const app = { kind: 'app', identity: 'app:1' };
    const web = { kind: 'web', identity: 'bundle-b' };
    const later = { identity: 'app:1', until: T + SNOOZE_MS };

    it('the heaviest line, while nothing is put off', () => {
      expect(pickNoticeLine([app, web], null, T)).toBe(app);
      expect(pickNoticeLine([], null, T)).toBeNull();
    });

    it('an app update put off does not hide a newer build of the page that lands after it', () => {
      expect(pickNoticeLine([app, web], later, T + SNOOZE_MS)).toBe(web);
      expect(isSnoozed(later, web.identity, T + SNOOZE_MS)).toBe(false);
      // The app update alone stays put off.
      const alone = pickNoticeLine([app], later, T + SNOOZE_MS * 10);
      expect(alone).toBe(app);
      expect(isSnoozed(later, alone!.identity, T + SNOOZE_MS * 10)).toBe(true);
    });

    it('while the 30 minutes run nothing shows, whatever lands', () => {
      const picked = pickNoticeLine([app, web], later, T + 60_000);
      expect(picked).toBe(app);
      expect(isSnoozed(later, picked!.identity, T + 60_000)).toBe(true);
    });

    it('a line under way keeps its place, put off or not', () => {
      expect(pickNoticeLine([{ ...app, pending: true }, web], later, T + SNOOZE_MS)?.kind).toBe('app');
    });
  });

  it('reads only a well-formed record', () => {
    expect(parseSnooze(null)).toBeNull();
    expect(parseSnooze('not json')).toBeNull();
    expect(parseSnooze('{"identity":"x"}')).toBeNull();
    expect(parseSnooze('{"identity":"x","until":"soon"}')).toBeNull();
    expect(parseSnooze(JSON.stringify({ identity: 'x', until: T }))).toEqual({ identity: 'x', until: T });
  });
});

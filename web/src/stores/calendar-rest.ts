/**
 * Where the calendar plugin stands, for the calendar's writes and reads outside React (experiment
 * plugin_backend_on_host; the plugin's "Runs on" view, the same one the page shows:
 * hooks/usePluginRunsOn.ts). Off, or while it answers: nothing rests and nothing waits.
 */
import { lastPluginRunsOn, peekPluginRunsOn, subscribePluginRunsOn } from '@/hooks/usePluginRunsOn';
import type { RunsOnView } from '@/api/plugin-runs-on';

/**
 * Why a calendar write cannot go now, or null: the machine the calendar plugin runs on is away and
 * nothing runs it meanwhile. Every calendar write asks it first (the store's writes, an Undo or a
 * Redo), so a write no view rested (a key reached some other way) is never sent to a machine that
 * cannot take it.
 */
export function calendarRestsWhy(): string | null {
  return peekPluginRunsOn('calendar')?.away?.needs ?? null;
}

/**
 * Nothing runs the calendar plugin now (its machine away, and this server does not run it meanwhile:
 * a boot hold, a sign-in hold). Hiding an event or a calendar is Walnut's own setting, never the
 * source's: it never rests. While nothing can take it, it is kept in this browser by its id and goes
 * once something runs the plugin (2026-11-30 review, blocker 2); while this server runs it meanwhile
 * (away.settingsSave), it saves at once.
 */
export function calendarSettingsWait(): boolean {
  const away = peekPluginRunsOn('calendar')?.away;
  return !!away && away.settingsSave !== true;
}

/** A change of where the calendar stands: `back`, its machine answers again; `runs`, something runs it again. */
export interface CalendarStandChange { back: boolean; runs: boolean }

interface Stand { away: boolean; wait: boolean }
const standOf = (view: RunsOnView | null): Stand => ({ away: !!view?.away, wait: !!view?.away && view.away.settingsSave !== true });
// Told against the last view read, mounted or not: one read while no view was mounted (a page between
// two others) must never be taken for "it answers" (2026-11-30: a hide waited past the boot hold).
const standNow = (): Stand => standOf(lastPluginRunsOn('calendar'));
const listeners = new Set<(change: CalendarStandChange) => void>();
let last: Stand | null = null;
let unsubscribe: (() => void) | null = null;

/** `fn` each time the calendar's machine comes back or something runs the plugin again. */
export function onCalendarStands(fn: (change: CalendarStandChange) => void): () => void {
  listeners.add(fn);
  if (!unsubscribe) {
    last = standNow();
    unsubscribe = subscribePluginRunsOn('calendar', () => {
      const now = standNow();
      const was = last ?? now;
      last = now;
      const change = { back: was.away && !now.away, runs: was.wait && !now.wait };
      if (change.back || change.runs) for (const f of [...listeners]) f(change);
    });
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && unsubscribe) { unsubscribe(); unsubscribe = null; last = null; }
  };
}

/** Tests only: forget every listener and what was last seen. */
export function __resetCalendarStandsForTest(): void {
  listeners.clear();
  unsubscribe?.();
  unsubscribe = null;
  last = null;
}

/**
 * Null when a hide can go now; else resolves once something runs the calendar plugin again: the hide
 * waits in this browser by its id, shown, and is never refused (calendarSettingsWait).
 */
export function whenCalendarTakesSettings(): Promise<void> | null {
  if (!calendarSettingsWait()) return null;
  return new Promise((resolve) => {
    const off = onCalendarStands(({ runs }) => { if (runs) { off(); resolve(); } });
  });
}

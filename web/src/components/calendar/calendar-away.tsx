/**
 * The calendar while the machine its plugin runs on is away (experiment `plugin_backend_on_host`,
 * the plugin's "Runs on" view, hooks/usePluginRunsOn.ts). Away means nothing runs the plugin now
 * (this machine lacks what it needs), so every calendar write reaches only that machine. One rule
 * for every calendar surface (the page, the homepage's Agenda, the event popover, the menus, the
 * quick create, its settings): what was read still shows, the tasks on the grid still work, and
 * every write that needs the machine (a new event, a move, a resize, a copy, a save, a delete, a
 * mail calendar added or removed, a sign-in, an Undo or Redo of any of them) rests and says why on
 * hover, on keyboard focus and to a screen reader. Hiding an event or a calendar is Walnut's own
 * setting, never the source's: it keeps working while this server runs the plugin meanwhile, and
 * rests only when nothing runs it (hidingRests). The status is the standard one, a dot and one
 * sentence (NoticeStatus), never the yellow box of a fault the person must fix (CalendarAlert).
 * It all goes by itself once the machine answers again: the view is read every 10 s.
 */
import { useEffect, useId, type ReactNode } from 'react';
import type { CalendarSourceStatus } from '@/api/calendar';
import { installHoverTip } from '@/components/common/hover-tip';
import { UnavailableState } from '@/components/common/EmptyState';
import { usePluginRunsOn } from '@/hooks/usePluginRunsOn';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { clockTime, dayDate, pointInTime } from '@/utils/time';
import '@/styles/notice-card.css';
import './calendar-away.css';

export interface CalendarAway {
  /** The machine's name. */
  label: string;
  /** "Home Mac is not answering." */
  words: string;
  /** Why a write rests: "Needs Home Mac, which is not answering". */
  needs: string;
  /** Walnut's own settings for it (hiding an event or a calendar) still save: this server runs the
      plugin meanwhile, though it reads nothing (runs-on-view.ts away.settingsSave). */
  settingsSave: boolean;
}

/** Hiding an event or a calendar rests too: nothing runs the plugin to save it. */
export function hidingRests(away: CalendarAway | null): boolean {
  return !!away && !away.settingsSave;
}

/** The calendar plugin's machine is away now, or null (the experiment off, or it answers). */
export function useCalendarAway(): CalendarAway | null {
  const away = usePluginRunsOn('calendar')?.away ?? null;
  // Every resting control says why through the one hover tip.
  useEffect(() => { if (away) installHoverTip(); }, [away]);
  return away ? { label: away.label, words: away.words, needs: away.needs, settingsSave: away.settingsSave === true } : null;
}

/**
 * A key of the calendar's own that rests while its machine is away: the props a SettingsButton
 * spreads last (focusable but not pressable, its reason on hover and focus and read with it), and the
 * hidden line the reason is read from. Nothing while it answers.
 */
export function useCalendarRestKey(): { keyProps: Record<string, unknown>; reason: ReactNode } {
  const away = useCalendarAway();
  const id = useId();
  if (!away) return { keyProps: {}, reason: null };
  return {
    keyProps: { disabled: true, holdFocus: true, 'data-hover-tip': away.needs, 'data-hover-tip-side': 'below', 'aria-describedby': id },
    reason: <span id={id} hidden>{away.needs}</span>,
  };
}

/** When the events shown were read: the newest read of a calendar source, or null. */
export function eventsReadAt(sources: readonly CalendarSourceStatus[]): string | null {
  let best: string | null = null;
  for (const s of sources) if (s.lastRefresh && (!best || Date.parse(s.lastRefresh) > Date.parse(best))) best = s.lastRefresh;
  return best;
}

/** "8:02 AM" today, "Nov 20, 8:02 AM" on another day. */
function readWhen(at: string, now = Date.now()): string {
  return dayDate(at, { now }) === 'today' ? clockTime(at) : pointInTime(at, { now });
}

/** The status's sentence and its fuller hover. */
export function awayStatusWords(away: CalendarAway, readAt: string | null, now = Date.now()): { line: string; tip: string } {
  const when = readAt ? readWhen(readAt, now) : null;
  return {
    line: `${away.words}${when ? ` Events as of ${when}.` : ''}`,
    tip: `${away.words.replace(/\.$/, '')}${when ? `: these are the events Walnut read ${dayDate(readAt!, { now }) === 'today' ? 'at ' : 'on '}${when}` : ''}. Adding, moving${hidingRests(away) ? ', hiding' : ''} and deleting events wait until it answers.`,
  };
}

/** The id of the page's one hidden line that says why a calendar write rests (its chips point at it). */
export const CAL_AWAY_NEEDS_ID = 'cal-away-needs';

/** That line, once per calendar surface (the page, the Agenda). */
export function CalendarAwayNeeds({ away }: { away: CalendarAway }) {
  return <span id={CAL_AWAY_NEEDS_ID} hidden>{away.needs}</span>;
}

/** The status itself: a dot and one sentence; Tab reaches it and its hover says more. */
export function CalendarAwayStatus({ away, readAt, className, testId = 'cal-away-status' }: {
  away: CalendarAway;
  readAt: string | null;
  className?: string;
  testId?: string;
}) {
  const { line, tip } = awayStatusWords(away, readAt);
  useEffect(installHoverTip, []);
  return (
    <span className={`cal-away-status${className ? ` ${className}` : ''}`} role="status" tabIndex={0} data-hover-tip={tip} data-hover-tip-side="below" aria-label={tip} data-testid={testId}>
      <NoticeStatus tone="warn" whole>{line}</NoticeStatus>
    </span>
  );
}

/**
 * Nothing was read before the machine went away (or what it read is gone): one standard
 * unavailable line over the grid, never an empty grid that looks like a free week.
 */
export function awayWithNothingRead(away: CalendarAway | null, calendar: { events: readonly unknown[]; loading: boolean; loadError: string | null; sources: readonly CalendarSourceStatus[] }): boolean {
  return !!away && calendar.events.length === 0 && !calendar.loading && (!!calendar.loadError || !calendar.sources.some((s) => s.available));
}

/**
 * The one line, in place of the status (never both: two notices of one fact), with its reason and a
 * Retry that reads again at once (the view itself is read every 10 s).
 */
export function CalendarAwayNothingRead({ away, onRetry }: { away: CalendarAway; onRetry: () => void }) {
  return <UnavailableState size="row" testId="cal-away-nothing" title={`Couldn't read ${away.label}'s calendars`} hint={away.words} onRetry={onRetry} />;
}

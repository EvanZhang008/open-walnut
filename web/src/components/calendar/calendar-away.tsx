/**
 * The calendar while the machine its plugin runs on is away (experiment `plugin_backend_on_host`,
 * the plugin's "Runs on" view, hooks/usePluginRunsOn.ts). One rule for every calendar surface (the
 * page, the homepage's Agenda, the event popover, the menus, the quick create): what was read still
 * shows, what stays inside Walnut still works (hiding an event or a calendar, the tasks on the
 * grid), and what must reach that machine (a new event, a move, a resize, a copy, a save, a delete)
 * rests and says why on hover and on keyboard focus. The status is the standard one, a dot and one
 * sentence (NoticeStatus), never the yellow box of a fault the person must fix (CalendarAlert).
 * It all goes by itself once the machine answers again: the view is read every 10 s.
 */
import { useEffect } from 'react';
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
}

/** The calendar plugin's machine is away now, or null (the experiment off, or it answers). */
export function useCalendarAway(): CalendarAway | null {
  const away = usePluginRunsOn('calendar')?.away ?? null;
  // Every resting control says why through the one hover tip.
  useEffect(() => { if (away) installHoverTip(); }, [away]);
  return away ? { label: away.label, words: away.words, needs: away.needs } : null;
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
    tip: `${away.words.replace(/\.$/, '')}${when ? `: these are the events Walnut read ${dayDate(readAt!, { now }) === 'today' ? 'at ' : 'on '}${when}` : ''}. Adding, moving and deleting events wait until it answers; hiding events still works.`,
  };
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
    <span className={`cal-away-status${className ? ` ${className}` : ''}`} role="status" tabIndex={0} data-tip={tip} data-tip-side="below" aria-label={tip} data-testid={testId}>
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

export function CalendarAwayNothingRead({ away }: { away: CalendarAway }) {
  return <UnavailableState size="row" testId="cal-away-nothing" title={`Couldn't read ${away.label}'s calendars`} />;
}

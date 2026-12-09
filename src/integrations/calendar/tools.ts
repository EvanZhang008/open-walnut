/**
 * Personal AI calendar tools — query and edit the user's external calendars
 * (EventKit: every macOS system-account calendar, incl. Google/iCloud).
 * Backed by the same CalendarService the plugin's REST routes use; every write
 * announces an update so the calendar view reflects agent edits live.
 *
 * The service arrives as a RESOLVER, not an instance: the plugin owns exactly one
 * service, and resolving per call is what lets a fixture swap the instance while the
 * server stays up (tests/web/routes/calendar-api.test.ts does that on every case).
 *
 * `patchConfig` is the host's `walnut.config.patch` (calendar_event_visibility writes through it).
 *
 * Date contract: tz-less LOCAL ISO — "2026-08-05T09:00:00" or "2026-08-05".
 */
import type { ToolDefinition } from '../../model/tools.js';
import { calendarErrorCode } from './api.js';
import type { CalendarConfigPatcher, CalendarService } from './service.js';

function json(data: unknown): string {
  return JSON.stringify(data, null, 2);
}

/**
 * An argument the calendar's own check refused: the caller's to fix. The tool answers it as
 * `Error: <words>`, the loop's error signal; the op as a 400 under `usage` (op-errors.ts), so real
 * use counts a bad argument, never a fault of the plugin's own (2026-12-09: three calendar_query
 * calls with a time in `from` read as thrown errors).
 */
export class CalendarArgumentError extends Error {
  override name = 'CalendarArgumentError';
}

/** What the tool answers for an action that failed: text that opens with `Error`, never a throw. */
export function errText(err: unknown): string {
  if (err instanceof CalendarArgumentError) return `Error: ${err.message}`;
  const code = calendarErrorCode(err);
  if (code) {
    const message = err instanceof Error ? err.message : String(err);
    // A message that already names its fix (a write refused before it could prompt) keeps it.
    if (code === 'permission-denied' && !message.includes('Settings')) {
      return `Error: ${message} The user must grant Calendar access in System Settings → Privacy & Security → Calendars.`;
    }
    return `Error (${code}): ${message}`;
  }
  return `Error: ${String(err).slice(0, 300)}`;
}

const LOCAL_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2}))?$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One calendar action: what both its tool and its op run. `run` throws what it refused or what
 * failed; each surface answers that its own way (`asTool` here, op-errors.ts for the op).
 */
export interface CalendarAction {
  name: string;
  description: string;
  input_schema: ToolDefinition['input_schema'];
  run(params: Record<string, unknown>): Promise<string>;
}

/** An action as a model tool: a refusal or a failure is answered as `Error...` text. */
export function asTool(action: CalendarAction): ToolDefinition {
  return {
    name: action.name,
    description: action.description,
    input_schema: action.input_schema,
    execute: (params) => action.run(params).catch(errText),
  };
}

export function createCalendarTools(
  resolve: () => CalendarService,
  patchConfig: CalendarConfigPatcher,
): ToolDefinition[] {
  return createCalendarActions(resolve, patchConfig).map(asTool);
}

export function createCalendarActions(
  resolve: () => CalendarService,
  patchConfig: CalendarConfigPatcher,
): CalendarAction[] {
  return [
    {
      name: 'calendar_query',
      description:
        "Query the user's calendars (all macOS system accounts: iCloud, Google, Exchange). Returns events in a date range, plus source status. Use list_calendars:true to enumerate the calendars themselves; the user's default calendar for new events is marked default:true, and defaultCalendar says which one it is. Dates are LOCAL tz-less ISO (YYYY-MM-DD). An event may carry status:'canceled' (the organizer cancelled it; macOS still holds the row) or selfStatus:'declined'; never present either one as a meeting the user is attending. Events the user hid in Walnut are left out; include_hidden:true returns them marked hidden:true.",
      input_schema: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Range start day, YYYY-MM-DD (inclusive)' },
          to: { type: 'string', description: 'Range end day, YYYY-MM-DD (inclusive)' },
          calendar: { type: 'string', description: 'Optional calendar name filter (case-insensitive substring)' },
          list_calendars: { type: 'boolean', description: 'Also return the calendar list (id/title/account/readonly)' },
          include_hidden: {
            type: 'boolean',
            description: 'Also return events hidden with calendar_event_visibility, marked hidden:true',
          },
        },
        required: ['from', 'to'],
      },
      async run(params) {
        const from = params.from as string;
        const to = params.to as string;
        if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) {
          throw new CalendarArgumentError('from/to must be YYYY-MM-DD (a day, no time) with from <= to.');
        }
        if (params.include_hidden !== undefined && typeof params.include_hidden !== 'boolean') {
          throw new CalendarArgumentError('include_hidden must be true or false.');
        }
        const service = resolve();
        let events = await service.getEvents(from, to, { includeHidden: params.include_hidden === true });
        const filter = (params.calendar as string | undefined)?.toLowerCase();
        if (filter) events = events.filter((e) => e.calendarName.toLowerCase().includes(filter));
        const statuses = service.statuses();
        const result: Record<string, unknown> = {
          status: service.status(),
          // Each source's own status once a mail account's calendar is read beside the Mac's.
          ...(statuses.length > 1 ? { sources: statuses } : {}),
          events: events.map((e) => ({
            id: e.id,
            title: e.title,
            start: e.start,
            end: e.end,
            allDay: e.allDay,
            calendar: e.calendarName,
            account: e.accountName,
            ...(e.location ? { location: e.location } : {}),
            ...(e.readonly ? { readonly: true } : {}),
            ...(e.status ? { status: e.status } : {}),
            ...(e.selfStatus ? { selfStatus: e.selfStatus } : {}),
            ...(e.hidden ? { hidden: true } : {}),
            ...(e.walnutCreated !== undefined ? { walnutCreated: e.walnutCreated } : {}),
            ...(e.hasAttendees !== undefined ? { hasAttendees: e.hasAttendees } : {}),
            ...(e.organizerIsCurrentUser !== undefined ? { organizerIsCurrentUser: e.organizerIsCurrentUser } : {}),
            ...(e.organizerName ? { organizerName: e.organizerName } : {}),
            ...(e.recurring !== undefined ? { recurring: e.recurring } : {}),
            ...(e.writeSafetyVersion !== undefined ? { writeSafetyVersion: e.writeSafetyVersion } : {}),
          })),
        };
        if (params.list_calendars) {
          const calendars = await service.listCalendars();
          result.calendars = calendars;
          result.defaultCalendar = service.describeDefault(calendars);
        }
        return json(result);
      },
    },
    {
      name: 'calendar_event_create',
      description:
        "Create an event on the user's calendar. Leave calendar_id out: the event goes to the user's default calendar (set in Settings → Calendar Accounts), which is the right place for focus blocks, reminders and other personal events. Pass calendar_id only when the user names a specific calendar, and never pick a work or Exchange calendar unless the user explicitly asks for it. With no usable default the call fails and says so; then ask the user which calendar to use rather than guessing. Times are LOCAL tz-less ISO; all-day events use YYYY-MM-DD for start/end (end inclusive).",
      input_schema: {
        type: 'object',
        properties: {
          calendar_id: {
            type: 'string',
            description: "Optional. Omit to use the user's default calendar. Only set it when the user asked for a specific calendar (an id from calendar_query with list_calendars:true).",
          },
          title: { type: 'string' },
          start: { type: 'string', description: 'YYYY-MM-DDTHH:MM:SS, or YYYY-MM-DD for all-day' },
          end: { type: 'string', description: 'Same format as start. Defaults to start + 1h (or same day for all-day).' },
          all_day: { type: 'boolean' },
        },
        required: ['title', 'start'],
      },
      async run(params) {
        if (params.calendar_id !== undefined && params.calendar_id !== null && typeof params.calendar_id !== 'string') {
          throw new CalendarArgumentError('calendar_id must be a calendar id string; leave it out to use the default calendar.');
        }
        if (typeof params.title !== 'string' || !params.title.trim()) throw new CalendarArgumentError('title is required.');
        const start = params.start as string;
        if (!LOCAL_ISO_RE.test(start)) throw new CalendarArgumentError('start must be tz-less local ISO.');
        let end = (params.end as string | undefined) ?? '';
        if (!end) {
          if (start.includes('T')) {
            const [day, time] = start.split('T');
            const [h, m] = time.split(':').map(Number);
            end = `${day}T${String(Math.min(h + 1, 23)).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
          } else {
            end = start;
          }
        }
        if (!LOCAL_ISO_RE.test(end)) throw new CalendarArgumentError('end must be tz-less local ISO.');
        const event = await resolve().createEvent({
          calendarId: (params.calendar_id as string | undefined | null) ?? undefined,
          title: params.title,
          start,
          end,
          allDay: (params.all_day as boolean | undefined) ?? !start.includes('T'),
        });
        return `Event created: ${json(event)}`;
      },
    },
    {
      name: 'calendar_event_update',
      description:
        'Move or rename a private block created by Walnut (id from calendar_query). Requires start AND end as tz-less local ISO. Invited events and events without Walnut ownership are blocked, including recurring meetings: changing them can notify the organizer or affect the whole series. Ask the person to use the calendar UI for a protected write; never bypass a refusal. To remove or skip a meeting in Walnut, use calendar_event_visibility with hidden:true instead.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Event id from calendar_query' },
          start: { type: 'string' },
          end: { type: 'string' },
          title: { type: 'string', description: 'Optional new title' },
        },
        required: ['id', 'start', 'end'],
      },
      async run(params) {
        const start = params.start as string;
        const end = params.end as string;
        if (!LOCAL_ISO_RE.test(start) || !LOCAL_ISO_RE.test(end)) {
          throw new CalendarArgumentError('start/end must be tz-less local ISO.');
        }
        const event = await resolve().updateEvent(params.id as string, {
          start,
          end,
          ...(params.title ? { title: params.title as string } : {}),
        });
        return `Event updated: ${json(event)}`;
      },
    },
    {
      name: 'calendar_event_delete',
      description:
        'Delete only a private block created by Walnut (id from calendar_query). Events without proven Walnut ownership and events with attendees or another organizer are blocked, including recurring meeting occurrences. A conversation approval does not unlock protected writes; the person must use the calendar UI and confirm on their Mac. For remove/skip this meeting, use calendar_event_visibility with hidden:true: it is local, reversible, and never notifies anyone. Never call the native helper or another calendar API to bypass a refusal.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Event id from calendar_query' },
        },
        required: ['id'],
      },
      async run(params) {
        await resolve().deleteEvent(params.id as string);
        return `Event ${params.id} deleted.`;
      },
    },
    {
      name: 'calendar_event_visibility',
      description:
        "Default for remove/skip this meeting: hide one calendar event from Walnut, or show it again (hidden:false). Walnut only: the event is NOT deleted or changed in the user's calendar (macOS, Google, Exchange keep it), it is just left out of Walnut's calendar views and calendar_query. Works on read-only events too. For a recurring event the id names ONE occurrence and only that occurrence is hidden. Take the id from calendar_query (hiding an event Walnut has not loaded asks you to query its date range first); to find hidden events again, use calendar_query with include_hidden:true.",
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Event id from calendar_query (an occurrence id for a recurring event)' },
          hidden: { type: 'boolean', description: 'true hides the event in Walnut, false shows it again' },
        },
        required: ['id', 'hidden'],
      },
      async run(params) {
        const id = params.id;
        if (typeof id !== 'string' || !id.trim()) throw new CalendarArgumentError('id is required (an event id from calendar_query).');
        if (typeof params.hidden !== 'boolean') throw new CalendarArgumentError('hidden must be true or false.');
        const hidden = params.hidden;
        const result = await resolve().setEventHidden(id, hidden, patchConfig);
        const verb = hidden ? 'hidden in Walnut' : 'shown in Walnut again';
        const note = result.changed ? '' : ` (it was already ${hidden ? 'hidden' : 'shown'})`;
        return `Event ${id} ${verb}${note}. The event itself was not changed.`;
      },
    },
  ];
}

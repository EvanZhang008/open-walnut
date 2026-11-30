/**
 * Calendar events store — ONE in-browser truth for external calendar events,
 * held per [from, to] day range.
 *
 * Two surfaces are live at the same time: the homepage day agenda
 * (CalendarSidePanel, rendered from MainPage which never unmounts) and
 * /calendar. When each mount kept its own `useState` list, the SAME range was
 * fetched twice and a drag on one surface only reached the other through the
 * `calendar:updated` echo plus a full refetch — the home agenda showed the old
 * time for as long as that took. Writes now patch the shared record by event id,
 * so every mounted range that carries the event moves in the same frame and the
 * REST round-trip only confirms.
 *
 * Calendar visibility lives here too. It used to be written from two places (the
 * toolbar popover's own optimistic copy and the context menu's `hideCalendar`),
 * so the same action felt instant through one path and laggy through the other.
 */
import {
  createCalendarEvent,
  deleteCalendarEvent,
  listCalendarEvents,
  listCalendarSources,
  setCalendarEventVisibility,
  setCalendarVisibility,
  updateCalendarEvent,
  updateCalendarSource,
  type CalendarDefault,
  type CalendarEvent,
  type CalendarInfo,
  type CalendarSourceStatus,
} from '@/api/calendar';
import { log } from '@/utils/log';
import { calendarSourceOf } from '../../../src/integrations/calendar/event-rules';
import { createEventVisibility } from './calendar-event-visibility';
import { createLoadRetry } from './calendar-load-retry';
import { experimentalOn } from '@/hooks/useExperimental';
import { __resetCalendarStandsForTest, calendarRestsWhy, onCalendarStands, whenCalendarTakesSettings } from './calendar-rest';

/** A newly mounted surface reuses a range list this fresh instead of re-fetching. */
const STALE_MS = 15_000;
/** Coalesce a burst of `calendar:updated` pushes (two mounts hear each one). */
const REFRESH_DEBOUNCE_MS = 150;
/** Cached ranges nobody watches any more; keeps week-stepping snappy. */
const MAX_CACHED_RANGES = 12;

export interface CalendarRangeEntry {
  events: CalendarEvent[];
  loading: boolean;
  /** The last load failed (the events shown are older or none); it is tried again by itself. */
  error?: string;
}

export interface CalendarSourcesEntry {
  sources: CalendarSourceStatus[];
  calendars: CalendarInfo[];
  /** The calendars list has resolved at least once (`[]` is a real answer). */
  calendarsLoaded: boolean;
  /** The source is off or unreachable — the popover says so instead of listing. */
  unavailable: boolean;
  /** Where a new event goes by default (`GET /sources`' check of the configured one). */
  defaultCalendar?: CalendarDefault;
}

const NO_EVENTS: CalendarEvent[] = [];
const EMPTY_ENTRY: CalendarRangeEntry = Object.freeze({ events: NO_EVENTS, loading: true });

const entries = new Map<string, CalendarRangeEntry>();
const loadedAt = new Map<string, number>();
const inflight = new Map<string, Promise<void>>();
const wantsRefetch = new Set<string>();
const rangeSubs = new Map<string, Set<() => void>>();

let sourcesEntry: CalendarSourcesEntry = { sources: [], calendars: [], calendarsLoaded: false, unavailable: false };
const sourcesSubs = new Set<() => void>();
let calendarsInflight: Promise<CalendarInfo[]> | null = null;

// A write's own echo must not clobber the optimistic state it just applied, so
// `calendar:updated` refetches wait until every in-flight write has settled.
let writesInFlight = 0;
let pendingRefetch = false;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let provisionalSeq = 0;
/** Moves when a write starts or settles: a fetch answered across a move may predate the write. */
let writeEpoch = 0;
/** Events this page created: kept on screen while a first load's answer is set aside. */
const createdHere = new Set<string>();
const loadRetry = createLoadRetry({ watched: (key) => rangeSubs.has(key), retry: (key) => { void loadCalendarRange(key, true); } });


export function calendarRangeKey(from: string, to: string): string {
  return `${from}..${to}`;
}

function splitKey(key: string): { from: string; to: string } {
  const idx = key.indexOf('..');
  return { from: key.slice(0, idx), to: key.slice(idx + 2) };
}

function emitRange(key: string): void {
  const subs = rangeSubs.get(key);
  if (!subs) return;
  for (const fn of [...subs]) fn();
}

function emitSources(): void {
  for (const fn of [...sourcesSubs]) fn();
}

export function subscribeCalendarRange(key: string, fn: () => void): () => void {
  let subs = rangeSubs.get(key);
  if (!subs) { subs = new Set(); rangeSubs.set(key, subs); }
  subs.add(fn);
  return () => {
    const live = rangeSubs.get(key);
    if (!live) return;
    live.delete(fn);
    if (live.size === 0) { rangeSubs.delete(key); loadRetry.clear(key); evictCold(); }
  };
}

export function getCalendarRange(key: string): CalendarRangeEntry {
  return entries.get(key) ?? EMPTY_ENTRY;
}

export function subscribeCalendarSources(fn: () => void): () => void {
  sourcesSubs.add(fn);
  return () => { sourcesSubs.delete(fn); };
}

export function getCalendarSourcesEntry(): CalendarSourcesEntry {
  return sourcesEntry;
}

/** Drop cached ranges nobody watches, oldest first, once the map grows past the cap. */
function evictCold(): void {
  if (entries.size <= MAX_CACHED_RANGES) return;
  const cold = [...entries.keys()]
    .filter((key) => !rangeSubs.has(key) && !inflight.has(key))
    .sort((a, b) => (loadedAt.get(a) ?? 0) - (loadedAt.get(b) ?? 0));
  for (const key of cold) {
    if (entries.size <= MAX_CACHED_RANGES) return;
    entries.delete(key);
    loadedAt.delete(key);
  }
}

function setEntry(key: string, next: CalendarRangeEntry): void {
  entries.set(key, next);
  emitRange(key);
}

function setSources(sources: CalendarSourceStatus[]): void {
  sourcesEntry = { ...sourcesEntry, sources };
  emitSources();
}

function setCalendars(calendars: CalendarInfo[], unavailable = sourcesEntry.unavailable): void {
  sourcesEntry = { ...sourcesEntry, calendars, calendarsLoaded: true, unavailable };
  emitSources();
}

/**
 * Fetch one range. Concurrent callers share the request; a force that lands
 * mid-flight queues exactly one fresh response behind it instead of racing.
 */
export function loadCalendarRange(key: string, force = false): Promise<void> {
  const running = inflight.get(key);
  if (running) {
    if (force) wantsRefetch.add(key);
    return running;
  }
  // A range whose last load failed is never fresh: its alert says it is being asked again.
  if (!force && loadedAt.has(key) && !entries.get(key)?.error && Date.now() - (loadedAt.get(key) ?? 0) < STALE_MS) {
    return Promise.resolve();
  }
  const { from, to } = splitKey(key);
  const run = (async () => {
    try {
      do {
        wantsRefetch.delete(key);
        const t = visibility.fetchStarted();
        const epoch = writeEpoch;
        try {
          const res = await listCalendarEvents(from, to, { includeHidden: true });
          // Nothing could be read (its machine away): what is shown stays, with its read time, and is
          // read again when that machine is back (bindCalendarStands); never an empty week.
          const shown = entries.get(key)?.events ?? NO_EVENTS;
          setSources(res.unread ? keepReadTimes(sourcesEntry.sources, res.sources) : res.sources);
          if (res.unread && shown.length) {
            loadRetry.clear(key);
            setEntry(key, { events: shown, loading: false });
            continue;
          }
          // Asked before a write landed (or while one is on its way): this answer may not hold it,
          // and applying it would take a new or moved event off the grid until the next push
          // (2026-11-21: created events that did not show). Ask again once writes settle.
          if (writesInFlight > 0 || epoch !== writeEpoch) {
            if (writesInFlight > 0) pendingRefetch = true;
            else wantsRefetch.add(key);
            if (!loadedAt.has(key)) {
              const answered = new Set(res.events.map((e) => e.id));
              const pending = (entries.get(key)?.events ?? [])
                .filter((e) => (e.id.startsWith('pending-') || createdHere.has(e.id)) && !answered.has(e.id));
              setEntry(key, { events: [...visibility.overlay(res.events, t), ...pending], loading: false });
            }
            continue;
          }
          loadedAt.set(key, Date.now());
          loadRetry.clear(key);
          setEntry(key, { events: withoutPendingCalendars(visibility.overlay(res.events, t)), loading: false });
        } finally {
          visibility.fetchEnded(t);
        }
      } while (wantsRefetch.has(key));
    } catch (err) {
      wantsRefetch.delete(key);
      const error = String((err as Error)?.message ?? err).slice(0, 200);
      const attempt = loadRetry.failed(key);
      // Events already on screen stay; one lost refresh (a deploy's restart answers 503 for a
      // second or two) is retried quietly, and only a second failure in a row is said aloud.
      const quiet = attempt === 1 && loadedAt.has(key);
      setEntry(key, { events: entries.get(key)?.events ?? [], loading: false, ...(quiet ? {} : { error }) });
      log.warn('calendar', 'events fetch failed', { range: key, error, attempt });
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, run);
  return run;
}

/** A status of an answer that read nothing keeps the read time the last read gave it. */
function keepReadTimes(was: CalendarSourceStatus[], next: CalendarSourceStatus[]): CalendarSourceStatus[] {
  return next.map((s) => s.lastRefresh ? s : { ...s, lastRefresh: was.find((w) => w.id === s.id)?.lastRefresh });
}

let standsBound = false;
/** Its machine back: every range shown, and the calendars, are read again (2026-11-30 review, blocker 1). */
function bindCalendarStands(): void {
  if (standsBound) return;
  standsBound = true;
  onCalendarStands(({ back }) => {
    if (!back) return;
    void refetchLiveCalendarRanges();
    void ensureCalendarsLoaded(true);
  });
}

/** Register interest in a range and start its first fetch. */
export function ensureCalendarRange(from: string, to: string): void {
  bindCalendarStands();
  const key = calendarRangeKey(from, to);
  if (!entries.has(key)) setEntry(key, { events: [], loading: true });
  void loadCalendarRange(key);
}

/** Refetch every range a mounted surface is watching. */
export function refetchLiveCalendarRanges(): Promise<void> {
  const keys = [...rangeSubs.keys()];
  return Promise.all(keys.map((key) => loadCalendarRange(key, true))).then(() => undefined);
}

function startWrite(): void {
  writesInFlight += 1;
  writeEpoch += 1;
}

/** A write with no optimistic change (one the Mac confirms, up to minutes) holds no answers back
 *  while it waits; once it lands, an answer asked before it is set aside and asked again. */
function markLanded(): void {
  writeEpoch += 1;
}

function settleWrite(): void {
  writeEpoch += 1;
  writesInFlight -= 1;
  if (writesInFlight <= 0) {
    writesInFlight = 0;
    if (pendingRefetch) {
      pendingRefetch = false;
      void refetchLiveCalendarRanges();
    }
  }
}

/** A `calendar:updated` push (server cache refresh, agent edit, another client). */
export function onCalendarUpdated(): void {
  if (writesInFlight > 0) { pendingRefetch = true; return; }
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refetchLiveCalendarRanges();
  }, REFRESH_DEBOUNCE_MS);
}

// ── event-level mutation helpers (applied to every range that carries the id) ──

function mapEntries(fn: (events: CalendarEvent[]) => CalendarEvent[]): void {
  for (const [key, entry] of entries) {
    const next = fn(entry.events);
    if (next !== entry.events) setEntry(key, { ...entry, events: next });
  }
}

function patchEvent(id: string, patch: Partial<CalendarEvent>): void {
  mapEntries((events) =>
    events.some((e) => e.id === id)
      ? events.map((e) => (e.id === id ? { ...e, ...patch } : e))
      : events
  );
}

/** Swap in the server's canonical record (a recurring edit can change the id). */
function replaceEvent(id: string, next: CalendarEvent): void {
  mapEntries((events) => (events.some((e) => e.id === id) ? events.map((e) => (e.id === id ? keepHidden(next, e) : e)) : events));
}

/** A write's record never takes back a pending hide/show, and an absent flag keeps the local one. */
function keepHidden(next: CalendarEvent, prev: CalendarEvent): CalendarEvent {
  const hidden = visibility.pending(next.id) ?? visibility.pending(prev.id) ?? next.hidden ?? prev.hidden;
  return !!hidden === !!next.hidden ? next : { ...next, hidden: !!hidden };
}

export function currentCalendarEvent(id: string): CalendarEvent | undefined {
  let newest: CalendarEvent | undefined;
  let newestAt = -1;
  for (const [key, entry] of entries) {
    const found = entry.events.find((e) => e.id === id);
    const at = loadedAt.get(key) ?? 0;
    if (found && at >= newestAt) { newest = found; newestAt = at; }
  }
  if (newest) {
    const startDay = newest.start.slice(0, 10);
    const endDay = (newest.end || newest.start).slice(0, 10);
    for (const [key, entry] of entries) {
      const { from, to } = splitKey(key);
      if ((loadedAt.get(key) ?? 0) > newestAt && startDay <= to && endDay >= from &&
        !entry.events.some(event => event.id === id)) return undefined;
    }
  }
  return newest;
}

function dropEvent(id: string): void {
  mapEntries((events) => (events.some((e) => e.id === id) ? events.filter((e) => e.id !== id) : events));
}

/** The pre-write record per range, so a failure can restore exactly what was there. */
function captureEvent(id: string): Map<string, CalendarEvent> {
  const before = new Map<string, CalendarEvent>();
  for (const [key, entry] of entries) {
    const found = entry.events.find((e) => e.id === id);
    if (found) before.set(key, found);
  }
  return before;
}

function restoreEvent(before: Map<string, CalendarEvent>): void {
  for (const [key, event] of before) {
    const entry = entries.get(key);
    if (!entry) continue;
    const cur = entry.events.find((e) => e.id === event.id);
    const back = { ...event, hidden: visibility.pending(event.id) ?? cur?.hidden ?? event.hidden };
    const events = cur ? entry.events.map((e) => (e === cur ? back : e)) : [...entry.events, back];
    setEntry(key, { ...entry, events });
  }
}

function rangeCoversDay(key: string, day: string): boolean {
  const { from, to } = splitKey(key);
  return day >= from && day <= to;
}

function insertEvent(event: CalendarEvent): void {
  const day = event.start.slice(0, 10);
  for (const [key, entry] of entries) {
    if (!rangeCoversDay(key, day)) continue;
    setEntry(key, { ...entry, events: [...entry.events, event] });
  }
}

// ── write API (same call signatures the hook has always exposed) ──

/** Optimistic move/resize/retitle; rolls back to the exact previous record on failure.
 *  Resolves true once the source took it, false when it was refused (and rolled back). */
export function moveCalendarEvent(id: string, patch: { start: string; end: string; title?: string; human_confirm?: boolean }): Promise<boolean> {
  const rests = calendarRestsWhy();
  if (rests) { reportWriteFailure(id, 'update', new Error(rests)); return Promise.resolve(false); }
  const before = captureEvent(id);
  const optimistic = !patch.human_confirm;
  if (optimistic) { patchEvent(id, { start: patch.start, end: patch.end, ...(patch.title ? { title: patch.title } : {}) }); startWrite(); }
  return updateCalendarEvent(id, patch)
    .then((res) => { if (!optimistic) markLanded(); replaceEvent(id, res.event); return true; })
    .catch((err) => {
      log.warn('calendar', 'event move failed, rolling back', { id, error: String(err).slice(0, 200) });
      if (optimistic) restoreEvent(before);
      reportWriteFailure(id, 'update', err);
      return false;
    })
    .finally(() => { if (optimistic) settleWrite(); });
}

/** A chip the user can see while the POST is still in flight. */
function provisionalEvent(input: { calendarId: string; title: string; start: string; end: string; allDay?: boolean }): CalendarEvent {
  provisionalSeq += 1;
  const sibling = [...entries.values()]
    .flatMap((entry) => entry.events)
    .find((e) => e.calendarId === input.calendarId);
  const info = sourcesEntry.calendars.find((c) => c.id === input.calendarId);
  return {
    id: `pending-${provisionalSeq}`,
    source: calendarSourceOf(input.calendarId) as CalendarEvent['source'],
    calendarId: input.calendarId,
    calendarName: sibling?.calendarName ?? info?.title ?? '',
    accountName: sibling?.accountName ?? info?.account ?? '',
    title: input.title,
    start: input.start,
    end: input.end,
    allDay: input.allDay ?? false,
    ...(sibling?.color ?? info?.color ? { color: sibling?.color ?? info?.color } : {}),
  };
}

export async function createCalendarEventOptimistic(
  input: { calendarId: string; title: string; start: string; end: string; allDay?: boolean },
): Promise<CalendarEvent> {
  const rests = calendarRestsWhy();
  if (rests) throw new Error(rests);
  const pending = provisionalEvent(input);
  insertEvent(pending);
  startWrite();
  try {
    const res = await createCalendarEvent(input);
    createdHere.add(res.event.id);
    replaceEvent(pending.id, res.event);
    return res.event;
  } catch (err) {
    dropEvent(pending.id);
    throw err;
  } finally {
    settleWrite();
  }
}

export function removeCalendarEvent(id: string, humanConfirm = false): Promise<boolean> {
  const rests = calendarRestsWhy();
  if (rests) { reportWriteFailure(id, 'delete', new Error(rests)); return Promise.resolve(false); }
  const before = captureEvent(id);
  if (!humanConfirm) { dropEvent(id); startWrite(); }
  return deleteCalendarEvent(id, humanConfirm)
    .then(() => { if (humanConfirm) { markLanded(); dropEvent(id); } return true; })
    .catch((err) => {
      log.warn('calendar', 'event delete failed, rolling back', { id, error: String(err).slice(0, 200) });
      if (!humanConfirm) restoreEvent(before);
      reportWriteFailure(id, 'delete', err);
      return false;
    })
    .finally(() => { if (!humanConfirm) settleWrite(); });
}

export interface CalendarWriteFailure { id: string; action: 'update' | 'delete'; message: string }
const writeFailureSubs = new Set<(failure: CalendarWriteFailure) => void>();
export function subscribeCalendarWriteFailures(fn: (failure: CalendarWriteFailure) => void): () => void {
  writeFailureSubs.add(fn);
  return () => { writeFailureSubs.delete(fn); };
}
function reportWriteFailure(id: string, action: 'update' | 'delete', error: unknown): void {
  for (const fn of writeFailureSubs) fn({ id, action, message: error instanceof Error ? error.message : String(error) });
}

// ── single-event visibility (Walnut-only mark, the source event is untouched) ──

export interface CalendarVisibilityFailure {
  id: string;
  hidden: boolean;
  title: string;
  message: string;
}

const visibilityFailureSubs = new Set<(failure: CalendarVisibilityFailure) => void>();

export function subscribeCalendarVisibilityFailures(fn: (failure: CalendarVisibilityFailure) => void): () => void {
  visibilityFailureSubs.add(fn);
  return () => { visibilityFailureSubs.delete(fn); };
}

const visibility = createEventVisibility({
  send: setCalendarEventVisibility,
  apply: (id, hidden) => patchEvent(id, { hidden }),
  onFailure: ({ id, hidden, error }) => {
    log.warn('calendar', 'event visibility write failed, rolled back', { id, hidden, error: String(error).slice(0, 200) });
    const failure = {
      id,
      hidden,
      title: currentCalendarEvent(id)?.title ?? '',
      message: error instanceof Error ? error.message : String(error),
    };
    for (const fn of [...visibilityFailureSubs]) fn(failure);
  },
  begin: startWrite,
  end: settleWrite,
  ready: whenCalendarTakesSettings,
});

/** Hide or show one event in every range at once; resolves when its writes settle. */
export function setCalendarEventHidden(id: string, hidden: boolean): Promise<void> {
  return visibility.set(id, hidden, !!currentCalendarEvent(id)?.hidden);
}

// ── calendar visibility ──

/** Load the calendars list once; concurrent callers share the request. */
export function ensureCalendarsLoaded(force = false): Promise<CalendarInfo[]> {
  if (!force && sourcesEntry.calendarsLoaded) return Promise.resolve(sourcesEntry.calendars);
  if (calendarsInflight) return calendarsInflight;
  calendarsInflight = listCalendarSources()
    .then((res) => {
      // Nothing could be read (its machine away): the calendars shown stay, so hiding and showing
      // one still works, and so do the read times (as an events read that read nothing).
      if (res.unread && sourcesEntry.calendars.length) {
        setSources(keepReadTimes(sourcesEntry.sources, res.sources));
        return sourcesEntry.calendars;
      }
      setSources(res.sources);
      sourcesEntry = { ...sourcesEntry, defaultCalendar: res.defaultCalendar };
      // Unavailable only when no source reads (the Mac's, or a mail account's calendar).
      setCalendars(res.calendars, !res.sources.some((s) => s.available && s.enabled));
      return res.calendars;
    })
    .catch((err) => {
      log.warn('calendar', 'calendars fetch failed', { error: String(err).slice(0, 200) });
      setCalendars(sourcesEntry.calendars, true);
      return sourcesEntry.calendars;
    })
    .finally(() => { calendarsInflight = null; });
  return calendarsInflight;
}

/**
 * Show or hide one external calendar. Hiding drops its chips immediately;
 * un-hiding has to ask the server for the events it never sent.
 */
export async function setCalendarHidden(calendarId: string, hidden: boolean): Promise<void> {
  // A plugin's backend may run on another machine (the experiment): by its id alone, as an event's.
  if (experimentalOn('plugin_backend_on_host')) {
    return calendarVisibility.set(calendarId, hidden, !!sourcesEntry.calendars.find((c) => c.id === calendarId)?.hidden);
  }
  const beforeEvents = hidden ? snapshotByCalendar(calendarId) : new Map<string, CalendarEvent[]>();
  const beforeCalendars = sourcesEntry.calendars;
  if (hidden) dropCalendarEvents(calendarId);
  if (beforeCalendars.length) {
    setCalendars(beforeCalendars.map((c) => (c.id === calendarId ? { ...c, hidden } : c)));
  }

  startWrite();
  try {
    // The authoritative hidden set needs the whole list; a context-menu hide can
    // be the first thing that ever asks for it.
    const list = beforeCalendars.length ? sourcesEntry.calendars : await ensureCalendarsLoaded();
    const next = list.map((c) => (c.id === calendarId ? { ...c, hidden } : c));
    setCalendars(next);
    const hiddenIds = next.filter((c) => c.hidden).map((c) => c.id);
    if (!next.some((c) => c.id === calendarId) && hidden) hiddenIds.push(calendarId);
    await updateCalendarSource({ hidden_calendar_ids: hiddenIds, visible_calendar_ids: null });
    if (!hidden) await refetchLiveCalendarRanges();
  } catch (err) {
    log.warn('calendar', 'calendar visibility write failed, refetching', {
      calendarId, hidden, error: String(err).slice(0, 200),
    });
    if (beforeCalendars.length) setCalendars(beforeCalendars);
    restoreByCalendar(beforeEvents);
    await refetchLiveCalendarRanges();
  } finally {
    settleWrite();
  }
}

/**
 * One calendar hidden or shown by its id alone (2026-11-30 review, blocker 2): never a list built from
 * the calendars this browser happens to hold (a machine that reads none has an empty one), so no
 * other id changes. Shown at once; it waits while nothing runs the plugin, as an event's hide does.
 */
const calendarVisibility = createEventVisibility({
  send: (id, hidden) => setCalendarVisibility(id, hidden),
  apply: (id, hidden) => {
    if (sourcesEntry.calendars.length) setCalendars(sourcesEntry.calendars.map((c) => (c.id === id ? { ...c, hidden } : c)));
    // Its events leave the grid and come back at once when it is shown again (or the hide fails),
    // even while its machine reads nothing; the next read confirms.
    if (hidden) {
      const was = snapshotByCalendar(id);
      if (was.size) eventsOfHiddenCalendar.set(id, was);
      dropCalendarEvents(id);
    } else {
      const was = eventsOfHiddenCalendar.get(id);
      eventsOfHiddenCalendar.delete(id);
      if (was) restoreByCalendar(was);
    }
  },
  // Shown again: the server sends its events only once it holds that.
  landed: (_id, hidden) => { if (!hidden) void refetchLiveCalendarRanges(); },
  onFailure: ({ id, hidden, error }) => {
    log.warn('calendar', 'calendar visibility write failed, refetching', { calendarId: id, hidden, error: String(error).slice(0, 200) });
    void refetchLiveCalendarRanges();
  },
  begin: startWrite,
  end: settleWrite,
  ready: whenCalendarTakesSettings,
});

/** The events a calendar hidden here took off the grid, by range, until it is shown again. */
const eventsOfHiddenCalendar = new Map<string, Map<string, CalendarEvent[]>>();

/** A calendar being hidden keeps its events off an answer read before the hide landed. */
function withoutPendingCalendars(events: CalendarEvent[]): CalendarEvent[] {
  return events.some((e) => calendarVisibility.pending(e.calendarId) === true) ? events.filter((e) => calendarVisibility.pending(e.calendarId) !== true) : events;
}

function snapshotByCalendar(calendarId: string): Map<string, CalendarEvent[]> {
  const before = new Map<string, CalendarEvent[]>();
  for (const [key, entry] of entries) {
    const mine = entry.events.filter((e) => e.calendarId === calendarId);
    if (mine.length) before.set(key, mine);
  }
  return before;
}

function dropCalendarEvents(calendarId: string): void {
  mapEntries((events) =>
    events.some((e) => e.calendarId === calendarId) ? events.filter((e) => e.calendarId !== calendarId) : events
  );
}

function restoreByCalendar(before: Map<string, CalendarEvent[]>): void {
  for (const [key, list] of before) {
    const entry = entries.get(key);
    if (!entry) continue;
    const known = new Set(entry.events.map((e) => e.id));
    const missing = list.filter((e) => !known.has(e.id));
    if (missing.length) setEntry(key, { ...entry, events: [...entry.events, ...missing] });
  }
}

/** Tests only: forget everything the store learned. */
export function __resetCalendarEventsStore(): void {
  entries.clear();
  loadedAt.clear();
  inflight.clear();
  wantsRefetch.clear();
  rangeSubs.clear();
  sourcesSubs.clear();
  writeFailureSubs.clear();
  sourcesEntry = { sources: [], calendars: [], calendarsLoaded: false, unavailable: false };
  calendarsInflight = null;
  writesInFlight = 0;
  pendingRefetch = false;
  provisionalSeq = 0;
  writeEpoch = 0;
  createdHere.clear();
  loadRetry.reset();
  visibility.reset();
  calendarVisibility.reset();
  eventsOfHiddenCalendar.clear();
  visibilityFailureSubs.clear();
  standsBound = false;
  __resetCalendarStandsForTest();
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
}

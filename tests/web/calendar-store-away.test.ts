import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CalendarEvent } from '../../web/src/api/calendar.js'

/**
 * The calendar store while the machine its plugin runs on is away (experiment plugin_backend_on_host;
 * 2026-11-30 review round 3, blockers 1 and 2). Fake machines and events only.
 *  1. An answer that read nothing (`unread`) never takes the events shown off the page, nor their read
 *     time; the page reads again once that machine is back.
 *  2. Hiding is by id alone: a calendar's hide sends that one id (never a list built from the calendars
 *     this page holds), and while nothing runs the plugin a hide waits here, shown, and goes once
 *     something does.
 */

const mocks = vi.hoisted(() => ({
  listCalendarEvents: vi.fn(),
  listCalendarSources: vi.fn(),
  updateCalendarSource: vi.fn(),
  setCalendarEventVisibility: vi.fn(),
  setCalendarVisibility: vi.fn(),
  view: null as null | { away: { needs: string; settingsSave: boolean } | null },
  /** A view of it is mounted (peekPluginRunsOn reads null while none is). */
  mounted: true,
  listeners: new Set<() => void>(),
  experimentOn: true,
}))

vi.mock('@/api/calendar', () => ({
  listCalendarEvents: mocks.listCalendarEvents,
  listCalendarSources: mocks.listCalendarSources,
  updateCalendarSource: mocks.updateCalendarSource,
  updateCalendarEvent: vi.fn(),
  createCalendarEvent: vi.fn(),
  deleteCalendarEvent: vi.fn(),
  setCalendarEventVisibility: mocks.setCalendarEventVisibility,
  setCalendarVisibility: mocks.setCalendarVisibility,
}))
vi.mock('@/utils/log', () => ({ log: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } }))
vi.mock('@/hooks/useExperimental', () => ({ experimentalOn: () => mocks.experimentOn }))
vi.mock('@/hooks/usePluginRunsOn', () => ({
  peekPluginRunsOn: () => (mocks.mounted ? mocks.view : null),
  lastPluginRunsOn: () => mocks.view,
  subscribePluginRunsOn: (_id: string, fn: () => void) => { mocks.listeners.add(fn); return () => { mocks.listeners.delete(fn) } },
}))

import {
  __resetCalendarEventsStore,
  calendarRangeKey,
  ensureCalendarRange,
  ensureCalendarsLoaded,
  getCalendarRange,
  getCalendarSourcesEntry,
  loadCalendarRange,
  setCalendarEventHidden,
  setCalendarHidden,
  subscribeCalendarRange,
} from '../../web/src/stores/calendar-events-store.js'

const DAY = '2026-09-03'
const KEY = calendarRangeKey(DAY, DAY)
const READ_AT = '2026-09-03T08:02:00.000Z'
const AWAY = { needs: 'Needs Home Mac, which is not answering' }

function event(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ev-1', source: 'eventkit', calendarId: 'cal-work', calendarName: 'Work', accountName: 'Fake account',
    title: 'Standup', start: `${DAY}T09:00:00`, end: `${DAY}T09:30:00`, allDay: false, ...over,
  }
}

/** Where the plugin stands, as the Runs on read would say it, told to every reader. */
function stand(away: null | { settingsSave: boolean }): void {
  mocks.view = { away: away ? { ...AWAY, ...away } : null }
  for (const fn of [...mocks.listeners]) fn()
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('the calendar store while its machine is away', () => {
  beforeEach(() => {
    __resetCalendarEventsStore()
    for (const fn of [mocks.listCalendarEvents, mocks.listCalendarSources, mocks.updateCalendarSource, mocks.setCalendarEventVisibility, mocks.setCalendarVisibility]) fn.mockReset()
    mocks.view = { away: null }
    mocks.mounted = true
    mocks.experimentOn = true
  })

  it('a hide that waited goes when the plugin runs again, though no view was mounted when the store first looked', async () => {
    // The plugin page read "nothing runs it", then the Calendar page mounts: its first read is the same
    // answer (no change, so no one is told), and the boot hold ends later (2026-11-30 real-server run).
    mocks.view = { away: { ...AWAY, settingsSave: false } }
    mocks.mounted = false
    const off = subscribeCalendarRange(KEY, () => {})
    mocks.listCalendarEvents.mockResolvedValue({ events: [event()], sources: [] })
    ensureCalendarRange(DAY, DAY)
    await loadCalendarRange(KEY)
    mocks.mounted = true
    const hid = setCalendarEventHidden('ev-1', true)
    await flush()
    expect(mocks.setCalendarEventVisibility).not.toHaveBeenCalled()
    mocks.setCalendarEventVisibility.mockResolvedValue({ id: 'ev-1', hidden: true })
    stand({ settingsSave: true })
    await hid
    expect(mocks.setCalendarEventVisibility.mock.calls).toEqual([['ev-1', true]])
    off()
  })

  it('online, then an answer that read nothing, then back: the events stay with their read time, and are read again', async () => {
    const off = subscribeCalendarRange(KEY, () => {})
    mocks.listCalendarEvents.mockResolvedValue({ events: [event(), event({ id: 'ev-2', title: 'Review' })], sources: [{ id: 'eventkit', available: true, enabled: true, lastRefresh: READ_AT }] })
    ensureCalendarRange(DAY, DAY)
    await loadCalendarRange(KEY)
    expect(getCalendarRange(KEY).events.map((e) => e.id)).toEqual(['ev-1', 'ev-2'])

    // Home Mac away: this server answers with nothing read (the source on, none of it answering).
    stand({ settingsSave: true })
    mocks.listCalendarEvents.mockResolvedValue({ events: [], unread: true, sources: [{ id: 'eventkit', available: false, enabled: true, reason: 'unsupported-platform' }] })
    await loadCalendarRange(KEY, true)
    expect(getCalendarRange(KEY).events.map((e) => e.id)).toEqual(['ev-1', 'ev-2'])
    expect(getCalendarRange(KEY).error).toBeUndefined()
    expect(getCalendarSourcesEntry().sources[0]).toMatchObject({ available: false, lastRefresh: READ_AT })

    // Back: read again by itself, and what it reads now is what shows.
    mocks.listCalendarEvents.mockResolvedValue({ events: [event({ id: 'ev-3', title: 'Planning' })], sources: [{ id: 'eventkit', available: true, enabled: true, lastRefresh: '2026-09-03T09:00:00.000Z' }] })
    mocks.listCalendarSources.mockResolvedValue({ sources: [], calendars: [] })
    const asked = mocks.listCalendarEvents.mock.calls.length
    stand(null)
    await vi.waitFor(() => expect(getCalendarRange(KEY).events.map((e) => e.id)).toEqual(['ev-3']))
    expect(mocks.listCalendarEvents.mock.calls.length).toBe(asked + 1)
    expect(mocks.listCalendarSources).toHaveBeenCalledTimes(1)
    off()
  })

  it('a calendars read that read nothing keeps the calendars shown and their read time', async () => {
    mocks.listCalendarSources.mockResolvedValueOnce({ sources: [{ id: 'eventkit', available: true, enabled: true, lastRefresh: READ_AT }], calendars: [
      { id: 'cal-work', title: 'Work', account: 'Fake account', readonly: false, hidden: false },
      { id: 'cal-old', title: 'Old', account: 'Fake account', readonly: false, hidden: true },
    ] })
    await ensureCalendarsLoaded()
    mocks.listCalendarSources.mockResolvedValueOnce({ sources: [{ id: 'eventkit', available: false, enabled: true }], calendars: [], unread: true })
    await ensureCalendarsLoaded(true)
    expect(getCalendarSourcesEntry().calendars.map((c) => `${c.id}:${c.hidden}`)).toEqual(['cal-work:false', 'cal-old:true'])
    expect(getCalendarSourcesEntry().sources[0]).toMatchObject({ available: false, lastRefresh: READ_AT })
    expect(getCalendarSourcesEntry().unavailable).toBe(false)
  })

  it('a real empty answer (something read, and nothing there) empties the page as before', async () => {
    const off = subscribeCalendarRange(KEY, () => {})
    mocks.listCalendarEvents.mockResolvedValue({ events: [event()], sources: [] })
    ensureCalendarRange(DAY, DAY)
    await loadCalendarRange(KEY)
    mocks.listCalendarEvents.mockResolvedValue({ events: [], sources: [{ id: 'eventkit', available: true, enabled: true }] })
    await loadCalendarRange(KEY, true)
    expect(getCalendarRange(KEY).events).toEqual([])
    off()
  })

  it('a calendar is hidden and shown by its id alone, even with no list of calendars on the page', async () => {
    const off = subscribeCalendarRange(KEY, () => {})
    mocks.listCalendarEvents.mockResolvedValue({ events: [event(), event({ id: 'ev-h', calendarId: 'cal-home' })], sources: [] })
    ensureCalendarRange(DAY, DAY)
    await loadCalendarRange(KEY)
    stand({ settingsSave: true })
    mocks.setCalendarVisibility.mockResolvedValue({ id: 'cal-home', hidden: true })
    await setCalendarHidden('cal-home', true)
    expect(mocks.setCalendarVisibility).toHaveBeenCalledWith('cal-home', true)
    expect(mocks.updateCalendarSource).not.toHaveBeenCalled()
    expect(mocks.listCalendarSources).not.toHaveBeenCalled()
    expect(getCalendarRange(KEY).events.map((e) => e.id)).toEqual(['ev-1'])

    // Shown again: its events are back at once, though the server reads nothing now (its machine away).
    mocks.setCalendarVisibility.mockResolvedValue({ id: 'cal-home', hidden: false })
    mocks.listCalendarEvents.mockResolvedValue({ events: [], unread: true, sources: [] })
    const shown = setCalendarHidden('cal-home', false)
    expect(getCalendarRange(KEY).events.map((e) => e.id)).toEqual(['ev-1', 'ev-h'])
    await shown
    await flush()
    expect(getCalendarRange(KEY).events.map((e) => e.id)).toEqual(['ev-1', 'ev-h'])
    expect(mocks.setCalendarVisibility).toHaveBeenLastCalledWith('cal-home', false)
    off()
  })

  it('nothing runs the plugin: a hide waits here by its id, shown, and only the last intent goes once something runs it', async () => {
    const off = subscribeCalendarRange(KEY, () => {})
    mocks.listCalendarEvents.mockResolvedValue({ events: [event(), event({ id: 'ev-h', calendarId: 'cal-home' })], sources: [] })
    ensureCalendarRange(DAY, DAY)
    await loadCalendarRange(KEY)
    stand({ settingsSave: false })

    const hidEvent = setCalendarEventHidden('ev-1', true)
    const hidCalendar = setCalendarHidden('cal-home', true)
    await flush()
    // Shown at once, sent nowhere.
    expect(getCalendarRange(KEY).events.find((e) => e.id === 'ev-1')?.hidden).toBe(true)
    expect(getCalendarRange(KEY).events.some((e) => e.id === 'ev-h')).toBe(false)
    expect(mocks.setCalendarEventVisibility).not.toHaveBeenCalled()
    expect(mocks.setCalendarVisibility).not.toHaveBeenCalled()
    // Changed again while it waits: only the last one goes.
    const shownAgain = setCalendarEventHidden('ev-1', false)
    const hidAgain = setCalendarEventHidden('ev-1', true)

    mocks.setCalendarEventVisibility.mockResolvedValue({ id: 'ev-1', hidden: true })
    mocks.setCalendarVisibility.mockResolvedValue({ id: 'cal-home', hidden: true })
    stand({ settingsSave: true })
    await Promise.all([hidEvent, hidCalendar, shownAgain, hidAgain])
    expect(mocks.setCalendarEventVisibility.mock.calls).toEqual([['ev-1', true]])
    expect(mocks.setCalendarVisibility.mock.calls).toEqual([['cal-home', true]])
    off()
  })

  it('with the experiment off, a calendar is hidden through the list as before', async () => {
    mocks.experimentOn = false
    mocks.view = null
    mocks.listCalendarSources.mockResolvedValue({ sources: [{ id: 'eventkit', available: true, enabled: true }], calendars: [
      { id: 'cal-work', title: 'Work', account: 'Fake account', readonly: false, hidden: false },
      { id: 'cal-home', title: 'Home', account: 'Fake account', readonly: false, hidden: true },
    ] })
    mocks.updateCalendarSource.mockResolvedValue({ sources: [] })
    await setCalendarHidden('cal-work', true)
    expect(mocks.setCalendarVisibility).not.toHaveBeenCalled()
    expect(mocks.updateCalendarSource).toHaveBeenCalledWith({ hidden_calendar_ids: ['cal-work', 'cal-home'], visible_calendar_ids: null })
  })
})

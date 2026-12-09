/**
 * What a calendar op refused is thrown with its status and code, so every client and real use read
 * it as the caller's to fix or as a refusal, never as a fault of the plugin's own.
 *
 * 2026-12-09: a session called calendar_query with `from: "2026-12-10T00:00:00-08:00"` three times.
 * The tool answered `Error: from/to must be YYYY-MM-DD...`, the op turned that text into a bare
 * throw, the relay answered `internal`, and real use counted three thrown errors (16.7% of the
 * op's uses) against a watch on a change that never touched the calendar.
 *
 * Each calendar action is listed below with a call its own check refuses (or, for one that checks
 * nothing itself, a refusal of the calendar's): a new action fails here until it is listed.
 */
import { describe, expect, it } from 'vitest'
import { createCalendarActions, asTool } from '../../src/integrations/calendar/tools.js'
import { calendarOpError } from '../../src/integrations/calendar/op-errors.js'
import { CALENDAR_ERROR_STATUS, CALENDAR_FAULT_CODES, calendarErrorStatus, dayRangeRefusal } from '../../src/integrations/calendar/errors.js'
import { CalendarHelperError } from '../../src/core/calendar/helper-error.js'
import { codedRefusalOf, isBadArgumentStatus, refusal } from '../../src/lib/coded-refusal.js'
import fs from 'node:fs'
import path from 'node:path'
import type { CalendarService } from '../../src/integrations/calendar/service.js'

const ROOT = path.resolve(__dirname, '../..')

/** A service whose every call refuses: only an action that reaches it gets this far. */
const service = new Proxy({}, {
  get: () => async () => { throw new CalendarHelperError('That event is not in the calendar.', 'not-found') },
}) as unknown as CalendarService
const actions = createCalendarActions(() => service, async () => {})

/** Each action, the call it refuses, and what kind of refusal that is. */
const REFUSED: Record<string, { args: Record<string, unknown>; status: number }> = {
  // The real call of 12-09: a time, a zone, then a time without one.
  calendar_query: { args: { from: '2026-12-10T00:00:00-08:00', to: '2026-12-10T23:59:59-08:00' }, status: 400 },
  calendar_event_create: { args: { title: 'Focus', start: '2026-12-10 09:00' }, status: 400 },
  calendar_event_update: { args: { id: 'ev-1', start: '2026-12-10T09:00:00Z', end: '2026-12-10T10:00:00Z' }, status: 400 },
  // Delete checks nothing itself: an id the calendar does not hold is its refusal, a 404.
  calendar_event_delete: { args: { id: 'ev-nope' }, status: 404 },
  calendar_event_visibility: { args: { id: 'ev-1', hidden: 'yes' }, status: 400 },
}

describe('a calendar op refuses with its status and code', () => {
  it('lists every calendar action', () => {
    expect(actions.map((a) => a.name).sort()).toEqual(Object.keys(REFUSED).sort())
  })

  for (const [name, { args, status }] of Object.entries(REFUSED)) {
    it(`${name}: what it refuses is a ${status}, a ${isBadArgumentStatus(status) ? 'bad argument' : 'refusal'}, never a fault`, async () => {
      const action = actions.find((a) => a.name === name)!
      const err = await action.run(args).then(() => null, (e: unknown) => e)
      expect(err).toBeInstanceOf(Error)
      const coded = codedRefusalOf(calendarOpError(err))
      expect(coded?.status).toBe(status)
      expect(coded?.code).toMatch(/^[a-z][a-z0-9_]*$/)
      // The model tool answers the same refusal as text that opens with `Error`, as before.
      expect(await asTool(action).execute(args)).toMatch(/^Error[ :]/)
    })
  }

  it('the 12-09 call is told what it sent and what a day looks like', async () => {
    const query = actions.find((a) => a.name === 'calendar_query')!
    const err = await query.run(REFUSED.calendar_query.args).then(() => null, (e: unknown) => e)
    const coded = codedRefusalOf(calendarOpError(err))
    expect(coded).toMatchObject({ status: 400, code: 'usage' })
    expect(coded?.message).toBe('from/to must be YYYY-MM-DD, a day with no time or zone, such as 2026-12-10 (from "2026-12-10T00:00:00-08:00", to "2026-12-10T23:59:59-08:00").')
    expect(await asTool(query).execute(REFUSED.calendar_query.args)).toBe(`Error: ${coded?.message}`)
    // Two days the wrong way round say so, not that a day looks wrong.
    expect(dayRangeRefusal('2026-12-11', '2026-12-10')).toBe('from must not be after to (from "2026-12-11", to "2026-12-10").')
    expect(dayRangeRefusal('2026-12-10', '2026-12-10')).toBeNull()
  })

  it('a calendar this box never runs is a 501, one turned off a 409; a sign-in that ended is the person\'s; a failure stays a fault', () => {
    // Off or not set up passes once the person sets it; a follower never reads calendars.
    expect(codedRefusalOf(calendarOpError(new CalendarHelperError('Calendar is off.', 'disabled')))).toMatchObject({ status: 409, code: 'disabled' })
    expect(codedRefusalOf(calendarOpError(new CalendarHelperError('Calendars are read on the Mac.', 'cloud')))).toMatchObject({ status: 501, code: 'cloud' })
    expect(codedRefusalOf(calendarOpError(new CalendarHelperError('The approval was cancelled.', 'approval-canceled')))).toMatchObject({ status: 403, code: 'approval_canceled' })
    expect(codedRefusalOf(calendarOpError(new CalendarHelperError('Sign in to the calendar again.', 'needs-sign-in')))).toMatchObject({ status: 409, code: 'needs_sign_in' })
    // The helper crashed or the server answered 500: the plugin's own fault, in its own words.
    const fault = calendarOpError(new CalendarHelperError('helper exited 9', 'fetch-error'))
    expect(codedRefusalOf(fault)).toBeNull()
    expect(fault.message).toBe('helper exited 9 (fetch-error)')
    const crash = new TypeError('x is undefined')
    expect(calendarOpError(crash)).toBe(crash)
    // A refusal a core call inside an action threw (a config write) keeps its own status and code.
    const core = refusal('bad_input', 'hidden_event_ids is full', 400)
    expect(calendarOpError(core)).toBe(core)
  })

  it('every helper code thrown in src/ is in the status table or named a fault', () => {
    // Each `new CalendarHelperError(<words>, '<code>')`, however its words are written.
    const files = (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'))
    const codes = [...new Set(files.flatMap((f) => [...fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')
      .matchAll(/new CalendarHelperError\((?:[^;])*?,\s*'([a-z][a-z-]*)'\s*\)/g)].map((m) => m[1])))]
    expect(codes.length).toBeGreaterThanOrEqual(8)
    const known = new Set([...Object.keys(CALENDAR_ERROR_STATUS), ...CALENDAR_FAULT_CODES])
    expect(codes.filter((c) => !known.has(c)), 'a new helper code: give it a status in errors.ts CALENDAR_ERROR_STATUS, or list it in CALENDAR_FAULT_CODES').toEqual([])
  })

  it('the routes answer each helper code by the same table', () => {
    expect(['not-found', 'usage', 'readonly', 'needs-sign-in', 'cloud', 'fetch-error'].map(calendarErrorStatus))
      .toEqual([404, 400, 409, 409, 503, 502])
  })
})

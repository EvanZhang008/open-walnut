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
import { calendarErrorStatus, calendarOpError } from '../../src/integrations/calendar/op-errors.js'
import { CalendarHelperError } from '../../src/core/calendar/helper-error.js'
import { codedRefusalOf, isBadArgumentStatus } from '../../src/lib/coded-refusal.js'
import type { CalendarService } from '../../src/integrations/calendar/service.js'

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

  it('the 12-09 call names what a day is', async () => {
    const query = actions.find((a) => a.name === 'calendar_query')!
    const err = await query.run(REFUSED.calendar_query.args).then(() => null, (e: unknown) => e)
    const coded = codedRefusalOf(calendarOpError(err))
    expect(coded).toMatchObject({ status: 400, code: 'usage' })
    expect(coded?.message).toMatch(/YYYY-MM-DD \(a day, no time\)/)
    expect(await asTool(query).execute(REFUSED.calendar_query.args)).toBe('Error: from/to must be YYYY-MM-DD (a day, no time) with from <= to.')
  })

  it('a calendar this box does not run is a 501; a failure stays a fault', () => {
    expect(codedRefusalOf(calendarOpError(new CalendarHelperError('Calendar is off.', 'disabled')))).toMatchObject({ status: 501, code: 'disabled' })
    expect(codedRefusalOf(calendarOpError(new CalendarHelperError('The approval was cancelled.', 'approval-canceled')))).toMatchObject({ status: 403, code: 'approval_canceled' })
    // The helper crashed or the server answered 500: the plugin's own fault, in the tool's words.
    const fault = calendarOpError(new CalendarHelperError('helper exited 9', 'fetch-error'))
    expect(codedRefusalOf(fault)).toBeNull()
    expect(fault.message).toBe('Error (fetch-error): helper exited 9')
    expect(codedRefusalOf(calendarOpError(new TypeError('x is undefined')))).toBeNull()
  })

  it('the routes answer each helper code by the same table', () => {
    expect([calendarErrorStatus('not-found'), calendarErrorStatus('usage'), calendarErrorStatus('readonly'), calendarErrorStatus('cloud'), calendarErrorStatus('fetch-error')])
      .toEqual([404, 400, 409, 503, 502])
  })
})

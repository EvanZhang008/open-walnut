/**
 * The report a close carries from the cloud companion to the Mac (src/core/offline-merge/carried-report.ts):
 * what is carried, and when the Mac may write it.
 */
import { describe, expect, it } from 'vitest'
import { carriedReportOf, closeStandsUnreported, readCarriedReport } from '../../../src/core/offline-merge/carried-report.js'

const at = Date.parse('2026-03-02T10:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

describe('a carried close report', () => {
  const closed = iso(at)
  it('carries this close\'s words and writer; an empty close carries its writer alone', () => {
    expect(carriedReportOf({ completed_at: closed, result_report: { via: 'complete', at: iso(at - 20), result: 'Done', not_done: ['one left'], by: 'task:acme-1' } })).toEqual({ result: 'Done', not_done: ['one left'], by: 'task:acme-1' })
    expect(carriedReportOf({ completed_at: closed, result_report: { via: 'complete', at: iso(at - 20), by: 'human' } })).toEqual({ by: 'human' })
  })

  it('never carries a report an earlier close left on the row (a reopen, then a close that said nothing)', () => {
    expect(carriedReportOf({ completed_at: closed, result_report: { via: 'complete', at: iso(at - 3_600_000), result: 'First close' } })).toBeUndefined()
    expect(carriedReportOf({ result_report: { via: 'complete', at: iso(at), result: 'No completion time' } })).toBeUndefined()
  })

  it('carries a settle made with the close, with the fresh words beside it', () => {
    const settled = { at: iso(at - 10), how: 'dropped' as const, by: 'human' }
    expect(carriedReportOf({ completed_at: closed, result_report: { via: 'complete', at: iso(at - 3_600_000), not_done: ['one left'], settled } })).toEqual({ not_done: ['one left'], settled })
    expect(carriedReportOf({ completed_at: closed, result_report: { via: 'complete', at: iso(at - 10), result: 'Forced', evidence: ['log'], owed: { items: ['one left'], ask: 'Decide', at: iso(at), by: 'task:acme-1', settled: { at: iso(at - 10), how: 'taken' } } } as never }))
      .toEqual({ result: 'Forced', evidence: ['log'], settled: { at: iso(at - 10), how: 'taken' } })
  })

  it('carries nothing for a reply\'s report', () => {
    expect(carriedReportOf({ completed_at: closed, result_report: { via: 'reply', at: iso(at - 10), result: 'Answer' } })).toBeUndefined()
    expect(carriedReportOf({ completed_at: closed })).toBeUndefined()
  })

  it('reads only a report of its shape', () => {
    expect(readCarriedReport({ result: 'Done', by: 'task:acme-1' })).toEqual({ result: 'Done', by: 'task:acme-1' })
    expect(readCarriedReport({ result: 42 })).toBeUndefined()
    expect(readCarriedReport({ not_done: ['a', 7] })).toBeUndefined()
    expect(readCarriedReport({ settled: { at: 'not a time', how: 'taken' } })).toBeUndefined()
    expect(readCarriedReport({ settled: { at: iso(at), how: 'lost' } })).toBeUndefined()
    expect(readCarriedReport({ settled: { at: iso(at), how: 'taken', by: 'someone else' } })).toEqual({ settled: { at: iso(at), how: 'taken' } })
    // A writer not of its form is left off, the words stay.
    expect(readCarriedReport({ result: 'Done', by: 'someone else' })).toEqual({ result: 'Done' })
    expect(readCarriedReport(null)).toBeUndefined()
  })

  it('is written only while the close it came with stands and no later report is on the row', () => {
    const row = { phase: 'COMPLETE' as const, completed_at: closed }
    expect(closeStandsUnreported({ ...row }, at)).toBe(true)
    // An earlier report (an earlier close's) is replaced; this close's own (timed at it) is written the same again.
    expect(closeStandsUnreported({ ...row, result_report: { via: 'complete', at: iso(at - 60_000) } }, at)).toBe(true)
    expect(closeStandsUnreported({ ...row, result_report: { via: 'complete', at: closed } }, at)).toBe(true)
    // A report the Mac wrote after it.
    expect(closeStandsUnreported({ ...row, result_report: { via: 'complete', at: iso(at + 5) } }, at)).toBe(false)
    // Reopened, or closed again later on the Mac.
    expect(closeStandsUnreported({ phase: 'IN_PROGRESS', completed_at: closed }, at)).toBe(false)
    expect(closeStandsUnreported({ phase: 'COMPLETE', completed_at: iso(at + 60_000) }, at)).toBe(false)
    expect(closeStandsUnreported({ phase: 'COMPLETE' }, at)).toBe(false)
  })
})

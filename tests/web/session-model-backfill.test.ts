/**
 * A model-less session panel reads its record again for the model only on a status change that is
 * news and ends no running turn (web/src/components/sessions/model-backfill.ts).
 *
 * 2026-12-12 (task 9bceb9f2): tests/e2e/browser/app-responsiveness-budget.spec.ts red in main's
 * full runs. On a runner with four workers the first send of its model-less fixture session read
 * the record three times, every one a backfill ask (`running`, a `stopped`, the result with two
 * more `stopped`): the guard allows two.
 */
import { describe, expect, it } from 'vitest'
import { modelBackfillAsks, newModelBackfill } from '@/components/sessions/model-backfill'

describe('the model backfill of a model-less session', () => {
  it('asks once for a send\'s statuses: none while the turn runs, one for its end, none for the end repeated', () => {
    const b = newModelBackfill()
    const asks = ['running', 'stopped', 'stopped', 'stopped'].map((s) => modelBackfillAsks(b, 's-1', s))
    expect(asks).toEqual([false, true, false, false])
  })

  it('asks for an idle launch, again for a status that is news, and always for an event with no status', () => {
    const b = newModelBackfill()
    expect(modelBackfillAsks(b, 's-1', 'idle')).toBe(true)
    expect(modelBackfillAsks(b, 's-1', 'idle')).toBe(false)
    expect(modelBackfillAsks(b, 's-1', 'error')).toBe(true)
    expect(modelBackfillAsks(b, 's-1', undefined)).toBe(true)
    expect(modelBackfillAsks(b, 's-1', undefined)).toBe(true)
    expect(modelBackfillAsks(b, 's-1', 'error')).toBe(true)
  })

  it('starts over for another session the panel moved to', () => {
    const b = newModelBackfill()
    expect(modelBackfillAsks(b, 's-1', 'idle')).toBe(true)
    expect(modelBackfillAsks(b, 's-2', 'idle')).toBe(true)
  })
})

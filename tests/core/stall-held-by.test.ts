/** What a stall line names as holding the loop (heldByOf): never the section that was only open meanwhile. */
import { expect, it } from 'vitest'
import { heldByOf } from '../../src/core/stall-cause.js'

const holds = [{ id: '9-1', gapMs: 210 }, { id: '9-2', gapMs: 640 }]
const gc = (ms: number) => ({ kind: 'runtime', what: 'fullGC', site: 'askGc gc.ts:1', ms, maxMs: ms })

it('names the blocking call that covers the hold, with its label when it has one', () => {
  const calls = [
    { kind: 'sqlite', what: 'SELECT 1', site: 'readRow a.ts:1', ms: 40, maxMs: 40 },
    { kind: 'sqlite', what: 'COMMIT', site: 'run b.ts:2', label: 'rows.batch', ms: 900, maxMs: 620 },
  ]
  expect(heldByOf(650, { blocking: { calls }, holds })).toBe('sqlite COMMIT rows.batch')
})

it('many short calls that add up to the time name nothing: the longest hold\'s record has the stacks', () => {
  const calls = [{ kind: 'sqlite', what: 'SELECT 1', site: 'readRow a.ts:1', ms: 900, maxMs: 12 }]
  expect(heldByOf(650, { blocking: { calls }, holds })).toBe('flight record 9-2')
})

it('a call must cover 70% of the hold: a shorter one elsewhere in the window is not what held it', () => {
  expect(heldByOf(600, { blocking: { calls: [gc(250)] }, holds: [{ id: '9-3', gapMs: 620 }] })).toBe('flight record 9-3')
  expect(heldByOf(1000, { blocking: { calls: [gc(699)] } })).toBeNull()
  expect(heldByOf(1000, { blocking: { calls: [gc(700)] } })).toBe('runtime fullGC askGc gc.ts:1')
})

it('on the probe line the hold is the noted one when that is longer than the lateness', () => {
  // The hold began 900 ms before the probe was due: a 250 ms call is not most of it.
  expect(heldByOf(300, { blocking: { calls: [gc(250)] }, holds: [{ id: '9-4', gapMs: 1200 }] })).toBe('flight record 9-4')
})

it('points to no record that is not there: past the hourly cap, noted before any window, or of a much shorter hold', () => {
  for (const mark of [{ cap: 'past' }, { cap: 'full' }, { unfiled: true }]) {
    expect(heldByOf(650, { holds: [{ id: '9-1', gapMs: 260 }, { id: '9-2', gapMs: 640, ...mark }] })).toBeNull()
  }
  expect(heldByOf(1200, { holds: [{ id: '9-1', gapMs: 260 }] })).toBeNull()
})

it('says null when nothing was recorded', () => {
  expect(heldByOf(300, {})).toBeNull()
  expect(heldByOf(300, { blocking: { calls: [] }, holds: [] })).toBeNull()
})

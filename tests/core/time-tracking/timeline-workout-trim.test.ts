/**
 * A workout interval that overlaps a later sleep interval is trimmed to
 * LEFT_RUNNING_KEEP_MS, or to the start of the sleep interval when that comes
 * first. An interval with no overlap, or one that starts inside sleep, is unchanged.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('timeline-workout-trim'))

import { LEFT_RUNNING_KEEP_MS, trimLeftRunningWorkout } from '../../../src/core/time-tracking/timeline/core-sources.js'

/** Abstract timeline: an offset in hours and minutes from a fixed origin, not a time of day. */
const ORIGIN_MS = Date.UTC(2030, 0, 1)
const at = (hours: number, minutes = 0): number => ORIGIN_MS + (hours * 60 + minutes) * 60_000
const SLEEP_INTERVALS: Array<[number, number]> = [[at(100), at(106)]]

describe('trimLeftRunningWorkout', () => {
  it('keeps LEFT_RUNNING_KEEP_MS of a workout interval that overlaps a later sleep interval', () => {
    expect(trimLeftRunningWorkout(at(95), at(107), SLEEP_INTERVALS)).toEqual({ endMs: at(95) + LEFT_RUNNING_KEEP_MS, trimmed: true })
  })

  it('ends at the start of the sleep interval when that comes first', () => {
    expect(trimLeftRunningWorkout(at(99), at(107), SLEEP_INTERVALS)).toEqual({ endMs: at(100), trimmed: true })
  })

  it('leaves unchanged an interval with no sleep overlap, and one that starts inside a sleep interval', () => {
    expect(trimLeftRunningWorkout(at(119), at(120, 45), SLEEP_INTERVALS)).toEqual({ endMs: at(120, 45), trimmed: false })
    expect(trimLeftRunningWorkout(at(102), at(102, 30), SLEEP_INTERVALS)).toEqual({ endMs: at(102, 30), trimmed: false })
  })
})

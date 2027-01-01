/**
 * What a press of Stop is about (src/core/sessions/stop-press.ts): what worked when it was pressed, never
 * what was given its work later, each press by its own time. What cannot be told ends nothing.
 */
import { describe, expect, it } from 'vitest'
import { pressIsAbout, startOf } from '../../../src/core/sessions/stop-press.js'

const T = Date.parse('2026-12-01T10:00:00.000Z')
const at = (s: number) => new Date(T + s * 1_000).toISOString()
const stop = (over: object = {}) => ({ id: 'stop-1', requestedAt: at(0), state: 'pending' as const, ...over })
const work = (s: number, slackMs: number | undefined = 1_000) => ({ work: { at: at(s), ...(slackMs !== undefined ? { slackMs } : {}) } })
const began = (s: number, slackMs = 1_000) => ({ atMs: T + s * 1_000, slackMs })

describe('a stop sent later than it was asked', () => {
  it.each([
    ['nothing was given since', stop(), undefined, 'sent'],
    ['work was given before the press', stop(work(-60)), undefined, 'sent'],
    ['work was given after the press', stop(work(60)), undefined, 'over'],
    ['work was given within what the clocks may be off', stop(work(0.5)), undefined, 'unclear'],
    ['work was given just before, within that too', stop(work(-0.5)), undefined, 'unclear'],
    ['the clock of that work was never compared', stop({ work: { at: at(3_600) } }), undefined, 'unclear'],
    ['the last of three presses came after the work', stop({ ...work(60), again: { at: at(120) } }), undefined, 'sent'],
    ['the last press came before the work too', stop({ ...work(60), again: { at: at(30) } }), undefined, 'over'],
    ['its host carried it out and started the session behind it, by one clock', stop({ doneAt: at(7), work: { at: at(7) } }), undefined, 'over'],
    ['its host carried it out, the work was there before', stop({ doneAt: at(7), ...work(3) }), undefined, 'sent'],
    ['its host did it long ago, asked once', stop(), began(60), 'over'],
    ['its host did it long ago and cannot say since when that process runs, asked once', stop(), 'untold', 'over'],
    ['asked again after that process was started', stop({ again: { at: at(120) } }), began(60), 'sent'],
    ['asked again before that process was started', stop({ again: { at: at(30) } }), began(60), 'over'],
    ['asked again at about that time', stop({ again: { at: at(60.5) } }), began(60), 'unclear'],
    ['asked again, and the host cannot say when it was started', stop({ again: { at: at(120) } }), 'untold', 'unclear'],
    ['asked again while that process worked, which was given more since', stop({ ...work(180), again: { at: at(120) } }), began(60), 'over'],
  ] as const)('%s', (_name, request, process, about) => {
    expect(pressIsAbout(request as never, process as never)).toBe(about)
  })

  it('reads when a process was started from how long ago the host says, whatever its clock: off by the trip and the host\'s whole seconds', () => {
    expect(startOf({ startedMsAgo: 60_000 }, T - 400, T)).toEqual({ atMs: T - 60_000, slackMs: 2_400 })
    expect(startOf({}, T - 400, T)).toBeUndefined()
  })
})

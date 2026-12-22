/**
 * The phone's session stream (src/web/session-event-sse.ts) on a `session:error`.
 *
 * A session:error that says `endedByPerson: true` is the exit of a process a person's Stop ended
 * (providers/claude-code-session.ts sayExitTurnEnd): their Stop, not a failure. The phone still needs
 * the turn to end, so the stream sends it the turn's end and never an `error` frame (an error banner
 * on the phone). Any other session:error still says the error, as before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-event-sse-error'))

const { frames } = vi.hoisted(() => ({ frames: [] as Array<{ key: string; event: string; data: unknown }> }))

vi.mock('../../src/web/sse-channels.js', () => ({
  emitSse: (key: string, event: string, data: unknown) => { frames.push({ key, event, data }) },
  attachSse: () => {},
  sseConnCount: () => 0,
  closeAllSseChannels: () => {},
}))

import { emitSessionEventSse, sessionChannelKey } from '../../src/web/session-event-sse.js'

describe('the phone stream on a session:error', () => {
  beforeEach(() => { frames.length = 0 })

  it('an exit a person\'s Stop ended (endedByPerson) ends the turn with no error frame', async () => {
    await emitSessionEventSse('s-stop', 'session:error', { sessionId: 's-stop', error: 'Process exited unexpectedly', endedByPerson: true }, 'session-runner')
    expect(frames.filter((f) => f.event === 'error'), 'no error banner for the person\'s own Stop').toEqual([])
    expect(frames, 'the turn ends on the phone').toEqual([{ key: sessionChannelKey('s-stop'), event: 'turn-end', data: {} }])
  })

  it('any other session:error still sends the error frame, and no turn-end of its own', async () => {
    await emitSessionEventSse('s-fail', 'session:error', { sessionId: 's-fail', error: 'Process exited with code 1' }, 'session-runner')
    expect(frames).toEqual([{ key: sessionChannelKey('s-fail'), event: 'error', data: { message: 'Process exited with code 1' } }])
  })

  it('a flag other than true is no person\'s Stop: the error frame as before', async () => {
    await emitSessionEventSse('s-odd', 'session:error', { sessionId: 's-odd', endedByPerson: 'yes' }, 'session-runner')
    expect(frames).toEqual([{ key: sessionChannelKey('s-odd'), event: 'error', data: { message: 'session error' } }])
  })
})

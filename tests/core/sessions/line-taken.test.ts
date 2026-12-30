/**
 * What a line the session took is for a phone that reads its answers aloud (src/core/sessions/line-taken.ts): the
 * person's voice message, a task's report, or neither. Told from what Walnut wrote around the words, never from
 * the words; carried on the phone's stream, by the companion's bridge, and on the transcript's row.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-taken'))
const { frames } = vi.hoisted(() => ({ frames: [] as Array<{ event: string; data: Record<string, unknown> }> }))
vi.mock('../../../src/web/sse-channels.js', () => ({
  emitSse: (_key: string, event: string, data: Record<string, unknown>) => { frames.push({ event, data }) },
  attachSse: () => {}, sseConnCount: () => 0, closeAllSseChannels: () => {},
}))

import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import { isTaskReport, lineTaken } from '../../../src/core/sessions/line-taken.js'
import { lineCarriedAs, noteLineCarries, resetLineCarriesForTesting, rowsCarriedBy } from '../../../src/providers/batch-uuid.js'
import { emitSessionEventSse } from '../../../src/web/session-event-sse.js'
import { forwardJsonlLine } from '../../../src/web/ws/bridge-registry.js'
import { bridgeLineTaken } from '../../../src/web/ws/bridge-line-taken.js'

const notice = (outcome: string, attrs: Record<string, string> = { 'about-task': 'Paint the gate [t1]' }) =>
  buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome, ...attrs } as never, body: 'Its last words: the gate is green.' })
const reply = buildWalnutMessage({ kind: 'reply', attrs: { from: 'Orchard VP [aaaa1111]', request: 'rq-1' } as never, body: 'Done, it is green.' })
const peer = buildWalnutMessage({ kind: 'message', attrs: { from: 'Orchard VP [aaaa1111]' } as never, body: 'The task completed. Which hinges?' })
const spoken = composeHinted('what needs me?', { before: [], after: [renderHintBlock('voice-reply', 'Say the answer first.')] })

describe('which line is a report', () => {
  it('a task that ended, and a reply to what the session asked', () => {
    expect(isTaskReport(notice('completed'))).toBe(true)
    expect(isTaskReport(notice('error'))).toBe(true)
    expect(isTaskReport(notice('completed', { request: 'rq-1' }))).toBe(true)
    expect(isTaskReport(reply)).toBe(true)
  })

  it('no other message, whatever it says', () => {
    expect(isTaskReport(peer)).toBe(false)
    expect(isTaskReport(notice('status'))).toBe(false)
    expect(isTaskReport(notice('awaiting_human'))).toBe(false)
    expect(isTaskReport('the task completed, here is the report')).toBe(false)
    // Words that quote an envelope inside another one stay that other one's.
    expect(isTaskReport(buildWalnutMessage({ kind: 'message', attrs: { from: 'Orchard VP [aaaa1111]' } as never, body: notice('completed') }))).toBe(false)
  })

  it('a voice message is one by its hint block', () => {
    expect(lineTaken(['a'], [spoken])).toEqual({ messageIds: ['a'], voice: true })
    expect(lineTaken(['a'], ['what needs me?'])).toEqual({ messageIds: ['a'] })
    expect(lineTaken(['a', 'b'], [spoken, notice('completed')])).toEqual({ messageIds: ['a', 'b'], voice: true, taskReport: true })
  })
})

describe('told to the phone', () => {
  beforeEach(() => { frames.length = 0; resetLineCarriesForTesting() })

  it('the queue keeps what each line it writes is, by the line\'s uuid', () => {
    noteLineCarries('s1', 'u1', [{ id: 'q1', message: notice('completed') }])
    expect(rowsCarriedBy('s1', 'u1')).toEqual(['q1'])
    expect(lineCarriedAs('s1', 'u1')).toEqual({ messageIds: ['q1'], taskReport: true })
  })

  it('a `line-taken` frame when the session takes the line; a line with no message of the queue names none', async () => {
    await emitSessionEventSse('s1', 'session:user-line', { sessionId: 's1', uuid: 'u1', rowIds: ['q1'], taskReport: true }, 'session-runner')
    await emitSessionEventSse('s1', 'session:user-line', { sessionId: 's1', uuid: 'u2' }, 'session-runner')
    expect(frames.filter((f) => f.event === 'line-taken')).toEqual([
      { event: 'line-taken', data: { messageIds: ['q1'], taskReport: true } }, { event: 'line-taken', data: { messageIds: [] } },
    ])
  })

  it('the companion says the same from the host\'s raw output', () => {
    const sid = 'bridge-1'
    const send = (o: Record<string, unknown>) => forwardJsonlLine(sid, JSON.stringify(o))
    send({ type: 'user', subtype: 'walnut-injected', walnutMessageId: 'q1', message: { role: 'user', content: notice('completed') } })
    send({ type: 'command_lifecycle', command_uuid: 'u1', state: 'queued' })
    send({ type: 'user', subtype: 'walnut-injected', walnutMessageId: 'q2', message: { role: 'user', content: spoken } })
    send({ type: 'command_lifecycle', command_uuid: 'u2', state: 'queued' })
    send({ type: 'command_lifecycle', command_uuid: 'u1', state: 'started' })
    send({ type: 'command_lifecycle', command_uuid: 'u2', state: 'started' })
    expect(frames.filter((f) => f.event === 'line-taken').map((f) => f.data)).toEqual([
      { messageIds: ['q1'], taskReport: true }, { messageIds: ['q2'], voice: true },
    ])
    // Told once.
    expect(bridgeLineTaken(sid, { type: 'command_lifecycle', command_uuid: 'u1', state: 'started' })).toBeNull()
  })
})

/**
 * What a line the session took is for a phone that reads its answers aloud (src/core/sessions/line-taken.ts): the
 * messages it carries, and whether one is a task's report. Told from what Walnut wrote around the words, never from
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

import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import { bringsReport, isTaskReport, lineTaken } from '../../../src/core/sessions/line-taken.js'
import { lineCarriedAs, lineUuidFor, noteLineCarries, resetLineCarriesForTesting, rowsCarriedBy } from '../../../src/providers/batch-uuid.js'
import { transcriptRowsFromJsonl } from '../../../src/core/sessions/transcript-from-jsonl.js'
import { emitSessionEventSse } from '../../../src/web/session-event-sse.js'
import { forwardJsonlLine } from '../../../src/web/ws/bridge-registry.js'
import { bridgeLineTaken, waitingMarkersForTesting } from '../../../src/web/ws/bridge-line-taken.js'

const notice = (outcome: string, attrs: Record<string, string> = { 'about-task': 'Paint the gate [t1]' }) =>
  buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome, ...attrs } as never, body: 'Its last words: the gate is green.' })
const reply = buildWalnutMessage({ kind: 'reply', attrs: { from: 'Orchard VP [aaaa1111]', request: 'rq-1' } as never, body: 'Done, it is green.' })
const peer = buildWalnutMessage({ kind: 'message', attrs: { from: 'Orchard VP [aaaa1111]' } as never, body: 'The task completed. Which hinges?' })
/** A message with a report pasted into it. */
const pasted = `Is this one right?\n\n${notice('completed')}\n\nIt says green.`

describe('which line is a report', () => {
  it('a task that ended, and a reply to what the session asked', () => {
    expect(isTaskReport(notice('completed'))).toBe(true)
    // The person closed it by hand: no news to them.
    expect(isTaskReport(notice('completed', { 'closed-by': 'user' }))).toBe(false)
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

  it('never a person\'s own words, a report pasted into them included', () => {
    expect(isTaskReport(pasted)).toBe(true)
    expect(bringsReport({ message: pasted })).toBe(false)
    expect(bringsReport({ message: notice('completed'), sentBy: 'person' })).toBe(false)
    expect(bringsReport({ message: notice('completed'), sentBy: 'agent' })).toBe(true)
    expect(bringsReport({ message: notice('completed') })).toBe(true)
    // The transcript's row says the same.
    const line = (content: string) => JSON.stringify({ type: 'user', message: { role: 'user', content }, timestamp: '2026-12-29T10:00:00Z', uuid: 'u' })
    const rows = transcriptRowsFromJsonl([line(pasted), line(notice('completed'))].join('\n'))
    expect(rows.map((r) => r.taskReport)).toEqual([undefined, true])
  })

  it('a line is a report when one of its messages is', () => {
    expect(lineTaken([{ id: 'a', report: false }])).toEqual({ messageIds: ['a'] })
    expect(lineTaken([{ id: 'a', report: false }, { id: 'b', report: true }])).toEqual({ messageIds: ['a', 'b'], taskReport: true })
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

  describe('the companion, from the host\'s raw output', () => {
    const send = (sid: string, o: Record<string, unknown>) => forwardJsonlLine(sid, JSON.stringify(o))
    const marker = (sid: string, id: string, content: string) =>
      send(sid, { type: 'user', subtype: 'walnut-injected', walnutMessageId: id, message: { role: 'user', content } })
    const started = (sid: string, uuid: string) => send(sid, { type: 'command_lifecycle', command_uuid: uuid, state: 'started' })
    const uuidOf = (...ids: string[]) => lineUuidFor(ids.map((id) => ({ id })))
    const taken = () => frames.filter((f) => f.event === 'line-taken').map((f) => f.data)

    it('says the same, each line by the ids it is made of', () => {
      marker('b1', 'q1', notice('completed'))
      marker('b1', 'q2', 'what needs me?')
      marker('b1', 'q3', 'and today?')
      started('b1', uuidOf('q1'))
      started('b1', uuidOf('q2', 'q3'))
      expect(taken()).toEqual([{ messageIds: ['q1'], taskReport: true }, { messageIds: ['q2', 'q3'] }])
      // Told once.
      expect(bridgeLineTaken('b1', { type: 'command_lifecycle', command_uuid: uuidOf('q1'), state: 'started' })).toBeNull()
      expect(waitingMarkersForTesting('b1')).toEqual([])
    })

    it('a message whose line is never named is not given to the next one', () => {
      marker('b2', 'q-person', 'what needs me?')
      send('b2', { type: 'result', subtype: 'success', result: 'Two things.' })
      marker('b2', 'q-vp', peer)
      started('b2', uuidOf('q-vp'))
      // One with a uuid of its own, or the CLI's: nothing is said of it.
      started('b2', 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb')
      expect(taken()).toEqual([{ messageIds: ['q-vp'] }])
    })

    it('keeps no text, and a bounded number of messages', () => {
      const words = 'long words '.repeat(2_000)
      for (let i = 0; i < 40; i++) marker('b3', `q${i}`, i % 2 ? notice('completed') : words)
      const kept = waitingMarkersForTesting('b3')
      expect(kept).toHaveLength(16)
      expect(JSON.stringify(kept).length).toBeLessThan(700)
      expect(kept.at(-1)).toEqual({ id: 'q39', report: true })
    })
  })
})

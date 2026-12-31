/**
 * The server's brake (src/core/sessions/ack-on-person.ts): a turn that took a person's words never
 * ends on the agent-ack line alone. At the Stop hook the turn goes back once; at the turn's end one
 * that still ended so gets one Walnut message asking it to answer the person. This also holds when
 * the words arrive under a status notice, where that line alone would leave them unanswered. And never
 * a guess: a turn that did not take the person's line (it waits in the CLI, or an earlier turn took
 * it) is not held for it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const sent = vi.hoisted(() => [] as Array<{ sid: string; text: string; opts: Record<string, unknown> }>)
const records = vi.hoisted(() => new Map<string, { pid?: number; lineLifecyclePid?: number }>())
vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionByClaudeIdSync: (sid: string) => records.get(sid) ?? null }))
vi.mock('../../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: async (sid: string, text: string, opts: Record<string, unknown>) => { sent.push({ sid, text, opts }); return { id: 'qm-x' } },
}))

import { NO_ACTION_TAG } from '../../../src/lib/turn-end-marker.js'
import {
  ACK_ON_PERSON_REASON, ackOnPersonAtStop, isAckOnly, onAckOnPersonEvent, _clearAckOnPersonForTest, _personRowsForTest, _takenSeenForTest,
} from '../../../src/core/sessions/ack-on-person.js'
import { notePersonRow, _clearPersonRowsForTest } from '../../../src/core/sessions/ack-on-person-rows.js'
import { sessionStreamBuffer } from '../../../src/web/session-stream-buffer.js'

const SID = 'aaaaaaaa-1111-4222-8333-444444444444'
const ev = (name: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ name, data, destinations: [], urgency: 'normal', timestamp: Date.now(), source: 'test', traceId: 't', ...extra }) as never
const delivered = (ids: string[], turnGen?: number) => onAckOnPersonEvent(ev('session:messages-delivered', { sessionId: SID, count: ids.length, messageIds: ids, ...(turnGen !== undefined ? { turnGen } : {}) }))
const result = (text: string, extra: Record<string, unknown> = {}) => onAckOnPersonEvent(ev('session:result', { sessionId: SID, taskId: 't-lead', result: text, ...extra }))

/** A new turn the CLI opened on a line carrying `rows` (its `session:user-line`, then the buffer). */
async function took(rows: string[], uuid = `u-${rows.join('-')}`): Promise<void> {
  await onAckOnPersonEvent(ev('session:user-line', { sessionId: SID, uuid, rowIds: rows }))
  sessionStreamBuffer.markDone(SID)
  sessionStreamBuffer.markStreaming(SID)
  sessionStreamBuffer.appendUserLine(SID, uuid, rows)
}
const says = (text: string, msgId: string) => sessionStreamBuffer.appendTextDelta(SID, text, msgId)

beforeEach(() => {
  sent.length = 0
  records.clear()
  _clearAckOnPersonForTest()
  _clearPersonRowsForTest()
  sessionStreamBuffer.clear(SID)
})

describe('isAckOnly', () => {
  it('reads the line alone, never a line after words or a quote of it', () => {
    expect(isAckOnly(NO_ACTION_TAG)).toBe(true)
    expect(isAckOnly(`\n${NO_ACTION_TAG}\n`)).toBe(true)
    expect(isAckOnly('<walnut-turn status="no-action"/>')).toBe(true)
    expect(isAckOnly(`I checked the plan.\n${NO_ACTION_TAG}`)).toBe(false)
    expect(isAckOnly('```\n' + NO_ACTION_TAG + '\n```')).toBe(false)
    expect(isAckOnly('')).toBe(false)
    expect(isAckOnly(undefined)).toBe(false)
  })
})

describe('at the Stop hook', () => {
  it('sends back a turn that took his words and wrote only the agent-ack line, once', async () => {
    notePersonRow('qm-mobile-1', 'So which shelf is it?')
    await delivered(['qm-mobile-1'], 4)
    await took(['qm-mobile-1'])
    says(NO_ACTION_TAG, 'msg_1')
    const held = await ackOnPersonAtStop(SID)
    expect(held?.reason).toBe(ACK_ON_PERSON_REASON)
    expect(held?.rows).toEqual(['qm-mobile-1'])
    // Once per turn: the CLI's next stop of the same turn is not held again.
    expect(await ackOnPersonAtStop(SID)).toBeNull()
  })

  it('lets a turn end on the line when no row of his came in it', async () => {
    await delivered(['qm-peer-1'], 4)
    await took(['qm-peer-1'])
    says(NO_ACTION_TAG, 'msg_1')
    expect(await ackOnPersonAtStop(SID)).toBeNull()
  })

  it('lets a turn end that answered him', async () => {
    notePersonRow('qm-mobile-2', 'Why does gamma need it?')
    await delivered(['qm-mobile-2'], 4)
    await took(['qm-mobile-2'])
    says('Gamma reads it from the pipeline config.', 'msg_1')
    expect(await ackOnPersonAtStop(SID)).toBeNull()
  })

  it('reads only what came after his line: an earlier reply to a notice is not his answer', async () => {
    notePersonRow('qm-mobile-3', 'And the shelf labels?')
    await delivered(['qm-mobile-3'], 4)
    await took(['qm-peer-2'])
    says('The build passed.', 'msg_a')
    await onAckOnPersonEvent(ev('session:user-line', { sessionId: SID, uuid: 'u-3', rowIds: ['qm-mobile-3'] }))
    sessionStreamBuffer.appendUserLine(SID, 'u-3', ['qm-mobile-3'])
    says(NO_ACTION_TAG, 'msg_b')
    expect((await ackOnPersonAtStop(SID))?.reason).toBe(ACK_ON_PERSON_REASON)
  })

  it('never holds a turn that has not taken his line: it waits in the CLI for the next turn, which is then held', async () => {
    notePersonRow('qm-mobile-4', 'Is it computed before the send?')
    // Written while a notice's turn runs; the CLI keeps it for the next turn.
    await took(['qm-notice-1'])
    await delivered(['qm-mobile-4'], 5)
    says(NO_ACTION_TAG, 'msg_n')
    expect(await ackOnPersonAtStop(SID)).toBeNull()
    await result(NO_ACTION_TAG, { turnGen: 5 })
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID).length).toBeGreaterThan(0)
    // The next turn opens on his line and answers only the agent-ack line.
    await took(['qm-mobile-4'])
    says(NO_ACTION_TAG, 'msg_p')
    expect((await ackOnPersonAtStop(SID))?.reason).toBe(ACK_ON_PERSON_REASON)
  })

  it('a turn that took his line and went on past an intermediate result leaves the next turn alone', async () => {
    notePersonRow('qm-mobile-5', 'Ship it?')
    await delivered(['qm-mobile-5'], 6)
    await took(['qm-mobile-5'])
    says('Yes, shipping now.', 'msg_y')
    await result('Yes, shipping now.', { turnGen: 6, teamActive: true })
    // A notice's turn next, answered with the line alone: not his.
    await took(['qm-notice-2'])
    says(NO_ACTION_TAG, 'msg_n2')
    expect(await ackOnPersonAtStop(SID)).toBeNull()
    await result(NO_ACTION_TAG, { turnGen: 7 })
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID)).toEqual([])
  })
})

describe('at the turn end', () => {
  it('a turn that still ended on the line alone is asked, once, to answer him, with his words', async () => {
    notePersonRow('qm-mobile-6', 'Is it computed before the send?')
    await delivered(['qm-mobile-6'], 7)
    await took(['qm-mobile-6'])
    says(NO_ACTION_TAG, 'msg_1')
    await result(NO_ACTION_TAG, { turnGen: 7 })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.sid).toBe(SID)
    expect(sent[0]!.text).toContain('Is it computed before the send?')
    expect(sent[0]!.text).toContain('Answer him now')
    expect(sent[0]!.opts).toMatchObject({ taskId: 't-lead' })
    expect(_personRowsForTest(SID)).toEqual([])
    // The turn that wake starts carries none of his rows: its own agent-ack is fine.
    await took(['qm-x'])
    says(NO_ACTION_TAG, 'msg_2')
    await result(NO_ACTION_TAG, { turnGen: 8 })
    expect(sent).toHaveLength(1)
  })

  it('the end of the turn before his line, an intermediate result or an answer asks nothing', async () => {
    notePersonRow('qm-mobile-7', 'What next?')
    await delivered(['qm-mobile-7'], 9)
    await result(NO_ACTION_TAG, { turnGen: 8 })
    await result(NO_ACTION_TAG, { turnGen: 9, backgroundActive: true })
    expect(_personRowsForTest(SID).length).toBeGreaterThan(0)
    await took(['qm-mobile-7'])
    says('Next is the gamma deploy.', 'msg_1')
    await result('Next is the gamma deploy.', { turnGen: 9 })
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID)).toEqual([])
  })

  it('a turn whose earlier words answered him is not woken for its last line', async () => {
    notePersonRow('qm-mobile-8', 'Ship it?')
    await delivered(['qm-mobile-8'], 2)
    await took(['qm-mobile-8'])
    says('Yes, shipping now.', 'msg_c')
    sessionStreamBuffer.appendToolUse(SID, 'tool-1', 'Bash', { command: 'true' }, undefined, undefined, undefined, undefined, 'msg_c')
    says(NO_ACTION_TAG, 'msg_d')
    await result(NO_ACTION_TAG, { turnGen: 2 })
    expect(sent).toHaveLength(0)
  })

  it('a CLI that never says which lines it took is judged on its result alone', async () => {
    notePersonRow('qm-mobile-9', 'Hello?')
    await delivered(['qm-mobile-9'])
    // No line event: the Stop hook cannot tell which turn took it, and holds nothing.
    expect(await ackOnPersonAtStop(SID)).toBeNull()
    await result(NO_ACTION_TAG)
    expect(sent).toHaveLength(1)
  })

  it('a CLI that never says which lines it took, whose buffer shows it answered him in words, is not woken for a bare last line', async () => {
    notePersonRow('qm-mobile-9b', 'Hello?')
    await delivered(['qm-mobile-9b'])
    sessionStreamBuffer.markStreaming(SID)
    sessionStreamBuffer.appendUserLine(SID, 'u-9b', ['qm-mobile-9b'])
    says('Hi, here is the plan.', 'msg_9b')
    says(NO_ACTION_TAG, 'msg_9c')
    await result(NO_ACTION_TAG)
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID)).toEqual([])
  })

  it('an error, a stopped turn or a late fact asks nothing', async () => {
    notePersonRow('qm-mobile-10', 'Hello?')
    await delivered(['qm-mobile-10'], 3)
    await onAckOnPersonEvent(ev('session:result', { sessionId: SID, result: NO_ACTION_TAG, turnGen: 3 }, { late: true }))
    expect(_personRowsForTest(SID).length).toBeGreaterThan(0)
    await result(NO_ACTION_TAG, { turnGen: 3, interrupted: true })
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID)).toEqual([])
  })
})

describe('every message of a person is judged by the turn that took it', () => {
  it('a second message the CLI holds for the next turn is judged there, after the first turn is judged', async () => {
    notePersonRow('qm-mobile-p1', 'Which seed list is it?')
    notePersonRow('qm-mobile-p2', 'And is it sorted before the planting?')
    await delivered(['qm-mobile-p1'], 10)
    await took(['qm-mobile-p1'])
    // P2 is written while turn 10 runs (reported with that turn's generation); the CLI keeps it for turn 11.
    await delivered(['qm-mobile-p2'], 10)
    says('It is the spring seed list.', 'msg_p1')
    expect(await ackOnPersonAtStop(SID)).toBeNull()
    await result('It is the spring seed list.', { turnGen: 10 })
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID)).toEqual(['qm-mobile-p2'])
    // Turn 11 takes P2 and ends on the line alone: held at its stop, and asked at its end.
    await took(['qm-mobile-p2'])
    says(NO_ACTION_TAG, 'msg_p2')
    expect((await ackOnPersonAtStop(SID))?.rows).toEqual(['qm-mobile-p2'])
    await result(NO_ACTION_TAG, { turnGen: 11 })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain('And is it sorted before the planting?')
    expect(sent[0]!.text).not.toContain('Which seed list is it?')
    expect(_personRowsForTest(SID)).toEqual([])
  })

  it('a line taken while the ended turn is still being judged belongs to the next turn', async () => {
    notePersonRow('qm-mobile-i1', 'Which seed list is it?')
    notePersonRow('qm-mobile-i2', 'And the shelf labels?')
    await delivered(['qm-mobile-i1'], 20)
    await took(['qm-mobile-i1'])
    await delivered(['qm-mobile-i2'], 20)
    says('It is the spring seed list.', 'msg_i1')
    // Turn 20's result is handled; before its judging settles, turn 21 takes the second line.
    const ending = result('It is the spring seed list.', { turnGen: 20 })
    await took(['qm-mobile-i2'])
    await ending
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID)).toEqual(['qm-mobile-i2'])
    says(NO_ACTION_TAG, 'msg_i2')
    await result(NO_ACTION_TAG, { turnGen: 21 })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.text).toContain('And the shelf labels?')
  })

  it('two results for one turn ask him to be answered once', async () => {
    notePersonRow('qm-mobile-twice', 'Are you there?')
    await delivered(['qm-mobile-twice'], 30)
    await took(['qm-mobile-twice'])
    says(NO_ACTION_TAG, 'msg_t')
    await Promise.all([result(NO_ACTION_TAG, { turnGen: 30 }), result(NO_ACTION_TAG, { turnGen: 30 })])
    expect(sent).toHaveLength(1)
  })

  it('only his rows wait to be reported delivered, and a deleted session\'s go', async () => {
    notePersonRow('qm-mobile-seen', 'First words')
    await took(['qm-mobile-seen', 'qm-agent-row'])
    expect(_takenSeenForTest()).toEqual([`${SID}\nqm-mobile-seen`])
    await onAckOnPersonEvent(ev('session:deleted', { sessionIds: [SID] }))
    expect(_takenSeenForTest()).toEqual([])
  })

  it('the CLI\'s word that it took a line may come before the line\'s delivery is reported', async () => {
    notePersonRow('qm-mobile-early', 'Hello, are you there?')
    await took(['qm-mobile-early'])
    await delivered(['qm-mobile-early'], 12)
    says(NO_ACTION_TAG, 'msg_e')
    expect((await ackOnPersonAtStop(SID))?.rows).toEqual(['qm-mobile-early'])
    await result(NO_ACTION_TAG, { turnGen: 12 })
    expect(sent).toHaveLength(1)
  })

  it('after a restart, a CLI whose record says it reports its lines is not judged on a turn that never took his line', async () => {
    // This process has seen no line of the session yet; its record says its live process reports them.
    records.set(SID, { pid: 4242, lineLifecyclePid: 4242 })
    notePersonRow('qm-mobile-r', 'Still there?')
    await delivered(['qm-mobile-r'], 3)
    await result(NO_ACTION_TAG, { turnGen: 3 })
    expect(sent).toHaveLength(0)
    expect(_personRowsForTest(SID)).toEqual(['qm-mobile-r'])
  })

  it('a deleted session\'s rows go', async () => {
    notePersonRow('qm-mobile-d', 'Bye')
    await delivered(['qm-mobile-d'], 1)
    await onAckOnPersonEvent(ev('session:deleted', { sessionIds: [SID] }))
    expect(_personRowsForTest(SID)).toEqual([])
  })
})

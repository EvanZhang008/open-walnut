/**
 * The noisy-trigger brake (src/core/routines/trigger-answers.ts, trigger-ack-streak.ts): which turns
 * record an answer, how the streak counts, when the next fire says so. 2026-12-17, the Walnut VP:
 * about 70 of 337 overnight fires were answered with the agent-ack line alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const recordFireAnswer = vi.fn(async () => true)
vi.mock('../../../src/web/routes/cron.js', () => ({ getCronService: () => ({ recordFireAnswer }) }))

import { EventNames, type BusEvent } from '../../../src/core/event-bus.js'
import {
  ACK_STREAK_LINE, ackStreak, ackStreakDue, ackStreakNote, noteFireRow, onTriggerAnswerEvent, _clearTriggerAnswersForTest,
} from '../../../src/core/routines/trigger-answers.js'
import { withFireAnswer } from '../../../src/core/cron/trigger-fire-answer.js'
import type { TriggerAuditEntry } from '../../../src/core/cron/types.js'

const ev = (name: string, data: Record<string, unknown>) => ({ name, data } as unknown as BusEvent)
const line = (sessionId: string, rowIds: string[]) => onTriggerAnswerEvent(ev(EventNames.SESSION_USER_LINE, { sessionId, uuid: 'u', rowIds }))
const result = (sessionId: string, text: string, more: Record<string, unknown> = {}) => onTriggerAnswerEvent(ev(EventNames.SESSION_RESULT, { sessionId, result: text, ...more }))
const ACK = '<walnut-turn status="agent-ack"/>'
const fired = (answer?: 'ack' | 'words', seq = 1): TriggerAuditEntry => ({ atMs: seq, outcome: 'fired', seq, ...(answer ? { answer } : {}) })

beforeEach(() => { _clearTriggerAnswersForTest(); recordFireAnswer.mockClear() })
afterEach(() => { _clearTriggerAnswersForTest() })

describe('the streak', () => {
  it('counts the newest fires answered with the ack line alone, and stops at words or an unknown answer', () => {
    expect(ackStreak(undefined)).toBe(0)
    expect(ackStreak([fired('ack'), fired('ack'), fired('words'), fired('ack')])).toBe(2)
    // Quiet checks between fires do not break it; an unanswered fire does.
    expect(ackStreak([fired('ack'), { atMs: 0, outcome: 'quiet' }, fired('ack')])).toBe(2)
    expect(ackStreak([fired('ack'), fired(), fired('ack'), fired('ack')])).toBe(1)
    // The newest fire, still in its turn, is passed over.
    expect(ackStreak([fired(), fired('ack'), fired('ack')])).toBe(2)
  })

  it('says so at three, at six, then every 12th fire of a full log', () => {
    const due = Array.from({ length: 11 }, (_, n) => n).filter((n) => ackStreakDue(n, 1))
    expect(due).toEqual([ACK_STREAK_LINE, ACK_STREAK_LINE * 2])
    expect(ackStreakDue(10, 24)).toBe(true)
    expect(ackStreakDue(10, 25)).toBe(false)
    const log = [fired('ack'), fired('ack'), fired('ack')]
    expect(ackStreakNote(log, 'mx-1')).toContain('the last 3 fires of this trigger (mx-1) each ended on the agent-ack line alone')
    expect(ackStreakNote(log, 'mx-1')).toContain('"Fire only on a finding"')
    expect(ackStreakNote(log.slice(1), 'mx-1')).toBe('')
  })
})

describe('the answer of a fire\'s own turn', () => {
  it('a turn of one fire records ack or words on that fire', async () => {
    noteFireRow('qm-trigger-fa', 'mx-1', 'e1', [4, 3])
    await line('s1', ['qm-trigger-fa'])
    await result('s1', ACK)
    expect(recordFireAnswer).toHaveBeenCalledWith('mx-1', { jobId: 'mx-1', epoch: 'e1', seq: 3 }, 'ack')
    noteFireRow('qm-trigger-fb', 'mx-1', 'e1', [5])
    await line('s1', ['qm-trigger-fb'])
    await result('s1', 'Cell c01 is at 72%: told the lead.')
    expect(recordFireAnswer).toHaveBeenLastCalledWith('mx-1', expect.objectContaining({ seq: 5 }), 'words')
  })

  it('a turn that also took anything else, failed, or is not over yet records nothing', async () => {
    noteFireRow('qm-trigger-fa', 'mx-1', undefined, [1])
    noteFireRow('qm-trigger-fz', 'mx-2', undefined, [1])
    await line('s2', ['qm-trigger-fa']); await line('s2', ['person-row']); await result('s2', ACK)
    await line('s3', ['person-row']); await line('s3', ['qm-trigger-fa']); await result('s3', ACK)
    await line('s4', ['qm-trigger-fa', 'qm-trigger-fz']); await result('s4', ACK)
    await line('s5', ['qm-trigger-fa']); await result('s5', ACK, { isError: true })
    await line('s6', ['other']); await result('s6', ACK)
    expect(recordFireAnswer).not.toHaveBeenCalled()
    // A background command still running: the turn goes on, and its end records it.
    await line('s7', ['qm-trigger-fa']); await result('s7', ACK, { backgroundActive: true })
    expect(recordFireAnswer).not.toHaveBeenCalled()
    await result('s7', ACK)
    expect(recordFireAnswer).toHaveBeenCalledTimes(1)
  })

  it('the History row takes an answer once, on the fire it names', () => {
    const list = [fired(undefined, 2), { atMs: 1, outcome: 'fired' as const, seq: 1, epoch: 'e' }]
    expect(withFireAnswer(list, { seq: 1, epoch: 'e' }, 'ack')?.[1]).toMatchObject({ seq: 1, answer: 'ack' })
    expect(withFireAnswer(list, { seq: 1 }, 'ack')).toBeNull()
    expect(withFireAnswer([fired('words', 3)], { seq: 3 }, 'ack')).toBeNull()
    expect(withFireAnswer(undefined, { seq: 3 }, 'ack')).toBeNull()
  })
})

// The class guard: every place that builds a fire's message for a session either carries the
// streak's line or is listed with why it cannot, and the one that delivers notes the fire's row.
describe('every trigger message a session gets goes through the brake', () => {
  it('each buildTriggerMessage call is wrapped by withAckStreakNote or listed here', async () => {
    const fs = await import('node:fs')
    const { execFileSync } = await import('node:child_process')
    const hits = execFileSync('git', ['grep', '-n', 'buildTriggerMessage(', '--', 'src'], { encoding: 'utf8' }).trim().split('\n')
      .filter((l) => !l.startsWith('src/providers/trigger-envelope-core.ts:') && !/^\S+:\d+:\s*(export|\*|\/\/)/.test(l))
    const EXEMPT: Record<string, string> = {
      // Audit text of a fire a host already delivered with its own envelope: the session never reads this copy.
      "src/core/routines/trigger-events.ts:        : buildTriggerMessage(job, fresh, promptOf(job), { deliveredAtMs: h.atMs });": 'host-delivered copy',
      // A host's own delivery while no server claims the fire: it holds no fire log.
      "src/providers/daemon-trigger-runs.ts:        : buildTriggerMessage({ name: entry.def.name }, batch.fires, spec.prompt, { deliveredAtMs: now })": 'built on a host',
    }
    const unlisted = hits.map((l) => l.replace(/:\d+:/, ':')).filter((l) => !l.includes('await withAckStreakNote(job, buildTriggerMessage(') && !(l in EXEMPT))
    expect(unlisted, 'a new place builds a trigger message for a session: wrap it with withAckStreakNote (trigger-events.ts) or list why it cannot').toEqual([])
    const events = fs.readFileSync('src/core/routines/trigger-events.ts', 'utf8')
    expect(events).toContain('if (!head.clock) noteFireRow(messageId, job.id, head.epoch, fresh.map((e) => e.seq));')
    expect(events).toContain('noteFireRow(h.messageId, head.id, head.epoch, seqs)')
  })
})

/**
 * A decision line refused after the turn's status question went on is told to its session now, as
 * one note (src/core/org/reply-card-told.ts tellRefusals `late`; 2026-12-01: the refusal only rode a
 * next message, the session waited idle on him, and the node believed it had asked him). Only a
 * decision for him gets the note, at most once per session and thread in LATE_GAP_MS, only into the
 * task's delivery session, never to a finished task or a session he stopped himself; anything else,
 * and a send that fails, rides as before. The send itself is the thread re-check's (stubbed here to
 * record what it sends; the real queue is walked in tests/e2e/reply-card-told-late.test.ts).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-told-late'))

const sent = vi.hoisted(() => ({ notes: [] as Array<{ sid: string; message: string; taskId: string; opts?: { afterTurn?: boolean } }>, fail: false }))
vi.mock('../../../src/core/org/thread-recheck.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/org/thread-recheck.js')>()
  return {
    ...real,
    sendThreadNote: async (sid: string, message: string, taskId: string, opts?: { afterTurn?: boolean }) => {
      if (sent.fail) throw new Error('queue unavailable')
      sent.notes.push({ sid, message, taskId, ...(opts ? { opts } : {}) })
    },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { LATE_GAP_MS, lateRefusalMessage, refusal, refusalText, resetToldRefusals, tellRefusals } from '../../../src/core/org/reply-card-told.js'
import { clearRiding, ridingLine } from '../../../src/core/sessions/status-riding.js'
import { resetLineAsks } from '../../../src/core/sessions/status-thread-asked.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

const BED = 'th-00000000b1'
const SHED = 'th-00000000b2'
const needsLine = (thread: string): CardTag => ({ thread, state: 'needs', ask: 'Raised bed or straight in the ground for the tomatoes?' }) as CardTag
const NOW = Date.parse('2026-12-01T09:00:00.000Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()

let n = 0
/** A task with its one session, idle between turns. */
async function node(): Promise<{ taskId: string; sid: string }> {
  n += 1
  const taskId = (await addTask({ title: `Vegetable patch helper ${n}`, project: 'Garden' })).task.id
  const sid = `${String(n).padStart(8, '0')}-1a7e-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, taskId, 'Garden', undefined, { initialProcessStatus: 'idle' } as never)
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: sid } as never, { source: 'test' })
  return { taskId, sid }
}

beforeEach(async () => {
  clearRiding()
  resetLineAsks()
  resetToldRefusals()
  sent.notes.length = 0
  sent.fail = false
})
afterAll(async () => { clearRiding(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a decision refused late', () => {
  it('sends one note now, with the refusal\'s own words, in place of its riding line', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('the card refers to the three beds, which is not written on it'))
    const told = await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(0), late: () => true, now: NOW })
    expect(told[0].told).toBe(true)
    expect(sent.notes).toHaveLength(1)
    const note = sent.notes[0]
    expect(note).toMatchObject({ sid, taskId, opts: { afterTurn: true } })
    const text = await refusalText(r)
    expect(note.message).toBe(lateRefusalMessage([text]))
    expect(note.message).toContain('from="Walnut: threads"')
    expect(note.message).toContain('first time you hear it')
    // Said once: the refusal is in the note, and nothing rides for it in front of the note.
    expect(note.message.split(text)).toHaveLength(2)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeUndefined()
  })

  it('a decision the line lacked fields for (returned) is one too; a state line\'s refusal (gone, waits) only rides', async () => {
    const { taskId, sid } = await node()
    const { CardLineLacks } = await import('../../../src/core/org/reply-card-decision.js')
    const returned = refusal.needs(needsLine(SHED), new CardLineLacks(SHED, ['since']))
    expect(returned.kind).toBe('returned')
    const gone = refusal.gone({ thread: BED, state: 'working' } as CardTag, `${BED} is no thread of this task`, false)
    const waits = refusal.waits(BED)
    await tellRefusals({ taskId, sessionId: sid, refusals: [gone, waits], turnEnd: at(0), late: () => true, now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(sid, `card-line:${BED}:gone`)).toBeDefined()
    expect(ridingLine(sid, `card-line:${BED}:waits`)).toBeDefined()
    await tellRefusals({ taskId, sessionId: sid, refusals: [returned], turnEnd: at(1000), late: () => true, now: NOW + 1000 })
    expect(sent.notes).toHaveLength(1)
    expect(sent.notes[0].message).toContain(await refusalText(returned))
  })

  it('not late (the question named it): no note, it rides as before', async () => {
    const { taskId, sid } = await node()
    await tellRefusals({ taskId, sessionId: sid, refusals: [refusal.needs(needsLine(BED), new Error('name its user_kind'))], turnEnd: at(0), now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeDefined()
  })

  it('a second late refusal of the same thread within the gap only rides; after it, a note again', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('name its user_kind'))
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(0), late: () => true, now: NOW })
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(60_000), late: () => true, now: NOW + 60_000 })
    expect(sent.notes).toHaveLength(1)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeDefined()
    // Another thread in the same window is its own.
    await tellRefusals({ taskId, sessionId: sid, refusals: [refusal.needs(needsLine(SHED), new Error('name its user_kind'))], turnEnd: at(61_000), late: () => true, now: NOW + 61_000 })
    expect(sent.notes).toHaveLength(2)
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(LATE_GAP_MS + 1000), late: () => true, now: NOW + LATE_GAP_MS + 1000 })
    expect(sent.notes).toHaveLength(3)
  })

  it('a finished task, a session he stopped himself, or a session that is not the task\'s: no note, it rides', async () => {
    const done = await node()
    await updateTaskRaw(done.taskId, { phase: 'COMPLETE' } as never, { source: 'test' })
    await tellRefusals({ taskId: done.taskId, sessionId: done.sid, refusals: [refusal.needs(needsLine(BED), new Error('x'))], turnEnd: at(0), late: () => true, now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(done.sid, `card-line:${BED}:needs`)).toBeDefined()

    const stopped = await node()
    await updateSessionRecord(stopped.sid, { process_status: 'stopped', status_changed_by: 'user' } as never)
    await tellRefusals({ taskId: stopped.taskId, sessionId: stopped.sid, refusals: [refusal.needs(needsLine(BED), new Error('x'))], turnEnd: at(0), late: () => true, now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(stopped.sid, `card-line:${BED}:needs`)).toBeDefined()

    const other = await node()
    const stray = 'ffffffff-1a7e-4bbb-8ccc-dddddddddddd'
    await tellRefusals({ taskId: other.taskId, sessionId: stray, refusals: [refusal.needs(needsLine(BED), new Error('x'))], turnEnd: at(0), late: () => true, now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(stray, `card-line:${BED}:needs`)).toBeDefined()
  })

  // Review 2026-12-01: the mark is asked once the rows are noted. A question that went on in between
  // listed the refusal on its row (which takes the riding item off): the note does not say it again.
  it('a refusal told meanwhile (its riding item is gone) gets no note', async () => {
    const { taskId, sid } = await node()
    const { unrideLine } = await import('../../../src/core/sessions/status-riding.js')
    const r = refusal.needs(needsLine(BED), new Error('name its user_kind'))
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(0), late: () => unrideLine(sid, `card-line:${BED}:needs`), now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeUndefined()
  })

  it('a send that fails is logged and leaves the refusal riding; nothing throws', async () => {
    const { taskId, sid } = await node()
    sent.fail = true
    const told = await tellRefusals({ taskId, sessionId: sid, refusals: [refusal.needs(needsLine(BED), new Error('name its user_kind'))], turnEnd: at(0), late: () => true, now: NOW })
    expect(told[0].told).toBe(true)
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toContain('On the card lines of your last reply: the decision on')
  })
})

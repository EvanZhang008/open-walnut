/**
 * A decision line that was not written is told to its session at once, as one note
 * (src/core/org/reply-card-told.ts; 2026-12-01 and 2026-12-23: the refusal only rode a next message, the
 * session waited idle on him, and the node believed it had asked him). Only a decision for him gets
 * the note, NOTES_IN_A_ROW per session and thread while it keeps failing, only into the task's delivery
 * session, never to a finished task or a session he stopped himself; anything else, and a send that
 * fails, is told on the thread's row and rides. The send itself is the thread re-check's (stubbed here to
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
import { whichText } from '../../../src/core/org/unnamed-answer.js'
import { decisionNote } from '../../../src/core/org/card-line-note.js'
import { NOTE_ROW_MS, NOTES_IN_A_ROW, refusal, refusalText, resetToldRefusals, tellRefusals, UNHEARD_ASK, yieldedText } from '../../../src/core/org/reply-card-told.js'
import { clearRiding, ridingLine } from '../../../src/core/sessions/status-riding.js'
import { refusedRowsFor, resetLineAsks } from '../../../src/core/sessions/status-thread-asked.js'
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

describe('a decision that was not written', () => {
  it('sends one note now, with the refusal\'s own words, in place of its riding line', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('the card refers to the three beds, which is not written on it'))
    const told = await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(0), now: NOW })
    expect(told[0].told).toBe(true)
    expect(sent.notes).toHaveLength(1)
    const note = sent.notes[0]
    expect(note).toMatchObject({ sid, taskId, opts: { afterTurn: true } })
    const text = await refusalText(r)
    expect(note.message).toBe(decisionNote([text]))
    expect(note.message).toContain('from="Walnut: threads"')
    expect(note.message).toContain('so he does not see the decision')
    // Said once: the refusal is in the note, and nothing rides for it in front of the note.
    expect(note.message.split(text)).toHaveLength(2)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeUndefined()
    expect(refusedRowsFor(taskId, sid).size).toBe(0)
  })

  it('one that went up over his unanswered words is told now too, in words that never say it was not written', async () => {
    const { taskId, sid } = await node()
    const text = whichText(BED, { which: [{ req: 4, id: 'tm-his', words: 'Does it like shade?' }], how: 'asked' })
    const told = await tellRefusals({ taskId, sessionId: sid, refusals: [refusal.said({ thread: BED, what: 'answers', code: 'asked', text, his: ['tm-his'] })], turnEnd: at(0), now: NOW })
    expect(told[0]).toMatchObject({ told: true, notice: true })
    expect(sent.notes.map((x) => x.message)).toEqual([decisionNote([], [], [text])])
    expect(sent.notes[0].message).toContain('"Does it like shade?" (tm-his)')
    expect(sent.notes[0].message).not.toContain('not written')
    expect(refusedRowsFor(taskId, sid).size).toBe(0)
  })

  it('one message of his that waits starts two notes, however long the turns are, then it rides; another message starts its own', async () => {
    const { taskId, sid } = await node()
    const over = (id: string) => refusal.said({ thread: BED, what: 'answers', code: 'asked', text: `asked over ${id}`, his: [id] })
    const asks = async (id: string, min: number) => { await tellRefusals({ taskId, sessionId: sid, refusals: [over(id)], turnEnd: at(min * 60_000), now: NOW + min * 60_000 }); return sent.notes.length }
    expect([await asks('tm-1', 0), await asks('tm-1', 30), await asks('tm-1', 60), await asks('tm-1', 300)]).toEqual([1, 2, 2, 2])
    expect(ridingLine(sid, `card-line:${BED}:said:answers`)).toContain('asked over tm-1')
    expect(await asks('tm-2', 330)).toBe(3)
  })

  it('a refused decision is one too, and one for a closed thread; a state line\'s refusal (gone) only rides', async () => {
    const { taskId, sid } = await node()
    const refused = refusal.needs(needsLine(SHED), new Error('name its user_kind'))
    const gone = refusal.gone({ thread: BED, state: 'working' } as CardTag, `${BED} is no thread Walnut holds`, false)
    await tellRefusals({ taskId, sessionId: sid, refusals: [gone], turnEnd: at(0), now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(sid, `card-line:${BED}:gone`)).toBeDefined()
    await tellRefusals({ taskId, sessionId: sid, refusals: [refused], turnEnd: at(1000), now: NOW + 1000 })
    expect(sent.notes).toHaveLength(1)
    expect(sent.notes[0].message).toContain(await refusalText(refused))
    const closed = refusal.gone(needsLine(BED), `${BED} is closed: a new ask about it is a new thread`, true)
    await tellRefusals({ taskId, sessionId: sid, refusals: [closed], turnEnd: at(2000), now: NOW + 2000 })
    expect(sent.notes).toHaveLength(2)
  })

  it('a line that yielded never wakes the session: it rides the next message, one with a question of its own with how to ask another', async () => {
    const { taskId, sid } = await node()
    const plain = refusal.yielded(needsLine(SHED)), unheard = refusal.yielded(needsLine(BED), false, undefined, true)
    await tellRefusals({ taskId, sessionId: sid, refusals: [plain, unheard], turnEnd: at(0), now: NOW })
    expect(sent.notes).toEqual([])
    expect(ridingLine(sid, `card-line:${BED}:yielded`)).toContain(yieldedText(BED) + UNHEARD_ASK)
    expect(UNHEARD_ASK).toContain('already waits there as your thread_update asked it')
    expect(UNHEARD_ASK).toContain('decision="new" and its options')
    expect(UNHEARD_ASK.length).toBeLessThanOrEqual(150)
    expect(ridingLine(sid, `card-line:${SHED}:yielded`)).toContain(yieldedText(SHED))
    expect(ridingLine(sid, `card-line:${SHED}:yielded`)).not.toContain(UNHEARD_ASK)
  })

  it('the same turn end announced again sends nothing', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('name its user_kind'))
    for (let i = 0; i < 2; i++) await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(0), now: NOW + i })
    expect(sent.notes).toHaveLength(1)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeUndefined()
  })

  it('a line that keeps failing gets its note each turn, three in a row; then it rides and is on its row; later, a note again', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('name its user_kind'))
    for (let i = 0; i < NOTES_IN_A_ROW; i++) await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(i * 60_000), now: NOW + i * 60_000 })
    expect(sent.notes).toHaveLength(NOTES_IN_A_ROW)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeUndefined()
    const last = NOW + NOTES_IN_A_ROW * 60_000
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: new Date(last).toISOString(), now: last })
    expect(sent.notes).toHaveLength(NOTES_IN_A_ROW)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeDefined()
    expect(refusedRowsFor(taskId, sid, last).get(BED)).toContain('was not put to him')
    // Another thread in the same window is its own.
    await tellRefusals({ taskId, sessionId: sid, refusals: [refusal.needs(needsLine(SHED), new Error('name its user_kind'))], turnEnd: new Date(last).toISOString(), now: last })
    expect(sent.notes).toHaveLength(NOTES_IN_A_ROW + 1)
    const later = last + NOTE_ROW_MS + 1000
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: new Date(later).toISOString(), now: later })
    expect(sent.notes).toHaveLength(NOTES_IN_A_ROW + 2)
  })

  it('what he sends the session ends the row: a decision refused after it gets its note, and no more than a row of them', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('name its user_kind'))
    const ends = (ms: number) => tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(ms), now: NOW + ms })
    for (let i = 0; i < NOTES_IN_A_ROW; i++) await ends(i * 60_000)
    const his = NOTES_IN_A_ROW * 60_000
    await updateSessionRecord(sid, { humanInputAt: at(his) })
    for (let i = 0; i < NOTES_IN_A_ROW; i++) await ends(his + (i + 1) * 30_000)
    expect(sent.notes).toHaveLength(NOTES_IN_A_ROW * 2)
    // He wrote nothing since: the session runs on by itself no further.
    await ends(his + (NOTES_IN_A_ROW + 1) * 30_000)
    expect(sent.notes).toHaveLength(NOTES_IN_A_ROW * 2)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toBeDefined()
  })

  it('the same refused decision again: its note says it in one short line; after a compaction, whole again', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('name its user_kind'))
    const text = await refusalText(r)
    const turn = async (min: number) => { await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(min * 60_000), now: NOW + min * 60_000 }) }
    await turn(0)
    await turn(1)
    expect(sent.notes.map((x) => x.message)).toEqual([decisionNote([text]), decisionNote([`the decision on ${BED} was not put to him: the reason is the one you were told before. He does not see it until its line is written with that fixed.`])])
    await updateSessionRecord(sid, { lastCompactUuid: 'compact-garden-1' } as never)
    await turn(2)
    expect(sent.notes.at(-1)!.message).toBe(decisionNote([text]))
  })

  it('a note that could not be sent told nothing: the next one is whole', async () => {
    const { taskId, sid } = await node()
    const r = refusal.needs(needsLine(BED), new Error('name its user_kind'))
    sent.fail = true
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(0), now: NOW })
    sent.fail = false
    await tellRefusals({ taskId, sessionId: sid, refusals: [r], turnEnd: at(60_000), now: NOW + 60_000 })
    expect(sent.notes.map((x) => x.message)).toEqual([decisionNote([await refusalText(r)])])
  })

  it('a finished task, a session he stopped himself, or a session that is not the task\'s: no note, it rides', async () => {
    const done = await node()
    await updateTaskRaw(done.taskId, { phase: 'COMPLETE' } as never, { source: 'test' })
    await tellRefusals({ taskId: done.taskId, sessionId: done.sid, refusals: [refusal.needs(needsLine(BED), new Error('x'))], turnEnd: at(0), now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(done.sid, `card-line:${BED}:needs`)).toBeDefined()

    const stopped = await node()
    await updateSessionRecord(stopped.sid, { process_status: 'stopped', status_changed_by: 'user' } as never)
    await tellRefusals({ taskId: stopped.taskId, sessionId: stopped.sid, refusals: [refusal.needs(needsLine(BED), new Error('x'))], turnEnd: at(0), now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(stopped.sid, `card-line:${BED}:needs`)).toBeDefined()

    const other = await node()
    const stray = 'ffffffff-1a7e-4bbb-8ccc-dddddddddddd'
    await tellRefusals({ taskId: other.taskId, sessionId: stray, refusals: [refusal.needs(needsLine(BED), new Error('x'))], turnEnd: at(0), now: NOW })
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(stray, `card-line:${BED}:needs`)).toBeDefined()
  })

  it('a send that fails is logged and leaves the refusal riding; nothing throws', async () => {
    const { taskId, sid } = await node()
    sent.fail = true
    const told = await tellRefusals({ taskId, sessionId: sid, refusals: [refusal.needs(needsLine(BED), new Error('name its user_kind'))], turnEnd: at(0), now: NOW })
    expect(told[0].told).toBe(true)
    expect(sent.notes).toHaveLength(0)
    expect(ridingLine(sid, `card-line:${BED}:needs`)).toContain('On the card lines of your last reply: the decision on')
  })
})

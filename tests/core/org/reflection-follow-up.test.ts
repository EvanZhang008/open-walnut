/**
 * A correction that went is looked at again, and its lead hears of one not carried out (2026-12-25 audit: the user
 * found the same fault himself three hours after it was corrected). Invented data.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-follow-up'))

import type { Task } from '../../../src/core/types.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { FOLLOW_UPS_AT_MS, followUp, readFollowUp, tellLead } from '../../../src/core/org/reflection/follow-up.js'
import { sendHeld } from '../../../src/core/org/reflection/held-corrections.js'
import { cardKeyOf, noteSent, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const worker = { id: 'w-1', title: 'Timetable', project: 'Marina', phase: 'IN_PROGRESS', session_id: 'sess-1', parent_task_id: vp.id } as Task
const HOUR = 3600_000
const REPLY = 'The page is in green now, as he asked.'
const ASKED = 'Take the hand-made times off the page.'

const deps = (answer: (user: string) => object | string, over: object = {}) => {
  const callModel = vi.fn(async (_s: string, user: string) => { const a = answer(user); return typeof a === 'string' ? a : JSON.stringify(a) })
  return { readThreads: async () => [], readMessages: async () => [], readTranscript: async () => [{ role: 'assistant', text: REPLY, timestamp: at(HOUR) }] as never, callModel, ...over }
}
const sent = (card?: object) => noteSent(vp.id, [{ taskId: worker.id, title: worker.title, at: at(0), text: ASKED, ...(card ? { card } : {}) }], NOW)
const state = async (n = 0) => readReflectionState(vp.id, NOW + n)

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a correction that went', () => {
  it('is left alone for two hours; one not carried out goes to the lead, once, and is itself not looked at again', async () => {
    await sent()
    const d = deps(() => ({ items: [{ n: 1, state: 'not_done' }] }))
    expect(await followUp(vp, vp.title, [worker], d, NOW + HOUR)).toBe(0)
    expect(d.callModel).not.toHaveBeenCalled()
    const due = NOW + FOLLOW_UPS_AT_MS[0]!
    expect(await followUp(vp, vp.title, [worker], d, due)).toBe(1)
    expect(await followUp(vp, vp.title, [worker], d, due + HOUR)).toBe(0)
    const send = vi.fn(async (_t: Task, _text: string) => true)
    await sendHeld(vp, vp.title, [worker], new Set(), { send, confirmSend: async () => true, currentSession: async () => 'sess-vp', checkStep: async () => ({ steps: [], why: '', by: 'model' }) }, due)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0].id).toBe(vp.id)
    expect(send.mock.calls[0]![1]).toContain(ASKED)
    expect((await state()).sent).toEqual([])
  })

  it('carried out is done with; under way or not to be told is looked at two times more, then dropped with no word to the lead', async () => {
    await sent()
    await followUp(vp, vp.title, [worker], deps(() => ({ items: [{ n: 1, state: 'done', quote: 'The page is in green now' }] })), NOW + FOLLOW_UPS_AT_MS[0]!)
    expect((await state()).sent).toEqual([])
    await sent()
    for (const [i, answer] of [{ items: [{ n: 1, state: 'under_way', quote: 'The page is in green now' }] }, 'not json', { items: [] }].entries()) {
      expect((await state()).sent).toHaveLength(1)
      expect(await followUp(vp, vp.title, [worker], deps(() => answer), NOW + FOLLOW_UPS_AT_MS[i]!)).toBe(0)
    }
    expect((await state()).sent).toEqual([])
    expect((await state()).held ?? []).toEqual([])
  })

  it('about a card is read off the card as he sees it now; one that waits on him no more needs no call', async () => {
    await sent({})
    const d = deps(() => ({ items: [{ n: 1, state: 'not_done' }] }), { askNow: async () => ({ state: 'needs', source: 'session', ask: 'Approve the plan?' }) })
    expect(await followUp(vp, vp.title, [worker], d, NOW + FOLLOW_UPS_AT_MS[0]!)).toBe(1)
    expect(d.callModel.mock.calls[0]![1]).toContain('Approve the plan?')
    await sent({})
    const gone = deps(() => ({ items: [] }), { askNow: async () => null })
    expect(await followUp(vp, vp.title, [worker], gone, NOW + FOLLOW_UPS_AT_MS[0]!)).toBe(0)
    expect(gone.callModel).not.toHaveBeenCalled()
    expect((await state()).sent).toEqual([])
  })

  it('two found in one pass are two: the lead gets both, and one it settled itself takes only itself away', async () => {
    const other = { ...worker, id: 'w-2', title: 'Prices' }
    await noteSent(vp.id, [worker, other].map((t) => ({ taskId: t.id, title: t.title, at: at(0), text: ASKED })), NOW)
    const due = NOW + FOLLOW_UPS_AT_MS[0]!
    expect(await followUp(vp, vp.title, [worker, other], deps(() => ({ items: [{ n: 1, state: 'not_done' }] })), due)).toBe(2)
    expect((await state()).held).toHaveLength(2)
    const send = vi.fn(async (_t: Task, _text: string) => true)
    await sendHeld(vp, vp.title, [worker, other], new Set(), {
      send, confirmSend: async () => true, currentSession: async () => 'sess-vp', checkStep: async () => ({ steps: ['account'], why: '', by: 'model' }) as never,
      readTranscript: async () => [{ role: 'assistant', text: 'The timetable task has it finished now.', timestamp: at(9 * HOUR) }] as never,
      callModel: async () => JSON.stringify({ done: [{ n: 1, quote: 'The timetable task has it finished now.' }] }),
    }, due)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![1]).toContain('(task w-2)')
    expect(send.mock.calls[0]![1]).not.toContain('(task w-1)')
    expect((await state()).held).toEqual([])
  })

  it('a card\'s two corrections tell the lead once', async () => {
    await updateReflectionState(vp.id, (s) => { s.cardCorrection = { [cardKeyOf(worker.id)]: { text: ASKED, n: 2 } } }, NOW)
    const one = { taskId: worker.id, title: worker.title, at: at(0), text: ASKED, card: {} }
    expect(await tellLead(vp, vp.title, one, NOW)).toBe(true)
    expect(await tellLead(vp, vp.title, { ...one, at: at(HOUR), text: 'Another wording.' }, NOW)).toBe(false)
    expect((await state()).held).toHaveLength(1)
  })

  it('to a task finished since is dropped', async () => {
    await sent()
    const d = deps(() => ({ items: [{ n: 1, state: 'not_done' }] }))
    expect(await followUp(vp, vp.title, [{ ...worker, phase: 'COMPLETE' }], d, NOW + FOLLOW_UPS_AT_MS[0]!)).toBe(0)
    expect(d.callModel).not.toHaveBeenCalled()
  })

  it('is done only on words that stand in what came since', () => {
    const a = (state: string, quote?: string) => readFollowUp(JSON.stringify({ items: [{ n: 1, state, quote }] }), 1, REPLY)
    expect(a('done', 'in green now, as he asked')).toEqual(['done'])
    expect(a('done', 'the times are gone now')).toEqual(['cannot_tell'])
    expect(a('done')).toEqual(['cannot_tell'])
    expect(readFollowUp('no', 1, REPLY)).toBeNull()
  })
})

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
import { CARD_GONE, FOLLOW_UPS_AT_MS, followUp, readFollowUp, tellLead } from '../../../src/core/org/reflection/follow-up.js'
import { reflectionDayFileOf } from '../../../src/core/org/reflection/records.js'
import { sendHeld } from '../../../src/core/org/reflection/held-corrections.js'
import { cardKeyOf, localDate, noteSent, readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const at = (ms: number) => new Date(NOW + ms).toISOString()
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const worker = { id: 'w-1', title: 'Timetable', project: 'Marina', phase: 'IN_PROGRESS', session_id: 'sess-1', parent_task_id: vp.id } as Task
const HOUR = 3600_000
const REPLY = 'The page is in green now, as he asked.'
const ASKED = 'Take the hand-made times off the page.'

/** One thing asked, read as `state`. */
const one = (state: string, quote?: string) => ({ items: [{ n: 1, things: [{ what: 'the times', state, quote }] }] })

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
    const d = deps(() => one('not_done'))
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
    await followUp(vp, vp.title, [worker], deps(() => one('done', 'The page is in green now')), NOW + FOLLOW_UPS_AT_MS[0]!)
    expect((await state()).sent).toEqual([])
    await sent()
    for (const [i, answer] of [one('under_way', 'The page is in green now'), 'not json', { items: [] }].entries()) {
      expect((await state()).sent).toHaveLength(1)
      expect(await followUp(vp, vp.title, [worker], deps(() => answer), NOW + FOLLOW_UPS_AT_MS[i]!)).toBe(0)
    }
    expect((await state()).sent).toEqual([])
    expect((await state()).held ?? []).toEqual([])
    const day = localDate(NOW + FOLLOW_UPS_AT_MS[2]!)
    expect(await fs.readFile(reflectionDayFileOf(vp.id, day), 'utf-8')).toContain('Not seen finished a day after its correction, and not looked at again: Timetable (w-1')
  })

  it('about a card is read off the card as he sees it now; one off his list is told so, and what else was asked stays open', async () => {
    await sent({})
    const d = deps(() => one('not_done'), { askNow: async () => ({ state: 'needs', source: 'session', ask: 'Approve the plan?' }) })
    expect(await followUp(vp, vp.title, [worker], d, NOW + FOLLOW_UPS_AT_MS[0]!)).toBe(1)
    expect(d.callModel.mock.calls[0]![1]).toContain('Approve the plan?')
    await sent({})
    const gone = (walk: string) => deps(() => ({ items: [{ n: 1, things: [{ what: 'the card', state: 'done', quote: CARD_GONE }, { what: 'the walk', state: walk, quote: REPLY }] }] }), { askNow: async () => null })
    const d2 = gone('under_way')
    expect(await followUp(vp, vp.title, [worker], d2, NOW + FOLLOW_UPS_AT_MS[0]!)).toBe(0)
    expect(d2.callModel.mock.calls[0]![1]).toContain(CARD_GONE)
    expect((await state()).sent).toMatchObject([{ looks: 1 }])
    expect(await followUp(vp, vp.title, [worker], gone('done'), NOW + FOLLOW_UPS_AT_MS[1]!)).toBe(0)
    expect((await state()).sent).toEqual([])
  })

  it('two found in one pass are two: the lead gets both, and one it settled itself takes only itself away', async () => {
    const other = { ...worker, id: 'w-2', title: 'Prices' }
    await noteSent(vp.id, [worker, other].map((t) => ({ taskId: t.id, title: t.title, at: at(0), text: ASKED })), NOW)
    const due = NOW + FOLLOW_UPS_AT_MS[0]!
    expect(await followUp(vp, vp.title, [worker, other], deps(() => one('not_done')), due)).toBe(2)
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
    const card = { taskId: worker.id, title: worker.title, at: at(0), text: ASKED, card: {} }
    expect(await tellLead(vp, vp.title, card, NOW)).toBe(true)
    expect(await tellLead(vp, vp.title, { ...card, at: at(HOUR), text: 'Another wording.' }, NOW, ['the walk (under way, no result seen)'])).toBe(false)
    expect(await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8')).toContain('still open: the walk (under way, no result seen). The node was told of this card before')
    expect((await state()).held).toHaveLength(1)
  })

  it('to a task finished since is dropped', async () => {
    await sent()
    const d = deps(() => one('not_done'))
    expect(await followUp(vp, vp.title, [{ ...worker, phase: 'COMPLETE' }], d, NOW + FOLLOW_UPS_AT_MS[0]!)).toBe(0)
    expect(d.callModel).not.toHaveBeenCalled()
  })

  it('is done only on words that stand in what came since', () => {
    const a = (state: string, quote?: string) => readFollowUp(JSON.stringify(one(state, quote)), 1, REPLY)![0]!.state
    expect(a('done', 'in green now, as he asked')).toBe('done')
    expect(a('done', 'the times are gone now')).toBe('cannot_tell')
    expect(a('done')).toBe('cannot_tell')
    expect(readFollowUp('no', 1, REPLY)).toBeNull()
    expect(readFollowUp('{"items":[{"n":1,"state":"done"},{"n":2,"things":[]},null]}', 2, REPLY)!.map((x) => x.state)).toEqual(['cannot_tell', 'cannot_tell'])
  })

  // Every pair of states: a correction is as far as its least finished thing (2026-12-26: a card put right hid a walk with no result).
  const STATES = ['not_done', 'cannot_tell', 'under_way', 'done']
  it.each(STATES.flatMap((x, i) => STATES.slice(i).map((y) => [x, y] as const)))('asking two things, one %s and one %s, is as far as the first', (x, y) => {
    for (const pair of [[x, y], [y, x]]) {
      const got = readFollowUp(JSON.stringify({ items: [{ n: 1, things: pair.map((state) => ({ what: `the ${state} one`, state, quote: REPLY })) }] }), 1, REPLY)![0]!
      expect(got.state).toBe(x)
      // Once the lead is told nobody looks again, so it hears of each thing that is not done; the last look's record names them too (12-27).
      expect(got.open).toHaveLength(x === 'done' || y === 'not_done' ? 0 : y === 'done' ? 1 : 2)
    }
  })

  it('half carried out names to the lead what is still open', async () => {
    await sent()
    await followUp(vp, vp.title, [worker], deps(() => ({ items: [{ n: 1, things: [{ what: 'the page', state: 'done', quote: REPLY }, { what: 'the nightly job', state: 'not_done' }] }] })), NOW + FOLLOW_UPS_AT_MS[0]!)
    expect((await state()).held![0]!.text).toContain('in full (still open: the nightly job (not done))')
  })
})

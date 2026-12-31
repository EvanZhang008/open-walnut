/**
 * Whether the place a task left its decision to still asks it, or was answered, by the ids of the two questions wherever
 * both have one (src/core/sessions/standing-asks.ts endedHow): the same words under another id are another decision, so his
 * answer to that one never tells the follower "answered, do not ask again" (2026-12-28).
 */
import { describe, it, expect } from 'vitest'
import { endedBody, endedHow, flat, type PlaceNow } from '../../../src/core/sessions/standing-asks.js'
import type { StandingAsk } from '../../../src/core/sessions/task-record-types.js'
import { exactWords } from '../../../src/core/same-ask.js'

const W = 'Shall we go ahead with the seed order this week?'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const mark = (over: Partial<StandingAsk> = {}): StandingAsk => ({ ask: '', with: 'x:status:ask-1111', at: ago(60), node: 'x', said: W, decision: 'ask-1111', key: exactWords(W), ...over })
const answer = (askId?: string) => ({ key: exactWords(W), ask: W, text: 'Yes', by: 'human', byTitle: 'You', at: ago(5), ...(askId ? { askId } : {}) })
const report = (ask_id?: string) => ({ state: 'needs', ask: W, at: ago(50), ...(ask_id ? { ask_id } : {}) })
const place = (task: Record<string, unknown>, threads: unknown[] = []): PlaceNow => ({ task: { id: 'x', phase: 'IN_PROGRESS', status: 'in_progress', ...task }, threads } as never)
const card = (id: string, askId: string, over: Record<string, unknown> = {}) => ({ id, title: 'Seed order', ask: W, state: 'needs', askId, tasks: [], needsAt: ago(50), createdAt: ago(70), updatedAt: ago(50), messages: [], ...over })

describe('the place of a followed decision, by its id', () => {
  it('a task: his answer to another decision in the same words answers nothing here', () => {
    expect(endedHow(mark(), place({ asks_answered: [answer('ask-2222')], status_report: report('ask-1111') }))).toBeNull()
    expect(endedHow(mark(), place({ asks_answered: [answer('ask-1111')], status_report: report('ask-1111') }))).toMatchObject({ how: 'answered', chose: 'Yes' })
    // An answer recorded before decisions had ids is known by its words.
    expect(endedHow(mark(), place({ asks_answered: [answer()], status_report: report('ask-1111') }))).toMatchObject({ how: 'answered' })
  })

  it('a task that asks the same words under another id asks a new question, and the note says so', () => {
    const ended = endedHow(mark(), place({ status_report: report('ask-3333') }))
    expect(ended).toEqual({ how: 'changed', now: W })
    expect(endedBody(mark(), ended!, 'Seed shop', true)).toContain('That place asks him a new question now')
    expect(endedHow(mark(), place({ status_report: report() }))).toBeNull()
  })

  it('a mark an older Walnut wrote with no id, its question cut: the place that asks the whole of it asks that still', () => {
    const long = `Which seeds go in first: ${Array.from({ length: 40 }, (_, i) => `row ${i + 1}`).join(', ')}?`
    const old = mark({ decision: undefined, key: 'seeds row first', said: flat(long, 200) })
    const asks = (ask: string) => place({ status_report: { state: 'needs', ask, ask_id: 'ask-3333', at: ago(50) } })
    expect(old.said).toHaveLength(200)
    expect(endedHow(old, asks(long))).toBeNull()
    expect(endedHow(old, asks(`Not now. ${long}`))).toMatchObject({ how: 'changed' })
    // A short one is whole in the mark: a longer question that begins with it is another one.
    expect(endedHow(mark({ decision: undefined, key: 'seed order week' }), asks(`${W} And the pots?`))).toMatchObject({ how: 'changed' })
  })

  it('a card: the same words under another id, on it, on another card or in the status, are not the question it was left', () => {
    const on = mark({ with: 'x:th-0a0b0c0d', threadId: 'th-0a0b0c0d' })
    expect(endedHow(on, place({}, [card('th-0a0b0c0d', 'ask-1111')]))).toBeNull()
    expect(endedHow(on, place({}, [card('th-0a0b0c0d', 'ask-3333')]))).toMatchObject({ how: 'changed' })
    const closed = card('th-0a0b0c0d', 'ask-1111', { state: 'answered', closed: { how: 'acked', at: ago(3), by: 'task:x' } })
    for (const [id, waits] of [['ask-1111', true], ['ask-3333', false]] as const) {
      expect(endedHow(on, place({ status_report: report(id) }, [closed])), `status ${id}`).toEqual(waits ? null : { how: 'gone' })
      expect(endedHow(on, place({}, [closed, card('th-1a1b1c1d', id)])), `card ${id}`).toEqual(waits ? null : { how: 'gone' })
    }
  })
})

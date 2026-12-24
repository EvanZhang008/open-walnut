/**
 * Every way a card can stop asking him is an end the task that waits on it is told
 * (src/core/sessions/card-end.ts). Read from what the card, its task and the record it left show,
 * over every state and close there is, so a new one fails here until its end has words.
 * The notes themselves: tests/e2e/ask-card-ended.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { cardEnd, endsForGood, endWords, type CardEnd } from '../../../src/core/sessions/card-end.js'
import { THREAD_STATES } from '../../../src/core/org/threads-model-facts.js'
import { THREAD_CLOSE_HOWS } from '../../../src/core/org/thread-types.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const at = '2026-12-24T08:00:00.000Z'
const open = { phase: 'IN_PROGRESS', status: 'in_progress' } as const
const complete = { phase: 'COMPLETE', status: 'done' } as const
const card = (over: Partial<OrgThread>): OrgThread => ({ id: 'th-0a0b0c0d', title: 'Stake the dahlias', state: 'needs', messages: [], createdAt: at, updatedAt: at, by: 'agent', ...over }) as OrgThread

describe('how a card a task waits on ended', () => {
  it('no state of an open card is left without an end but the ones that still wait on him or on its task', () => {
    const waits = THREAD_STATES.filter((state) => cardEnd(card({ state }), open, false) === null)
    // needs: he is asked there. new, working: its task has his words and moves the card next.
    expect([...waits].sort()).toEqual(['needs', 'new', 'working'])
    // A card that only points at a task's own ask asks him nothing itself.
    expect(cardEnd(card({ askOwner: { taskId: 't-1' } } as never), open, false)).toEqual({ how: 'off' })
  })

  it('nothing waits on a card whose task is complete or gone, whatever its state', () => {
    for (const state of THREAD_STATES) {
      expect(cardEnd(card({ state }), complete, false), state).toEqual({ how: 'done' })
      expect(cardEnd(card({ state }), undefined, false), state).toEqual({ how: 'gone' })
    }
    expect(cardEnd(undefined, open, false)).toEqual({ how: 'gone' })
  })

  it('every close is an end, by whomever it was made', () => {
    for (const how of THREAD_CLOSE_HOWS) {
      for (const by of ['human', 'agent', 'task:t-1'] as const) {
        for (const state of THREAD_STATES) {
          expect(cardEnd(card({ state, closed: { how, at, by } as OrgThread['closed'] }), open, false), `${how} ${by} ${state}`).toEqual({ how: 'closed', byHim: by === 'human' })
        }
      }
    }
    expect(cardEnd(card({ closed: { how: 'acked', at, by: 'agent', settled: 'complete' } as OrgThread['closed'] }), complete, false)).toEqual({ how: 'closed', byHim: false })
  })

  it('another decision on the card is an end, and only an open card is followed on', () => {
    expect(cardEnd(card({}), open, true)).toEqual({ how: 'changed' })
    const ends: CardEnd[] = [{ how: 'merged' }, { how: 'moved' }, { how: 'closed', byHim: true }, { how: 'changed' }, { how: 'gone' }, { how: 'off' }, { how: 'done' }]
    expect(ends.filter((e) => !endsForGood(e)).map((e) => e.how)).toEqual(['off', 'done'])
    expect(endsForGood(null)).toBe(false)
    // Each has its own words; a place that may not be told is "another place", never a name.
    expect(new Set(ends.map(endWords)).size).toBe(ends.length)
    expect(endWords({ how: 'merged' })).toBe('was merged into a card in another place')
    expect(endWords({ how: 'moved' })).toBe('was moved to another place')
  })
})

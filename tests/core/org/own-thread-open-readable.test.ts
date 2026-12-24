/**
 * A status line's new subject (src/core/sessions/status-thread-line.ts planThreadWrites, opened by
 * src/core/org/threads-store.ts writeOwnThreads) keeps the state its line says, and the store checks
 * at run time, not only by type (a server brake, 2026-12-12 round 5): it opens none waiting on him
 * (needs), and one answered only with words of its line that read on their own as its description
 * (src/core/org/thread-answered-readable.ts). With nothing to read it opens working, and the line is
 * told nothing_to_read. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-own-thread-open-readable'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { emptyThreads } from '../../../src/core/org/threads-model.js'
import { descriptionOf } from '../../../src/core/org/thread-reply-view.js'
import { answeredEmpty } from '../../../src/core/org/thread-answered-readable.js'
import { planThreadWrites, withStoreRefusals, type StatusThreadNew } from '../../../src/core/sessions/status-thread-line.js'
import { unwrittenRefusals } from '../../../src/core/org/reply-card-told.js'

let NODE = 'node-own-open'
let n = 0
const BY = 'task:node-own-open' as const
const WORDS = 'Two 300 l compost bins ordered for the north bed'

beforeEach(async () => {
  NODE = `node-own-open-${++n}`
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The opens given to the store as a status answer gives them, and what it said it did not make. */
async function opens(list: store.OwnThreadOpen[]) {
  const out: store.OwnWritesOut = { refused: [] }
  await store.writeOwnThreads(NODE, () => ({ writes: [], opens: list }), BY, undefined, undefined, out)
  return { threads: (await store.readThreads(NODE)).threads, refused: out.refused }
}

describe('a status line\'s new subject, at the store', () => {
  it('opens none waiting on him, whatever the plan passed', async () => {
    const r = await opens([{ title: 'Compost bins', text: 'Comparing two bin sizes', state: 'needs' }])
    expect(r.threads).toEqual([])
  })

  it('opens answered with its line\'s readable words as its description', async () => {
    const r = await opens([{ title: 'Compost bins', text: WORDS, state: 'answered', reply: WORDS }])
    expect(r.threads).toHaveLength(1)
    expect(r.threads[0].state).toBe('answered')
    expect(descriptionOf(r.threads[0])).toBe(WORDS)
    expect(answeredEmpty(r.threads[0])).toBe(false)
    expect(r.refused).toEqual([])
  })

  it('with nothing to read opens working, never answered empty, and says nothing_to_read', async () => {
    const r = await opens([{ title: 'Compost bins', text: 'Compost bins', state: 'answered' }, { title: 'Rain barrel', text: 'Rain barrel', state: 'answered', reply: '   ' }])
    expect(r.threads.map((t) => t.state)).toEqual(['working', 'working'])
    expect(r.threads.some(answeredEmpty)).toBe(false)
    expect(r.refused.map((x) => [x.id, x.code])).toEqual(r.threads.map((t) => [t.id, 'nothing_to_read']))
  })

  it('a working or pending subject opens in that state', async () => {
    const r = await opens([{ title: 'Compost bins', text: WORDS, state: 'working' }, { title: 'Rain barrel', text: 'Rain barrel', state: 'pending' }])
    expect(r.threads.map((t) => t.state)).toEqual(['working', 'pending'])
    expect(r.refused).toEqual([])
  })
})

describe('a status line\'s new subject, in the plan', () => {
  const plan = (opened: StatusThreadNew[]) => planThreadWrites(emptyThreads('node-own-open'), [], opened).opens

  it('keeps the state its line says (TARGET)', () => {
    expect(plan([{ title: 'Compost bins', state: 'working', progress: WORDS }, { title: 'Rain barrel', state: 'waiting' }]).map((o) => o.state)).toEqual(['working', 'pending'])
  })

  it('an answered one carries its words as its description as they are (no list of words judges them), and its title with none', () => {
    // A line state the parser does not give a new subject today: the plan and the store still hold the rule.
    const answered = (progress?: string) => ({ title: 'Compost bins', state: 'answered', ...(progress ? { progress } : {}) }) as unknown as StatusThreadNew
    expect(plan([answered(WORDS)])).toEqual([{ title: 'Compost bins', text: WORDS, state: 'answered', reply: WORDS }])
    expect(plan([answered('See my reply above.')])).toEqual([{ title: 'Compost bins', text: 'See my reply above.', state: 'answered', reply: 'See my reply above.' }])
    expect(plan([answered()])).toEqual([{ title: 'Compost bins', text: 'Compost bins', state: 'answered' }])
  })

  it('a new subject the store opened working for want of words is told to the session', () => {
    const outcomes = withStoreRefusals([], [{ id: 'th-new', patch: { state: 'answered' }, code: 'nothing_to_read', text: 'x' }])
    expect(outcomes).toEqual([{ id: 'th-new', why: 'nothing_to_read', news: true }])
    expect(unwrittenRefusals(outcomes).map((r) => r.thread)).toEqual(['th-new'])
  })
})

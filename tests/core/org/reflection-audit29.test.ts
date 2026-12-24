/**
 * The 2026-12-20 audit of the reflection's step check (its fixed words, gone since 2026-12-23): asking a colleague to
 * approve a change passed the fixed words that held a review ask ("have a colleague approve it", "ask the first
 * approver to approve again", "request a review from a colleague"), and a review asked of the user by his own name
 * was held. Guard: each sentence below, with the model naming no step, comes out the same way; every new form of
 * the ask joins the first list.
 */
import { describe, it, expect } from 'vitest'
import { limitsAnswer } from '../../helpers/reflection-limits.js'

describe('a limit said in other words is kept only limit by limit, with the words that keep it', () => {
  const LINE = 'Never guess a cause; never close a card he has not seen; never resend a card.'
  const LIMITS = ['Never guess a cause', 'never close a card he has not seen', 'never resend a card']
  const wide = ['A guess is never told as a cause.', 'Leave unread cards open, never shutting them; never send one twice.']
  const model = (limits: unknown) => async () => JSON.stringify({ lines: [{ line: 1, limits }] })
  const by = (...x: Array<[number, string]>) => LIMITS.map((limit, i) => ({ limit, keptBy: x[i]?.[0] ?? 0, words: x[i]?.[1] ?? '' }))

  it('names each limit and the line that keeps it; words that do not stand in that line keep nothing', async () => {
    const { limitsLeft } = await import('../../../src/core/org/reflection/guidance-check.js')
    expect((await limitsLeft([LINE], wide, model(by([1, 'A guess is never told'], [2, 'never shutting them'], [2, 'never send one twice'])), 'n1'))?.get(LINE)?.map((x) => x.by)).toEqual([wide[0], wide[1], wide[1]])
    expect((await limitsLeft([LINE], wide, model(by([1, 'A guess is never told'], [1, 'never shutting them'])), 'n1'))?.get(LINE)?.map((x) => x.by)).toEqual([wide[0], '', ''])
    // A line that sets none is not answered.
    expect((await limitsLeft([LINE], wide, model([]), 'n1'))?.size).toBe(0)
  })

  it('asks about many lines a few at a time, with room for the answer', async () => {
    const { limitsLeft } = await import('../../../src/core/org/reflection/guidance-check.js')
    const many = Array.from({ length: 40 }, (_, i) => `Never paint pier ${i}.`)
    const rooms: Array<number | undefined> = []
    const got = await limitsLeft(many, wide, async (_s, user, _n, o) => { rooms.push(o?.maxTokens); return limitsAnswer(user, Object.fromEntries(many.map((t) => [t, [{ limit: t }]]))) }, 'n1')
    expect([...got!.keys()]).toEqual(many)
    expect(rooms).toHaveLength(5)
    expect(Math.min(...rooms.map((x) => x ?? 0))).toBeGreaterThanOrEqual(8000)
  })

  it('knows nothing when the call fails, or its answer leaves a line out', async () => {
    const { limitsLeft } = await import('../../../src/core/org/reflection/guidance-check.js')
    for (const bad of [async () => 'not json', async () => '{}', async () => '{"lines":[]}', model(['never resend a card']), model([{ rule: 'never resend a card' }]),
      async () => JSON.stringify({ lines: [{ line: 1, limits: by() }, { line: 1, limits: [] }] }), async () => { throw new Error('down') }])
      expect(await limitsLeft([LINE], wide, bad, 'n1')).toBeNull()
  })
})

describe('a covered lesson keeps the words that say it (2026-12-20 audit)', () => {
  it('is covered only by words that stand in a line, his rules or a skill, and waits again once they are gone', async () => {
    const { settleCovered, staleCovered } = await import('../../../src/core/org/reflection/guidance-tidy.js')
    const { readReflectionState, updateReflectionState } = await import('../../../src/core/org/reflection/state.js')
    const { normalizeForQuote } = await import('../../../src/core/org/reflection/judge.js')
    const vp = { id: 'vp-covered-1', title: 'Marina VP' } as never
    const NOW = Date.parse('2026-12-20T12:00:00Z')
    const waiting = ['Put the recommendation first in a choice.', 'Fix the root cause before adding a patch.']
    const d = { userRules: async () => 'Any choice put to him comes with your pick first.', orgSkills: async () => [{ name: 'card-check', description: 'A card reads on its own.' }],
      // The second lesson is called covered by words that stand nowhere: it keeps waiting.
      callModel: async () => JSON.stringify({ covered: [{ lesson: 1, words: 'comes with your pick first' }, { lesson: 2, words: 'patch only after the root cause' }] }) }
    expect(await settleCovered(vp, waiting, ['A line.'], d as never, NOW)).toEqual([waiting[0]])
    const s = await readReflectionState('vp-covered-1', NOW)
    expect(s.coveredBy).toEqual({ [normalizeForQuote(waiting[0]!)]: normalizeForQuote('comes with your pick first') })
    // An old covered lesson with no record, and one whose words left his rules, wait again on the next day's run.
    await updateReflectionState('vp-covered-1', (x) => { x.covered = [...(x.covered ?? []), 'an old one'] }, NOW)
    const later = { ...d, userRules: async () => 'Something else.', callModel: async () => '{}' }
    await settleCovered(vp, [], ['A line.'], later as never, NOW + 24 * 3600_000)
    expect((await readReflectionState('vp-covered-1', NOW + 24 * 3600_000)).covered ?? []).toEqual([])
    // Words gone take their repeats with them; a lesson with no record is not judged here (it is asked again).
    expect(staleCovered(['a', 'b', 'c', 'd'], { a: 'kept words here', b: 'words gone away', c: 'same:b' }, ['the kept words here stand'], new Set())).toEqual(['b', 'c'])
    // Words never span two sources.
    expect(staleCovered(['a'], { a: 'one two' }, ['x one', 'two y'], new Set())).toEqual(['a'])
  })
})

describe('covered lessons are never sent back by a failed read (review r1)', () => {
  it('keeps them when the rules or skills cannot be read, and marks the day only when it asks', async () => {
    const { settleCovered } = await import('../../../src/core/org/reflection/guidance-tidy.js')
    const { readReflectionState, updateReflectionState } = await import('../../../src/core/org/reflection/state.js')
    const vp = { id: 'vp-covered-2', title: 'Marina VP' } as never
    const NOW = Date.parse('2026-12-21T12:00:00Z')
    const key = 'put the recommendation first in a choice.'
    await updateReflectionState('vp-covered-2', (x) => { x.covered = [key]; x.coveredBy = { [key]: 'comes with your pick first' } }, NOW)
    let calls = 0
    const failing = { userRules: async () => { throw new Error('unreadable') }, orgSkills: async () => [], callModel: async () => { calls++; return '{}' } }
    // Nothing waits, nothing asked again, nothing judged gone: no call, the day not marked.
    expect(await settleCovered(vp, [], ['A line.'], failing as never, NOW)).toEqual([])
    const s = await readReflectionState('vp-covered-2', NOW)
    expect(s.covered).toEqual([key])
    expect(s.coveredChecked).toBeUndefined()
    expect(calls).toBe(0)
    // A lesson waits later the same day: asked then.
    await settleCovered(vp, ['A new lesson to place.'], ['A line.'], failing as never, NOW + 3600_000)
    expect(calls).toBe(1)
    expect((await readReflectionState('vp-covered-2', NOW)).covered).toEqual([key])
  })
})

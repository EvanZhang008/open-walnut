/**
 * Which place asks what he answered elsewhere (src/core/org/answered-twins.ts asksWhatHeSaid): only one that holds the very
 * decision id for certain. 2026-12-27: two tasks each asked "Go ahead?", Yes or No, one of the shed and one of the hedge, and
 * his Yes to one ended both. Equal words, and an id a card was given for its words, end nothing. Pure; invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const on = vi.hoisted(() => ({ threads: true }))
vi.mock('../../../src/core/org/keeps-threads.js', async (orig) => ({ ...(await orig() as object), threadsOnNow: () => on.threads }))
vi.mock('../../../src/core/org/reads-nothing.js', async (orig) => ({ ...(await orig() as object), eachMessageRead: () => true }))

import { wasAnsweredThere } from '../../../src/core/org/answered-there.js'
import { asksWhatHeSaid } from '../../../src/core/org/answered-twins.js'
import type { AnsweredAsk } from '../../../src/core/org/his-answers.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const ASK = 'Go ahead?', ID = 'ask-shed01', OTHER = 'ask-hedge1'
const T = (min: number) => new Date(Date.parse('2026-12-27T08:00:00.000Z') + min * 60_000).toISOString()
const picks = (...labels: string[]) => labels.map((label, i) => ({ id: String(i + 1), label }))
const card = (over: object = {}): OrgThread => ({ id: 'th-00000000000a', title: 'The shed', state: 'needs', ask: ASK, options: picks('Yes', 'No'), askId: ID, needsAt: T(0), createdAt: T(0), updatedAt: T(0), messages: [], ...over }) as unknown as OrgThread
const said = (over: Partial<AnsweredAsk> = {}): AnsweredAsk => ({ ask: ASK, options: ['Yes', 'No'], decision: ID, certain: true, pick: 'Yes', chose: 'Yes', at: T(10), ...over })
/** A question the card keeps open after a plain reply of the agent. */
const kept = (over: object = {}) => ({ state: 'answered', askId: undefined, ask: undefined, options: undefined, opener: { text: 'The shed', at: T(0), from: 'task', req: 1, round: 'A', replies: [{ name: 'A1', id: 'rp-000000000001', at: T(0), filedAt: T(0), kind: 'ask', text: ASK, from: 'ask', ask: ASK, askId: ID, options: ['Yes', 'No'], undecided: true, keptOpen: T(1), ...over }] } })

beforeEach(() => { on.threads = true })
afterEach(() => { vi.useRealTimers() })

describe('a place asks what he answered', () => {
  it('when both hold the decision id for certain, in whatever words it asks', () => {
    expect(asksWhatHeSaid(card(), said())?.id).toBe('th-00000000000a')
    expect(asksWhatHeSaid(card({ ask: 'Shall the shed be mended?' }), said())).not.toBeNull()
    expect(asksWhatHeSaid(card({ askId: ID.toUpperCase().replace('ASK', 'ask') }), said())).not.toBeNull()
  })
  it('when it keeps that question open after a plain reply', () => {
    expect(asksWhatHeSaid(card(kept()), said())).toMatchObject({ ask: ASK, askId: ID })
  })
  it.each(['task:shed', 'human'])('put aside by %s: a snooze takes no question away', (by) => {
    expect(asksWhatHeSaid(card({ snoozed: { until: '2099-01-01T00:00:00.000Z', by, at: T(5) } }), said())?.id).toBe('th-00000000000a')
  })
})

describe('a place does not ask what he answered', () => {
  it.each([
    ['equal words under another id', card({ askId: OTHER }), said()],
    ['equal words and no id', card({ askId: undefined }), said()],
    ['an id the card has for its words', card({ askIdByWords: `apart:${ID}` }), said()],
    ['the same, in the mark of an older version', card({ askIdByWords: ID }), said()],
    ['a kept question with such an id', card(kept({ askIdAlike: true })), said()],
    ['a kept question under another id', card(kept({ askId: OTHER })), said()],
    ['an answer whose own id is not certain', card(), said({ certain: false })],
    ['an answer that names no id', card({ askId: undefined }), said({ decision: '' })],
    ['one id over a choice more', card({ options: picks('Yes', 'No', 'In spring') }), said()],
    ['one id over a choice less', card({ options: picks('Yes') }), said()],
    ['an answer too old to say its choices', card(), said({ options: undefined })],
    ['asked again after his answer', card({ needsAt: T(20) }), said()],
    ['closed', card({ closed: { at: T(5), how: 'acked', by: 'human' } }), said()],
    ['a pointer to another task\'s question', card({ askOwner: { task: 'hedge', at: T(1), by: 'human' } }), said()],
  ] as const)('%s', (_what, t, s) => { expect(asksWhatHeSaid(t, s)).toBeNull() })
  it('with Threads off', () => { on.threads = false; expect(asksWhatHeSaid(card(), said())).toBeNull() })
})

describe('a question that ended by his answer elsewhere', () => {
  const over = (more: object = {}) => card(kept({ undecided: undefined, acted: { at: T(10), how: 'reply', there: { thread: 'th-00000000000b' } }, ...more }))
  it('is found by its id for certain, never by its words', () => {
    expect(wasAnsweredThere(over(), ID)).toBe(true)
    expect(wasAnsweredThere(over(), OTHER)).toBe(false)
    expect(wasAnsweredThere(over(), undefined)).toBe(false)
    expect(wasAnsweredThere(over({ askIdAlike: true }), ID)).toBe(false)
    expect(wasAnsweredThere(over({ askId: undefined }), undefined)).toBe(false)
  })
  it('not from before the time asked for', () => {
    expect(wasAnsweredThere(over(), ID, Date.parse(T(10)))).toBe(true)
    expect(wasAnsweredThere(over(), ID, Date.parse(T(11)))).toBe(false)
  })
})

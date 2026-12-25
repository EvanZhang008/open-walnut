/**
 * A letter's badge says "Action needed" only while the letter waits on the user (web/src/api/human-inbox.ts letterBadge):
 * one they wrote back on, picked on, or that was settled says how it ended (2026-12-24: the reader and the row went on
 * saying "Action needed" over a decision answered in words). Every badge in the inbox is drawn from that one rule.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { isAwaitingDecision, letterBadge, takesDecision, type LetterEnvelope } from '../../web/src/api/human-inbox'

const letter = (over: Partial<LetterEnvelope> & Record<string, unknown> = {}) =>
  ({ id: 'lt-basil-1', type: 'action_required', subject: 'Which hedge?', createdAt: 1, ...over }) as unknown as LetterEnvelope
const said = (over = {}) => [{ from: 'human', text: 'Hornbeam, please', at: 2, ...over }]

describe('letterBadge', () => {
  it.each([
    ['waiting', letter(), 'Action needed'],
    ['written back on', letter({ thread: said() }), 'Replied'],
    ['picked on', letter({ answered: { actionId: 'a', label: 'Hornbeam', at: 2 } }), 'Answered'],
    ['settled', letter({ archived: true, archivedReason: 'settled', settled: { reason: 'planted', at: 2 } }), 'Settled'],
    ['a sign-in ask written back on: only its key settles it', letter({ credentialAsk: { kind: 'login' }, thread: said() }), 'Action needed'],
    ['words that never reached the agent', letter({ thread: said({ delivery: { status: 'failed' } }) }), 'Action needed'],
    ['no decision', letter({ type: 'review', thread: said() }), 'Review'],
  ])('%s', (_name, l, word) => {
    expect(letterBadge(l).label).toBe(word)
    if (l.type === 'action_required') expect(letterBadge(l).label === 'Action needed', 'the badge and the to-do are one rule').toBe(isAwaitingDecision(l))
  })
  it('is what every inbox view draws: none reads the kind\'s own word past it', () => {
    const dir = path.resolve(import.meta.dirname, '../../web/src/components')
    const reads = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && fs.readFileSync(path.join(dir, f), 'utf8').includes('LETTER_TYPE_LABEL'))
    expect(reads).toEqual([])
  })
})

describe('takesDecision: the reader offers a choice only where a press is taken', () => {
  const asks = { actions: [{ id: 'a', label: 'Hornbeam' }, { id: 'b', label: 'Yew' }] }
  it.each([
    ['waiting', letter(asks), true],
    ['put in the archive with no answer', letter({ ...asks, archived: true }), true],
    ['answered by a task in his place: his to change', letter({ ...asks, answered: { actionId: 'a', label: 'Hornbeam', at: 2, by: { taskId: 't-1' } } }), true],
    ['settled: another question took its place', letter({ ...asks, archived: true, archivedReason: 'settled', settled: { reason: 'Another question took its place', at: 2 } }), false],
    ['answered', letter({ ...asks, answered: { actionId: 'a', label: 'Hornbeam', at: 2 } }), false],
    ['written back on', letter({ ...asks, thread: said() }), false],
    ['with no choices', letter({ actions: [] }), false],
    ['no decision', letter({ ...asks, type: 'review' }), false],
  ])('%s', (_name, l, takes) => { expect(takesDecision(l, true)).toBe(takes) })
  it('words written back leave them while the answer-first switch is off', () => { expect(takesDecision(letter({ ...asks, thread: said() }), false)).toBe(true) })
})

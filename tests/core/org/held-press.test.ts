/**
 * What he pressed while Walnut was away is judged against the card as it is when it arrives
 * (src/core/org/held-press.ts; 2026-12-28): his pick never lands on another question, and his
 * Acknowledge or Snooze never takes away news he has not seen. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { answersAnother, newsSince, pressedAt } from '../../../src/core/org/held-press.js'
import { chosenInBox, offersNoSuchPick, pickBy } from '../../../src/core/org/pressed-question.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'

const at = (min: number) => new Date(Date.parse('2026-12-28T22:00:00.000Z') + min * 60_000).toISOString()
const PRESSED = at(45)
const base = { id: 'th-1', title: 'The fence', titled: true, createdAt: at(0), updatedAt: at(30), by: 'task:t-1', messages: [] }
const asks = (askId: string, ask: string, min: number, labels: string[]): OrgThread => ({ ...base, state: 'needs', needsAt: at(min), askId, ask, reply: ask, replyAt: at(min), options: labels.map((label, i) => ({ id: `o${i + 1}`, label })) }) as unknown as OrgThread

describe('a late answer', () => {
  const now = asks('ask-aaaa11', 'Which wood?', 30, ['Larch', 'Oak'])
  const next = asks('ask-bbbb22', 'Who carries it in?', 50, ['Ann', 'Oak'])
  it('to the question that still waits is his answer', () => {
    expect(answersAnother(now, PRESSED, 'Oak', { ask: 'ask-aaaa11', pick: 'Oak' })).toBe(false)
  })
  it('to a question that was replaced is never put on the new one, even where it has the same option', () => {
    expect(answersAnother(next, PRESSED, 'Oak', { ask: 'ask-aaaa11', pick: 'Oak' })).toBe(true)
  })
  it('to the same decision asked anew since, on other terms, is refused', () => {
    expect(answersAnother({ ...now, needsAt: at(50) } as OrgThread, PRESSED, 'Oak', { ask: 'ask-aaaa11', pick: 'Oak' })).toBe(true)
  })
  it('to a question the card asks no more, with none in its place, is refused too', () => {
    expect(answersAnother({ ...now, state: 'working', needsAt: undefined, askId: undefined, options: undefined } as OrgThread, PRESSED, 'Oak', { ask: 'ask-aaaa11', pick: 'Oak' })).toBe(true)
  })
  it('in words alone: kept for the question he read, refused for one asked after them, filed where nothing waits', () => {
    expect(answersAnother(now, PRESSED, 'The oak, please')).toBe(false)
    expect(answersAnother(next, PRESSED, 'The oak, please')).toBe(true)
    expect(answersAnother({ ...base, state: 'working' } as unknown as OrgThread, PRESSED, 'The oak, please')).toBe(false)
  })
})

it('a thread that moved on to another place is judged by nobody here', () => {
  const gone = { ...asks('ask-bbbb22', 'Who?', 50, ['Ann']), movedTo: { task: 't-2', at: at(50) } } as unknown as OrgThread
  expect(answersAnother(gone, PRESSED, 'Oak', { ask: 'ask-aaaa11', pick: 'Oak' })).toBe(false)
})

describe('news since his press', () => {
  const quiet = { ...base, state: 'answered', reply: 'Mulched.', replyAt: at(30) } as unknown as OrgThread
  it('none: his Acknowledge stands', () => { expect(newsSince(quiet, PRESSED)).toBe(false) })
  it('new words, a new answer, a new question: it stays with him', () => {
    expect(newsSince({ ...quiet, reply: 'Mulched, and watered.', replyAt: at(50) } as OrgThread, PRESSED)).toBe(true)
    expect(newsSince({ ...quiet, messages: [{ id: 'tm-1', at: at(4), text: 'Nets?', via: 'chat', answer: { text: 'Yes.', at: at(50) } }] } as unknown as OrgThread, PRESSED)).toBe(true)
    expect(newsSince(asks('ask-bbbb22', 'Who?', 50, ['Ann']), PRESSED)).toBe(true)
  })
})

it('how long ago the page says it was, by the server\'s own clock; anything else is a press sent live', () => {
  expect(pressedAt(60_000, Date.parse('2026-12-28T22:46:00.000Z'))).toBe('2026-12-28T22:45:00.000Z')
  for (const v of [undefined, '', 'soon', -5, Number.NaN, {}]) expect(pressedAt(v)).toBeUndefined()
})

describe('a send that says only what was not seen names no question', () => {
  // A decision may stand with no id: its answer says `drewTo` alone, and is read as one that names nothing.
  const unnamed = { drewTo: at(31) }
  it('how the option was given is not said, and no option is refused for it', () => {
    expect([pickBy(unnamed), pickBy({ ask: 'ask-aaaa', drewTo: at(31) }), pickBy({ ask: 'ask-aaaa', pick: 'Oak' })]).toEqual([undefined, 'typed', 'press'])
    expect(offersNoSuchPick(asks('ask-aaaa', 'Which wood?', 30, ['Larch', 'Oak']), { ...unnamed, pick: 'Slate' })).toBe(false)
  })
  it('in the field of an older question it is that one\'s answer', () => {
    const t = { messages: [{ id: 'tm-1', text: 'Which wood?', at: at(1), replies: [{ name: 'A1', kind: 'ask', askId: 'ask-aaaa', ask: 'Which wood?', text: 'Which wood?', at: at(2), filedAt: at(2), from: 'ask', options: ['Larch', 'Oak'] }] }] } as unknown as OrgThread
    expect(chosenInBox(t, 'tm-1', ['A1'], 'Oak', unnamed)?.askId).toBe('ask-aaaa')
    expect(chosenInBox(t, 'tm-1', ['A1'], 'Oak', { ask: 'ask-bbbb' })).toBeUndefined()
  })
})

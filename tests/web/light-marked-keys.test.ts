/**
 * The keys of a lighter card act on the answer its bar marked, and on no other (thread-sweep-frame.tsx markedIn; threads_light_card).
 * 2026-12-28: with the mark on a decision, Enter read an answer of the same card that was out of the view over it.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { LIGHT_HERE, markSweepFrame, markedIn, sweepAckOf, sweepOptionsOf, unopenedLeft } from '../../web/src/components/org/thread-sweep-frame'
import { UNOPENED } from '../../web/src/components/org/long-answer'

const HERE = `${LIGHT_HERE}=""`
const answer = (id: string, { mark = '', shut = false } = {}) => `<div class="org-request-response" data-each="read" data-needs-him="" ${mark}>${shut ? `<div ${UNOPENED}="${id}"></div>` : ''}<button data-testid="org-response-ack" data-of="${id}"></button></div>`
const options = (of: string, n = 2) => `<div class="org-answer-options">${Array.from({ length: n }, (_, i) => `<button class="light-option" data-of="${of}${i + 1}"></button>`).join('')}</div>`
const question = (of: string, mark = '') => `<div class="org-request-response" data-each="decide" data-needs-him="" ${mark}>${options(of)}</div>`
const decision = (of: string, mark = '') => `<div class="org-thread-box" data-kind="decision" ${mark}>${options(of, 3)}</div>`
const older = (id: string, mark = '') => `<div class="org-thread-box" data-kind="answer" ${mark}><button data-testid="org-thread-entry-ack" data-of="${id}"></button></div>`
const FOOT = '<button data-testid="org-thread-ack-all" data-of="all"></button>'
const card = (inner: string, light = true) => parseHTML(`<li class="org-thread${light ? ' thread-light' : ''}" data-sweep-frame>${inner}</li>`).document.querySelector('li')! as unknown as HTMLElement
const of = (keys: readonly Element[] | undefined) => (keys ?? []).map((b) => b.getAttribute('data-of'))
const enter = (c: Element) => of(sweepAckOf(c)?.keys), numbers = (c: Element) => of(sweepOptionsOf(c))

describe('Enter, with an answer marked', () => {
  it('acknowledges that one, whatever else the card has to acknowledge', () => {
    expect(enter(card(answer('a') + answer('b', { mark: HERE }) + answer('c') + FOOT))).toEqual(['b'])
    expect(enter(card(answer('a') + older('b', HERE) + FOOT)), 'a box of an older server').toEqual(['b'])
  })
  it.each([['a question of a Request', question('q', HERE)], ['a decision of its own', decision('q', HERE)]])('reads nothing on %s', (_, marked) => {
    const c = card(answer('a') + marked + answer('b') + FOOT)
    expect(sweepAckOf(c)).toBeNull()
    expect(unopenedLeft(c)).toBe(false)
  })
  it('reads nothing on a long one he has not opened, and says that of it alone', () => {
    const c = card(answer('a') + answer('b', { mark: HERE, shut: true }) + FOOT)
    expect(sweepAckOf(c)).toBeNull()
    expect(unopenedLeft(c)).toBe(true)
    expect(unopenedLeft(card(answer('a', { shut: true }) + question('q', HERE)))).toBe(false)
  })
})

describe('the numbers, with an answer marked', () => {
  it('choose among that decision\'s own options', () => {
    expect(numbers(card(question('p') + question('q', HERE)))).toEqual(['q1', 'q2'])
    expect(numbers(card(question('p') + decision('q', HERE)))).toEqual(['q1', 'q2', 'q3'])
  })
  it('choose nothing on one that only waits to be read', () => expect(numbers(card(question('p') + answer('a', { mark: HERE })))).toEqual([]))
  it('are what the foot names there, though the card has more to acknowledge', () => {
    const c = card(answer('a') + question('q', HERE))
    markSweepFrame(c)
    expect(c.getAttribute('data-sweep-at')).toBe('pick')
  })
})

it('with no mark the keys act on the card as they did', () => {
  const c = card(answer('a') + question('q') + FOOT)
  expect(markedIn(c)).toBeNull()
  expect(enter(c)).toEqual(['all'])
  expect(numbers(c)).toEqual(['q1', 'q2'])
  expect(enter(card(answer('a') + answer('b', { shut: true })))).toEqual(['a'])
})
it('a card that is not drawn lighter has no mark', () => expect(markedIn(card(answer('a', { mark: HERE }), false))).toBeNull())

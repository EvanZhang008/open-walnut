/**
 * The keys of a lighter card act on the answer its bar marked, and on no other (thread-sweep-frame.tsx markedIn; threads_light_card).
 * With the mark on a decision, Enter must not read another answer of the same card, which can be out of view above it.
 */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { LIGHT_HERE, keysAt, markFirst, markSweepFrame, markedIn, sweepAckOf, sweepOptionsOf, unopenedLeft } from '../../web/src/components/org/thread-sweep-frame'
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

// A number key on an answered decision must do nothing: it would change the stored answer and send another message.
it.each([['as he pressed, the rest of its card his to read', (x: string) => `<div data-ack-stay-box="">${x}</div>`], ['its whole card done', (x: string) => `<div data-ack-stay="">${x}</div>`], ['on a page drawn anew', (x: string) => `<div class="org-decided-options">${x}</div>`]])('no number changes a decision he answered: %s', (_, answered) => {
  for (const light of [true, false]) {
    expect(numbers(card(answered(options('q')) + answer('a'), light))).toEqual([])
    expect(numbers(card(answered(options('q')) + question('p'), light)), 'the one that waits has its own').toEqual(['p1', 'p2'])
  }
})
it('with no mark and one that waits, the keys act on that one', () => {
  expect(enter(card(answer('a')))).toEqual(['a'])
  expect(numbers(card(question('q')))).toEqual(['q1', 'q2'])
})
// Scrolling can clear the mark; without one, a single Enter must not read every waiting answer at once.
it('with no mark and several that wait, no key acts', () => {
  for (const c of [card(answer('a') + question('q') + FOOT), card(answer('a') + answer('b') + FOOT), card(question('p') + question('q'))]) {
    expect(markedIn(c)).toBeNull()
    expect(keysAt(c)).toBeNull()
    expect(markFirst(c)).toBe(true)
    expect(sweepAckOf(c)).toBeNull()
    expect(numbers(c)).toEqual([])
  }
})
// He scrolled the mark off a card's one decision; Enter did nothing there, and "1" picked, card after card.
describe('brought to an answer whose mark is gone', () => {
  it.each([['one answer', answer('a') + FOOT], ['one question', question('q')], ['one decision', decision('q')], ['several', answer('a') + question('q')], ['a box of an older server', older('a')]])('no key acts on %s, and that is said', (_, inner) => {
    const c = card(inner)
    expect(sweepAckOf(c, true)).toBeNull()
    expect(of(sweepOptionsOf(c, true))).toEqual([])
    expect(markFirst(c, true)).toBe(true)
    markSweepFrame(c, true)
    expect(c.getAttribute('data-sweep-at'), 'the foot names no key').toBe('')
  })
  it('with nothing left on the card there is nothing to go to', () => expect(markFirst(card('<p></p>'), true)).toBe(false))
  it('marked again, the keys act on it', () => expect(of(sweepOptionsOf(card(decision('q', HERE)), true))).toEqual(['q1', 'q2', 'q3']))
  it('today\'s card is as it was', () => expect(enter(card(answer('a') + older('b'), false))).toEqual(of(sweepAckOf(card(answer('a') + older('b'), false), true)?.keys)))
})
it('a card that is not drawn lighter has no mark', () => expect(markedIn(card(answer('a', { mark: HERE }), false))).toBeNull())

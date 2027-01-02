/** "3 of 8 to acknowledge": the place of the marked answer among those the key of the lighter bar goes through (light-bar-land.ts turnOf, by stopsOf). */
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { stopsOf, turnOf } from '../../web/src/components/org/light-bar-land'
import { sweepDecideWords, sweepReadWords, sweepTurnWords } from '../../src/core/org/thread-sweep'

const read = (id: string) => `<div class="org-request-response" data-each="read" data-needs-him="" id="${id}"></div>`
const decide = (id: string) => `<div class="org-request-response" data-each="decide" data-needs-him="" id="${id}"></div>`
const card = (id: string, inner: string) => `<div class="org-thread thread-light" data-sweep-frame data-thread-id="${id}">${inner}</div>`
const { document } = parseHTML(`<section>${card('a', read('a1') + decide('aq') + read('a2'))}<div class="org-thread-folded" data-thread-id="b"></div>${card('c', read('c1') + decide('cq'))}</section>`)
const root = document.querySelector('section') as unknown as HTMLElement, el = (id: string) => document.getElementById(id) as unknown as HTMLElement
/** Card b is drawn as one line yet: it holds three to acknowledge. */
const reads = new Map([['a', 2], ['b', 3], ['c', 1]]), asks = new Map([['a', 1], ['c', 1]]), cards = ['a', 'b', 'c']

describe('which one the user is at', () => {
  it('goes down the page by the list the walk uses, a card not drawn yet with all it holds', () => {
    const stops = stopsOf(root, cards, reads, 'read')
    expect(['a1', 'a2', 'c1'].map((id) => turnOf(stops, el(id), reads))).toEqual([1, 2, 6])
  })
  it('counts each kind by itself', () => {
    const stops = stopsOf(root, cards, asks, 'decide')
    expect(['aq', 'cq'].map((id) => turnOf(stops, el(id), asks))).toEqual([1, 2])
    expect(turnOf(stops, el('a1'), asks), 'none of them').toBe(0)
  })
  // A number key acts on the marked decision, so a walk that stops at an answered one would let the next number change that answer.
  it('never stops at a decision answered in this visit, alone on its card or with the whole of it', () => {
    const own = (id: string, stay = '') => `<li class="org-thread-box is-decision" data-kind="decision" ${stay} id="${id}"></li>`
    const page = parseHTML(`<section>${card('d', own('d1', 'data-ack-stay-box=""') + read('d2'))}${card('e', own('e1'))}<div data-ack-stay="">${card('f', own('f1'))}</div></section>`).document.querySelector('section') as unknown as HTMLElement
    expect(stopsOf(page, ['d', 'e', 'f'], new Map([['e', 1]]), 'decide').map((s) => s.el?.id)).toEqual(['e1'])
    expect(stopsOf(page, ['d', 'e', 'f'], new Map([['d', 1]]), 'read').map((s) => s.el?.id), 'what is left to read there stays').toEqual(['d2'])
  })
  // A waiting decision has the red dot of an unread answer, by the same mark: the key that says "6 to acknowledge" has no seventh stop for it.
  it('goes to no decision for what is to acknowledge', () => {
    const page = parseHTML(`<section>${card('g', `<li class="org-thread-box is-decision" data-kind="decision" data-needs-him="" id="g1"></li>${read('g2')}`)}</section>`).document.querySelector('section') as unknown as HTMLElement
    expect(stopsOf(page, ['g'], new Map([['g', 1]]), 'read').map((s) => s.el?.id)).toEqual(['g2'])
    expect(stopsOf(page, ['g'], new Map([['g', 1]]), 'decide').map((s) => s.el?.id)).toEqual(['g1'])
  })
  it('says it before the count', () => expect([sweepTurnWords(3, sweepReadWords(8)), sweepTurnWords(2, sweepDecideWords(2))]).toEqual(['3 of 8 to acknowledge', '2 of 2 to decide']))
})

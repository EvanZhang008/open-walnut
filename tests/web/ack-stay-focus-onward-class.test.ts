/**
 * Where the focus goes on a Threads list after his press greys a box or a card
 * (web/src/components/org/ack-stay-focus.ts focusOnwardFrom, the list's own LIST_ONWARD): never the page,
 * whatever card comes next. 2026-12-20 QA: his box's Acknowledge on a decision card of a task below,
 * whose next card was a card of a task below (drawn with no head), left the focus on the page: the rule
 * took the next card and found no head to focus. Now:
 *  - a box greyed while the card stays his (`stays`: its decision still waits) keeps the focus in that
 *    card: the next live Acknowledge in it, else the greyed box's own label (its Undo);
 *  - a card greyed whole keeps the focus too (2026-12-24: it went on to the next card's head, and a second
 *    Enter took the view there): its own label, else the card itself where it draws none; a focus on the
 *    pressed card itself (the sweep's frame) stays there, so a second Enter never lands on its Undo;
 *  - a focus the list finds on the page while the card is still drawn goes back into it (focusBackIn);
 *  - a box press the server files as moving the card greys it whole: the card's own label takes the
 *    focus the box's label held (focusHomeAgain).
 * Each card kind a Threads list draws is one member of NEXT_KINDS: a new kind added there is checked by
 * every case. Invented garden cards, frames run by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const { pressKeepingFocus, focusBackIn, focusHomeAgain, focusOnwardFrom, LIST_ONWARD } = await import('../../web/src/components/org/ack-stay-focus')

/** The card he presses: an opener box with its own Acknowledge, and a decision box with none. */
const PRESSED = `<li data-testid="org-thread" data-thread-id="th-orch0001" class="org-thread is-popped"><ol>
  <li id="opener" data-testid="org-thread-entry" data-entry="opener" data-ack-id="opener"><button id="ack-opener" data-testid="org-thread-entry-ack">Acknowledge</button></li>
  <li id="decision" data-testid="org-thread-entry" data-entry="decision"><button id="option">Cut it now</button></li>
</ol></li>`

/** Every card a Threads list draws after it, with whether it has a head the focus can go to. */
const NEXT_KINDS: ReadonlyArray<{ kind: string; html: string; head: boolean }> = [
  { kind: 'own card', head: true, html: '<li data-testid="org-thread" data-thread-id="th-orch0002"><button id="next-head" data-testid="org-thread-head">The plum tree</button></li>' },
  { kind: 'card of a task below', head: false, html: '<li data-testid="org-thread" data-thread-id="th-orch0003" class="org-thread is-popped"><div class="ask-card">Grease bands</div></li>' },
  { kind: 'folded row', head: false, html: '<li data-testid="org-thread" data-thread-id="th-orch0004" class="org-thread-folded"><button data-testid="org-thread-show">Show</button></li>' },
  { kind: 'no card after it', head: false, html: '' },
]

let frames: (() => void)[] = []
const frame = () => { const run = frames; frames = []; for (const f of run) f() }

function drawn(next: string) {
  const { window, document } = parseHTML(`<html><body><ul data-testid="org-threads">${PRESSED}${next}</ul></body></html>`)
  let active: Element | null = null
  Object.defineProperty(document, 'activeElement', { get: () => (active?.isConnected ? active : document.body), configurable: true })
  const proto = (window as unknown as { HTMLElement: { prototype: { focus: () => void } } }).HTMLElement.prototype
  proto.focus = function (this: Element) { active = this }
  vi.stubGlobal('document', document)
  vi.stubGlobal('Node', (window as unknown as { Node: typeof Node }).Node)
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frames.push(f); return frames.length })
  const $ = (id: string) => document.getElementById(id) as unknown as HTMLElement
  const card = document.querySelector('[data-thread-id="th-orch0001"]') as unknown as HTMLElement
  /** The stay draws the box greyed: its Acknowledge goes, its label with Undo comes. */
  const grey = () => {
    $('opener').setAttribute('data-ack-stay-box', '')
    $('ack-opener').remove()
    $('opener').insertAdjacentHTML('beforeend', '<span data-testid="thread-ack-stay-slot"><button id="undo" data-testid="thread-ack-stay-undo">Undo</button></span>')
  }
  /** The stay greys the card whole: its label in its answer row. */
  const greyWhole = () => {
    card.setAttribute('data-ack-stay', '')
    $('ack-opener').remove()
    card.insertAdjacentHTML('beforeend', '<span data-testid="thread-ack-stay-slot"><button id="card-undo" data-testid="thread-ack-stay-undo">Undo</button></span>')
  }
  return { document, $, card, set: (el: Element) => { active = el }, grey, greyWhole }
}

describe('focusOnwardFrom on a Threads list: never the page', () => {
  beforeEach(() => { frames = [] })
  afterEach(() => vi.unstubAllGlobals())

  for (const next of NEXT_KINDS) {
    it(`a box greyed while its card stays his keeps the focus in that card, next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.set(d.$('ack-opener'))
      focusOnwardFrom(d.$('opener'), d.card, LIST_ONWARD, true)
      d.grey()
      for (let i = 0; i < 3; i++) frame()
      expect(d.document.activeElement, 'the greyed box\'s own Undo').toBe(d.$('undo'))
    })

    it(`a box whose press takes the card keeps the focus in that card, on the box's own label, next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.set(d.$('ack-opener'))
      focusOnwardFrom(d.$('opener'), d.card, LIST_ONWARD, false)
      d.grey()
      for (let i = 0; i < 3; i++) frame()
      expect(d.document.activeElement, 'the box\'s own label, never the next card').toBe(d.$('undo'))
      expect(d.document.activeElement).not.toBe(d.document.body)
    })

    // 2026-12-24: the focus went on to the next card's head, wherever in the list it was; his second Enter
    // opened that card and took the view there (2845 px at 1440 wide). It stays in the card he greyed.
    it(`a card greyed whole keeps the focus in itself, on its own label, next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.set(d.$('ack-opener'))
      focusOnwardFrom(d.card, d.card, LIST_ONWARD)
      d.greyWhole()
      for (let i = 0; i < 3; i++) frame()
      expect(d.document.activeElement).toBe(d.$('card-undo'))
      expect(d.card.contains(d.document.activeElement as unknown as Node), 'in the same card').toBe(true)
    })

    it(`a card greyed whole that draws no label takes the focus itself, never the page, next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.set(d.$('ack-opener'))
      focusOnwardFrom(d.card, d.card, LIST_ONWARD)
      d.card.setAttribute('data-ack-stay', '')
      d.$('ack-opener').remove()
      for (let i = 0; i < 25; i++) frame()
      expect(d.document.activeElement).toBe(d.card)
      expect(d.card.getAttribute('tabindex'), 'never a Tab stop').toBe('-1')
    })

    it(`the focus found on the page with the card still drawn goes back into it (focusBackIn), next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.greyWhole()
      focusBackIn(d.card)
      for (let i = 0; i < 3; i++) frame()
      expect(d.document.activeElement).toBe(d.$('card-undo'))
    })
  }

  // His × on a list that keeps no fold greyed: the card is drawn anew as its one line (another element).
  for (const next of NEXT_KINDS) {
    it(`a card's ×, the card drawn anew as its line: the focus is on that line's Show, in the same card, next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.card.insertAdjacentHTML('afterbegin', '<button id="close" data-testid="org-thread-close">x</button>')
      d.set(d.$('close'))
      pressKeepingFocus(() => {
        d.card.insertAdjacentHTML('afterend', '<li id="line" data-testid="org-thread" data-thread-id="th-orch0001" class="org-thread-folded"><button id="show" data-testid="org-thread-show">Show</button></li>')
        d.card.remove()
      })
      for (let i = 0; i < 3; i++) frame()
      expect(d.document.activeElement).toBe(d.$('show'))
    })
    it(`a card's ×, the card greyed "Folded" in place: its own label's Undo, next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.card.insertAdjacentHTML('afterbegin', '<button id="close" data-testid="org-thread-close">x</button>')
      d.set(d.$('close'))
      pressKeepingFocus(() => { d.$('close').remove(); d.greyWhole() })
      for (let i = 0; i < 4; i++) frame()
      expect(d.document.activeElement).toBe(d.$('card-undo'))
    })
  }
  it('the Show of a folded line, the card drawn anew whole: the card itself takes the focus, never the page', () => {
    const d = drawn(NEXT_KINDS[0]!.html)
    d.card.insertAdjacentHTML('afterend', '<li id="line" data-testid="org-thread" data-thread-id="th-orch0009" class="org-thread-folded"><button id="show" data-testid="org-thread-show">Show</button></li>')
    d.set(d.$('show'))
    pressKeepingFocus(() => {
      d.$('line').insertAdjacentHTML('afterend', '<li id="whole" data-testid="org-thread" data-thread-id="th-orch0009"><button data-testid="org-thread-close">x</button><p>The quince tree</p></li>')
      d.$('line').remove()
    })
    for (let i = 0; i < 3; i++) frame()
    expect(d.document.activeElement).toBe(d.$('whole'))
    expect(d.$('whole').getAttribute('tabindex')).toBe('-1')
  })
  it('a card\'s × clicked where a click focuses nothing (WebKit): nothing takes the focus', () => {
    const d = drawn(NEXT_KINDS[0]!.html)
    pressKeepingFocus(() => d.card.remove())
    for (let i = 0; i < 25; i++) frame()
    expect(d.document.activeElement).toBe(d.document.body)
  })

  it('a focus he moved to another card meanwhile is left where he put it', () => {
    const d = drawn(NEXT_KINDS[0]!.html)
    d.set(d.$('ack-opener'))
    focusOnwardFrom(d.card, d.card, LIST_ONWARD)
    d.greyWhole()
    d.set(d.$('next-head'))
    for (let i = 0; i < 25; i++) frame()
    expect(d.document.activeElement).toBe(d.$('next-head'))
  })

  for (const next of NEXT_KINDS) {
    it(`the sweep's frame greyed whole keeps the focus, next: ${next.kind}`, () => {
      const d = drawn(next.html)
      d.set(d.card)
      focusOnwardFrom(d.card, d.card, LIST_ONWARD)
      d.greyWhole()
      for (let i = 0; i < 3; i++) frame()
      expect(d.document.activeElement, 'never its Undo: a second Enter would take the press back').toBe(d.card)
    })
  }

  it('a box press filed as moving the card: the card\'s own label takes the focus from the box\'s', () => {
    const d = drawn('')
    d.set(d.$('ack-opener'))
    focusOnwardFrom(d.$('opener'), d.card, LIST_ONWARD, true)
    d.grey()
    for (let i = 0; i < 3; i++) frame()
    expect(d.document.activeElement).toBe(d.$('undo'))
    focusHomeAgain('th-orch0001')
    // The card greys whole: the box's label goes, the card's comes.
    d.$('opener').removeAttribute('data-ack-stay-box')
    d.$('undo').parentElement!.remove()
    d.card.setAttribute('data-ack-stay', '')
    d.card.insertAdjacentHTML('beforeend', '<span data-testid="thread-ack-stay-slot"><button id="card-undo" data-testid="thread-ack-stay-undo">Undo</button></span>')
    for (let i = 0; i < 3; i++) frame()
    expect(d.document.activeElement).toBe(d.$('card-undo'))
  })

  it('the card greys whole some frames after the server\'s answer, the box\'s label drawn at his press: the card\'s own label still takes the focus', () => {
    const d = drawn('')
    // The label of a box pressed where its usual place is out of his view stands in the card itself, in no box.
    d.$('opener').setAttribute('data-ack-stay-box', '')
    d.card.insertAdjacentHTML('beforeend', '<span id="at-press" data-testid="thread-ack-stay-slot"><button id="press-undo" data-testid="thread-ack-stay-undo">Undo</button></span>')
    d.set(d.$('press-undo'))
    focusHomeAgain('th-orch0001')
    for (let i = 0; i < 4; i++) frame()
    expect(d.document.activeElement).toBe(d.$('press-undo'))
    d.$('opener').removeAttribute('data-ack-stay-box')
    d.$('at-press').remove()
    d.card.setAttribute('data-ack-stay', '')
    d.card.insertAdjacentHTML('beforeend', '<span data-testid="thread-ack-stay-slot"><button id="card-undo" data-testid="thread-ack-stay-undo">Undo</button></span>')
    for (let i = 0; i < 3; i++) frame()
    expect(d.document.activeElement).toBe(d.$('card-undo'))
  })

  it('a box greyed while its card stays his: another live Acknowledge in the card takes it first', () => {
    const d = drawn(NEXT_KINDS[0]!.html)
    d.$('decision').insertAdjacentHTML('afterend', '<li id="later" data-testid="org-thread-entry" data-entry="tm-later" data-ack-id="tm-later"><button id="ack-later" data-testid="org-thread-entry-ack">Acknowledge</button></li>')
    d.set(d.$('ack-opener'))
    focusOnwardFrom(d.$('opener'), d.card, LIST_ONWARD, true)
    expect(d.document.activeElement).toBe(d.$('ack-later'))
  })
})

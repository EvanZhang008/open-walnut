/**
 * Where the focus goes on a card once his press greys it and no card head is in his view
 * (web/src/components/org/ack-stay-focus.ts focusOwnLabel, the Threads list's `home`): the label of the part
 * he pressed, never the Undo of another box he greyed before (review ov6 r2 M3: his press on box B put
 * the focus on box A's Undo, so a second Enter undid A). Taken only from the page, from the key he
 * pressed or from the card's own label, never from a field he moved to (r2 m7a). Invented garden card,
 * frames run by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const { focusAfterUndo, focusOwnLabel } = await import('../../web/src/components/org/ack-stay-focus')

const CARD = `<li data-testid="org-thread" data-thread-id="th-beds0001"><ul>
  <li id="a" data-testid="org-thread-entry" data-entry="tm-a" data-ack-id="tm-a" data-ack-stay-box=""><span class="thread-ack-stay-label is-slot" data-testid="thread-ack-stay-slot"><button id="undo-a" data-testid="thread-ack-stay-undo">Undo</button></span></li>
  <li id="b" data-testid="org-thread-entry" data-entry="tm-b" data-ack-id="tm-b" data-ack-stay-box=""><button id="ack-b" data-testid="org-thread-entry-ack">Acknowledge</button></li>
  <li id="c" data-testid="org-thread-entry" data-entry="tm-c"><textarea id="field"></textarea></li>
</ul></li>`

let frames: (() => void)[] = []
const frame = () => { const run = frames; frames = []; for (const f of run) f() }

function drawn() {
  const { window, document } = parseHTML(`<html><body><div data-testid="org-threads">${CARD}</div></body></html>`)
  let active: Element | null = null
  Object.defineProperty(document, 'activeElement', { get: () => active ?? document.body, configurable: true })
  const proto = (window as unknown as { HTMLElement: { prototype: { focus: () => void } } }).HTMLElement.prototype
  proto.focus = function (this: Element) { active = this }
  vi.stubGlobal('document', document)
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frames.push(f); return frames.length })
  const $ = (id: string) => document.getElementById(id) as unknown as HTMLElement
  return { document, $, card: document.querySelector('[data-testid="org-thread"]') as unknown as HTMLElement, set: (el: Element | null) => { active = el } }
}

describe('focusOwnLabel: the label of the box he pressed', () => {
  beforeEach(() => { frames = [] })
  afterEach(() => vi.unstubAllGlobals())

  it('box A greyed before: his press on box B waits for B\'s label, never A\'s Undo', () => {
    const d = drawn()
    d.set(d.$('ack-b'))
    focusOwnLabel(d.card, { pressed: d.$('b'), from: d.$('ack-b') })
    frame()
    expect(d.document.activeElement, 'not A\'s Undo while B\'s label is not drawn yet').not.toBe(d.$('undo-a'))
    // B's label drawn a frame later (its press not filed yet: its word alone).
    d.$('b').insertAdjacentHTML('beforeend', '<span id="label-b" class="thread-ack-stay-label is-end" data-testid="thread-ack-stay-label" role="status">Acknowledged</span>')
    frame()
    expect(d.document.activeElement).toBe(d.$('label-b'))
    expect(d.$('label-b').getAttribute('tabindex'), 'a label takes the focus by script only').toBe('-1')
    expect(frames, 'placed once: nothing holds it').toEqual([])
  })

  it('the box he pressed drawn anew since: its label found by its key in the card', () => {
    const d = drawn()
    const pressed = d.$('b')
    d.set(null)
    pressed.outerHTML = '<li id="b2" data-testid="org-thread-entry" data-entry="tm-b" data-ack-id="tm-b" data-ack-stay-box=""><span id="label-b2" class="thread-ack-stay-label" data-testid="thread-ack-stay-label" role="status">Acknowledged</span></li>'
    focusOwnLabel(d.card, { pressed })
    frame()
    expect(d.document.activeElement).toBe(d.$('label-b2'))
  })

  it('an approval he answered, drawn anew as its held box: its label found by its approval id (review ov6 r3 B1)', () => {
    const d = drawn()
    d.$('c').insertAdjacentHTML('afterend', '<div id="ap" class="approval-thread-box" data-testid="thread-approval" data-approval-id="ap-seedtray1"><button id="approve">Approve</button></div>')
    const pressed = d.$('ap')
    d.set(d.$('approve'))
    // At his press the live box goes and its held box is drawn (another element, greyed on its own, no data-entry).
    pressed.outerHTML = '<div id="ap2" class="approval-thread-box" data-testid="thread-approval" data-approval-id="ap-seedtray1" data-approval-held="ap-seedtray1" data-ack-stay-box=""><span id="label-ap" class="thread-ack-stay-label" data-testid="thread-ack-stay-label" role="status">Approved</span></div>'
    d.set(null)
    focusOwnLabel(d.card, { pressed, from: null })
    frame()
    expect(d.document.activeElement, 'the held approval\'s own label, never the page').toBe(d.$('label-ap'))
  })

  it('a card press: its own label, else the card itself, nothing of a box greyed before', () => {
    const d = drawn()
    d.set(null)
    focusOwnLabel(d.card)
    for (let i = 0; i < 25; i++) frame()
    // 2026-12-24: with no label of its own the card takes the focus, never the page (the list then gave it to another card).
    expect(d.document.activeElement, 'never A\'s Undo, never the page').toBe(d.card)
  })

  it('a field he moved to is his: neither the label nor the Undo after it takes the focus from it (r2 m7a)', () => {
    const d = drawn()
    d.$('b').insertAdjacentHTML('beforeend', '<span id="undone" class="thread-stay-undone" data-testid="thread-stay-undone" role="status">Undone</span>')
    d.set(d.$('field'))
    focusOwnLabel(d.card, { pressed: d.$('b'), from: null })
    frame()
    expect(d.document.activeElement).toBe(d.$('field'))
    // His Undo refused after he clicked into the field: focusAfterUndo leaves it there too.
    const home = vi.fn()
    focusAfterUndo('th-beds0001', { keys: '', list: '', cards: '', head: '', home })
    expect(home).not.toHaveBeenCalled()
    // On "Undone" (his Undo key went with the grey), it is the card's own: home runs.
    d.set(d.$('undone'))
    focusAfterUndo('th-beds0001', { keys: '', list: '', cards: '', head: '', home })
    expect(home).toHaveBeenCalledTimes(1)
  })
})

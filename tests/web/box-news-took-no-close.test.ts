/**
 * A greyed box of a card that stays is played as one close only when he took it (web/src/components/org/ack-stay-release.ts
 * ownEntry). With the Hide all key his Acknowledge only greys a box, so that key alone takes one: a box that news took over
 * the answer he read played a close, which held the scroll while the answer went up 125 px (2026-12-29).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const page = vi.hoisted(() => ({ clear: true }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ experimentalOn: (id: string) => id === 'threads_ack_clear' && page.clear, useExperimental: () => page.clear, useExperimentalFlags: () => ({}) }))
const { noteBack, noteCleared, noteReleased, ownEntry } = await import('../../web/src/components/org/ack-stay-release')

const CARD = 'th-mulch0000001', BOX = 'tm-000000000001'
let root: HTMLElement
let taken: { node: HTMLElement; parent: HTMLElement; next: null }

beforeAll(() => {
  const { window } = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node })
})
beforeEach(() => {
  page.clear = true
  noteBack([CARD])
  root = document.createElement('div')
  root.innerHTML = `<ul><li data-testid="org-thread" data-thread-id="${CARD}"><ul></ul></li></ul>`
  const node = document.createElement('li')
  node.setAttribute('data-testid', 'org-thread-entry')
  node.setAttribute('data-entry', BOX)
  node.setAttribute('data-ack-id', BOX)
  taken = { node, parent: root.querySelector('li ul')!, next: null }
})
const played = () => ownEntry(taken as never, root)

describe('which greyed box of a card that stays plays a close', () => {
  it('with the Hide all key: the one that key let go, never one news took', () => {
    noteReleased([], [[CARD, BOX]])
    expect(played(), 'news ended its grey').toBeNull()
    noteCleared([CARD], [], [[CARD, BOX]])
    expect(played(), 'his Hide all').toEqual({ threadId: CARD, ackId: BOX })
  })
  it('without that key: one the clock of its list let go, as before', () => {
    page.clear = false
    expect(played()).toBeNull()
    noteReleased([], [[CARD, BOX]])
    expect(played()).toEqual({ threadId: CARD, ackId: BOX })
  })
})

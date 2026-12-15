/**
 * A link to a thread opens nothing else only when that task's Threads pane is on screen
 * (web/src/components/org/threads-pane-shown.ts, used by ThreadLinkOpener.tsx). 2026-12-15, a walk on
 * the deployed build: Enter on a link to another task's thread opened nothing in 1 of 4 rounds; a
 * pane of that task mounted in a hidden column was taken for one on screen, so the card was brought
 * into view where nobody could see it and the task never opened.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { shownThreadsPane } = await import('../../web/src/components/org/threads-pane-shown')
let doc: Document

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><body></body></html>')
  doc = dom.document as unknown as Document
  Object.assign(globalThis, { CSS: { escape: (v: string) => v } })
})

function pane(node: string, visible: boolean): Element {
  const el = doc.createElement('div')
  el.setAttribute('data-testid', 'session-threads-pane')
  el.setAttribute('data-threads-node', node)
  Object.assign(el, { checkVisibility: () => visible })
  doc.body.appendChild(el)
  return el
}

describe('the Threads pane a thread link may use', () => {
  it('a pane mounted in a hidden column is not on screen: the task opens instead', () => {
    doc.body.innerHTML = ''
    pane('task-compost', false)
    expect(shownThreadsPane('task-compost', doc)).toBeNull()
  })

  it('the one on screen is used, though a hidden one of the same task comes first', () => {
    doc.body.innerHTML = ''
    pane('task-compost', false)
    const seen = pane('task-compost', true)
    expect(shownThreadsPane('task-compost', doc)).toBe(seen)
    expect(shownThreadsPane('task-beds', doc)).toBeNull()
  })

  it('a pane in Home while another page shows is hidden, though its style reads visible', () => {
    doc.body.innerHTML = ''
    const away = doc.createElement('div')
    away.className = 'main-page-wrapper main-page-wrapper-hidden'
    doc.body.appendChild(away)
    const el = pane('task-compost', true)
    away.appendChild(el)
    expect(shownThreadsPane('task-compost', doc)).toBeNull()
    away.className = 'main-page-wrapper'
    expect(shownThreadsPane('task-compost', doc)).toBe(el)
  })

  it('visibility: hidden counts as hidden (a full screen sheet whose page is away)', () => {
    doc.body.innerHTML = ''
    const el = pane('task-compost', true)
    const asked: unknown[] = []
    Object.assign(el, { checkVisibility: (o?: { visibilityProperty?: boolean }) => { asked.push(o); return !o?.visibilityProperty } })
    expect(shownThreadsPane('task-compost', doc)).toBeNull()
    expect(asked).toEqual([expect.objectContaining({ visibilityProperty: true })])
  })

  it('without checkVisibility, a pane with no boxes is hidden', () => {
    doc.body.innerHTML = ''
    const el = pane('task-compost', true)
    Object.assign(el, { checkVisibility: undefined, getClientRects: () => [] })
    expect(shownThreadsPane('task-compost', doc)).toBeNull()
    Object.assign(el, { getClientRects: () => [{ width: 300, height: 400 }] })
    expect(shownThreadsPane('task-compost', doc)).toBe(el)
    // Boxes, but `visibility: hidden` (an older engine reading a sheet whose page is away).
    let visibility = 'hidden'
    Object.defineProperty(doc, 'defaultView', { configurable: true, value: { getComputedStyle: () => ({ visibility }) } })
    expect(shownThreadsPane('task-compost', doc)).toBeNull()
    visibility = 'visible'
    expect(shownThreadsPane('task-compost', doc)).toBe(el)
    delete (doc as unknown as Record<string, unknown>).defaultView
  })
})

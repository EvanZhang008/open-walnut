/**
 * The quick question drawer's search keeps the row a person is typing toward
 * when that row's title changes under them (AskWalnutDrawer + the shared
 * `nextShownTitles` / `matchesShownAsk` in src/core/sessions/ask-list.ts).
 *
 * The class: a row reads one title, the person types it into the search, and
 * the title changes before they click. Members seen so far: the ask just
 * launched reads its question until the store carries the task, then the
 * stored title ("Quick question" for the placeholder); the auto-title renames
 * an ask after its first turn. Matched on the current title alone, the row left
 * the list and the click waited on nothing (tests/e2e/browser/quick-question-names.spec.ts
 * failed about one run in ten that way).
 *
 * Scenario matrix:
 *   placeholder title -> stored title while a query is typed: the row stays
 *   stored title -> auto-title while the same query stands: the row stays
 *   another row that never matched stays filtered out
 *   a new open forgets the old titles (the next open matches what it shows)
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, forwardRef, createRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const search = vi.hoisted(() => ({ setText: null as null | ((text: string) => void) }))
// The search box without dictation: the test types through the setter the drawer hands it.
vi.mock('@/components/common/BoxMic', () => ({
  MicInput: forwardRef(function MicInput(props: { setText: (text: string) => void; value: string; 'data-testid'?: string }, ref) {
    search.setText = props.setText
    return createElement('input', { ref, 'data-testid': props['data-testid'], value: props.value, readOnly: true })
  }),
}))
vi.mock('@/hooks/useSessionStatus', () => ({ useSessionStatus: () => null }))
vi.mock('@/hooks/usePhoneLayout', () => ({ isPhoneLayout: () => false }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { AskWalnutDrawer } = await import('../../web/src/components/chat/AskWalnutDrawer')
const { GENERAL_AGENT_ID } = await import('../../web/src/components/chat/ask-walnut-slot-model')

const WALNUT = { id: GENERAL_AGENT_ID, name: 'Walnut', project: 'Ask Walnut' }
const QUESTION = 'quick question names k3x9'
const OTHER = { id: 'ask-other', title: 'Weekly plan' }

let doc: Document
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let el: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
})
beforeEach(() => {
  search.setText = null
  el = doc.createElement('div')
  doc.body.appendChild(el)
  root = createRoot(el)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  el.remove()
})

function draw(open: boolean, rows: { id: string; title: string }[]): void {
  act(() => root!.render(createElement(AskWalnutDrawer, {
    open, onClose: () => {}, returnFocusRef: createRef<HTMLElement>(), agents: [WALNUT], agent: WALNUT,
    onPickAgent: () => {}, rows, selectedTaskId: null, onPick: () => {}, onNew: () => {},
  })))
}
function type(text: string): void {
  expect(search.setText, 'the drawer renders its search box').not.toBeNull()
  act(() => search.setText!(text))
}
const listed = (): string[] =>
  [...el.querySelectorAll('[data-testid="ask-walnut-drawer-item"]')].map((n) => n.getAttribute('data-task-id') ?? '')
const titleOf = (id: string): string =>
  el.querySelector(`[data-testid="ask-walnut-drawer-item"][data-task-id="${id}"] .ask-walnut-drawer-item-title`)?.textContent ?? ''

describe('the drawer search keeps a row renamed while the person types its title', () => {
  it('placeholder -> stored title -> auto-title: the row stays, the other row stays out', () => {
    draw(true, [{ id: 'ask-new', title: QUESTION }, OTHER])
    expect(titleOf('ask-new')).toBe(QUESTION)
    type(QUESTION)
    expect(listed()).toEqual(['ask-new'])

    // The store carries the task: the row reads its stored title.
    draw(true, [{ id: 'ask-new', title: 'Quick question' }, OTHER])
    expect(listed(), 'the row the person typed toward is still there').toEqual(['ask-new'])
    expect(titleOf('ask-new')).toBe('Quick question')

    // The auto-title names it after its first turn.
    draw(true, [{ id: 'ask-new', title: 'Lease renewal for Bob' }, OTHER])
    expect(listed()).toEqual(['ask-new'])
  })

  it('a new open matches only what that open shows', () => {
    draw(true, [{ id: 'ask-new', title: QUESTION }, OTHER])
    draw(true, [{ id: 'ask-new', title: 'Lease renewal for Bob' }, OTHER])
    draw(false, [{ id: 'ask-new', title: 'Lease renewal for Bob' }, OTHER])
    draw(true, [{ id: 'ask-new', title: 'Lease renewal for Bob' }, OTHER])
    type(QUESTION)
    expect(listed()).toEqual([])
    type('lease')
    expect(listed()).toEqual(['ask-new'])
  })
})

/**
 * The controls of a greyed card or box work again at its Undo, however many labels greyed it (web/src/components/org/stay-label.tsx
 * quietControls). A decision above a chat drew two labels in one box, each turning the same keys off; the second kept "off"
 * for how they were, so after an Undo every option, the field and Acknowledge stayed dead while the question still waited.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { StayLabel } = await import('../../web/src/components/org/stay-label')
const { DECISION_ROWS, CARD_ROWS } = await import('../../web/src/components/org/leave-motion-names')

const CARD = 'th-bulbs0000001'
/** A card with one decision box: `box` labels grey the box, `card` labels the whole card. */
const Card = ({ box, card }: { box: number; card: number }) => h('div', { 'data-testid': 'org-thread', 'data-thread-id': CARD },
  h('div', { 'data-decision-box': '' },
    h('button', { id: 'option' }, 'Tulips'), h('button', { id: 'ack' }, 'Acknowledge'), h('textarea', { id: 'field' }),
    h('button', { id: 'was-off', 'aria-disabled': 'true', tabIndex: -1 }, 'Send'),
    ...Array.from({ length: box }, (_v, k) => h(StayLabel, { key: `box${k}`, threadId: CARD, on: true, scope: DECISION_ROWS }))),
  h('button', { id: 'snooze' }, 'Snooze'),
  ...Array.from({ length: card }, (_v, k) => h(StayLabel, { key: `card${k}`, threadId: CARD, on: true, scope: CARD_ROWS })))

let root: ReturnType<typeof createRoot>, host: HTMLElement
const kept: Record<string, unknown> = {}
beforeEach(() => {
  const { window, document } = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  for (const [k, v] of Object.entries({ window, document, HTMLElement: window.HTMLElement, Element: window.Element, IS_REACT_ACT_ENVIRONMENT: true })) { kept[k] = g[k]; g[k] = v }
  host = document.getElementById('host') as unknown as HTMLElement
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); Object.assign(globalThis, kept) })
const draw = (box: number, card = 0) => act(() => { root.render(h(Card, { box, card })) })
const off = () => ['option', 'ack', 'field', 'snooze', 'was-off'].filter((id) => host.querySelector(`#${id}`)!.getAttribute('aria-disabled') === 'true' && host.querySelector(`#${id}`)!.getAttribute('tabindex') === '-1')

describe('after an Undo the controls are as they were', () => {
  it.each([[1, 0], [2, 0], [0, 1], [1, 1], [2, 2]])('%i labels in the box and %i on the card', (box, card) => {
    draw(0)
    expect(off()).toEqual(['was-off'])
    draw(box, card)
    expect(off()).toEqual(['option', 'ack', 'field', ...(card ? ['snooze'] : []), 'was-off'])
    draw(0)
    expect(off(), 'only what was off before').toEqual(['was-off'])
    expect(host.querySelector('#ack')!.hasAttribute('tabindex')).toBe(false)
  })
  it('stay off while one of the two still greys them, whichever goes first', () => {
    for (const [box, card] of [[1, 0], [0, 1]] as const) {
      draw(0); draw(1, 1); draw(box, card)
      expect(off()).toContain('ack')
      expect(off().includes('snooze')).toBe(card === 1)
      draw(0)
      expect(off()).toEqual(['was-off'])
    }
  })
})

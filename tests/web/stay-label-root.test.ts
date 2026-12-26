/**
 * On the new Threads screen's old cards a greyed label its usual place draws out of his view is drawn in the
 * slot of its root (stay-label.tsx AtPressRoot), so every root that draws a stay label there holds a slot; a
 * label with none is marked `data-stay-rootless`, which the browser walks' stay look guard notes as a fault
 * (tests/e2e/browser/stay-look-guard.ts). Review ov6 r2 m4: the decision box held none, so his choice's
 * "Chose ..." on a card with another box still waiting stood in the field's foot, below his view, with
 * nothing to bring it in. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { createElement as h } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'

const { NO_STAYS, stayChose } = await import('../../web/src/components/org/ack-stay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { AtPressRoot, DecisionStayLabel, StayKeysInViewContext } = await import('../../web/src/components/org/stay-label')
const { DecisionBox } = await import('../../web/src/components/org/thread-decision-box')
const { HeldField } = await import('../../web/src/components/org/stay-said')
const { stayPresses } = await import('../../web/src/components/org/stay-press-place')
const { CARD_ROWS } = await import('../../web/src/components/org/leave-motion-names')
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-15T09:00:00.000Z')
const POTS: Thread = { id: 'th-pots00000002', title: 'clay pots', state: 'needs', createdAt: '2026-12-15T08:00:00.000Z', updatedAt: '2026-12-15T08:30:00.000Z', messages: [] } as unknown as Thread
// His choice with an answer box still waiting on the card (`owed`): only the decision box greys.
const CHOSE = stayChose(NO_STAYS, POTS, T0, 'Chose Clay pots', true)

/** `inner` drawn on the old cards (StayKeysInViewContext) inside a card's li, as PoppedThreadCard draws it. */
const drawn = (inner: unknown, keys = true): string => {
  const card = h('li', { 'data-testid': 'org-thread', 'data-thread-id': POTS.id }, inner as never)
  const stays = h(AckStaysStoreContext.Provider, { value: { get: () => CHOSE, subscribe: () => () => {} } }, card)
  return renderToStaticMarkup(keys ? h(StayKeysInViewContext.Provider, { value: stayPresses() }, stays) : stays)
}
const label = () => h(DecisionStayLabel as never, { threadId: POTS.id } as never)
const box = (o: { inField?: true } = {}) => h('ul', null, h(DecisionBox as never, {
  parts: o.inField ? { controls: h(HeldField as never, { t: { id: POTS.id, messages: [] }, field: h('textarea', { 'data-testid': 'garden-field' }) } as never), stayInField: true } : { controls: h('button', { type: 'button' }, 'Clay pots') },
  stay: { attrs: {}, label: label() },
} as never))
const labels = (html: string) => html.split('data-testid="thread-ack-stay-label"').length - 1

describe('every root that draws a stay label on the old cards holds a slot', () => {
  it('a label with no root around it is marked, so the guard sees it', () => {
    const html = drawn(label())
    expect(labels(html), 'drawn').toBe(1)
    expect(html).toContain('data-stay-rootless')
  })
  it('the decision box: its label over the choices has its slot', () => {
    const html = drawn(box())
    expect(labels(html), 'drawn').toBe(1)
    expect(html).not.toContain('data-stay-rootless')
  })
  it('the decision box whose field holds the label (stay-said.tsx HeldField): its slot too', () => {
    const html = drawn(box({ inField: true }))
    expect(labels(html), 'drawn').toBe(1)
    expect(html).not.toContain('data-stay-rootless')
  })
  it('a card not drawn as boxes (thread-card-answer.tsx): the card\'s own slot', () => {
    const html = drawn(h(AtPressRoot as never, { scope: CARD_ROWS } as never, label()))
    expect(labels(html), 'drawn').toBe(1)
    expect(html).not.toContain('data-stay-rootless')
  })
  it('off the old cards nothing is marked', () => {
    expect(drawn(label(), false)).not.toContain('data-stay-rootless')
  })
})

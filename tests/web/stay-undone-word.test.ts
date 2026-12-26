/**
 * After his Undo on the old cards the card is live at once (ack-stay-place.ts undoAtOnce) and his Undo key is
 * gone with the grey, so the focus stays on the card's own label: "Undone", a status said to a screen reader
 * where the label stood (ack-stay-focus.ts focusOwnLabel). Every place a card's own label is drawn says it
 * (2026-12-14, ov6g: a Snooze's Undo on a decision card left no label at all, so the focus fell to the page:
 * that card's label is its decision field's, stay-said.tsx HeldField, which drew nothing once live).
 * The guard: every exported label component of stay-label.tsx and stay-said.tsx is in SITES, so a new one
 * has to say it too. Invented garden data.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createElement as h } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'

const { NO_STAYS, stayAcked, undoAtOnce } = await import('../../web/src/components/org/ack-stay')
const { dropStay } = await import('../../web/src/components/org/ack-stay-draw')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { AckStayLabel, CardStayLabel, DecisionStayLabel } = await import('../../web/src/components/org/stay-label')
const { HeldField } = await import('../../web/src/components/org/stay-said')
type Thread = import('../../web/src/api/org-threads').OrgThread
type Stays = import('../../web/src/components/org/ack-stay').AckStays

const T0 = Date.parse('2026-12-14T09:00:00.000Z')
const POTS: Thread = { id: 'th-pots00000001', title: 'clay pots', state: 'needs', createdAt: '2026-12-14T08:00:00.000Z', updatedAt: '2026-12-14T08:30:00.000Z', messages: [] } as unknown as Thread

/** The label components a card's own label is drawn by, each drawn for POTS (AckStayLabel reads the model from its caller, the others from the list's store). */
const SITES: Record<string, (m: Stays) => unknown> = {
  AckStayLabel: (m) => h(AckStayLabel as never, { m, threadId: POTS.id } as never),
  CardStayLabel: () => h(CardStayLabel as never, { threadId: POTS.id } as never),
  DecisionStayLabel: () => h(DecisionStayLabel as never, { threadId: POTS.id } as never),
  HeldField: () => h(HeldField as never, { t: { id: POTS.id, messages: [] }, field: h('textarea', { 'data-testid': 'garden-field' }) } as never),
}
const drawn = (site: string, m: Stays): string => renderToStaticMarkup(h(AckStaysStoreContext.Provider, { value: { get: () => m, subscribe: () => () => {} } }, SITES[site]!(m) as never))
const undones = (html: string) => html.split('data-testid="thread-stay-undone"').length - 1

describe('"Undone" where the card\'s label stood, once his Undo made it live', () => {
  const was = stayAcked(NO_STAYS, POTS, T0)
  const out = undoAtOnce(was, dropStay(was, POTS.id), POTS.id)
  for (const site of Object.keys(SITES)) {
    it(`${site}: once, after his Undo; never while it is greyed or never pressed`, () => {
      expect(undones(drawn(site, out)), 'after his Undo').toBe(1)
      expect(undones(drawn(site, was)), 'while greyed').toBe(0)
      expect(undones(drawn(site, NO_STAYS)), 'never pressed').toBe(0)
    })
  }
  it('HeldField keeps its field drawn beside it', () => {
    expect(drawn('HeldField', out)).toContain('data-testid="garden-field"')
  })
  // Not one: a card folded to its line opens at his Undo, and the card's own label says it there.
  const FOLDED = 'FoldedStayLabel'
  // Nor this: it is drawn only for a card another's write took, never for a press of his.
  const GONE = 'GoneStayLabel'
  it('every exported label component of the stay is a site here', () => {
    const exported = (file: string) => [...readFileSync(new URL(`../../web/src/components/org/${file}`, import.meta.url), 'utf8').matchAll(/^export function ((?:\w+StayLabel)|HeldField)\(/gm)].map((x) => x[1])
    const all = [...exported('stay-label.tsx'), ...exported('stay-said.tsx')].filter((n) => n !== FOLDED && n !== GONE).sort()
    expect(all).toEqual(Object.keys(SITES).sort())
  })
})

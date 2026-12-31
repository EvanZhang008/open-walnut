/**
 * One group of keys stands on a card (web/src/components/org/stay-label.tsx). When messages are acknowledged one
 * after another and the last one greys the whole card, a key group per message beside the card's own would repeat
 * Undo and Clear all. Undo stands once, with the last press, whether the card draws Requests or plain messages; an
 * earlier one says its word where its key was. By conversation (each message its own row) each keeps its Undo.
 * The real labels, drawn from the real greyed set. Invented garden data.
 */
import { describe, expect, it, vi } from 'vitest'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.js'
import type { OrgThread } from '../../web/src/api/org-threads'

const on = new Set<string>()
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimentalFlags: () => ({}),
  useExperimental: (id: string) => on.has(id),
  experimentalOn: (id: string) => on.has(id),
}))
const { NO_STAYS, boxPressAnswered, cardGreyed, pressFiled, stayBoxes, stayLastBox } = await import('../../web/src/components/org/ack-stay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { AckUndoContext } = await import('../../web/src/components/org/useAckStay')
const { AckStayLabel, BoxAloneContext, useBoxStay } = await import('../../web/src/components/org/stay-label')

const T0 = Date.parse('2026-12-09T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const BOXES = ['tm-0000a1', 'tm-0000b2', 'tm-0000c3']
const CARD = {
  id: 'th-pond00000001', title: 'Pond pump', state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
  messages: BOXES.map((id, i) => ({ id, at: iso(-10 + i), text: `Is pump ${i} on?`, via: 'chat', answer: { text: 'It runs.', at: iso(-6 + i) } })),
} as unknown as OrgThread

/** Each message acknowledged by its own press; `whole`: the last one leaves nothing to answer, and greys the card. */
function pressed(whole: boolean) {
  let m = NO_STAYS
  BOXES.forEach((box, i) => {
    const at = T0 + i * 1000, last = whole && i === BOXES.length - 1
    m = last ? boxPressAnswered(stayLastBox(m, CARD, [box], at), CARD.id, true, at) : stayBoxes(m, CARD, [box], at)
    m = pressFiled(m, CARD.id, { at: new Date(at).toISOString(), boxes: [box] })
  })
  return m
}
const Box = ({ id }: { id: string }) => createElement('p', { id }, useBoxStay(CARD.id, id).label)
function draw(m: ReturnType<typeof pressed>, alone = false) {
  const store = { get: () => m, subscribe: () => () => {} }
  const rows = [...BOXES.map((id) => createElement(Box, { id, key: id })), ...(alone ? [] : [createElement('footer', { key: 'foot' }, createElement(AckStayLabel, { m, threadId: CARD.id }))])]
  const html = renderToStaticMarkup(createElement(AckStaysStoreContext.Provider, { value: store }, createElement(AckUndoContext.Provider, { value: () => {} }, createElement(BoxAloneContext.Provider, { value: alone }, rows))))
  const count = (part: string) => html.split(part).length - 1
  const at = (id: string) => html.split(`<p id="${id}">`)[1]!.split('</p>')[0]!
  return { undos: count('data-testid="thread-ack-stay-undo"'), at, foot: html.split('<footer>')[1] ?? '' }
}

describe.each([['plain messages', []], ['Requests', ['threads_request_response']]] as const)('%s', (_name, flags) => {
  const start = () => { on.clear(); for (const f of flags) on.add(f) }

  it('the card greyed whole by the last press has one Undo, at its foot, and each earlier message says its word', () => {
    start()
    const m = pressed(true)
    expect(cardGreyed(m, CARD.id)).toBe(true)
    const { undos, at, foot } = draw(m)
    expect(undos).toBe(1)
    expect(foot).toContain('thread-ack-stay-undo')
    for (const id of BOXES.slice(0, -1)) {
      expect(at(id), id).toContain('Acknowledged')
      expect(at(id), id).not.toContain('<button')
    }
  })

  it('by conversation each message keeps its own', () => {
    start()
    expect(draw(pressed(true), true).undos).toBe(BOXES.length)
  })
})

/**
 * A decision's last row keeps the line of its keys through his answer. The answer takes the row's Acknowledge away; what is left
 * there is its menu, lower than a key, or nothing, so on a narrow card (the keys under the status) the row closed up by 4 px, or by the
 * whole line, and every card under it moved at his press. The row says it has a key's line (`data-key-line`) from the first key it draws
 * until the decision is past, and the sheet gives that line a key's height. Drawn with real React on a DOM. Invented garden data.
 */
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
}))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { DecisionBox } = await import('../../web/src/components/org/thread-decision-box')
const { DecisionAckKey } = await import('../../web/src/components/org/decision-ack-key')

/** The line of the row's keys, as the box draws it with these parts. */
async function rowOf() {
  const host = document.createElement('ul')
  document.body.appendChild(host)
  const root = createRoot(host)
  const status = h('span', { className: 'org-conversation-status' }, 'Needs you')
  const draw = async ({ ack = false, menu = false, past = false }) => {
    const parts = { question: 'Bark or straw?', controls: h(DecisionAckKey, { onAck: ack ? () => {} : null }) }
    await act(async () => { root.render(h(DecisionBox, { parts, status, when: '3 min ago', menu: menu ? h('button', { type: 'button' }, '...') : null, ...(past ? { decided: { past: true } } : {}) } as never)) })
    const end = host.querySelector<HTMLElement>('.org-thread-box-end')!
    return { line: end.hasAttribute('data-key-line'), keys: end.querySelectorAll('button').length }
  }
  return { draw }
}

beforeEach(() => {
  for (const k of Object.keys(flags)) delete flags[k]
  Object.assign(flags, { threads: true, threads_keys_below: true, threads_request_response: true, threads_conversation_status: true, threads_card_boxes: true })
})

describe('the line of a decision\'s keys', () => {
  it.each([[true, 2, 1], [false, 1, 0]])('stays through his answer (a menu beside its Acknowledge: %s)', async (menu, before, after) => {
    const { draw } = await rowOf()
    expect(await draw({ ack: true, menu })).toEqual({ line: true, keys: before })
    expect(await draw({ ack: false, menu }), 'his answer took the Acknowledge').toEqual({ line: true, keys: after })
    expect(await draw({ ack: true, menu }), 'his Undo').toEqual({ line: true, keys: before })
  })

  it('is there for a menu alone, so an Acknowledge that comes or goes changes nothing', async () => {
    const { draw } = await rowOf()
    expect(await draw({ menu: true })).toEqual({ line: true, keys: 1 })
  })

  it('is not kept once the decision is past, nor made for a row that never had a key', async () => {
    const { draw } = await rowOf()
    expect((await draw({ ack: true })).line).toBe(true)
    expect(await draw({ past: true })).toEqual({ line: false, keys: 0 })
    const other = await rowOf()
    expect(await other.draw({})).toEqual({ line: false, keys: 0 })
  })

  it('has a key\'s height in the sheet of a narrow card', () => {
    const css = readFileSync('web/src/styles/thread-keys-below.css', 'utf8')
    expect(css).toMatch(/\.org-thread-box\.is-decision > \.org-thread-entry-meta > \.org-thread-box-end\[data-key-line\] \{ min-height: 28px; \}/)
  })

  it('keeps its menu drawn on a card greyed whole for his answer, so no blank stands where the last rows were', () => {
    const css = readFileSync('web/src/styles/thread-keys-below.css', 'utf8')
    expect(css).toMatch(/\.org-thread\.is-keys-below\[data-ack-stay\]:not\(\[data-ack-gone\]\) \.org-thread-boxes-ground\.is-answered \.org-thread-box-end > \.org-thread-box-menu \{ visibility: visible; \}/)
  })
})

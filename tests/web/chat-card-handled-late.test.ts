/**
 * A card in the chat whose thread is read late (threads_light_card, chat-card-handled.tsx): the reader may be at it by then, so it stays open though
 * he was done with it before. The chat draws a row anew while its threads are on their way, and the card goes on waiting from where it was: counted from
 * its newest drawing, the card he was reading folded under his eyes. Real React on a DOM (linkedom).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installPanelDom } from './helpers/panel-dom'


beforeEach(() => { installPanelDom(); vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(() => { vi.useRealTimers() })

/** A card of the chat by its key, drawn again with what is known of it. */
async function cardOf(key: string) {
  const React = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js') as unknown as typeof import('react-dom/client')
  const { flushSync } = await import('../../web/node_modules/react-dom/index.js') as unknown as typeof import('react-dom')
  const { useHandledFold } = await import('../../web/src/components/sessions/chat-card-handled')
  let folded = false
  const Card = ({ known }: { known: boolean | null }) => { const ref = React.useRef<HTMLDivElement>(null); folded = useHandledFold(ref, key, known, false).folded; return React.createElement('div', { ref }) }
  const root = createRoot(document.createElement('div'))
  const draw = (known: boolean | null) => { flushSync(() => root.render(React.createElement(Card, { known }))); return folded }
  return { draw, gone: () => flushSync(() => root.unmount()) }
}

describe('a card he was done with before, by when its thread is read', () => {
  it('folds where the thread is read as the card is drawn, and a moment after', async () => {
    expect((await cardOf('a')).draw(true)).toBe(true)
    const soon = await cardOf('b')
    expect(soon.draw(null)).toBe(false)
    vi.setSystemTime(Date.now() + 400)
    expect(soon.draw(true)).toBe(true)
  })

  it('stays where the thread comes late, a card the chat drew anew meanwhile too', async () => {
    const late = await cardOf('c')
    late.draw(null)
    vi.setSystemTime(Date.now() + 3_000)
    expect(late.draw(true)).toBe(false)
    const first = await cardOf('d')
    first.draw(null)
    vi.setSystemTime(Date.now() + 3_000)
    first.gone()
    const anew = await cardOf('d')
    anew.draw(null)
    vi.setSystemTime(Date.now() + 300)
    expect(anew.draw(true)).toBe(false)
  })

  it('folds on a later visit to the chat, whose thread is known by then', async () => {
    const was = await cardOf('e')
    was.draw(null)
    was.gone()
    vi.setSystemTime(Date.now() + 600_000)
    expect((await cardOf('e')).draw(true)).toBe(true)
  })
})

/**
 * How long a card of the chat goes on asking under a newer card of its thread (sessions/chat-card-ask-held.ts): while it is on his
 * screen and the thread asks the same question or none, by the question's id. The walk with real cards is
 * tests/e2e/browser/chat-card-asks-while-seen.spec.ts; here is what a stand-in session does not send, another question. Invented garden data.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const watching = new Set<(all: Array<{ isIntersecting: boolean }>) => void>()
class Observer {
  constructor(private readonly told: (all: Array<{ isIntersecting: boolean }>) => void) {}
  observe() { watching.add(this.told) }
  disconnect() { watching.delete(this.told) }
}
const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>')
Object.assign(globalThis, { window, document: window.document, IntersectionObserver: Observer, IS_REACT_ACT_ENVIRONMENT: true })
const { useAskHeld, useNoteAsking } = await import('../../web/src/components/sessions/chat-card-ask-held')

const asks = (askId: string) => ({ id: 'th-gate', state: 'needs', ask: 'Which lid?', askId, options: ['Oak', 'Larch'], messages: [] })
const answered = { ...asks('q-1'), state: 'done', ask: undefined, askId: undefined, options: undefined }
let held = false
function Card({ card, t, decides }: { card: string; t: unknown; decides: boolean }) {
  const el = useRef<HTMLElement>(null)
  held = useAskHeld(card, t as never)
  useNoteAsking(card, el, t as never, decides)
  return createElement('section', { ref: el })
}
let root: ReturnType<typeof createRoot> | undefined, nth = 0
const draw = (t: unknown, decides: boolean) => act(async () => { root!.render(createElement(Card, { card: `row-${nth}`, t, decides })) })
const sight = (here: boolean) => act(async () => { for (const fn of [...watching]) fn([{ isIntersecting: here }]) })

describe('a card he looks at goes on asking', () => {
  beforeEach(async () => {
    if (root) await act(async () => { root!.unmount() })
    nth += 1
    root = createRoot(window.document.getElementById('root')!)
    await draw(asks('q-1'), true)
  })

  it('from when it is on his screen till it has left it', async () => {
    expect(held).toBe(false)
    await sight(true)
    expect(held).toBe(true)
    // A newer card of its thread asks now: this one is drawn as one that asks no more, but for the hold.
    await draw(asks('q-1'), false)
    expect(held).toBe(true)
    await sight(false)
    expect(held).toBe(false)
    await sight(true)
    expect(held, 'come back to, it is the older card').toBe(false)
  })

  it('and as its row is drawn anew, streamed and then saved', async () => {
    await sight(true)
    await act(async () => { root!.unmount() })
    root = createRoot(window.document.getElementById('root')!)
    await draw(asks('q-1'), false)
    expect(held).toBe(true)
  })

  it('not with another question of its thread', async () => {
    await sight(true)
    await draw(asks('q-2'), false)
    expect(held).toBe(false)
  })

  it('and stays as it was once the thread asks nothing', async () => {
    await sight(true)
    await draw(answered, false)
    expect(held).toBe(true)
  })
})

/**
 * Closing every open dialog before another page is shown (useModalOverlay.ts closeModalOverlays),
 * mounted in a page (linkedom): what comes after runs once the dialogs that were asked are closed,
 * and a dialog that keeps itself open holds it back.
 *
 * 2026-12-28, the review of the card that says voice is on: its "Back to session" closed the
 * dialogs and went to the session's page whatever they answered. A dialog with words that were
 * not saved stayed open as it should, its page was replaced under it, and the words went with the
 * page: nothing had asked.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useState, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/hooks/useOverlayLayer', () => ({ registerModalOrder: () => () => {} }))

import { closeModalOverlays, modalOverlayCount, useModalOverlay } from '../../web/src/hooks/useModalOverlay'

let host: HTMLElement
let root: ReturnType<typeof createRoot>
/** The dialogs the page shows, by name; a test takes one away as the dialog's own close would. */
let show: (names: string[]) => void
/** What each dialog does when it is asked to close. */
const asked = new Map<string, () => void>()

function Dialog({ name }: { name: string }) {
  useModalOverlay(() => asked.get(name)?.())
  return createElement('div', { role: 'dialog', 'aria-modal': 'true', 'data-dialog': name })
}

function Page(): ReactNode {
  const [names, setNames] = useState<string[]>([])
  show = setNames
  return createElement('div', null, ...names.map((name) => createElement(Dialog, { key: name, name })))
}

const open = async (names: string[]) => { await act(async () => { show(names) }) }
const dialogs = () => Array.from(document.querySelectorAll('[data-dialog]')).map((d) => d.getAttribute('data-dialog'))
/** A dialog that closes when asked: gone with the next render. */
const closes = (name: string, left: string[] = []) => asked.set(name, () => show(left))
/** A dialog with words that are not saved: asked to close, it stays. */
const declines = (name: string) => asked.set(name, () => {})
const press = async (type: 'pointerdown' | 'keydown') => {
  await act(async () => { document.dispatchEvent(new window.Event(type, { bubbles: true })) })
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  dom.window.HTMLElement.prototype.focus = function () { Object.defineProperty(dom.document, 'activeElement', { configurable: true, value: this }) }
})

beforeEach(async () => {
  asked.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(createElement(Page)) })
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  expect(modalOverlayCount()).toBe(0)
})

describe('closing every dialog before another page is shown', () => {
  it('with no dialog open, what comes after runs at once', () => {
    const after = vi.fn()
    closeModalOverlays(after)
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('dialogs that close when asked: what comes after runs once, after the last of them is gone', async () => {
    await open(['letter', 'picture'])
    const seen: string[][] = []
    const after = vi.fn(() => { seen.push(dialogs() as string[]) })
    // The newest is asked first; each takes itself away.
    closes('picture', ['letter'])
    closes('letter', [])
    await act(async () => { closeModalOverlays(after) })
    expect(after).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([[]])
  })

  it('a dialog that declines (words that are not saved) stays, and what comes after never runs', async () => {
    await open(['memory'])
    declines('memory')
    const after = vi.fn()
    await act(async () => { closeModalOverlays(after) })
    expect(after).not.toHaveBeenCalled()
    expect(dialogs()).toEqual(['memory'])
  })

  it('one dialog closed and one that declines: the one that stays holds it back', async () => {
    await open(['scripts', 'picture'])
    closes('picture', ['scripts'])
    declines('scripts')
    const after = vi.fn()
    await act(async () => { closeModalOverlays(after) })
    expect(dialogs()).toEqual(['scripts'])
    expect(after).not.toHaveBeenCalled()
  })

  it('a dialog that closes later (the end of its exit) is waited for, not taken for one that declined', async () => {
    await open(['sheet'])
    // Asked to close it starts its exit, and is still mounted.
    const exit = vi.fn()
    asked.set('sheet', exit)
    const after = vi.fn()
    await act(async () => { closeModalOverlays(after) })
    expect(exit).toHaveBeenCalledTimes(1)
    expect(after).not.toHaveBeenCalled()
    // Its exit ends, with no press in between: it unmounts, and what was asked goes on.
    await act(async () => { show([]) })
    expect(after).toHaveBeenCalledTimes(1)
    // Once only: a dialog that opens and closes afterwards sets nothing off.
    await open(['other'])
    await open([])
    expect(after).toHaveBeenCalledTimes(1)
  })

  for (const type of ['pointerdown', 'keydown'] as const) {
    it(`the person's next ${type} ends the wait: the dialog their answer closes sets nothing off`, async () => {
      await open(['scripts'])
      declines('scripts')
      const after = vi.fn()
      await act(async () => { closeModalOverlays(after) })
      // They answer its question (Discard): a press, then the dialog goes.
      await press(type)
      await open([])
      expect(after).not.toHaveBeenCalled()
      // Asked again with nothing in the way, it goes on.
      closeModalOverlays(after)
      expect(after).toHaveBeenCalledTimes(1)
    })
  }
})

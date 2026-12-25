/**
 * The shared modal hook and the keyboard, mounted in a page (linkedom): a dialog takes the keyboard
 * a turn after it opens and gives it back when it closes. The two decisions alone, and the scans of
 * web/src, are in modal-keyboard-guard.test.ts.
 *
 * 2026-12-25, the UI audit's review: a letter opened from the notification panel never got the
 * keyboard, because the panel under it held it. A dialog opened over a dialog is walked here.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useLayoutEffect, useState, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/hooks/useOverlayLayer', () => ({ registerModalOrder: () => () => {} }))

import { useModalOverlay } from '../../web/src/hooks/useModalOverlay'

let host: HTMLElement
let root: ReturnType<typeof createRoot>
let show: (names: string[]) => void

/** A dialog as the app draws one: its panel marked, a key in it, and a field when `field` is set. */
function Dialog({ name, mark = true, field = false }: { name: string; mark?: boolean; field?: boolean }) {
  useModalOverlay(() => {})
  // Its own field takes the keyboard as it mounts, as the add task form's does.
  useLayoutEffect(() => { if (field) document.querySelector<HTMLElement>(`[data-field="${name}"]`)?.focus() }, [])
  return createElement('div', { 'data-dialog': name, ...(mark ? { role: 'dialog', 'aria-modal': 'true' } : {}) },
    createElement('button', { 'data-key': name }), field ? createElement('input', { 'data-field': name }) : null)
}

/** The page: one key that opens, and the dialogs named in `show`, each beside the other as portals are. */
function Page(): ReactNode {
  const [names, setNames] = useState<string[]>([])
  show = setNames
  return createElement('div', null, createElement('button', { 'data-opener': '' }),
    ...names.map((n) => createElement(Dialog, { key: n, name: n.replace(/[!+]$/, ''), mark: !n.endsWith('!'), field: n.endsWith('+') })))
}

const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
const open = async (names: string[]) => {
  await act(async () => { show(names) })
  await act(async () => { vi.runAllTimers() })
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  // Linkedom keeps no focus: the last element focused is the active one, as in a browser.
  dom.window.HTMLElement.prototype.focus = function () { Object.defineProperty(dom.document, 'activeElement', { configurable: true, value: this }) }
})
beforeEach(async () => {
  vi.useFakeTimers()
  document.body.focus()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => { root.render(createElement(Page)) })
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.useRealTimers()
})

describe('a dialog and the keyboard, mounted', () => {
  it('takes the keyboard a turn after it opens and gives it back to the key that opened it', async () => {
    el('[data-opener]').focus()
    await open(['a'])
    const panel = el('[data-dialog="a"]')
    expect(document.activeElement).toBe(panel)
    expect(panel.getAttribute('tabindex')).toBe('-1')
    expect(panel.hasAttribute('data-modal-focus')).toBe(true)
    await open([])
    expect(document.activeElement).toBe(el('[data-opener]'))
  })

  it('a dialog opened from a dialog takes the keyboard from it, and gives it back to the key in it', async () => {
    el('[data-opener]').focus()
    await open(['a'])
    el('[data-key="a"]').focus()
    await open(['a', 'b'])
    expect(document.activeElement).toBe(el('[data-dialog="b"]'))
    await open(['a'])
    expect(document.activeElement).toBe(el('[data-key="a"]'))
    await open([])
    expect(document.activeElement).toBe(el('[data-opener]'))
  })

  it('leaves the keyboard on the field the dialog put it on', async () => {
    el('[data-opener]').focus()
    await open(['a+'])
    expect(document.activeElement).toBe(el('[data-field="a"]'))
    expect(el('[data-dialog="a"]').hasAttribute('data-modal-focus')).toBe(false)
  })

  it('a dialog that marks no panel moves nothing, and never gives the keyboard to the dialog under it', async () => {
    el('[data-opener]').focus()
    await open(['a'])
    el('[data-key="a"]').focus()
    await open(['a', 'b!'])
    expect(document.activeElement).toBe(el('[data-key="a"]'))
  })

  it('a press on the scrim: the press leaves the keyboard on the page after the close, and it comes back a turn later', async () => {
    el('[data-opener]').focus()
    await open(['a'])
    // The close on mousedown, then the press's own focus step, as a browser orders them.
    await act(async () => { show([]) })
    document.body.focus()
    await act(async () => { vi.runAllTimers() })
    expect(document.activeElement).toBe(el('[data-opener]'))
  })

  it('does not take the keyboard back from where the close put it', async () => {
    el('[data-opener]').focus()
    await open(['a'])
    const elsewhere = document.createElement('input'); document.body.append(elsewhere)
    await act(async () => { elsewhere.focus(); show([]) })
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })
})

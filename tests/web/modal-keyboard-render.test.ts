/**
 * The shared modal hook and the keyboard, mounted in a page (linkedom): a dialog takes the keyboard
 * a turn after it opens, gives it back when it closes, and keeps Tab inside while it is open. The
 * two decisions alone, and the scans of web/src, are in modal-keyboard-guard.test.ts.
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
import { useDialogFocus } from '../../web/src/hooks/useDialogFocus'
import { focusPanel, releasePanelFocus } from '../../web/src/utils/dialog-tab'
import { keepKeysInside } from '../../web/src/utils/keep-keys-inside'

let host: HTMLElement
let root: ReturnType<typeof createRoot>
let show: (names: string[]) => void

/**
 * A dialog as the app draws one: its panel marked, a key at each end, and a field when `field` is
 * set; `bare`: nothing to focus in it; `keep`: it keeps its keys from the page, as the commit dialog does.
 */
function Dialog({ name, mark = true, field = false, bare = false, keep = false }: { name: string; mark?: boolean; field?: boolean; bare?: boolean; keep?: boolean }) {
  useModalOverlay(() => {})
  // Its own field takes the keyboard as it mounts, as the add task form's does.
  useLayoutEffect(() => { if (field) document.querySelector<HTMLElement>(`[data-field="${name}"]`)?.focus() }, [])
  const panel = createElement('div', { 'data-dialog': name, ...(mark ? { role: 'dialog', 'aria-modal': 'true' } : {}) },
    ...(bare ? [createElement('p', null, 'words')] : [
      createElement('button', { 'data-key': name }), field ? createElement('input', { 'data-field': name }) : null,
      createElement('button', { 'data-end': name })]))
  // The stop is on the overlay around the panel, where the commit and the transfer dialog have it.
  return keep ? createElement('div', { 'data-overlay': name, onKeyDown: keepKeysInside }, panel) : panel
}

/** A panel on the older hook alone (useDialogFocus), as the notification panel is. */
function FocusPanel() {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  useDialogFocus(node, 'Panel')
  return createElement('div', { ref: setNode, 'data-dialog': 'panel' }, createElement('button', { 'data-key': 'panel' }))
}

/** The page: one key that opens, and the dialogs named in `show`, each beside the other as portals are. */
function Page(): ReactNode {
  const [names, setNames] = useState<string[]>([])
  show = setNames
  return createElement('div', null, createElement('button', { 'data-opener': '' }),
    ...names.map((n) => n === 'panel' ? createElement(FocusPanel, { key: n }) : createElement(Dialog, { key: n, name: n.replace(/[!+^-]$/, ''), mark: !n.endsWith('!'), field: n.endsWith('+'), bare: n.endsWith('-'), keep: n.endsWith('^') })))
}

const el = (selector: string) => document.querySelector<HTMLElement>(selector)!
const open = async (names: string[]) => {
  await act(async () => { show(names) })
  await act(async () => { vi.runAllTimers() })
}

/** Puts `html` into the open dialog `name`, between its two keys (plain nodes, as an editor or a player draws its own). */
const put = (name: string, html: string) => {
  const box = document.createElement('div'); box.innerHTML = html
  const end = el(`[data-end="${name}"]`)
  for (const node of Array.from(box.children)) end.parentNode!.insertBefore(node, end)
}

/** A Tab press on `from`, as a browser sends it; `prevented`: whether the dialog took it. */
const tab = async (from: HTMLElement, shiftKey = false) => {
  const e = new window.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(e, { key: 'Tab', shiftKey })
  await act(async () => { from.dispatchEvent(e) })
  return e.defaultPrevented
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  const proto = dom.window.HTMLElement.prototype
  // Linkedom keeps no focus: the last element focused is the active one, as in a browser.
  proto.focus = function () { Object.defineProperty(dom.document, 'activeElement', { configurable: true, value: this }) }
  // Nor a layout or a Tab order: every element has a box, and keys and fields are in the order.
  proto.getClientRects = function () { return [{}] as unknown as DOMRectList }
  Object.defineProperty(proto, 'tabIndex', { configurable: true, get(this: HTMLElement) {
    const own = this.getAttribute('tabindex')
    return own !== null ? Number(own) : /^(?:BUTTON|INPUT|TEXTAREA)$/.test(this.tagName) ? 0 : -1
  } })
  // Linkedom orders a node against a later one at another depth wrongly (a key's icon reads as
  // after the key that follows it): the page's own order here, as a browser has it.
  proto.compareDocumentPosition = function (this: HTMLElement, other: HTMLElement) {
    if (this === other) return 0
    if (this.contains(other)) return 20
    if (other.contains(this)) return 10
    const all = Array.from(dom.document.querySelectorAll('*'))
    return all.indexOf(other) > all.indexOf(this) ? 4 : 2
  }
  // A field's name and type read from its attributes.
  for (const prop of ['name', 'type']) {
    Object.defineProperty(proto, prop, { configurable: true, get(this: HTMLElement) { return this.getAttribute(prop) ?? '' }, set(this: HTMLElement, v: string) { this.setAttribute(prop, v) } })
  }
})
beforeEach(async () => {
  vi.useFakeTimers()
  document.body.focus()
  // The app's own root: what stands in it is the page behind a dialog.
  host = document.createElement('div'); host.id = 'root'; document.body.append(host); root = createRoot(host)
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

  it('a menu row that opened it is gone by the first frame: the keyboard goes back to the key that held it then', async () => {
    const row = document.createElement('button'); host.append(row)
    row.focus()
    await act(async () => { show(['a']) })
    // The menu closes: its row leaves, and the menu's own key takes the keyboard, before the dialog's first frame.
    row.remove(); el('[data-opener]').focus()
    await act(async () => { vi.runAllTimers() })
    expect(document.activeElement).toBe(el('[data-dialog="a"]'))
    await open([])
    expect(document.activeElement).toBe(el('[data-opener]'))
  })

  it('a press on the dialog\'s words takes back the tabindex the hook wrote, so a click there focuses nothing', async () => {
    el('[data-opener]').focus()
    await open(['a'])
    const panel = el('[data-dialog="a"]')
    expect(panel.getAttribute('tabindex')).toBe('-1')
    put('a', '<p data-words>words</p>')
    const press = () => new window.Event('mousedown', { bubbles: true, cancelable: true })
    // A press on the page behind is not one in the dialog.
    await act(async () => { el('[data-opener]').dispatchEvent(press()) })
    expect(panel.getAttribute('tabindex')).toBe('-1')
    await act(async () => { el('[data-words]').dispatchEvent(press()) })
    expect(panel.hasAttribute('tabindex')).toBe(false)
  })

  it('a tabindex the panel had of its own is never taken', () => {
    const own = document.createElement('div'); own.setAttribute('tabindex', '0'); document.body.append(own)
    focusPanel(own); releasePanelFocus(own)
    expect(own.getAttribute('tabindex')).toBe('0')
    const bare = document.createElement('div'); document.body.append(bare)
    focusPanel(bare)
    expect(bare.getAttribute('tabindex')).toBe('-1')
    releasePanelFocus(bare)
    expect(bare.hasAttribute('tabindex')).toBe(false)
    own.remove(); bare.remove()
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

describe('Tab stays in the dialog', () => {
  it('goes to the next stop and round the ends, and the key is taken', async () => {
    await open(['a+'])
    expect(document.activeElement).toBe(el('[data-field="a"]'))
    expect(await tab(el('[data-field="a"]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-end="a"]'))
    expect(await tab(el('[data-end="a"]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-key="a"]'))
    expect(await tab(el('[data-key="a"]'), true)).toBe(true)
    expect(document.activeElement).toBe(el('[data-end="a"]'))
  })

  it('from the dialog itself, from nothing, from the page and from a dialog under it: into the dialog', async () => {
    el('[data-opener]').focus()
    await open(['a'])
    expect(document.activeElement).toBe(el('[data-dialog="a"]'))
    expect(await tab(el('[data-dialog="a"]'), true)).toBe(true)
    expect(document.activeElement).toBe(el('[data-end="a"]'))
    document.body.focus()
    expect(await tab(document.body)).toBe(true)
    expect(document.activeElement).toBe(el('[data-key="a"]'))
    // A focus that ended on the page (a menu closed and gave it to its key there).
    el('[data-opener]').focus()
    expect(await tab(el('[data-opener]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-key="a"]'))
    // Under a newer dialog the older one is the page: its Tab goes into the newer one.
    await open(['a', 'b'])
    el('[data-end="a"]').focus()
    expect(await tab(el('[data-end="a"]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-key="b"]'))
  })

  it('after a press on the dialog\'s words Tab goes on from the words, once: the stop after them, with Shift the one before', async () => {
    el('[data-opener]').focus()
    await open(['a+'])
    // The words stand between the field and the last key; a press on them focuses nothing.
    put('a', '<p data-words>words</p>')
    const press = async (at: HTMLElement) => {
      await act(async () => { at.dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
      document.body.focus()
    }
    await press(el('[data-words]'))
    expect(await tab(document.body)).toBe(true)
    expect(document.activeElement).toBe(el('[data-end="a"]'))
    await press(el('[data-words]'))
    await tab(document.body, true)
    expect(document.activeElement).toBe(el('[data-field="a"]'))
    // The press is used once: a focus lost later starts at the dialog's first stop again.
    document.body.focus()
    await tab(document.body)
    expect(document.activeElement).toBe(el('[data-key="a"]'))
  })

  it('a press on a key that took no focus (the Mac engine): Tab goes to the stop after that key, also after a press on the page behind', async () => {
    el('[data-opener]').focus()
    await open(['a+'])
    const press = async (at: HTMLElement) => {
      await act(async () => { at.dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
      document.body.focus()
    }
    await press(el('[data-key="a"]'))
    await tab(document.body)
    expect(document.activeElement).toBe(el('[data-field="a"]'))
    // A press outside the panel (the scrim, a menu's row in its own portal) leaves the start in the dialog.
    await press(el('[data-key="a"]'))
    await press(el('[data-opener]'))
    await tab(document.body)
    expect(document.activeElement).toBe(el('[data-field="a"]'))
  })

  it('a focus that went elsewhere after the press wins: Tab goes on from the row the arrows are on', async () => {
    el('[data-opener]').focus()
    await open(['a+'])
    put('a', '<div data-row tabindex="-1">row</div><button data-mid></button><p data-words>words</p>')
    await act(async () => { el('[data-words]').dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
    el('[data-row]').focus()
    await tab(el('[data-row]'))
    expect(document.activeElement).toBe(el('[data-mid]'))
  })

  it('words pressed inside a body that is a stop itself: Tab goes to the stop after the words, with Shift the one before, never back onto the body', async () => {
    el('[data-opener]').focus()
    await open(['a+'])
    put('a', '<div data-body tabindex="0"><button data-one></button><p data-words>words</p><button data-two></button></div>')
    const press = async () => {
      await act(async () => { el('[data-words]').dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
      // The click focuses the body the words are in.
      el('[data-body]').focus()
    }
    await press()
    await tab(el('[data-body]'))
    expect(document.activeElement).toBe(el('[data-two]'))
    await press()
    await tab(el('[data-body]'), true)
    expect(document.activeElement).toBe(el('[data-one]'))
  })

  it('a key\'s icon pressed with no focus taken: Shift+Tab goes to the stop before that key, Tab to the one after', async () => {
    el('[data-opener]').focus()
    await open(['a+'])
    put('a', '<button data-mid><span data-icon>i</span></button>')
    const press = async () => {
      await act(async () => { el('[data-icon]').dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
      document.body.focus()
    }
    await press()
    await tab(document.body, true)
    expect(document.activeElement).toBe(el('[data-field="a"]'))
    await press()
    await tab(document.body)
    expect(document.activeElement).toBe(el('[data-end="a"]'))
  })

  it('a press on words in a panel of the older hook: Tab goes on from the words', async () => {
    await open(['panel'])
    const panel = el('[data-dialog="panel"]')
    const second = document.createElement('button'); panel.append(second)
    const words = document.createElement('p'); panel.insertBefore(words, second)
    await act(async () => { second.dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
    panel.focus()
    await tab(panel, true)
    expect(document.activeElement).toBe(el('[data-key="panel"]'))
    await act(async () => { words.dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
    panel.focus()
    await tab(panel)
    expect(document.activeElement).toBe(second)
  })

  it('leaves alone a Tab in another layer and a Tab its own field took', async () => {
    await open(['a'])
    // A menu in a portal of its own, beside the app's root.
    const layer = document.createElement('input'); document.body.append(layer); layer.focus()
    expect(await tab(layer)).toBe(false)
    expect(document.activeElement).toBe(layer)
    layer.remove()
    // An editor in the dialog that uses Tab itself: it prevented the key before it reached the page.
    const end = el('[data-end="a"]'); end.focus()
    const own = (e: Event) => e.preventDefault()
    end.addEventListener('keydown', own)
    await tab(end)
    expect(document.activeElement).toBe(end)
    end.removeEventListener('keydown', own)
  })

  it('a dialog with nothing to focus in it keeps Tab on itself', async () => {
    el('[data-opener]').focus()
    await open(['a-'])
    expect(document.activeElement).toBe(el('[data-dialog="a"]'))
    el('[data-opener]').focus()
    expect(await tab(el('[data-opener]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-dialog="a"]'))
  })

  it('an editor with no tabindex of its own is a stop, and a group of radios is one stop', async () => {
    await open(['a'])
    put('a', '<div contenteditable="true" data-editor="a"></div><input type="radio" name="kind" data-radio="one"><input type="radio" name="kind" data-radio="two">')
    ;(el('[data-radio="two"]') as HTMLInputElement).checked = true
    el('[data-key="a"]').focus()
    expect(await tab(el('[data-key="a"]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-editor="a"]'))
    expect(await tab(el('[data-editor="a"]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-radio="two"]'))
    expect(await tab(el('[data-radio="two"]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-end="a"]'))
  })

  it('a date field keeps the browser\'s Tab between its parts, and a step that left the dialog goes on to the next stop', async () => {
    await open(['a'])
    put('a', '<input type="date" data-date="a">')
    const date = el('[data-date="a"]'); date.focus()
    expect(await tab(date)).toBe(false)
    await act(async () => { vi.runAllTimers() })
    expect(document.activeElement).toBe(date)
    expect(await tab(date)).toBe(false)
    el('[data-opener]').focus()
    await act(async () => { vi.runAllTimers() })
    expect(document.activeElement).toBe(el('[data-end="a"]'))
  })

  it('a scrolling body with nothing to focus in it becomes a stop, and nothing is written into an editor', async () => {
    await open(['a'])
    put('a', '<div data-scroller="a">made-up lines</div><div contenteditable="true" data-editor="a"><pre data-pre="a">a long line</pre></div>')
    for (const sel of ['[data-scroller="a"]', '[data-pre="a"]']) {
      Object.defineProperty(el(sel), 'scrollHeight', { configurable: true, value: 500 })
      Object.defineProperty(el(sel), 'clientHeight', { configurable: true, value: 40 })
    }
    Object.assign(globalThis, { getComputedStyle: () => ({ overflowY: 'auto', overflowX: 'visible' }) })
    try {
      el('[data-key="a"]').focus()
      expect(await tab(el('[data-key="a"]'))).toBe(true)
      expect(el('[data-scroller="a"]').getAttribute('tabindex')).toBe('0')
      expect(document.activeElement).toBe(el('[data-scroller="a"]'))
      expect(el('[data-pre="a"]').hasAttribute('tabindex')).toBe(false)
    } finally { delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle }
  })

  describe('a press in a body that scrolls, where the click\'s focus would go to something around the body', () => {
    /** Marks `nodes` as taller than their box, and every element as one that scrolls when it is. */
    const scrolling = (...nodes: HTMLElement[]) => {
      for (const node of nodes) {
        Object.defineProperty(node, 'scrollHeight', { configurable: true, value: 500 })
        Object.defineProperty(node, 'clientHeight', { configurable: true, value: 40 })
      }
      Object.assign(globalThis, { getComputedStyle: () => ({ overflowY: 'auto', overflowX: 'visible' }) })
    }
    const press = async (node: HTMLElement) => act(async () => { node.dispatchEvent(new window.Event('mousedown', { bubbles: true, cancelable: true })) })
    /** `html` in a new box at the end of `parent`. */
    const add = (parent: HTMLElement, html: string, attrs: Record<string, string> = {}) => {
      const box = document.createElement('div'); box.innerHTML = html
      for (const [k, v] of Object.entries(attrs)) box.setAttribute(k, v)
      parent.append(box)
      return box
    }
    afterEach(() => { delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle })

    it('in a panel that keeps its own tabindex the body can take the focus, and Tab goes on from the press, never onto the body', async () => {
      await open(['panel'])
      const panel = el('[data-dialog="panel"]')
      const body = add(panel, '<p data-words>words</p><button data-in-body></button>')
      scrolling(body)
      await press(el('[data-words]'))
      expect(body.getAttribute('tabindex')).toBe('-1')
      expect(body.hasAttribute('data-modal-focus')).toBe(true)
      // The click's focus, as the browser gives it to the nearest element that can take one.
      body.focus()
      expect(await tab(body)).toBe(true)
      expect(document.activeElement).toBe(el('[data-in-body]'))
      await press(el('[data-words]')); body.focus()
      expect(await tab(body, true)).toBe(true)
      expect(document.activeElement).toBe(el('[data-key="panel"]'))
      expect(body.getAttribute('tabindex')).toBe('-1')
    })

    it('a long text box, a field, a row with a tabindex and an editor keep the focus the press gives them: nothing is written', async () => {
      await open(['panel'])
      const panel = el('[data-dialog="panel"]')
      const body = add(panel, '<textarea data-box></textarea><input data-field-in><div tabindex="0" data-row><span data-row-words>row</span></div>')
      const edit = add(panel, '<p data-edit-words>words</p><pre data-edit-pre>a long block</pre>', { contenteditable: 'true' })
      scrolling(body, el('[data-box]'), edit, el('[data-edit-pre]'))
      for (const sel of ['[data-box]', '[data-field-in]', '[data-row-words]', '[data-edit-words]', '[data-edit-pre]']) await press(el(sel))
      for (const node of [body, el('[data-box]'), edit, el('[data-edit-pre]')]) expect(node.hasAttribute('tabindex')).toBe(false)
      // The text box is still a stop.
      el('[data-key="panel"]').focus()
      expect(await tab(el('[data-key="panel"]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-box]'))
    })

    it('a dialog whose press focuses nothing gets nothing written; a box around the body that takes the focus does', async () => {
      await open(['a'])
      put('a', '<div data-body-a><p data-words-a>words</p></div><div tabindex="-1" data-box-a><div data-body-b><p data-words-b>words</p></div></div>')
      scrolling(el('[data-body-a]'), el('[data-body-b]'))
      await press(el('[data-words-a]'))
      expect(el('[data-dialog="a"]').hasAttribute('tabindex')).toBe(false)
      expect(el('[data-body-a]').hasAttribute('tabindex')).toBe(false)
      await press(el('[data-words-b]'))
      expect(el('[data-body-b]').getAttribute('tabindex')).toBe('-1')
    })

    it('a body with nothing to focus in it still becomes a stop at a Tab after a press on its words, with a stop\'s ring', async () => {
      await open(['a'])
      const panel = el('[data-dialog="a"]')
      // The first press takes back the tabindex the hook wrote; the one set here is the panel's own.
      await press(el('[data-key="a"]'))
      panel.setAttribute('tabindex', '-1')
      put('a', '<div data-body-a><p data-words-a>words</p></div>')
      const body = el('[data-body-a]')
      scrolling(body)
      await press(el('[data-words-a]'))
      expect(body.getAttribute('tabindex')).toBe('-1')
      body.focus()
      // Tab goes on from the press, past the body the person is in; the next round reaches the body.
      expect(await tab(body)).toBe(true)
      expect(document.activeElement).toBe(el('[data-end="a"]'))
      expect(body.getAttribute('tabindex')).toBe('0')
      expect(body.hasAttribute('data-modal-focus')).toBe(false)
      expect(await tab(el('[data-end="a"]'))).toBe(true)
      expect(await tab(el('[data-key="a"]'))).toBe(true)
      expect(document.activeElement).toBe(body)
    })
  })

  describe('a scroll key while the panel itself has the focus, as when a dialog opens', () => {
    /** Marks `node` as a body that scrolls, `width` wide (the widest is the main one). */
    const scrolling = (node: HTMLElement, width = 300) => {
      for (const [prop, value] of [['scrollHeight', 500], ['clientHeight', 40], ['clientWidth', width]] as const) Object.defineProperty(node, prop, { configurable: true, value })
      Object.assign(globalThis, { getComputedStyle: () => ({ overflowY: 'auto', overflowX: 'visible' }) })
    }
    /** A key press on `from`, as a browser sends it; `prevented`: whether something took it. */
    const key = async (from: HTMLElement, name: string, extra: Record<string, unknown> = {}) => {
      const e = new window.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(e, { key: name, ...extra })
      await act(async () => { from.dispatchEvent(e) })
      return e.defaultPrevented
    }
    afterEach(() => { delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle })

    it('the main body takes the focus and the key is left to the browser, which scrolls it', async () => {
      await open(['a'])
      const panel = el('[data-dialog="a"]')
      put('a', '<div data-side>list</div><div data-body><p>words</p></div><textarea data-box></textarea>')
      scrolling(el('[data-side]'), 100); scrolling(el('[data-body]')); scrolling(el('[data-box]'), 900)
      expect(document.activeElement).toBe(panel)
      expect(await key(panel, 'PageDown')).toBe(false)
      expect(document.activeElement).toBe(el('[data-body]'))
      expect(el('[data-body]').getAttribute('tabindex')).toBe('-1')
      expect(el('[data-body]').hasAttribute('data-modal-focus')).toBe(true)
      expect(el('[data-side]').hasAttribute('tabindex')).toBe(false)
      expect(el('[data-box]').hasAttribute('tabindex')).toBe(false)
      // Tab goes on from the body: the first stop after it.
      expect(await tab(el('[data-body]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-box]'))
    })

    it('with a modal box in the panel, only a body of the box takes the key: the content behind it never scrolls', async () => {
      await open(['a'])
      const panel = el('[data-dialog="a"]')
      put('a', '<div data-body><p>the panel\'s own words</p></div><div role="dialog" aria-modal="true" data-box><p>a question</p><button data-b1></button></div>')
      scrolling(el('[data-body]'))
      expect(document.activeElement).toBe(panel)
      await key(panel, 'PageDown')
      expect(document.activeElement).toBe(panel)
      expect(el('[data-body]').hasAttribute('tabindex')).toBe(false)
      // A box with a body of its own that scrolls: that body takes it.
      const inner = document.createElement('div'); inner.setAttribute('data-inner', ''); el('[data-box]').prepend(inner)
      scrolling(inner)
      await key(panel, 'PageDown')
      expect(document.activeElement).toBe(inner)
    })

    it('every scroll key hands over, Space with Shift too; a letter, an arrow with Shift and a key with Command do not', async () => {
      for (const [name, extra, moves] of [['PageUp', {}, true], ['ArrowDown', {}, true], ['ArrowUp', {}, true], [' ', {}, true], [' ', { shiftKey: true }, true], ['Home', {}, true], ['End', {}, true],
        ['a', {}, false], ['ArrowDown', { shiftKey: true }, false], ['ArrowDown', { metaKey: true }, false], ['Enter', {}, false]] as const) {
        await open(['a'])
        const panel = el('[data-dialog="a"]')
        put('a', '<div data-body><p>words</p></div>')
        scrolling(el('[data-body]'))
        await key(panel, name, extra)
        expect(document.activeElement === el('[data-body]'), `${name} ${JSON.stringify(extra)}`).toBe(moves)
        await open([])
      }
    })

    it('is left alone when something took the key, when the focus is on a key, and when the panel itself scrolls', async () => {
      await open(['a'])
      const panel = el('[data-dialog="a"]')
      put('a', '<div data-body><p>words</p></div>')
      scrolling(el('[data-body]'))
      // A key in the dialog has the focus: the key is its own.
      el('[data-key="a"]').focus()
      await key(el('[data-key="a"]'), ' ')
      expect(document.activeElement).toBe(el('[data-key="a"]'))
      // The dialog's own handler took the key.
      panel.focus()
      const take = (e: Event) => e.preventDefault()
      panel.addEventListener('keydown', take)
      await key(panel, 'ArrowDown')
      expect(document.activeElement).toBe(panel)
      panel.removeEventListener('keydown', take)
      // The panel scrolls itself: the browser already scrolls it.
      scrolling(panel, 600)
      await key(panel, 'PageDown')
      expect(document.activeElement).toBe(panel)
      expect(el('[data-body]').hasAttribute('tabindex')).toBe(false)
    })

    it('a body inside a body is not the main one, however large; a body with its own tabindex keeps it', async () => {
      await open(['a'])
      const panel = el('[data-dialog="a"]')
      put('a', '<div data-body tabindex="-1"><div data-inner>a tool\'s output</div></div><div data-zero tabindex="0">rows</div>')
      scrolling(el('[data-body]'), 300); scrolling(el('[data-inner]'), 900)
      await key(panel, 'PageDown')
      expect(document.activeElement).toBe(el('[data-body]'))
      expect(el('[data-inner]').hasAttribute('tabindex')).toBe(false)
      // Its own -1 stays and draws no ring; a body that is a stop keeps its ring.
      expect(el('[data-body]').getAttribute('tabindex')).toBe('-1')
      expect(el('[data-body]').hasAttribute('data-modal-focus')).toBe(true)
      await open([])
      await open(['a'])
      put('a', '<div data-zero tabindex="0">rows</div>')
      scrolling(el('[data-zero]'))
      await key(el('[data-dialog="a"]'), 'PageDown')
      expect(document.activeElement).toBe(el('[data-zero]'))
      expect(el('[data-zero]').getAttribute('tabindex')).toBe('0')
      expect(el('[data-zero]').hasAttribute('data-modal-focus')).toBe(false)
    })

    it('a dialog that keeps its keys from the page hands over too, and still keeps the key', async () => {
      await open(['a^'])
      const panel = el('[data-dialog="a"]')
      put('a', '<div data-body><p>words</p></div>')
      scrolling(el('[data-body]'))
      let heard = 0
      const hear = () => { heard++ }
      document.addEventListener('keydown', hear)
      try {
        expect(await key(panel, 'PageDown')).toBe(false)
        expect(document.activeElement).toBe(el('[data-body]'))
        expect(heard).toBe(0)
      } finally { document.removeEventListener('keydown', hear) }
    })

    it('a panel of the older hook hands over too, and not while a newer dialog stands over it', async () => {
      await open(['panel'])
      const panel = el('[data-dialog="panel"]')
      const body = document.createElement('div'); body.innerHTML = '<p>words</p>'; panel.append(body)
      scrolling(body)
      await open(['panel', 'b'])
      panel.focus()
      await key(panel, 'PageDown')
      expect(document.activeElement).toBe(panel)
      await open(['panel'])
      panel.focus()
      expect(await key(panel, ' ')).toBe(false)
      expect(document.activeElement).toBe(body)
      expect(body.getAttribute('tabindex')).toBe('-1')
    })
  })

  describe('a dialog that keeps its keys from the page (keepKeysInside on its overlay)', () => {
    it('a dialog that keeps its keys from the page keeps Tab inside all the same, and the page hears no other key', async () => {
      await open(['a^'])
      let heard: string[] = []
      const hear = (e: Event) => { heard.push((e as KeyboardEvent).key) }
      document.addEventListener('keydown', hear)
      try {
        el('[data-end="a"]').focus()
        expect(await tab(el('[data-end="a"]'))).toBe(true)
        expect(document.activeElement).toBe(el('[data-key="a"]'))
        expect(await tab(el('[data-key="a"]'), true)).toBe(true)
        expect(document.activeElement).toBe(el('[data-end="a"]'))
        heard = []
        const k = new window.Event('keydown', { bubbles: true, cancelable: true }); Object.assign(k, { key: 'k' })
        await act(async () => { el('[data-key="a"]').dispatchEvent(k) })
        expect(heard).toEqual([])
      } finally { document.removeEventListener('keydown', hear) }
    })

    it('a block that keeps its keys stops a Tab pressed outside a dialog, and lets go one pressed in a dialog', () => {
      // The pressed element decides, not the block: a dialog drawn through a portal is no DOM child
      // of the block around it in React, and its Tab must still reach the dialog's hook.
      const stopped = (pressed?: Element): boolean => {
        let did = false
        keepKeysInside({ key: 'Tab', target: pressed, stopPropagation: () => { did = true } })
        return did
      }
      const row = document.createElement('div'); row.innerHTML = '<div data-block><input></div>'; document.body.append(row)
      const dialog = document.createElement('div'); dialog.innerHTML = '<div aria-modal="true" role="dialog" data-panel><div data-in><input></div></div>'; document.body.append(dialog)
      try {
        expect(stopped(row.querySelector('input')!)).toBe(true)
        expect(stopped()).toBe(true)
        expect(stopped(dialog.querySelector('[data-panel]')!)).toBe(false)
        expect(stopped(dialog.querySelector('[data-in] input')!)).toBe(false)
      } finally { row.remove(); dialog.remove() }
    })
  })

  describe('a modal box inside a dialog\'s panel (a form or a question over a sheet\'s own content)', () => {
    const BOX = '<div role="dialog" aria-modal="true" data-box><button data-b1></button><input data-b2><button data-b3></button></div>'

    it('holds Tab while it stands: round its own ends, never onto the dialog\'s keys behind it', async () => {
      await open(['a'])
      put('a', BOX)
      el('[data-b3]').focus()
      expect(await tab(el('[data-b3]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-b1]'))
      expect(await tab(el('[data-b1]'), true)).toBe(true)
      expect(document.activeElement).toBe(el('[data-b3]'))
      expect(await tab(el('[data-b3]'), true)).toBe(true)
      expect(document.activeElement).toBe(el('[data-b2]'))
    })

    it('takes a focus left on the dialog\'s own content into the box, and gives the dialog its walk back when it is gone', async () => {
      await open(['a'])
      put('a', BOX)
      // From the dialog's last key the dialog's own walk would wrap to its first: the box takes it.
      el('[data-end="a"]').focus()
      expect(await tab(el('[data-end="a"]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-b1]'))
      el('[data-key="a"]').focus()
      expect(await tab(el('[data-key="a"]'), true)).toBe(true)
      expect(document.activeElement).toBe(el('[data-b3]'))
      el('[data-box]').remove()
      el('[data-key="a"]').focus()
      expect(await tab(el('[data-key="a"]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-end="a"]'))
    })

    it('a box that is hidden from the page (aria-hidden) holds nothing', async () => {
      await open(['a'])
      put('a', BOX.replace('data-box', 'data-box aria-hidden="true"'))
      el('[data-key="a"]').focus()
      expect(await tab(el('[data-key="a"]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-end="a"]'))
    })

    it('in a panel of the older hook too', async () => {
      await open(['panel'])
      const box = document.createElement('div'); box.innerHTML = BOX
      el('[data-dialog="panel"]').append(box.firstElementChild!)
      el('[data-key="panel"]').focus()
      expect(await tab(el('[data-key="panel"]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-b1]'))
      el('[data-b3]').focus()
      expect(await tab(el('[data-b3]'))).toBe(true)
      expect(document.activeElement).toBe(el('[data-b1]'))
    })
  })

  it('a dialog over a panel of the older hook owns Tab, also from nothing', async () => {
    await open(['panel'])
    expect(document.activeElement).toBe(el('[data-dialog="panel"]'))
    expect(await tab(el('[data-dialog="panel"]'))).toBe(true)
    expect(document.activeElement).toBe(el('[data-key="panel"]'))
    await open(['panel', 'b'])
    expect(document.activeElement).toBe(el('[data-dialog="b"]'))
    document.body.focus()
    expect(await tab(document.body)).toBe(true)
    expect(document.activeElement).toBe(el('[data-key="b"]'))
  })

  it('a dialog that marks no panel leaves Tab to the browser', async () => {
    el('[data-opener]').focus()
    await open(['a!'])
    expect(await tab(el('[data-opener]'))).toBe(false)
    expect(document.activeElement).toBe(el('[data-opener]'))
  })
})

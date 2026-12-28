/**
 * The keys of an input method in the lists a note opens at the caret ([[, #, /, Link to another note, Link to
 * a task) are the input method's: Enter takes the word being composed, the arrows and Tab go through its
 * words, Escape drops it. In the [[ list that Enter linked a note, and in the slash menu that Escape closed
 * the menu (2026-12-28). All five ask web/src/utils/ime-key.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, type ComponentType } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useOverlayLayer', () => ({ useOverlayLayer: () => {} }))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/node_modules/react-dom/index.js', async (orig) => ({ ...(await orig<object>()), createPortal: (el: unknown) => el }))

let dom: ReturnType<typeof parseHTML>
let host: HTMLElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.resetModules()
  dom = parseHTML('<!doctype html><html><body><div id="host"></div></body></html>')
  Object.assign(dom.window, { matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), setTimeout, clearTimeout, innerWidth: 1000, innerHeight: 800 })
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(dom.Element.prototype, { scrollIntoView: () => {} })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  host = dom.document.getElementById('host') as unknown as HTMLElement
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => { root.unmount() })
  vi.unstubAllGlobals()
})

const editor = { view: { coordsAtPos: () => ({ left: 0, top: 300, bottom: 310 }) } }
const NOTES = { notes: ['Fern', 'Moss', 'Rose'].map((name) => ({ id: name, title: name, path: `${name}.md`, name })), unfinished: null }
const searching = { phase: 'searching', range: { from: 1, to: 3 }, query: '' }
type Done = (what: string) => void

/** Each list, with what it does told to `done`. `field`: its keys are read by the panel, not the page. */
const LISTS: Record<string, { open: (done: Done) => Promise<[unknown, Record<string, unknown>]>; field?: boolean }> = {
  'the [[ list': { open: async (done) => [(await import('../../web/src/components/notes/wiki-link/WikiLinkAutocomplete')).WikiLinkAutocomplete,
    { editor, state: searching, list: NOTES, onClose: () => done('closed'), onSelect: (n: { name: string }) => done(n.name), onCreateNew: () => done('made') }] },
  'the # tags': { open: async (done) => [(await import('../../web/src/components/notes/TagAutocomplete')).TagAutocomplete,
    { editor, state: searching, tags: ['fern', 'moss', 'rose'].map((tag) => ({ tag, count: 1 })), onClose: () => done('closed'), onSelect: done }] },
  'the slash menu': { open: async (done) => [(await import('../../web/src/components/notes/slash-commands/SlashCommandMenu')).SlashCommandMenu,
    { query: '', atBlockStart: true, onSelect: (c: { name: string }) => done(c.name), onClose: () => done('closed') }] },
  'Link to another note': { field: true, open: async (done) => [(await import('../../web/src/components/notes/slash-commands/NoteLinkPanel')).NoteLinkPanel,
    { list: NOTES, onSelect: done, onBack: () => done('closed') }] },
  'Link to a task': { field: true, open: async (done) => [(await import('../../web/src/components/notes/slash-commands/TaskSearchPanel')).TaskSearchPanel,
    { tasks: ['Dig', 'Sow', 'Weed'].map((title) => ({ id: title, title, status: 'todo', project: '' })), onSelect: (t: { title: string }) => done(t.title), onBack: () => done('closed') }] },
}

describe('a key of the input method in a list of a note', () => {
  for (const [name, { open, field }] of Object.entries(LISTS)) {
    it(`${name}: picks nothing, moves nothing and closes nothing`, async () => {
      const did: string[] = []
      const [component, props] = await open((what) => did.push(what))
      await act(async () => { root.render(createElement(component as ComponentType<any>, props)) })
      const press = (key: string, ime: { isComposing?: boolean; keyCode?: number }) => act(async () => {
        const event = Object.assign(new dom.window.Event('keydown', { bubbles: true, cancelable: true }), { key, isComposing: false, keyCode: 0, ...ime })
        if (!field) { dom.document.dispatchEvent(event); return }
        const panel = host.querySelector('.notes-task-search') as unknown as Record<string, any>
        const { onKeyDown } = panel[Object.keys(panel).find((k) => k.startsWith('__reactProps$'))!]
        onKeyDown({ key, keyCode: event.keyCode, nativeEvent: event, target: host, currentTarget: panel, preventDefault: () => {}, stopPropagation: () => {} })
      })
      const active = () => [...host.querySelectorAll('.wn-pick-row')].findIndex((row) => row.getAttribute('data-active') === 'true')
      expect(active(), 'the first row is picked').toBe(0)
      // WebKit's key that ends the composing has isComposing false and the code 229.
      for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
        for (const key of ['ArrowDown', 'Enter', 'Tab', 'Escape']) await press(key, ime)
      }
      expect(did).toEqual([])
      expect(active(), 'nothing moved').toBe(0)
      await press('ArrowDown', {})
      expect(active(), 'a key of his own').toBe(1)
      await press('Enter', {})
      expect(did).toHaveLength(1)
    })
  }
})

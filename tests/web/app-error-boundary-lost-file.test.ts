/**
 * The root boundary, mounted (web/src/components/common/AppErrorBoundary.tsx): real React on a
 * DOM, the start's guard as index.html installs it, and storages that tell what was done to them.
 *
 * A lazy screen whose code did not load reaches this boundary. It is not a render crash:
 *  - nothing is counted and nothing cleared for it, however often (utils/crash-recovery.ts
 *    healCaughtError), and
 *  - its screen says a part of the app did not download and offers Reload, never the "Reset UI
 *    state & reload" of the crash screen: that reset clears the saved layout here and, through
 *    the prefs sync, on the server, and cannot bring a file back.
 * A render crash keeps its screen and its heal, also one whose words only happen to say
 * "did not load after".
 *
 * The browser half: tests/e2e/browser/boot-fault-matrix.spec.ts (a pop-out's lazy screen).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, lazy, Suspense, type ComponentType } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { walnutBootGuard } from '../../web/src/boot-guard-inline'
import { LAYOUT_FIELDS, encodeField } from '../../web/src/utils/layout-record'

// The crash report reaches for the socket and the clipboard: not what is tested here.
vi.mock('../../web/src/utils/crash-report', () => ({ buildCrashReport: () => 'report', fetchServerEnrichment: async () => '' }))
vi.mock('../../web/src/utils/clipboard', () => ({ copyTextRobust: async () => 'ok' }))

const { AppErrorBoundary } = await import('../../web/src/components/common/AppErrorBoundary')

/** A storage that tells what was done to it: the prefs sync turns a removal here into a delete on the server. */
class WatchedStorage {
  store = new Map<string, string>()
  sets: string[] = []
  removes: string[] = []
  clears = 0
  get length() { return this.store.size }
  key(i: number) { return [...this.store.keys()][i] ?? null }
  getItem(k: string) { return this.store.get(k) ?? null }
  setItem(k: string, v: string) { this.sets.push(k); this.store.set(k, v) }
  removeItem(k: string) { this.removes.push(k); this.store.delete(k) }
  clear() { this.clears++; this.store.clear() }
}

const LOST = () => new TypeError('Failed to fetch dynamically imported module: http://walnut.test/assets/AppsPage-abcdefgh.js')
const LOST_WEBKIT = () => new TypeError("'text/html' is not a valid JavaScript MIME type.")
const COLUMNS = encodeField([{ id: 'pinned', locked: true }, { id: 'open-beside-it', locked: false }])
const CRASH_LOG = 'open-walnut-crash-log'
const CRASH_WORDS = 'Something went wrong rendering the page.'
const RESET = 'Reset UI state & reload'

const g = globalThis as unknown as Record<string, unknown>
const SET = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'sessionStorage', 'localStorage', 'location', '__walnutBoot', 'IS_REACT_ACT_ENVIRONMENT']
const saved: Record<string, unknown> = {}
let session: WatchedStorage
let local: WatchedStorage
const replace = vi.fn()
const reload = vi.fn()
const roots: Array<{ unmount: () => void }> = []

beforeAll(() => {
  for (const name of SET) saved[name] = g[name]
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(g, { window: dom.window, document: dom.document, Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  return () => { for (const name of SET) g[name] = saved[name] }
})

beforeEach(() => {
  session = new WatchedStorage()
  local = new WatchedStorage()
  local.store.set(LAYOUT_FIELDS.homeColumns, COLUMNS)
  local.store.set('walnut-todo-panel-design', 'project')
  session.store.set('open-walnut-focus', 'task-1')
  replace.mockClear()
  reload.mockClear()
  // The guard as index.html installs it, on a window of its own: the boundary asks it what a lost file is.
  const page = {
    sessionStorage: session,
    location: { href: 'http://walnut.test/', origin: 'http://walnut.test' },
    document: { addEventListener: () => {} },
    addEventListener: () => {},
  }
  walnutBootGuard(page as unknown as Window)
  Object.assign(g, {
    sessionStorage: session,
    localStorage: local,
    location: { replace, reload, href: 'http://walnut.test/popout', origin: 'http://walnut.test', pathname: '/popout' },
    __walnutBoot: (page as unknown as { __walnutBoot: unknown }).__walnutBoot,
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** A document's own mount of the boundary around one screen: what a load of the page draws. */
async function mount(screen: ComponentType): Promise<HTMLElement> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => {
    root.render(createElement(AppErrorBoundary, null, createElement(Suspense, { fallback: null }, createElement(screen))))
  })
  // The lazy screen's rejection, then the boundary's own second render.
  await act(async () => {})
  return host
}

const lostScreen = (error: () => Error): ComponentType => lazy(() => Promise.reject(error())) as unknown as ComponentType
const crashing = (words: string): ComponentType => () => { throw new Error(words) }
const buttons = (host: HTMLElement): string[] => [...host.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim())
const touched = () => ({
  crashesCounted: (JSON.parse(session.store.get(CRASH_LOG) ?? '[]') as unknown[]).length,
  session: { sets: session.sets, removes: session.removes, clears: session.clears },
  local: { sets: local.sets, removes: local.removes, clears: local.clears },
  columns: local.store.get(LAYOUT_FIELDS.homeColumns),
  leftFor: replace.mock.calls.map((call) => call[0] as string),
})
const UNTOUCHED = { crashesCounted: 0, session: { sets: [], removes: [], clears: 0 }, local: { sets: [], removes: [], clears: 0 }, columns: COLUMNS, leftFor: [] }

describe('the root boundary, mounted', () => {
  it.each([['Chromium', LOST], ['WebKit, a page in the script\'s place', LOST_WEBKIT]] as const)('a lazy screen whose code did not load (%s): the lost file screen with Reload alone, and nothing counted or cleared, three loads in a row', async (_engine, error) => {
    for (let load = 0; load < 3; load++) {
      const host = await mount(lostScreen(error))
      const screen = host.querySelector('[data-testid="app-file-lost"]')
      expect(screen, 'the lost file screen').not.toBeNull()
      expect(host.textContent).toContain('Part of the app did not download.')
      expect(host.textContent).toContain('Check the connection, then reload.')
      // One action, the main key of the button family. The reset of the saved layout is not
      // offered for a file that did not load.
      expect(buttons(host)).toEqual(['Reload'])
      expect(host.querySelector('button')!.className).toBe('btn btn-primary')
      expect(host.textContent).not.toContain(CRASH_WORDS)
      expect(host.textContent).not.toContain(RESET)
      // One comparison, so a red shows all of what was done to the person's state.
      expect(touched()).toEqual(UNTOUCHED)
    }
  })

  it('its Reload loads the page again, and clears nothing', async () => {
    const host = await mount(lostScreen(LOST))
    await act(async () => { host.querySelector('button')!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(touched()).toEqual(UNTOUCHED)
  })

  it.each([
    ['a render crash', 'Cannot read properties of undefined (reading \'id\')'],
    ['a render crash whose words only happen to say "did not load after"', 'The session did not load after 30 s'],
  ])('%s keeps the crash screen with its reset, is counted, and the second in a minute heals', async (_what, words) => {
    const first = await mount(crashing(words))
    expect(first.querySelector('[data-testid="app-file-lost"]')).toBeNull()
    expect(first.textContent).toContain(CRASH_WORDS)
    expect(buttons(first)).toEqual(['Try to recover', 'Reload', 'Copy crash report', 'Show report', RESET])
    expect(touched().crashesCounted).toBe(1)
    expect(replace).not.toHaveBeenCalled()

    const second = await mount(crashing(words))
    expect(second.textContent).toBe('Recovering\u2026')
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenLastCalledWith('/')
    expect(session.clears).toBe(1)
    expect(local.store.get(LAYOUT_FIELDS.homeColumns)).toBe(encodeField([{ id: 'pinned', locked: true }]))
  })
})

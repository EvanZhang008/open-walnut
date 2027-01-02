/**
 * Two windows of one browser share localStorage. After a load a page made by itself, a window shows what it
 * showed before, not what the other one wrote last, and writes nothing for it (web/src/utils/window-own.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class FakeStorage {
  held = new Map<string, string>()
  get length() { return this.held.size }
  getItem(k: string): string | null { return this.held.get(k) ?? null }
  setItem(k: string, v: string): void { this.held.set(k, String(v)) }
  removeItem(k: string): void { this.held.delete(k) }
  clear(): void { this.held.clear() }
  key(i: number): string | null { return [...this.held.keys()][i] ?? null }
}

const puts: unknown[] = []
let local: FakeStorage
/** A window of the browser, as it loads: its modules anew, its own sessionStorage, the one localStorage. */
async function open(tab: FakeStorage) {
  vi.resetModules()
  vi.stubGlobal('sessionStorage', tab)
  vi.stubGlobal('window', { sessionStorage: tab, localStorage: local, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true })
  const own = await import('../../web/src/utils/window-own')
  const prefs = await import('../../web/src/utils/ui-prefs-sync')
  const layout = await import('../../web/src/utils/layout-record')
  const views = await import('../../web/src/utils/view-memory')
  prefs.wrapLocalStorageWrites()
  return {
    own, layout, views,
    leave: () => own.leaveWindowOwn(views.shownViews(), tab),
  }
}
const shared = (key: string) => local.held.get(key) ?? null
const TODO = 'open-walnut-home-todo-visible'
const strip = (...ids: string[]) => JSON.stringify({ v: 1, value: ids.map((id) => ({ id, locked: id.startsWith('pin') })) })
const COLUMNS = 'open-walnut-layout:home-columns'

beforeEach(() => {
  // The prototype ui-prefs-sync wraps is this file's alone, and new for each case.
  vi.stubGlobal('Storage', FakeStorage)
  local = new FakeStorage()
  vi.stubGlobal('localStorage', local)
  puts.length = 0
  vi.doMock('@/api/client', () => ({ apiGet: async () => ({ prefs: {} }), apiPut: async (_: string, body: unknown) => { puts.push(body) } }))
})
const raw = { get: FakeStorage.prototype.getItem, set: FakeStorage.prototype.setItem, remove: FakeStorage.prototype.removeItem, clear: FakeStorage.prototype.clear }
afterEach(() => {
  Object.assign(FakeStorage.prototype, { getItem: raw.get, setItem: raw.set, removeItem: raw.remove, clear: raw.clear })
  vi.doUnmock('@/api/client')
  vi.unstubAllGlobals()
})
/** What another window leaves in the store behind this one's back. */
const elsewhere = (key: string, value: string) => { local.held.set(key, value) }

describe('what a window shows comes back with it', () => {
  it('a panel it read as it opened, and one it changed, though another window wrote both since', async () => {
    elsewhere(TODO, 'true')
    const tab = new FakeStorage()
    const a = await open(tab)
    expect(localStorage.getItem(TODO)).toBe('true')
    localStorage.setItem('open-walnut-sidebar-collapsed', 'false')
    elsewhere(TODO, 'false')
    elsewhere('open-walnut-sidebar-collapsed', 'true')
    a.leave()

    await open(tab)
    expect(localStorage.getItem(TODO)).toBe('true')
    expect(localStorage.getItem('open-walnut-sidebar-collapsed')).toBe('false')
    // The write a mounted panel makes of what it read changes nothing anywhere.
    localStorage.setItem(TODO, 'true')
    expect(shared(TODO), 'the other window finds its own').toBe('false')
    // The reader's own change is a write like any other, and from then on the value is the shared one.
    localStorage.setItem(TODO, 'false')
    elsewhere(TODO, 'true')
    expect(localStorage.getItem(TODO)).toBe('true')
  })

  it('a value read again is what the window shows by then', async () => {
    elsewhere(TODO, 'true')
    const tab = new FakeStorage()
    const a = await open(tab)
    localStorage.getItem(TODO)
    elsewhere(TODO, 'false')
    localStorage.getItem(TODO)
    a.leave()
    elsewhere(TODO, 'true')
    await open(tab)
    expect(localStorage.getItem(TODO)).toBe('false')
  })

  it('the app mounted again on prefs that came late: its layout is the one that comes back, not the one before', async () => {
    elsewhere(TODO, 'true')
    const tab = new FakeStorage()
    const a = await open(tab)
    const remount = await import('../../web/src/utils/ui-prefs-remount')
    const mount = vi.fn(() => { localStorage.getItem(TODO) })
    mount()
    // A plugin's or a page's read from before, which this mount makes no more.
    localStorage.getItem('open-walnut-home-calendar-visible')
    remount.setLatePrefsHost({ remount: mount, canRemount: () => true })
    remount.watchInteraction(true)
    elsewhere(TODO, 'false')
    expect(remount.showLatePrefs([[TODO, 'false']])).toBe('remounted')
    expect(mount).toHaveBeenCalledTimes(2)
    a.leave()
    expect(JSON.parse(tab.held.get('walnut.selfMove.window')!).keys, 'nothing of the first mount is left').toEqual([[TODO, 'false']])
    elsewhere(TODO, 'true')
    await open(tab)
    expect(localStorage.getItem(TODO)).toBe('false')
  })

  it('an order that follows the other windows as they write is no window\'s own', async () => {
    const ORDER = 'walnut-todo-tier-order'
    elsewhere(ORDER, '["a","b"]')
    const tab = new FakeStorage()
    const a = await open(tab)
    localStorage.getItem(ORDER)
    a.leave()
    elsewhere(ORDER, '["b","a"]')
    await open(tab)
    expect(localStorage.getItem(ORDER)).toBe('["b","a"]')
  })

  it('a page knows whether it came with what the one before it showed', async () => {
    const tab = new FakeStorage()
    const a = await open(tab)
    expect(a.own.cameAsItWas()).toBe(false)
    localStorage.getItem(TODO)
    a.leave()
    expect((await open(tab)).own.cameAsItWas()).toBe(true)
    expect((await open(tab)).own.cameAsItWas(), 'his own reload').toBe(false)
  })

  it('a load the reader asks for reads the shared store, and so does one after it', async () => {
    elsewhere(TODO, 'true')
    const tab = new FakeStorage()
    const a = await open(tab)
    localStorage.getItem(TODO)
    a.leave()
    elsewhere(TODO, 'false')
    await open(tab)
    expect(localStorage.getItem(TODO)).toBe('true')
    await open(tab)
    expect(localStorage.getItem(TODO)).toBe('false')
  })

  it('a move that did not happen leaves nothing behind', async () => {
    const tab = new FakeStorage()
    const a = await open(tab)
    localStorage.getItem(TODO)
    a.leave()()
    expect(tab.held.size).toBe(0)
  })

  it('moved twice with nobody there, it hands on what the page between never came to show', async () => {
    elsewhere(TODO, 'true')
    const tab = new FakeStorage()
    const a = await open(tab)
    localStorage.getItem(TODO)
    a.leave()
    elsewhere(TODO, 'false')
    const b = await open(tab)
    b.leave()
    await open(tab)
    expect(localStorage.getItem(TODO)).toBe('true')
  })

  it('Home\'s columns and their order, with no pin of the other window, whose own stay in the store', async () => {
    elsewhere(COLUMNS, strip('s1', 's2'))
    const tab = new FakeStorage()
    const a = await open(tab)
    const write = a.layout.createStripWriter('homeColumns')
    write(a.layout.readColumns('homeColumns'))
    elsewhere(COLUMNS, strip('s9', 'pin-b'))
    write([{ id: 's2', locked: false }, { id: 's1', locked: false }])
    expect(shared(COLUMNS), 'the pin of the other window is kept').toBe(strip('s2', 's1', 'pin-b'))
    elsewhere(COLUMNS, strip('s9', 'pin-b'))
    a.leave()

    const b = await open(tab)
    const again = b.layout.createStripWriter('homeColumns'), cols = b.layout.readColumns('homeColumns')
    expect(cols.map((c) => c.id)).toEqual(['s2', 's1'])
    again(cols)
    expect(shared(COLUMNS), 'coming back it writes nothing').toBe(strip('s9', 'pin-b'))
    again([...cols, { id: 's3', locked: false }])
    expect(shared(COLUMNS)).toBe(strip('s2', 's1', 's3', 'pin-b'))
  })

  it('a crashed panel taken out of the saved columns reads them, and shows none of the other window\'s', async () => {
    elsewhere(COLUMNS, strip('s1'))
    const tab = new FakeStorage()
    const a = await open(tab)
    a.layout.readColumns('homeColumns')
    elsewhere(COLUMNS, strip('s9'))
    a.layout.dropSavedColumn('homeColumns', 'crashed')
    a.leave()
    expect((await open(tab)).layout.readColumns('homeColumns').map((c) => c.id)).toEqual(['s1'])
  })

  it('what the Org page reads of Home\'s columns is not what Home shows', async () => {
    elsewhere(COLUMNS, strip('s1'))
    const tab = new FakeStorage()
    const a = await open(tab)
    a.layout.readColumns('homeColumns')
    elsewhere(COLUMNS, strip('s9'))
    expect(a.layout.peekColumns('homeColumns').map((c) => c.id), 'the other window\'s lock is seen').toEqual(['s9'])
    a.leave()
    const b = await open(tab)
    expect(b.layout.readColumns('homeColumns').map((c) => c.id)).toEqual(['s1'])
  })

  it('the view of each node and the card of the Card view, while the other window\'s picks stay in the store', async () => {
    const tab = new FakeStorage()
    const a = await open(tab)
    const VIEW = a.views.viewKey('org-threads', 'view'), AT = a.views.viewKey('org-threads', 'card-at')
    const pick = (v: { storedView: typeof a.views.storedView; snapshotOf: typeof a.views.snapshotOf }, key: string, id: string) => v.storedView(v.snapshotOf(key, id), id, (x): x is unknown => x !== undefined)
    elsewhere(VIEW, JSON.stringify([['n1', 'card'], ['n2', 'list']]))
    a.views.showKey(VIEW, 'n1', () => {})
    a.views.showKey(VIEW, 'n3', () => {})
    a.views.writeView(AT, 'n1', { thread: 't5', id: 'r5' })
    // The other window goes elsewhere on the same node, and picks a view where this one has none.
    elsewhere(VIEW, JSON.stringify([['n2', 'tree'], ['n1', 'time'], ['n3', 'time']]))
    elsewhere(AT, JSON.stringify([['n1', { thread: 't9', id: 'r9' }]]))
    a.leave()

    const b = await open(tab)
    expect(pick(b.views, VIEW, 'n1')).toBe('card')
    expect(pick(b.views, VIEW, 'n3'), 'it showed the default').toBeUndefined()
    expect(pick(b.views, VIEW, 'n2'), 'a node it did not show is the shared one').toBe('tree')
    expect(pick(b.views, AT, 'n1')).toEqual({ thread: 't5', id: 'r5' })
    // Drawn, the list writes the view and the card it shows: no pick of the reader's.
    b.views.showKey(VIEW, 'n1', () => {})
    b.views.writeView(VIEW, 'n1', 'card')
    b.views.writeView(AT, 'n1', { thread: 't5', id: 'r5' })
    expect(shared(AT)).toBe(JSON.stringify([['n1', { thread: 't9', id: 'r9' }]]))
    expect(JSON.parse(shared(VIEW)!)).toContainEqual(['n1', 'time'])
    // His next card is written, and is the one both the page and the store hold.
    b.views.writeView(AT, 'n1', { thread: 't6', id: 'r6' })
    expect(shared(AT)).toBe(JSON.stringify([['n1', { thread: 't6', id: 'r6' }]]))
    expect(pick(b.views, AT, 'n1')).toEqual({ thread: 't6', id: 'r6' })
  })

  it('a key that is no part of what a window shows is the shared one', async () => {
    const tab = new FakeStorage()
    const a = await open(tab)
    for (const key of ['open-walnut-theme', 'walnut-todo-recent-opened', 'draft:chat:s1', 'open-walnut-notice-dismissed:x']) {
      elsewhere(key, 'before')
      localStorage.getItem(key)
      elsewhere(key, 'after')
    }
    a.leave()
    await open(tab)
    for (const key of ['open-walnut-theme', 'walnut-todo-recent-opened', 'draft:chat:s1', 'open-walnut-notice-dismissed:x']) expect(localStorage.getItem(key), key).toBe('after')
  })

  it('storage that does not keep it stops the move', async () => {
    const tab = new FakeStorage()
    const a = await open(tab)
    localStorage.getItem(TODO)
    expect(() => a.own.leaveWindowOwn([], { getItem: () => null, setItem: () => {}, removeItem: () => {} })).toThrow()
  })
})

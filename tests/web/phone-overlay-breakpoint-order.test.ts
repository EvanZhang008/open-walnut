/**
 * Leaving the phone layout ends the same whichever media listener the browser calls first.
 *
 * A browser fires a media query's `change` on its MediaQueryList objects in the order they were
 * made, and React renders between two listeners. The store's own list is made when AppShell installs
 * it (usePhoneOverlayHistory.ts install), after the panels' usePhoneLayout lists on a first load,
 * and before every one of them after a remount of the tree (the late-prefs remount, main.tsx). The
 * store used to count on being first: on a first load the owners released their layers before it
 * ran, so nothing was closed and every pushed entry stayed on history as a ghost back; after a
 * remount it ran first and closed the notifications panel, which took the file opened from a letter
 * in it (2026-12-13, agent-text-paths.spec.ts:278 after `late prefs applied ... remounted`).
 *
 * The mock keeps that browser rule: one list per matchMedia call, fired in creation order, each in
 * its own act (React renders between them). Both orders must leave the same screen and history.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act, useEffect, useState, Fragment } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

const WEB = path.resolve(import.meta.dirname, '../../web/src')
/** The keep flag of one layer call as the source sets it (the call whose id starts so), never a comment's. */
function keepIn(rel: string, idStart: string): boolean {
  const src = readFileSync(path.join(WEB, rel), 'utf8').replace(/^\s*\/\/.*$/gm, '')
  const at = src.indexOf(idStart)
  if (at < 0) throw new Error(`no ${idStart} layer in ${rel}`)
  const end = src.indexOf('});', at)
  return /\bkeepOnBreakpoint:\s*true\b/.test(src.slice(at, end < 0 ? undefined : end))
}
const PANEL_KEEPS = keepIn('components/common/NotificationPanel.tsx', "id: 'notifications'")
const FILE_KEEPS = keepIn('components/sessions/SessionFileExplorer.tsx', 'id: `file:')

interface FakeList { listeners: Set<(ev: { matches: boolean }) => void> }
const lists: FakeList[] = []
let phoneNow = false
let win: Record<string, unknown> & { dispatchEvent: (e: Event) => boolean; Event: typeof Event }
let doc: Document
const savedGlobals: Record<string, unknown> = {}

class FakeHistory {
  entries: unknown[] = [null]
  i = 0
  get state(): unknown { return this.entries[this.i] }
  pushState(s: unknown): void { this.entries.splice(this.i + 1); this.entries.push(s); this.i += 1 }
  replaceState(s: unknown): void { this.entries[this.i] = s }
  back(): void { this.go(-1) }
  go(n: number): void {
    setTimeout(() => {
      this.i = Math.max(0, Math.min(this.entries.length - 1, this.i + n))
      const ev = new win.Event('popstate')
      Object.defineProperty(ev, 'state', { value: this.state })
      win.dispatchEvent(ev)
    }, 0)
  }
}

type Store = typeof import('../../web/src/hooks/usePhoneOverlayHistory')
type Phone = typeof import('../../web/src/hooks/usePhoneLayout')
type Scope = typeof import('../../web/src/hooks/phone-layer-scope')
let scopeMod: Scope
let store: Store
let phoneMod: Phone

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  for (const k of ['window', 'document', 'history', 'location', 'matchMedia', 'IS_REACT_ACT_ENVIRONMENT']) savedGlobals[k] = g[k]
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  win = dom.window as unknown as typeof win
  win.history = new FakeHistory()
  win.location = { href: 'http://localhost/' }
  win.matchMedia = (query: string) => {
    const list: FakeList = { listeners: new Set() }
    lists.push(list)
    return {
      get matches() { return query.includes('max-width: 768px') ? phoneNow : false },
      media: query,
      addEventListener: (_t: string, l: (ev: { matches: boolean }) => void) => { list.listeners.add(l) },
      removeEventListener: (_t: string, l: (ev: { matches: boolean }) => void) => { list.listeners.delete(l) },
    }
  }
  doc = dom.document as unknown as Document
  store = await import('../../web/src/hooks/usePhoneOverlayHistory')
  phoneMod = await import('../../web/src/hooks/usePhoneLayout')
  scopeMod = await import('../../web/src/hooks/phone-layer-scope')
})

afterAll(() => {
  const g = globalThis as unknown as Record<string, unknown>
  for (const [k, v] of Object.entries(savedGlobals)) g[k] = v
})

const settle = () => new Promise((r) => setTimeout(r, 20))
const errors: unknown[] = []
async function step(fn: () => void): Promise<void> {
  try { await act(async () => { fn(); await settle() }) } catch (e) { errors.push(e) }
}

/** The window crosses the line: every list in creation order, React rendering between two. */
async function setPhone(v: boolean): Promise<void> {
  phoneNow = v
  for (const list of [...lists]) {
    if (list.listeners.size === 0) continue
    try { await act(async () => { for (const l of [...list.listeners]) l({ matches: v }) }) } catch (e) { errors.push(e) }
  }
  await step(() => {})
}

const FILE = '/repo/agent-links.png'

/** A letter's file viewer: its open file is the reader's own state, so it lives while the panel does. */
function FileOwner({ initial = FILE }: { initial?: string | null }) {
  const phone = phoneMod.usePhoneLayout()
  const [file, setFile] = useState<string | null>(initial)
  store.usePhoneOverlay({ id: `file:${file ?? ''}`, kind: 'file', open: phone && !!file, keepOnBreakpoint: FILE_KEEPS, onClose: () => setFile(null) })
  return createElement('div', { 'data-file': file ?? 'none' })
}

/** The notifications panel: always mounted, open from its owner, the letter and its file inside. */
function Panel({ open, onClose }: { open: boolean; onClose: () => void }) {
  store.usePhoneOverlay({ id: 'notifications', kind: 'notifications', open, bar: { title: 'Notifications' }, keepOnBreakpoint: PANEL_KEEPS, onClose })
  return open ? createElement(FileOwner) : null
}

/** A phone-only sheet: it closes on a wider window. */
function Sheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const phone = phoneMod.usePhoneLayout()
  store.usePhoneOverlay({ id: 'sheet:menu', kind: 'sheet', open: phone && open, onClose })
  return null
}

/** AppShell: the store installs in its effect, after every child subscribed (React runs child effects first). */
function Shell() {
  const [panel, setPanel] = useState(true)
  const [sheet, setSheet] = useState(true)
  useEffect(() => { install() }, [])
  return createElement(Fragment, null,
    createElement(Panel, { open: panel, onClose: () => setPanel(false) }),
    createElement(Sheet, { open: sheet, onClose: () => setSheet(false) }),
    createElement('div', { 'data-panel': panel ? 'open' : 'closed' }),
    createElement('div', { 'data-sheet': sheet ? 'open' : 'closed' }),
  )
}

/** Where the store's own list was made among all lists (-1: not yet). */
let storeList = -1
function install(): void {
  const at = lists.length
  store.installPhoneOverlayHistory()
  if (lists.length > at) storeList = at
}

let root: Root | null = null
let container: Element | null = null
const hist = () => win.history as FakeHistory
const attr = (name: string) => container!.querySelector(`[data-${name}]`)?.getAttribute(`data-${name}`)

type Order = 'first load' | 'after a remount'
/** Mounts on a desktop window; says whether the store's list came before or after every subscriber's. */
async function mount(order: Order): Promise<{ storeFirst: boolean; storeLast: boolean; subscribed: number }> {
  // After a remount the first tree installed the store long ago: its list is older than every new subscriber's.
  if (order === 'after a remount') install()
  container = doc.createElement('div')
  doc.body.appendChild(container)
  root = createRoot(container, { onUncaughtError: (e: unknown) => { errors.push(e) }, onCaughtError: (e: unknown) => { errors.push(e) } })
  await step(() => root!.render(createElement(Shell)))
  // Lists a subscriber listens on, other than the store's (isPhoneLayout's reads make listener-less ones).
  const subscribed = lists.map((l, i) => (i !== storeList && l.listeners.size > 0 ? i : -1)).filter((i) => i >= 0)
  return { storeFirst: subscribed.every((i) => i > storeList), storeLast: subscribed.every((i) => i < storeList), subscribed: subscribed.length }
}

interface Seen { ids: string[]; history: number; depth: number; panel?: string | null; file?: string | null; sheet?: string | null }
const seen = (): Seen => ({
  ids: store.phoneOverlayIds(), history: hist().i, depth: store.markerDepth(hist().state),
  panel: attr('panel'), file: attr('file'), sheet: attr('sheet'),
})

/** Desktop, then phone, then desktop, then phone and desktop again: what each step leaves. */
async function walk(order: Order): Promise<{ storeFirst: boolean; storeLast: boolean; subscribed: number; steps: Seen[] }> {
  const where = await mount(order)
  const steps: Seen[] = []
  for (let round = 0; round < 2; round += 1) {
    await setPhone(true)
    steps.push(seen())
    await setPhone(false)
    steps.push(seen())
  }
  return { ...where, steps }
}

/** Unmount and forget everything: each walk starts on a fresh page. */
async function reset(): Promise<void> {
  if (root) await act(async () => { root!.unmount(); await settle() })
  root = null
  container?.remove()
  container = null
  store.__resetPhoneOverlaysForTest()
  lists.length = 0
  hist().entries = [null]
  hist().i = 0
  phoneNow = false
  storeList = -1
}

afterEach(async () => {
  await reset()
  errors.length = 0
})

describe('leaving the phone layout, whichever media listener runs first', () => {
  it('the source keeps the notifications panel and its file across the breakpoint', () => {
    // The panel is the same on the desktop; closing it took the letter's open file with it.
    expect(PANEL_KEEPS).toBe(true)
    expect(FILE_KEEPS).toBe(true)
  })

  for (const order of ['first load', 'after a remount'] as const) {
    it(`${order}: the panel and its file stay, the sheet closes, and history holds no ghost entry`, async () => {
      const { steps, storeFirst, storeLast, subscribed } = await walk(order)
      expect(errors).toEqual([])
      // The order this case stands for really is the browser's order here.
      expect(subscribed).toBeGreaterThanOrEqual(3)
      expect(order === 'after a remount' ? storeFirst : storeLast).toBe(true)
      const [phone1, desk1, phone2, desk2] = steps
      // Phone: the panel, its file and the sheet, one entry each from the base.
      expect(phone1.ids.slice().sort()).toEqual([`file:${FILE}`, 'notifications', 'sheet:menu'])
      expect(phone1.history).toBe(3)
      // Desktop: no layer, history back at the base, the panel and its file still on screen.
      expect(desk1).toEqual({ ids: [], history: 0, depth: 0, panel: 'open', file: FILE, sheet: 'closed' })
      // Phone again: the kept two come back right above the base (a ghost would make it 4 or 5).
      expect(phone2.ids.slice().sort()).toEqual([`file:${FILE}`, 'notifications'])
      expect(phone2.history).toBe(2)
      expect(desk2).toEqual({ ids: [], history: 0, depth: 0, panel: 'open', file: FILE, sheet: 'closed' })
    })
  }

  it('both orders leave every step the same', async () => {
    const first = (await walk('first load')).steps
    await reset()
    const remount = (await walk('after a remount')).steps
    const norm = (s: Seen[]) => s.map((x) => ({ ...x, ids: x.ids.slice().sort() }))
    expect(norm(remount)).toEqual(norm(first))
    expect(errors).toEqual([])
  })
})

const PANE = 'settings-pane:mail'

/** A Settings pane: no keep flag, its rules file opened inside its scope (SettingsPage.tsx). */
function Pane({ open, onClose, file }: { open: boolean; onClose: () => void; file: string | null }) {
  const phone = phoneMod.usePhoneLayout()
  store.usePhoneOverlay({ id: PANE, kind: 'settings-pane', open: phone && open, bar: { title: 'Mail' }, onClose })
  return createElement(scopeMod.PhoneLayerScope, { id: open ? PANE : null }, open ? createElement(FileOwner, { initial: file }) : null)
}

function PaneShell({ file }: { file: string | null }) {
  const [pane, setPane] = useState(true)
  useEffect(() => { install() }, [])
  return createElement(Fragment, null,
    createElement(Pane, { open: pane, onClose: () => setPane(false), file }),
    createElement('div', { 'data-pane': pane ? 'open' : 'closed' }),
  )
}

async function mountPane(order: Order, file: string | null): Promise<void> {
  if (order === 'after a remount') install()
  container = doc.createElement('div')
  doc.body.appendChild(container)
  root = createRoot(container, { onUncaughtError: (e: unknown) => { errors.push(e) }, onCaughtError: (e: unknown) => { errors.push(e) } })
  await step(() => root!.render(createElement(PaneShell, { file })))
}

const topDepth = () => store.markerDepth(hist().state)

describe('a file viewer opened inside a layer sits on it', () => {
  for (const order of ['first load', 'after a remount'] as const) {
    it(`${order}: both register in one tick, the file lands above the pane, and Back closes the file alone`, async () => {
      await mountPane(order, FILE)
      await setPhone(true)
      expect(errors).toEqual([])
      expect(store.phoneOverlayIds()).toEqual([PANE, `file:${FILE}`])
      expect(hist().i).toBe(2)
      expect(store.markerId(hist().state)).toBe(`file:${FILE}`)
      await step(() => hist().back())
      expect(attr('file')).toBe('none')
      expect(attr('pane')).toBe('open')
      expect(store.phoneOverlayIds()).toEqual([PANE])
      expect(topDepth()).toBe(1)
    })

    it(`${order}: a wider window keeps the pane that holds the open file, and both come back in order`, async () => {
      await mountPane(order, FILE)
      await setPhone(true)
      await setPhone(false)
      expect(errors).toEqual([])
      expect(seen()).toMatchObject({ ids: [], history: 0, depth: 0, file: FILE })
      expect(attr('pane')).toBe('open')
      await setPhone(true)
      expect(store.phoneOverlayIds()).toEqual([PANE, `file:${FILE}`])
      expect(hist().i).toBe(2)
    })

    it(`${order}: with no file open the pane still closes on a wider window`, async () => {
      await mountPane(order, null)
      await setPhone(true)
      expect(store.phoneOverlayIds()).toEqual([PANE])
      await setPhone(false)
      expect(errors).toEqual([])
      expect(attr('pane')).toBe('closed')
      expect(hist().i).toBe(0)
    })
  }

  it('the keep rule: a kept layer keeps every layer it sits on, a closing one breaks the chain', () => {
    const L = (id: string, keepOnBreakpoint: boolean, parentId?: string, closing?: boolean) => ({ id, keepOnBreakpoint, parentId, closing })
    const pane = L('pane', false); const file = L('file', true, 'pane'); const sheet = L('sheet', false)
    expect([...store.keptAcrossBreakpoint([pane, file, sheet])].map((x) => x.id).sort()).toEqual(['file', 'pane'])
    const closingPane = L('pane', false, undefined, true); const file2 = L('file', true, 'pane')
    expect([...store.keptAcrossBreakpoint([closingPane, file2])].map((x) => x.id)).toEqual(['file'])
    const a = L('a', false); const b = L('b', false, 'a'); const c = L('c', true, 'b')
    expect([...store.keptAcrossBreakpoint([a, b, c])].map((x) => x.id).sort()).toEqual(['a', 'b', 'c'])
  })
})

const SID = 'session:s-1'

/** A session column (kept) and, mounted BEFORE it as the app root viewer is (App.tsx), a floating file viewer. */
function RootViewer({ open, onClose }: { open: boolean; onClose: () => void }) {
  store.usePhoneOverlay({ id: `file-viewer:${FILE}`, kind: 'file', open, keepOnBreakpoint: true, floating: true, onClose })
  return createElement('div', { 'data-viewer': open ? 'open' : 'closed' })
}
function Session() {
  const phone = phoneMod.usePhoneLayout()
  store.usePhoneOverlay({ id: SID, kind: 'session', open: phone, keepOnBreakpoint: true, bar: { title: 'Session' }, onClose: () => {} })
  return createElement('div', { 'data-session': 'open' })
}
function RootShell() {
  const [viewer, setViewer] = useState(true)
  useEffect(() => { install() }, [])
  // Open as FileViewer is (open: true while mounted): only the hook's own phone flag gates it.
  return createElement(Fragment, null,
    createElement(RootViewer, { open: viewer, onClose: () => setViewer(false) }),
    createElement(Session),
  )
}

describe('the app root file viewer floats over the layer it was opened over', () => {
  for (const order of ['first load', 'after a remount'] as const) {
    it(`${order}: rotated back to phone, the viewer registers above the session though its effect runs first; Back closes it alone`, async () => {
      if (order === 'after a remount') install()
      container = doc.createElement('div')
      doc.body.appendChild(container)
      root = createRoot(container, { onUncaughtError: (e: unknown) => { errors.push(e) }, onCaughtError: (e: unknown) => { errors.push(e) } })
      await step(() => root!.render(createElement(RootShell)))
      await setPhone(true)
      expect(errors).toEqual([])
      expect(store.phoneOverlayIds()).toEqual([SID, `file-viewer:${FILE}`])
      expect(store.markerId(hist().state)).toBe(`file-viewer:${FILE}`)
      expect(hist().i).toBe(2)
      await step(() => hist().back())
      expect(attr('viewer')).toBe('closed')
      expect(store.phoneOverlayIds()).toEqual([SID])
      expect(store.markerId(hist().state)).toBe(SID)
    })
  }
})

const PICKED = '/repo/other.ts'

/** The viewer (floating) with a file picked from its tree: that file is a layer on the viewer's. */
function ViewerWithPick() {
  const [viewer, setViewer] = useState(true)
  const [picked, setPicked] = useState<string | null>(PICKED)
  useEffect(() => { install() }, [])
  store.usePhoneOverlay({ id: `file-viewer:${FILE}`, kind: 'file', open: viewer, keepOnBreakpoint: true, floating: true, onClose: () => setViewer(false) })
  return createElement(Fragment, null,
    viewer ? createElement(scopeMod.PhoneLayerScope, { id: `file-viewer:${FILE}` }, createElement(PickedFile, { path: picked, onClose: () => setPicked(null) })) : null,
    createElement('div', { 'data-viewer': viewer ? 'open' : 'closed' }),
    createElement('div', { 'data-picked': picked ?? 'tree' }),
  )
}
function PickedFile({ path: p, onClose }: { path: string | null; onClose: () => void }) {
  const phone = phoneMod.usePhoneLayout()
  store.usePhoneOverlay({ id: `file:${p ?? ''}`, kind: 'file', open: phone && !!p, keepOnBreakpoint: true, onClose })
  return null
}

describe('a file picked from the viewer\'s tree', () => {
  for (const order of ['first load', 'after a remount'] as const) {
    it(`${order}: it sits on the viewer when both register at once; Back returns to the tree, the next Back closes the viewer`, async () => {
      if (order === 'after a remount') install()
      container = doc.createElement('div')
      doc.body.appendChild(container)
      root = createRoot(container, { onUncaughtError: (e: unknown) => { errors.push(e) }, onCaughtError: (e: unknown) => { errors.push(e) } })
      await step(() => root!.render(createElement(ViewerWithPick)))
      await setPhone(true)
      expect(errors).toEqual([])
      expect(store.phoneOverlayIds()).toEqual([`file-viewer:${FILE}`, `file:${PICKED}`])
      expect(store.markerId(hist().state)).toBe(`file:${PICKED}`)
      await step(() => hist().back())
      expect(attr('picked')).toBe('tree')
      expect(attr('viewer')).toBe('open')
      await step(() => hist().back())
      expect(attr('viewer')).toBe('closed')
      expect(hist().i).toBe(0)
    })
  }
})

type UrlSyncMod = typeof import('../../web/src/hooks/useUrlSync')
/** What Home's address sync was asked to apply, in order (null: nothing pending). */
const applied: Array<{ taskId: string | null; fromLoad: boolean } | null> = []

/** One array for every render: a new one would schedule the address sync's debounced write on each render. */
const HOME_COLUMNS = ['s-1']

/** Home: a session column (a phone layer on a phone) and the address sync, which applies a Back or Forward. */
function Home({ sync }: { sync: UrlSyncMod }) {
  const phone = phoneMod.usePhoneLayout()
  const { pending, clearPending } = sync.useUrlSync({ focusedTaskId: 't-1', sessionColumns: HOME_COLUMNS, activeProject: undefined, visible: true })
  store.usePhoneOverlay({ id: SID, kind: 'session', open: phone, keepOnBreakpoint: true, bar: { title: 'Session' }, onClose: () => {} })
  useEffect(() => {
    applied.push(pending ? { taskId: pending.taskId, fromLoad: pending.fromLoad } : null)
    if (pending) clearPending()
  }, [pending, clearPending])
  return null
}
/** AppShell installs the store in its own effect, after Home's (React runs child effects first). */
function HomeShell({ sync }: { sync: UrlSyncMod }) {
  useEffect(() => { install() }, [])
  return createElement(Home, { sync })
}

describe('the layers\' own unwind as the window widens is not a Back for the address sync', () => {
  for (const order of ['first load', 'after a remount'] as const) {
    it(`${order}: widening lands on Home's ?task= entry and opens nothing; the user's own Back still applies`, async () => {
      // 2026-12-15, files-changed-ask-here.spec.ts:650 on the built SPA: the unwind's popstate came
      // after the page was desktop, read as a Back, and its ?task= opened the task's detail over the session.
      const sync = await import('../../web/src/hooks/useUrlSync')
      const savedLocation = win.location
      win.location = { href: 'http://localhost/?task=t-1', pathname: '/', search: '?task=t-1' }
      // The order the popstate listeners run in: the order they were added.
      const added: string[] = []
      const add = win.addEventListener
      win.addEventListener = ((type: string, fn: { name?: string }, o?: unknown) => {
        if (type === 'popstate') added.push(fn.name ?? '')
        return (add as (...a: unknown[]) => void).call(win, type, fn, o)
      }) as typeof win.addEventListener
      try {
        applied.length = 0
        if (order === 'after a remount') install()
        container = doc.createElement('div')
        doc.body.appendChild(container)
        root = createRoot(container, { onUncaughtError: (e: unknown) => { errors.push(e) }, onCaughtError: (e: unknown) => { errors.push(e) } })
        await step(() => root!.render(createElement(HomeShell, { sync })))
        expect(applied.filter(Boolean)).toEqual([{ taskId: 't-1', fromLoad: true }])
        // A first load adds the store's listener in AppShell's effect, after Home's address sync; a
        // remount finds the store listening already. The landing reads the same either way.
        const listeners = added.filter((n) => n === 'handlePopState' || n === 'onPopState')
        expect(listeners, 'the order the popstate listeners run in').toEqual(order === 'first load' ? ['handlePopState', 'onPopState'] : ['onPopState', 'handlePopState'])
        await setPhone(true)
        expect(store.phoneOverlayIds()).toEqual([SID])
        expect(hist().i).toBe(1)
        // The address the sync writes from here on (its debounced first write is over by now).
        await step(() => new Promise((r) => setTimeout(r, 400)))
        const written: Array<{ url: unknown; keptState: boolean }> = []
        const replace = hist().replaceState.bind(hist())
        hist().replaceState = (s: unknown, _t?: string, url?: unknown) => { written.push({ url, keptState: s === hist().state }); replace(s) }
        await setPhone(false)
        expect(errors).toEqual([])
        expect(hist().i, 'the unwind took the layer\'s entry off history').toBe(0)
        expect(applied.filter(Boolean), 'the unwind applied the address it landed on').toEqual([{ taskId: 't-1', fromLoad: true }])
        expect(store.lastPopIsPhoneOverlayLanding(), 'a router POP after the unwind reads it as the layers\' own').toBe(true)
        expect(written, 'the address the unwind landed on is written again from the page, on that entry').toEqual([{ url: '/?s1=s-1&task=t-1', keptState: true }])
        // A Back the user takes on the desktop is still applied.
        hist().pushState(null)
        await step(() => hist().back())
        expect(applied.filter(Boolean)).toEqual([{ taskId: 't-1', fromLoad: true }, { taskId: 't-1', fromLoad: false }])
        expect(store.lastPopIsPhoneOverlayLanding(), 'a router POP after the user\'s Back reads it as theirs').toBe(false)
      } finally {
        win.location = savedLocation
        win.addEventListener = add
      }
    })
  }
})

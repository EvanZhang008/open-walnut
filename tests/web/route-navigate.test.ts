/**
 * useRouteNavigate (web/src/hooks/useRouteNavigate.tsx): a path a plugin slot or a letter hands
 * over is moved to exactly as the router's own `useNavigate()` moves from the same place, and the
 * component that holds it draws for no move of the URL.
 *
 * A plugin's slot in a chat panel's header and a letter's action in a panel's Inbox both took the
 * router's `useNavigate()`, which draws its caller on every move of the URL. `useStableNavigate()`
 * does not, but resolves a path against the address in the bar: the same for an absolute path, not
 * for a relative one asked from a layout route or from the home page while it is away (2026-12-18,
 * review: `settings` asked from the layout of `/garden` while `/garden/beds/3` shows went to
 * `/garden/beds/3/settings`, the router's own goes to `/garden/settings`; from Home behind `/org`,
 * to `/org/settings` and not `/settings`). Each path below is moved to twice, from two mounts of
 * the same place: once by the router's own navigate, once by this hook. The two addresses must be
 * the same.
 *
 * A slot's host that floats over the page closes as the slot navigates (the status item's popover,
 * the task detail, the session menu), and on a phone the move is made only after that close has
 * landed. The router's own navigate still moved from a caller that was gone; a path that is read
 * where the slot sits can only be read while the slot is there (2026-12-18, review: the move was
 * dropped). So the path is read first, the host closes, and the move is made with what was read:
 * held below with the real PluginSlots under a host that closes, on a desktop and on a phone.
 *
 * Mounted with React under linkedom.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { act, createElement, Fragment, useContext, useLayoutEffect, useState, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { flushSync } from '../../web/node_modules/react-dom/index.js'

/** A phone's move after a host closed: kept here until the test lets the close land. */
const phone = vi.hoisted(() => ({ on: false, waiting: [] as Array<() => void> }))
vi.mock('../../web/src/hooks/usePhoneOverlayHistory', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  // The real one runs `fn` at once while no history step is in flight (a desktop), and after the
  // host's own history back has landed otherwise (a phone): by then the host is gone.
  afterPhoneOverlayBacks: (fn: () => void) => { if (phone.on) phone.waiting.push(fn); else fn() },
}))

const { MemoryRouter, Routes, Route, Outlet, useLocation, useNavigate, UNSAFE_NavigationContext } = await import('../../web/node_modules/react-router-dom')
const { useRouteNavigate, isAbsoluteTo } = await import('../../web/src/hooks/useRouteNavigate')
const { useStableNavigate } = await import('../../web/src/hooks/useStableNavigate')
const { RouteShownContext } = await import('../../web/src/contexts/RouteShownContext')
const { HeldRouteLocation } = await import('../../web/src/contexts/HeldRouteLocation')
const { PluginSlots } = await import('../../web/src/plugins/PluginSlots')
const { pluginUiRegistry } = await import('../../web/src/plugins/registry')

let doc: Document
let root: { render: (n: unknown) => void; unmount: () => void } | null = null

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
})

afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }) ; root = null }
  doc.body.innerHTML = ''
  phone.on = false
  phone.waiting.length = 0
  pluginUiRegistry.removeOwner(PLUGIN)
})

/** Whose navigate the caller takes: the router's own, this hook's, or the stable one (which reads no route). */
type Kind = 'router' | 'route' | 'stable'
interface Seen {
  draws: number
  navigate: ((to: unknown, opts?: unknown) => void) | null
  /** This hook's alone: a path read where the caller sits, as the address it leads to. */
  resolve: ((to: unknown, opts?: unknown) => unknown) | null
  /** The address the router's history holds, read with no render (a memory history has `location`). */
  now: () => string
}

/** A part that navigates, as a plugin's slot host does: counts its draws. */
function Caller({ seen, kind }: { seen: Seen; kind: Kind }) {
  // The kind is fixed for the mount, so the hook order never changes.
  const own = kind === 'router' ? { navigate: useNavigate(), outlet: null as ReactNode } : kind === 'stable' ? { navigate: useStableNavigate(), outlet: null as ReactNode } : useRouteNavigate()
  const { navigator } = useContext(UNSAFE_NavigationContext) as { navigator: { location?: { pathname: string; search: string; hash: string } } }
  seen.draws += 1
  seen.navigate = own.navigate as Seen['navigate']
  seen.resolve = 'resolve' in own ? own.resolve as Seen['resolve'] : null
  seen.now = () => { const l = navigator.location!; return `${l.pathname}${l.search}${l.hash}` }
  return createElement(Fragment, null, own.outlet)
}

interface Shown { address: string }
function Address({ shown }: { shown: Shown }): null {
  const l = useLocation()
  shown.address = `${l.pathname}${l.search}${l.hash}`
  // The address bar, as a browser's router keeps it in step: the stable navigate resolves against it.
  ;(globalThis as unknown as { location: { pathname: string } }).location = { pathname: l.pathname }
  return null
}

/** Where the caller sits: under a route of the app, outside every route, or in the home page while it is away. */
type Place = { name: string; at: string; tree: (caller: ReactNode) => ReactNode }

const PLACES: Place[] = [
  {
    name: 'in the layout of a route (/garden) while a route under it shows', at: '/garden/beds/3',
    tree: (c) => createElement(Routes, null, createElement(Route, { path: '/garden', element: createElement(Fragment, null, c, createElement(Outlet)) }, createElement(Route, { path: '*', element: null }))),
  },
  { name: 'under a splat route (/garden/*) two segments in', at: '/garden/beds/3', tree: (c) => createElement(Routes, null, createElement(Route, { path: '/garden/*', element: c })) },
  { name: 'under a route with a parameter (/plots/:id)', at: '/plots/12?row=2#top', tree: (c) => createElement(Routes, null, createElement(Route, { path: '/plots/:id', element: c })) },
  { name: 'under a one segment route (/org)', at: '/org?node=bean', tree: (c) => createElement(Routes, null, createElement(Route, { path: '/org', element: c })) },
  { name: 'outside every route, on the page the address names', at: '/garden/beds/3', tree: (c) => c },
  {
    name: 'in the home page while it is away behind /org (its held address is /)', at: '/',
    tree: (c) => createElement(HomeBehind, null, c),
  },
]

/** The home page as App.tsx keeps it: on show at `/`, away and holding its address anywhere else. */
function HomeBehind({ children }: { children: ReactNode }) {
  const shown = useLocation().pathname === '/'
  return createElement(RouteShownContext.Provider, { value: shown }, createElement(HeldRouteLocation, null, children))
}

const PATHS: Array<[to: string | { pathname?: string; search?: string; hash?: string }, opts?: Record<string, unknown>]> = [
  ['settings'], ['./settings'], ['../settings'], ['..'], ['.'], [''], ['?bed=4'], ['#row-2'], ['tools/rake/'], ['tools?size=2#handle'],
  ['/settings#sessions'], ['/'], ['/notes?path=seeds.md'],
  [{ pathname: 'tools', search: '?size=3' }], [{ search: '?bed=5' }], [{ pathname: '/routines' }],
  ['settings', { replace: true }], ['../tools', { relative: 'path' }], ['/org?node=kale', { state: { from: 'slot' } }],
]

/** `node` mounted in a place of a router of its own. */
async function mountIn(place: Place, node: ReactNode): Promise<{ shown: Shown; go: (to: string) => Promise<void> }> {
  const shown: Shown = { address: '' }
  const mover: { go: ((to: string) => void) | null } = { go: null }
  function Mover(): null { mover.go = useNavigate(); return null }
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const r = createRoot(host as unknown as Element)
  root = r as unknown as typeof root
  await act(async () => {
    r.render(createElement(MemoryRouter, { initialEntries: [place.at] }, createElement(Mover), createElement(Address, { shown }), place.tree(node)))
  })
  // Home goes away behind another page, holding the address it showed.
  if (place.name.startsWith('in the home page')) await act(async () => { mover.go!('/org') })
  return { shown, go: async (to) => { await act(async () => { mover.go!(to) }) } }
}

async function mount(place: Place, kind: Kind): Promise<{ seen: Seen; shown: Shown; go: (to: string) => Promise<void> }> {
  const seen: Seen = { draws: 0, navigate: null, resolve: null, now: () => '' }
  // One element for the mount's life: nothing above the caller hands it new props on a move.
  return { seen, ...await mountIn(place, createElement(Caller, { seen, kind })) }
}

/** Where the router's own navigate lands `to` from a place. */
async function routersOwn(place: Place, to: unknown, opts?: unknown): Promise<string> {
  const reference = await mount(place, 'router')
  await act(async () => { reference.seen.navigate!(to, opts) })
  const want = reference.shown.address
  await act(async () => { root!.unmount() }); root = null
  return want
}

const PLUGIN = 'garden-plugin'

/** What a plugin's slot saw: the navigate it was handed, its draws, and how it stood when its host was told to close. */
interface SlotSeen { navigate: ((path: string) => void) | null; draws: number; mounted: boolean; atClose: { draws: number; mounted: boolean } | null }

type SlotTarget = 'status-item.panel' | 'task.meta' | 'session.meta'
/** How the host closes when its slot navigates: with the click's other updates, or at once. */
type Close = 'with the click' | 'at once'

/** A surface that floats over the page, as the three that hold slots do: it closes itself when a slot navigates. */
function Host({ target, close, seen }: { target: SlotTarget; close: Close; seen: SlotSeen }) {
  const [open, setOpen] = useState(true)
  if (!open) return null
  const onNavigate = () => {
    seen.atClose = { draws: seen.draws, mounted: seen.mounted }
    if (close === 'at once') flushSync(() => setOpen(false)); else setOpen(false)
  }
  return createElement(PluginSlots, { target, props: {} as never, onNavigate })
}

/** A slot of an invented plugin, registered for `target`; the real PluginSlots draws it under a host that closes. */
async function mountSlot(place: Place, target: SlotTarget, close: Close): Promise<{ seen: SlotSeen; shown: Shown }> {
  const seen: SlotSeen = { navigate: null, draws: 0, mounted: false, atClose: null }
  function Slot({ navigate }: { navigate: (path: string) => void }): null {
    seen.navigate = navigate
    seen.draws += 1
    useLayoutEffect(() => { seen.mounted = true; return () => { seen.mounted = false } }, [])
    return null
  }
  pluginUiRegistry.registerSlot(PLUGIN, 'Garden', { id: 'beds', target, title: 'Beds', component: Slot as never })
  const { shown } = await mountIn(place, createElement(Host, { target, close, seen }))
  expect(seen.mounted, 'the slot is drawn under its host').toBe(true)
  return { seen, shown }
}

/** The hosts that close as a slot navigates (`onNavigate`), and the same on a phone, where the move waits for the close to land. */
const HOSTS: Array<{ name: string; target: SlotTarget; close: Close; phone: boolean }> = [
  { name: 'a status item\'s popover (status-item.panel)', target: 'status-item.panel', close: 'with the click', phone: false },
  { name: 'the task detail (task.meta)', target: 'task.meta', close: 'with the click', phone: false },
  { name: 'the session menu (session.meta)', target: 'session.meta', close: 'with the click', phone: false },
  { name: 'a host on a phone, where the move is made after the close has landed', target: 'task.meta', close: 'with the click', phone: true },
  { name: 'a host that is gone the moment it is told', target: 'session.meta', close: 'at once', phone: false },
]

/** The two places where a path read against the address in the bar leads elsewhere than the route's own. */
const SLOT_PLACES = () => [PLACES[0]!, PLACES[PLACES.length - 1]!]
/** The forms a relative path takes, and an absolute one. */
const SLOT_PATHS = ['settings', '..', '.', '?bed=4', '#row-2', '../tools?size=2', '/routines#today']

describe('a path that may be relative is moved to as the router\'s own navigate moves', () => {
  for (const place of PLACES) {
    it(`${place.name}: every path lands where useNavigate() lands it`, async () => {
      const differ: string[] = []
      for (const [to, opts] of PATHS) {
        const want = await routersOwn(place, to, opts)
        const ours = await mount(place, 'route')
        await act(async () => { ours.seen.navigate!(to, opts) })
        if (ours.shown.address !== want) differ.push(`${JSON.stringify(to)}${opts ? ` ${JSON.stringify(opts)}` : ''}: the router's goes to ${want}, this one to ${ours.shown.address}`)
        await act(async () => { root!.unmount() }); root = null
      }
      expect(differ).toEqual([])
    })
  }

  it('the stable navigate, which reads no route, lands a relative path elsewhere: why a slot and a letter do not take it', async () => {
    const cases: Array<[Place, string, string, string]> = [
      [PLACES[0]!, 'settings', '/garden/settings', '/garden/beds/3/settings'],
      [PLACES[PLACES.length - 1]!, 'settings', '/settings', '/org/settings'],
    ]
    for (const [place, to, routers, stables] of cases) {
      const landed: Record<string, string> = {}
      for (const kind of ['router', 'route', 'stable'] as const) {
        const m = await mount(place, kind)
        await act(async () => { m.seen.navigate!(to) })
        landed[kind] = m.shown.address
        await act(async () => { root!.unmount() }); root = null
      }
      expect(landed, `${place.name}: ${to}`).toEqual({ router: routers, route: routers, stable: stables })
    }
  })

  it('the address has moved when the call returns, for a relative path as for an absolute one', async () => {
    const place = PLACES[0]!
    for (const to of ['settings', '../tools', '/routines']) {
      const { seen } = await mount(place, 'route')
      let after = ''
      await act(async () => { seen.navigate!(to); after = seen.now() })
      expect(after, `${to}: the router's history right after the call`).not.toBe('/garden/beds/3')
      await act(async () => { root!.unmount() }); root = null
    }
  })

  it('its holder draws for no move of the URL, and once each for a relative path it is asked to move to', async () => {
    const { seen, go, shown } = await mount(PLACES[0]!, 'route')
    const first = seen.draws
    await go('/garden/beds/4')
    await go('/garden/beds/4?row=1')
    await go('/garden/tools#rake')
    expect(seen.draws - first, 'draws of the holder for three moves of the URL').toBe(0)
    await act(async () => { seen.navigate!('/garden/beds/9') })
    expect(seen.draws - first, 'draws of the holder for an absolute path').toBe(0)
    await act(async () => { seen.navigate!('shed') })
    expect(shown.address).toBe('/garden/shed')
    // Its one-call part mounts and goes: two draws of the holder, none after.
    const settled = seen.draws
    expect(settled - first).toBeLessThanOrEqual(2)
    await go('/garden/beds/1')
    expect(seen.draws - settled).toBe(0)
  })

  for (const host of HOSTS) {
    it(`a slot whose host closes as it navigates, ${host.name}: every path lands where useNavigate() lands it`, async () => {
      const differ: string[] = []
      for (const place of SLOT_PLACES()) {
        for (const to of SLOT_PATHS) {
          const want = await routersOwn(place, to)
          phone.on = host.phone
          const { seen, shown } = await mountSlot(place, host.target, host.close)
          const before = shown.address
          const drawn = seen.draws
          await act(async () => { seen.navigate!(to) })
          const where = `${place.name}, ${JSON.stringify(to)}`
          // Read while the slot was there: a relative path drew its holder once for it before the
          // host heard of the close; an absolute one reads nothing of the route.
          const read = { draws: drawn + (to.startsWith('/') ? 0 : 1), mounted: true }
          if (JSON.stringify(seen.atClose) !== JSON.stringify(read)) differ.push(`${where}: when its host was told to close the slot stood as ${JSON.stringify(seen.atClose)}, not ${JSON.stringify(read)} (the path read first)`)
          if (seen.mounted) differ.push(`${where}: the host did not close`)
          if (host.phone) {
            if (shown.address !== before) differ.push(`${where}: on a phone the move was made before the close had landed`)
            await act(async () => { for (const move of phone.waiting.splice(0)) move() })
          }
          if (shown.address !== want) differ.push(`${where}: the router's goes to ${want}, the slot's to ${shown.address}`)
          await act(async () => { root!.unmount() }); root = null
          phone.on = false
          pluginUiRegistry.removeOwner(PLUGIN)
        }
      }
      expect(differ).toEqual([])
    })
  }

  it('a path is read where its caller sits, into the address it leads to, before the call returns', async () => {
    const read = async (place: Place, to: unknown, opts?: unknown) => {
      const { seen } = await mount(place, 'route')
      let got: unknown
      await act(async () => { got = seen.resolve!(to, opts) })
      await act(async () => { root!.unmount() }); root = null
      return got as { pathname: string; search: string; hash: string }
    }
    const [layout, home] = SLOT_PLACES()
    expect(await read(layout!, 'settings')).toEqual({ pathname: '/garden/settings', search: '', hash: '' })
    expect(await read(layout!, '?bed=4')).toEqual({ pathname: '/garden/beds/3', search: '?bed=4', hash: '' })
    expect(await read(home!, 'settings')).toEqual({ pathname: '/settings', search: '', hash: '' })
    expect(await read(home!, '#row-2')).toEqual({ pathname: '/', search: '', hash: '#row-2' })
    // Every form, against where the router's own navigate goes from the same place.
    const differ: string[] = []
    for (const place of SLOT_PLACES()) {
      for (const [to, opts] of PATHS) {
        if (isAbsoluteTo(to)) continue
        const want = await routersOwn(place, to, opts)
        const got = await read(place, to, opts)
        if (!isAbsoluteTo(got) || `${got.pathname}${got.search}${got.hash}` !== want) differ.push(`${place.name}, ${JSON.stringify(to)}${opts ? ` ${JSON.stringify(opts)}` : ''}: the router's goes to ${want}, read as ${JSON.stringify(got)}`)
      }
    }
    expect(differ).toEqual([])
    // An absolute path is the address already: handed back as it came, nothing of the route read.
    const absolute = { pathname: '/routines', hash: '#today' }
    expect(await read(layout!, absolute)).toBe(absolute)
    expect(await read(layout!, '/routines#today')).toBe('/routines#today')
  })

  it('a path read while its holder was there is moved to after the holder is gone', async () => {
    function Holder({ seen }: { seen: Seen & { close: (() => void) | null } }) {
      const [open, setOpen] = useState(true)
      seen.close = () => setOpen(false)
      return open ? createElement(Caller, { seen, kind: 'route' as Kind }) : null
    }
    const seen: Seen & { close: (() => void) | null } = { draws: 0, navigate: null, resolve: null, now: () => '', close: null }
    const { shown } = await mountIn(PLACES[0]!, createElement(Holder, { seen }))
    let to: unknown
    await act(async () => { to = seen.resolve!('settings') })
    await act(async () => { seen.close!() })
    const gone = seen.draws
    await act(async () => { seen.navigate!(to) })
    expect(shown.address).toBe('/garden/settings')
    expect(seen.draws, 'the holder is gone: nothing of it drew for the move').toBe(gone)
    // A relative path asked only now has no place left to be read from: it is read against the
    // address in the bar, as the stable navigate reads it, and is not dropped.
    await act(async () => { seen.navigate!('shed') })
    expect(shown.address).toBe('/garden/settings/shed')
  })

  it('a path is absolute when its pathname starts at the root', () => {
    expect(['/', '/settings#x', '/org?node=a'].map(isAbsoluteTo)).toEqual([true, true, true])
    expect(['', 'settings', './a', '../a', '?x=1', '#h', 'https://example.org/'].map(isAbsoluteTo)).toEqual([false, false, false, false, false, false, false])
    expect([{ pathname: '/a' }, { pathname: 'a' }, { search: '?x' }].map(isAbsoluteTo)).toEqual([true, false, false])
  })

  it('a plugin slot and a letter\'s action move through it, and neither takes the router\'s navigate itself', () => {
    const WEB = path.resolve('web/src')
    for (const rel of ['plugins/PluginSlots.tsx', 'components/inbox/SessionInboxPane.tsx']) {
      const text = fs.readFileSync(path.join(WEB, rel), 'utf-8')
      expect(text, `${rel}: moves through useRouteNavigate`).toMatch(/= useRouteNavigate\(\)/)
      expect(text, `${rel}: renders the outlet a relative path is moved from`).toMatch(/\{routeNavigateOutlet\}/)
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      expect(code, `${rel}: takes the router's own navigate (it would draw on every move of the URL) or the stable one (a relative path would land elsewhere)`).not.toMatch(/\buse(Stable)?Navigate\(/)
    }
  })
})

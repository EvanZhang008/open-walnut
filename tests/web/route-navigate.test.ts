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
 * Mounted with React under linkedom.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { act, createElement, Fragment, useContext, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { MemoryRouter, Routes, Route, Outlet, useLocation, useNavigate, UNSAFE_NavigationContext } = await import('../../web/node_modules/react-router-dom')
const { useRouteNavigate, isAbsoluteTo } = await import('../../web/src/hooks/useRouteNavigate')
const { useStableNavigate } = await import('../../web/src/hooks/useStableNavigate')
const { RouteShownContext } = await import('../../web/src/contexts/RouteShownContext')
const { HeldRouteLocation } = await import('../../web/src/contexts/HeldRouteLocation')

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
})

/** Whose navigate the caller takes: the router's own, this hook's, or the stable one (which reads no route). */
type Kind = 'router' | 'route' | 'stable'
interface Seen {
  draws: number
  navigate: ((to: unknown, opts?: unknown) => void) | null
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

async function mount(place: Place, kind: Kind): Promise<{ seen: Seen; shown: Shown; go: (to: string) => Promise<void> }> {
  const seen: Seen = { draws: 0, navigate: null, now: () => '' }
  const shown: Shown = { address: '' }
  const mover: { go: ((to: string) => void) | null } = { go: null }
  function Mover(): null { mover.go = useNavigate(); return null }
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const r = createRoot(host as unknown as Element)
  root = r as unknown as typeof root
  // One element for the mount's life: nothing above the caller hands it new props on a move.
  const caller = createElement(Caller, { seen, kind })
  await act(async () => {
    r.render(createElement(MemoryRouter, { initialEntries: [place.at] }, createElement(Mover), createElement(Address, { shown }), place.tree(caller)))
  })
  // Home goes away behind another page, holding the address it showed.
  if (place.name.startsWith('in the home page')) await act(async () => { mover.go!('/org') })
  return { seen, shown, go: async (to) => { await act(async () => { mover.go!(to) }) } }
}

describe('a path that may be relative is moved to as the router\'s own navigate moves', () => {
  for (const place of PLACES) {
    it(`${place.name}: every path lands where useNavigate() lands it`, async () => {
      const differ: string[] = []
      for (const [to, opts] of PATHS) {
        const reference = await mount(place, 'router')
        await act(async () => { reference.seen.navigate!(to, opts) })
        const want = reference.shown.address
        await act(async () => { root!.unmount() }); root = null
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

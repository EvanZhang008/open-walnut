/**
 * A full screen sheet that does not keep across routes lets go on a move to another page
 * (web/src/hooks/useFullscreen.tsx, ROUTE-CHANGE EXIT), and reads its page only while it is full
 * screen.
 *
 * The hook used to read the router's location on every render and let go on every change of the
 * pathname. It now reads the page only while the sheet is full screen (every chat panel calls it,
 * and each move of the URL ran every panel's body, 2026-12-17), so it has to know the page the
 * sheet went full screen ON: a click that goes full screen and moves to another page lands both in
 * one commit, and the first page the sheet reads is already the new one. `enterFullscreen` notes
 * the page as last committed (RoutePathnameNowContext), so that move lets go as any later one does.
 *
 * Mounted with React under linkedom.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, Fragment, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { flushSync } from '../../web/node_modules/react-dom/index.js'

vi.mock('../../web/src/utils/interaction-timer', () => ({ traceInteraction: () => {} }))
vi.mock('../../web/src/hooks/useHidesHighlights', () => ({ useHidesHighlights: () => {} }))
vi.mock('../../web/src/hooks/usePanelKeyRouter', () => ({ keyTargetClaimsEscape: () => false }))
vi.mock('../../web/src/utils/escape-beep-guard', () => ({ escapeWasConsumedByOthers: () => false }))

const { MemoryRouter, useLocation, useNavigate } = await import('../../web/node_modules/react-router-dom')
const { useFullscreen } = await import('../../web/src/hooks/useFullscreen')
const { resetFullscreenOwner } = await import('../../web/src/hooks/fullscreen-owner')
const { RoutePathname } = await import('../../web/src/contexts/RoutePathname')
const { RouteShownContext, RouteShownSignalContext, RouteShownSignalSetter, useRouteShownSignal } = await import('../../web/src/contexts/RouteShownContext')
const { HeldRouteLocation } = await import('../../web/src/contexts/HeldRouteLocation')

let root: Root | undefined
let sheet: ReturnType<typeof useFullscreen>
let go: (to: string) => void
let draws = 0

function Sheet() {
  draws += 1
  sheet = useFullscreen()
  return createElement(Fragment, null, sheet.FullscreenBackdrop, createElement('section', { className: sheet.fullscreenClass }, 'Seed tray notes'))
}

function Go(): null {
  go = useNavigate()
  return null
}

/** The home page as App.tsx wraps it: kept mounted, away behind every other page. */
function Home({ children }: { children: ReactNode }) {
  const isHome = useLocation().pathname === '/'
  const shown = useRouteShownSignal(isHome)
  return createElement(Fragment, null,
    createElement(RouteShownSignalSetter, { signal: shown, shown: isHome }),
    createElement(RouteShownContext.Provider, { value: isHome },
      createElement(RouteShownSignalContext.Provider, { value: shown },
        createElement(HeldRouteLocation, null, children))))
}

type Where = 'page' | 'home' | 'bare'

/** `page`: a routed page under the app's router; `home`: inside the home page; `bare`: a router with no pathname provider (a test's). */
async function mount(where: Where, at = '/', { transitions = true } = {}): Promise<void> {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) })
  resetFullscreenOwner()
  draws = 0
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const page = createElement(Fragment, null, createElement(Go), where === 'home' ? createElement(Home, null, createElement(Sheet)) : createElement(Sheet))
  // `transitions: false`: the router's move is drawn at once, as a state set, not in a transition.
  await act(async () => root!.render(createElement(MemoryRouter, { initialEntries: [at], ...(transitions ? {} : { useTransitions: false }) }, where === 'bare' ? page : createElement(RoutePathname, null, page))))
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  resetFullscreenOwner()
  vi.unstubAllGlobals()
})

describe('a full screen sheet that does not keep across routes', () => {
  for (const where of ['page', 'home', 'bare'] as const) {
    it(`${where}: lets go on a move to another page, and keeps it for a change of the search alone`, async () => {
      await mount(where)
      await act(async () => sheet.enterFullscreen())
      expect(sheet.isFullscreen).toBe(true)
      await act(async () => go('/?bed=tomato'))
      expect(sheet.isFullscreen, 'after a change of the search alone').toBe(true)
      await act(async () => go('/notes'))
      expect(sheet.isFullscreen, 'after a move to another page').toBe(false)
      expect(document.querySelector('.open-walnut-fullscreen-backdrop'), 'no backdrop is left over the next page').toBeNull()
      // And again from the page it is on now.
      await act(async () => go('/'))
      await act(async () => sheet.enterFullscreen())
      expect(sheet.isFullscreen).toBe(true)
      await act(async () => go('/notes'))
      expect(sheet.isFullscreen).toBe(false)
    })
  }

  for (const where of ['page', 'home'] as const) {
    it(`${where}: full screen and a move to another page made by one click lets go, as a later move does`, async () => {
      // The app's router moves in a transition: the sheet is drawn full screen on the page it was
      // on, and the move lands in the next commit.
      await mount(where)
      await act(async () => { sheet.enterFullscreen(); go('/notes') })
      expect(sheet.isFullscreen, 'the sheet stayed full screen over the page the click moved to').toBe(false)
      expect(document.querySelector('.open-walnut-fullscreen-backdrop')).toBeNull()
    })

    it(`${where}: the same when the move lands in the very commit that goes full screen (a router that moves with no transition)`, async () => {
      // One commit holds both: the page the sheet first draws on is already the next one, so the
      // page it went full screen on is the one noted at the click (2026-12-18, review).
      await mount(where, '/', { transitions: false })
      await act(async () => { flushSync(() => { sheet.enterFullscreen(); go('/notes') }) })
      expect(sheet.isFullscreen, 'the sheet stayed full screen over the page the click moved to').toBe(false)
      expect(document.querySelector('.open-walnut-fullscreen-backdrop')).toBeNull()
    })

    it(`${where}: full screen and a change of the search made by one click keeps it`, async () => {
      await mount(where)
      await act(async () => { sheet.enterFullscreen(); go('/?bed=bean') })
      expect(sheet.isFullscreen).toBe(true)
    })
  }

  it('reads no page while it is not full screen: a move of the URL draws nothing in it', async () => {
    for (const where of ['page', 'home'] as const) {
      await mount(where)
      const before = draws
      await act(async () => go('/?bed=kale'))
      await act(async () => go('/notes'))
      await act(async () => go('/notes?row=2'))
      await act(async () => go('/'))
      expect(draws - before, `${where}: draws of a sheet that is not full screen, for four moves`).toBe(0)
      await act(async () => root!.unmount())
      root = undefined
    }
  })
})

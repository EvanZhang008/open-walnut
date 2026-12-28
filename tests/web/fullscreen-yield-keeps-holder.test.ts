/**
 * A yield that must keep an element on screen leaves the sheet that holds it full screen
 * (web/src/hooks/useFullscreen.tsx yieldFullscreen `keep`).
 *
 * 2026-12-27, the voice card's "Back to session" for a session opened inside a full-screen Board:
 * the yield dropped the Board's sheet, the panel closed the Board with it, the nested session
 * unmounted and its voice conversation ended. The sheet that holds the voice panel stays; a sheet
 * that does not hold it gives way as before, and so does every yield that keeps nothing.
 *
 * Mounted with React under linkedom, as tests/web/fullscreen-route-exit.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, Fragment } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/utils/interaction-timer', () => ({ traceInteraction: () => {} }))
vi.mock('../../web/src/hooks/useHidesHighlights', () => ({ useHidesHighlights: () => {} }))
vi.mock('../../web/src/hooks/usePanelKeyRouter', () => ({ keyTargetClaimsEscape: () => false }))
vi.mock('../../web/src/utils/escape-beep-guard', () => ({ escapeWasConsumedByOthers: () => false }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { useFullscreen, yieldFullscreen, FULLSCREEN_YIELD_EVENT } = await import('../../web/src/hooks/useFullscreen')
const { resetFullscreenOwner } = await import('../../web/src/hooks/fullscreen-owner')
const { RoutePathname } = await import('../../web/src/contexts/RoutePathname')

let root: Root | undefined
let sheet: ReturnType<typeof useFullscreen>

/** A panel with its Board full screen, a session opened from a card inside it, and a column beside it. */
function Page() {
  sheet = useFullscreen()
  return createElement(Fragment, null, sheet.FullscreenBackdrop,
    createElement('section', { className: `session-panel${sheet.fullscreenClass}` },
      createElement('div', { id: 'card-session' }, 'Sow the beans')),
    createElement('section', { id: 'column-beside' }, 'Plan the herb border'))
}

async function mount(): Promise<void> {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.document)
  vi.stubGlobal('CustomEvent', dom.window.CustomEvent)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) })
  resetFullscreenOwner()
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(RoutePathname, null, createElement(Page)))))
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  resetFullscreenOwner()
  vi.unstubAllGlobals()
})

describe('a yield that keeps an element', () => {
  it('leaves the sheet that holds it full screen, and still drops a sheet that does not', async () => {
    await mount()
    await act(async () => sheet.enterFullscreen())
    expect(sheet.isFullscreen).toBe(true)
    const inside = document.getElementById('card-session')!
    expect(inside.closest('.open-walnut-fullscreen'), 'the sheet holds the card\'s session').not.toBeNull()

    await act(async () => yieldFullscreen('voice-card-back', inside))
    expect(sheet.isFullscreen, 'dropping it would close the Board and unmount the session in it').toBe(true)

    // The voice panel stands beside the sheet, not in it: the sheet is what covers it, and gives way.
    await act(async () => yieldFullscreen('voice-card-back', document.getElementById('column-beside')))
    expect(sheet.isFullscreen).toBe(false)
  })

  it('a yield that keeps nothing drops every sheet, as before', async () => {
    await mount()
    await act(async () => sheet.enterFullscreen())
    await act(async () => yieldFullscreen('open-session'))
    expect(sheet.isFullscreen).toBe(false)
    await act(async () => sheet.enterFullscreen())
    await act(async () => yieldFullscreen('open-session', null))
    expect(sheet.isFullscreen).toBe(false)
  })

  it('the other listeners of the event still hear it (the Scratchpad gives way), told that a sheet was kept', async () => {
    await mount()
    await act(async () => sheet.enterFullscreen())
    const heard: Array<{ reason?: string; held?: boolean }> = []
    const listen = (e: Event) => { heard.push((e as CustomEvent<{ reason?: string; held?: boolean }>).detail) }
    window.addEventListener(FULLSCREEN_YIELD_EVENT, listen)
    await act(async () => yieldFullscreen('voice-card-back', document.getElementById('card-session')))
    await act(async () => yieldFullscreen('open-session'))
    window.removeEventListener(FULLSCREEN_YIELD_EVENT, listen)
    expect(heard).toEqual([{ reason: 'voice-card-back', held: true }, { reason: 'open-session', held: false }])
  })
})

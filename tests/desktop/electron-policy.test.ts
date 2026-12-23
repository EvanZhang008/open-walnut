/**
 * The plain rules of the Mac app on Chromium (desktop/electron/src/policy.ts). The link cases are
 * the ones of tests/desktop/link-policy-tests.swift, so the two apps send a link to the same place.
 */
import { describe, expect, it } from 'vitest'
import { isAgentReference, isAppOrigin, isOwnPage, isSameWindowTarget, linkVerdict, reloadDelay, usableBounds, windowColor, zoomStep, ZOOM_LEVELS } from '../../desktop/electron/src/policy.js'

const PORT = 3456
const at = (url: string, o: { click?: boolean; newWindow?: boolean; main?: boolean } = {}) =>
  linkVerdict({ url, isLinkClick: o.click ?? true, newWindow: o.newWindow ?? false, isMainFrame: o.main ?? true }, PORT)

describe('where a link goes', () => {
  it.each([
    ['http://localhost:3456/tasks/abc', {}, 'in-page'],
    ['http://127.0.0.1:3456/', {}, 'in-page'],
    ['http://localhost:5173/', {}, 'external'],
    ['https://example.com/docs', {}, 'external'],
    ['https://example.com/', { newWindow: true }, 'external'],
    ['http://localhost:5173/popout', { newWindow: true }, 'external'],
    ['http://localhost:3456/tasks', { newWindow: true }, 'app-window'],
    ['http://[::1]:3456/popout?view=session&id=abc', { newWindow: true }, 'app-window'],
    ['http://localhost.example.com:3456/popout', { newWindow: true }, 'external'],
    ['about:blank', { newWindow: true }, 'ignore'],
    ['', { newWindow: true }, 'ignore'],
    ['', {}, 'ignore'],
    ['data:text/html,test', { newWindow: true }, 'ignore'],
    ['blob:http://localhost:3456/abc', { newWindow: true }, 'ignore'],
    ['http://localhost:3456/settings', { click: false }, 'in-page'],
    ['https://cdn.example.com/embed', { click: false, main: false }, 'in-page'],
    ['vscode://file/x.ts', { click: false }, 'external'],
    ['mailto:a@b.co', {}, 'external'],
    ['http://localhost:8443/?folder=x', { main: false }, 'in-page'],
    ['https://example.com/', { main: false }, 'external'],
  ] as const)('%s %j: %s', (url, o, verdict) => { expect(at(url, o)).toBe(verdict) })

  it('takes the same session or task back to its open window, and nothing else', () => {
    const open = 'http://localhost:3456/popout?view=session&id=abc'
    expect(isSameWindowTarget(open, open + '&cwd=%2Fworkspace&host=local', PORT)).toBe(true)
    expect(isSameWindowTarget(open, 'http://localhost:3456/popout?view=session&id=other', PORT)).toBe(false)
    expect(isSameWindowTarget(open, 'http://localhost:3456/popout?view=note&id=abc', PORT)).toBe(false)
    expect(isSameWindowTarget(open, 'http://example.com:3456/popout?view=session&id=abc', PORT)).toBe(false)
    expect(isSameWindowTarget('http://localhost:3456/popout?view=file&path=a&line=1', 'http://localhost:3456/popout?view=file&path=a&line=2', PORT)).toBe(false)
  })

  it('knows an agent link and the console page by origin, port and frame', () => {
    expect(isAgentReference('http://localhost:3456/open-ref#token=abc', PORT)).toBe(true)
    expect(isAgentReference('http://localhost:5173/open-ref#token=abc', PORT)).toBe(false)
    expect(isOwnPage('http://localhost:3456/', true, PORT)).toBe(true)
    expect(isOwnPage('http://localhost:3456/', false, PORT)).toBe(false)
    expect(isOwnPage('http://localhost:5173/', true, PORT)).toBe(false)
    expect(isOwnPage('file:///x/loading.html', true, PORT)).toBe(false)
    expect(isAppOrigin('http://localhost/', PORT)).toBe(false)
  })
})

describe('the window', () => {
  it('takes only a colour from the page', () => {
    expect(windowColor(' #faf7f2 ')).toEqual([250, 247, 242])
    expect(windowColor('#fff')).toEqual([255, 255, 255])
    expect(windowColor('rgb(28, 26, 24)')).toEqual([28, 26, 24])
    for (const bad of ['', 'red; x', 'rgb(300, 0, 0)', 'var(--x)', '#12', null, 7]) expect(windowColor(bad)).toBeNull()
  })

  it('steps zoom along the ladder and stops at its ends', () => {
    expect(zoomStep(1, 1)).toBe(1.1)
    expect(zoomStep(1.0954451150103324, 1)).toBe(1.25)
    expect(zoomStep(ZOOM_LEVELS[0], -1)).toBe(0.5)
    expect(zoomStep(3, 1)).toBe(3)
  })

  it('opens where it was only while a screen still shows it', () => {
    const screens = [{ x: 0, y: 25, width: 1440, height: 875 }]
    const kept = { x: 100, y: 60, width: 1200, height: 800 }
    expect(usableBounds(kept, screens)).toEqual(kept)
    expect(usableBounds({ ...kept, x: 3000 }, screens)).toBeNull()
    expect(usableBounds({ ...kept, y: -900 }, screens)).toBeNull()
    expect(usableBounds({ ...kept, width: 10 }, screens)).toBeNull()
    for (const bad of [null, {}, { x: 'a' }]) expect(usableBounds(bad, screens)).toBeNull()
  })

  it('loads a dead page again at once, then slower, then stops', () => {
    expect([1, 2, 4, 5].map(reloadDelay)).toEqual([0, 2000, 6000, null])
  })
})

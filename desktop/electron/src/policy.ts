/**
 * The window's plain rules, with no Electron in them so a test can run them: where a link goes,
 * what the page may ask macOS for, how zoom steps, when a dead page is loaded again.
 * The link rules are the Mac app's (desktop/LinkPolicy.swift); tests/desktop/electron-policy.test.ts
 * runs both apps' cases.
 */

export type LinkVerdict = 'in-page' | 'app-window' | 'external' | 'ignore'

export interface LinkRequest {
  url: string
  /** The page itself asked to leave (a click, a script), not a parent frame setting a src. */
  isLinkClick: boolean
  /** `target="_blank"` or `window.open`. */
  newWindow: boolean
  isMainFrame: boolean
}

const IN_PAGE = new Set(['http:', 'https:', 'about:', 'blob:', 'data:', 'javascript:'])
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function parse(url: string): URL | null {
  try { return new URL(url) } catch { return null }
}

const isWeb = (u: URL): boolean => u.protocol === 'http:' || u.protocol === 'https:'

/** A site on this machine, whatever its port. */
export function isLoopback(url: string): boolean {
  const u = parse(url)
  return !!u && isWeb(u) && LOOPBACK.has(u.hostname.toLowerCase())
}

/** The console's own origin: this machine AND the console's port. `localhost:5173` is another site. */
export function isAppOrigin(url: string, port: number): boolean {
  const u = parse(url)
  if (!u || !isLoopback(url)) return false
  return Number(u.port || (u.protocol === 'https:' ? 443 : 80)) === port
}

export function linkVerdict(r: LinkRequest, port: number): LinkVerdict {
  const u = parse(r.url)
  if (!u) return 'ignore'
  if (!IN_PAGE.has(u.protocol)) return 'external'
  if (r.newWindow) {
    if (isAppOrigin(r.url, port)) return 'app-window'
    return isWeb(u) ? 'external' : 'ignore'
  }
  if (!r.isLinkClick || !isWeb(u)) return 'in-page'
  if (r.isMainFrame) return isAppOrigin(r.url, port) ? 'in-page' : 'external'
  return isLoopback(r.url) ? 'in-page' : 'external'
}

/** A second "Open in new window" of the same session or task brings its window forward. */
export function isSameWindowTarget(current: string, wanted: string, port: number): boolean {
  const a = parse(current)
  const b = parse(wanted)
  if (!a || !b) return false
  if (isAppOrigin(current, port) && isAppOrigin(wanted, port) && a.pathname === '/popout' && b.pathname === '/popout') {
    const view = a.searchParams.get('view')
    const id = a.searchParams.get('id')
    if ((view === 'session' || view === 'task') && id && view === b.searchParams.get('view')) return id === b.searchParams.get('id')
  }
  return a.href === b.href
}

export function isAgentReference(url: string, port: number): boolean {
  return isAppOrigin(url, port) && parse(url)?.pathname === '/open-ref'
}

/** The console's page: its main frame, on its own origin. Never a frame inside it. */
export function isOwnPage(url: string, isMainFrame: boolean, port: number): boolean {
  return isMainFrame && isAppOrigin(url, port)
}

/** A `--bg` the page reports as red, green and blue, when it is a colour a window can take. */
export function windowColor(css: unknown): [number, number, number] | null {
  const s = typeof css === 'string' ? css.trim() : ''
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)?.[1]
  if (hex) {
    const six = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
    return [0, 2, 4].map((i) => parseInt(six.slice(i, i + 2), 16)) as [number, number, number]
  }
  const rgb = /^rgb\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})\s*\)$/.exec(s)?.slice(1).map(Number)
  return rgb?.every((n) => n <= 255) ? rgb as [number, number, number] : null
}

export const ZOOM_LEVELS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]

/** One step from the level nearest `current`. */
export function zoomStep(current: number, step: number): number {
  let at = 0
  ZOOM_LEVELS.forEach((z, i) => { if (Math.abs(z - current) < Math.abs(ZOOM_LEVELS[at] - current)) at = i })
  return ZOOM_LEVELS[Math.min(Math.max(at + step, 0), ZOOM_LEVELS.length - 1)]
}

export interface Rect { x: number; y: number; width: number; height: number }

/** The kept window place, only while a screen still shows enough of it to grab. */
export function usableBounds(kept: unknown, screens: Rect[]): Rect | null {
  const r = kept as Rect | null
  if (!r || ![r.x, r.y, r.width, r.height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  if (r.width < 400 || r.height < 300) return null
  const seen = screens.some((s) => {
    const w = Math.min(r.x + r.width, s.x + s.width) - Math.max(r.x, s.x)
    return w >= 120 && r.y >= s.y && r.y <= s.y + s.height - 40
  })
  return seen ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
}

/** How long to wait before a page whose process died is loaded again; null: stop, and say so. */
export function reloadDelay(deathsLately: number): number | null {
  return deathsLately <= 1 ? 0 : deathsLately <= 4 ? 2000 * (deathsLately - 1) : null
}

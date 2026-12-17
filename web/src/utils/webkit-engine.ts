/** WebKit itself (Safari, the Mac app's WKWebView), not a Chromium browser that also names AppleWebKit. */
export function isWebKitEngine(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /AppleWebKit/.test(ua) && !/Chrome|Chromium|CriOS|Edg|Android/.test(ua);
}

/** Drawn by WebKit, whatever the browser's brand: the above, plus the iPhone and iPad browsers
 *  that name another brand (Chrome, Edge and Firefox there all draw with WebKit). */
export function isWebKitRendering(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /AppleWebKit/.test(ua) && (/CriOS|EdgiOS|FxiOS/.test(ua) || isWebKitEngine(ua));
}

/**
 * WebKit on a Mac desktop (the Mac app, Safari on a Mac), not an iPhone or an iPad: an iPad names
 * Macintosh too, but has touch points.
 */
export function isMacDesktopWebKit(
  ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  touchPoints: number = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints ?? 0,
): boolean {
  return isWebKitEngine(ua) && /Macintosh/.test(ua) && touchPoints === 0;
}

export type RenderingEngine = 'webkit' | 'blink' | 'gecko';

/**
 * What draws this page: WebKit (the Mac app, Safari, every iPhone and iPad browser), Blink (Chrome,
 * Edge and other Chromium browsers) or Gecko (Firefox). The speed budgets' line names it
 * (browser-logger.ts): `client: "browser"` alone hid whether a slow window was Chrome or Safari.
 */
export function renderingEngine(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): RenderingEngine | undefined {
  if (isWebKitRendering(ua)) return 'webkit';
  if (/AppleWebKit/.test(ua)) return 'blink';
  if (/Gecko\/\d/.test(ua) && /Firefox\//.test(ua)) return 'gecko';
  return undefined;
}

/** The root element's attribute that names the engine: a stylesheet reads it as `html[data-rendering-engine='blink']`. */
export const ENGINE_ATTR = 'data-rendering-engine';

/**
 * Names the engine on the root element, before the app mounts, for the rules that differ by engine
 * (working-pulse.css: a task link's working dot is masked by an image in Blink and animates its
 * color everywhere else). Set once and before anything is drawn, so no element is drawn one way
 * and then the other. A user agent that names no engine leaves the root unnamed, and such a rule
 * does not apply: the page keeps what every engine runs.
 */
export function installEngineMark(
  root: Pick<Element, 'setAttribute'> | undefined = typeof document === 'undefined' ? undefined : document.documentElement,
  ua?: string,
): void {
  const engine = ua === undefined ? renderingEngine() : renderingEngine(ua);
  if (root && engine) root.setAttribute(ENGINE_ATTR, engine);
}

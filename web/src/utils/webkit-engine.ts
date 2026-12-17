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
 * What draws this page, by its user agent's word: WebKit (the Mac app, Safari, every iPhone and
 * iPad browser), Blink (Chrome, Edge and other Chromium browsers) or Gecko (Firefox). The speed
 * budgets' line names it (browser-logger.ts): `client: "browser"` alone hid whether a slow window
 * was Chrome or Safari. It is a label for a log line: "blink" here means a user agent that names
 * AppleWebKit and none of WebKit's own marks, so a Safari whose user agent was set to Chrome's
 * reads blink. What a stylesheet may rely on is engineMark below, which asks the page as well.
 */
export function renderingEngine(ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): RenderingEngine | undefined {
  if (isWebKitRendering(ua)) return 'webkit';
  if (/AppleWebKit/.test(ua)) return 'blink';
  if (/Gecko\/\d/.test(ua) && /Firefox\//.test(ua)) return 'gecko';
  return undefined;
}

/** The parts of a page's global scope that only Blink fills in. */
export interface BlinkScope { navigator?: unknown; chrome?: unknown }

/**
 * Something on the page that only Blink puts there, whatever the user agent says. Either of two:
 *   navigator.userAgentData  the client hints object. Only Chromium ships it, and only in a
 *                            secure context (https, localhost): plain http to another host has none.
 *   window.chrome            Chrome's own object, on any origin. A Chromium without Chrome's
 *                            layer (a headless shell) can lack it.
 * Either counts, because each alone can miss a Chromium. A Chromium page with neither is not
 * called Blink and keeps every engine's rule. WebKit has neither: the browser guard reads both
 * signs in each engine it runs (tests/e2e/browser/working-dots-idle.spec.ts).
 */
export function hasBlinkSign(scope: BlinkScope = globalThis as BlinkScope): boolean {
  const nav = scope.navigator as { userAgentData?: unknown } | undefined;
  return (nav != null && nav.userAgentData != null) || scope.chrome != null;
}

/**
 * The engine a stylesheet may rely on, for the root element's name. "blink" switches on a rule
 * that must not reach WebKit (working-pulse.css), so it takes both the user agent's word for
 * Chromium and a sign of Blink on the page: a WebKit whose user agent says Chrome (Safari's
 * Develop menu, a browser that borrows Chrome's string) has no such sign and gets no name.
 * "webkit" and "gecko" are the user agent's word alone. No name means not known.
 * The log line's engine (renderingEngine) is left as it was, so readings stay grouped as they
 * were: on such a page it says blink while the root has no name.
 */
export function engineMark(
  ua: string = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  scope: BlinkScope = globalThis as BlinkScope,
): RenderingEngine | undefined {
  const engine = renderingEngine(ua);
  if (engine !== 'blink') return engine;
  return /(?:Chrome|Chromium|HeadlessChrome)\/\d/.test(ua) && hasBlinkSign(scope) ? 'blink' : undefined;
}

/** The root element's attribute that names the engine: a stylesheet reads it as `html[data-rendering-engine='blink']`. */
export const ENGINE_ATTR = 'data-rendering-engine';

/**
 * Names the engine on the root element, before the app mounts, for the rules that differ by engine
 * (working-pulse.css: a task link's working dot is masked by an image in Blink and animates its
 * color everywhere else). Set once and before anything is drawn, so no element is drawn one way
 * and then the other. Every way this can fail (no engine known, a Chromium user agent on a page
 * with no sign of Blink, a reader that throws) leaves the root unnamed, and such a rule does not
 * apply: the page keeps what every engine runs, and the app mounts all the same.
 */
export function installEngineMark(
  root: Pick<Element, 'setAttribute'> | undefined = typeof document === 'undefined' ? undefined : document.documentElement,
  ua?: string,
  scope?: BlinkScope,
): void {
  try {
    const engine = engineMark(ua, scope);
    if (root && engine) root.setAttribute(ENGINE_ATTR, engine);
  } catch { /* unnamed */ }
}

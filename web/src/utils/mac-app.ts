/**
 * Is this page running in the Mac app? Its WKWebView (desktop/main.swift) carries Walnut's own
 * message handlers, and a browser never has any of them. The ONE check every surface reads: the
 * keyboard hints, the input latency monitor, the installed-app update and the mail attachment saver.
 */

import { renderingEngine } from './webkit-engine';

/** Older app builds carry only some of these, so any one of them is the app. */
const APP_HANDLERS = ['walnutChrome', 'walnutClipboard', 'walnutUpdate'] as const;

/** The web view's message handlers, when there are any. */
export function macAppHandlers(w: Window = window): Record<string, unknown> | undefined {
  return (w as Window & { webkit?: { messageHandlers?: Record<string, unknown> } }).webkit?.messageHandlers;
}

export function inMacApp(w: Window = window): boolean {
  const handlers = macAppHandlers(w);
  return !!handlers && APP_HANDLERS.some((name) => name in handlers);
}

/** The version tried beside the installed Walnut.app (desktop/electron): what is about that app's
 *  own update or restart is not about this window. */
export function inPreviewMacApp(w: Window = window): boolean {
  return 'walnutPreview' in (macAppHandlers(w) ?? {});
}

export type MacShell = 'swift' | 'electron-preview' | 'electron';

/** Which Mac app draws this page, for the log lines alone: the Swift one, the Electron one tried
 *  beside it, or the Electron one in its place. Undefined in a browser. */
export function macShell(w: Window = window): MacShell | undefined {
  if (!inMacApp(w)) return undefined;
  if (inPreviewMacApp(w)) return 'electron-preview';
  return renderingEngine(w.navigator?.userAgent) === 'blink' ? 'electron' : 'swift';
}

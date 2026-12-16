/** Which browser's install steps a page shows (ExtensionInstall.tsx), from its user agent. */
export type ExtBrowser = 'chrome' | 'firefox' | 'safari';

/**
 * Firefox, else Safari while the experiment `safari_extension` is on (`safari`), else Chrome's
 * steps (Chrome, Edge, Brave, Arc), as before. Every Chromium browser on a Mac also says "Safari/"
 * in its user agent, so Safari is the one that names none of them.
 */
export function detectBrowser(safari = false, ua: string = globalThis.navigator?.userAgent ?? ''): ExtBrowser {
  if (/Firefox\//.test(ua)) return 'firefox';
  if (safari && /Safari\//.test(ua) && !/(Chrome|Chromium|CriOS|Edg|OPR)\//.test(ua)) return 'safari';
  return 'chrome';
}

/**
 * The speed budgets' line names the engine that draws the page (web/src/utils/webkit-engine.ts):
 * the Mac app and Safari are WebKit, Chrome is Blink. `client: "browser"` alone did not say which.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ENGINE_ATTR, engineMark, hasBlinkSign, installEngineMark, renderingEngine, type BlinkScope } from '../../web/src/utils/webkit-engine';

const UA = {
  macApp: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
  // What the browser specs run in (Playwright's Chromium, headless, and its WebKit as Desktop Safari), and a desktop shell built on Chromium.
  headlessChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/145.0.0.0 Safari/537.36',
  playwrightWebKit: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  electron: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Walnut/1.0.0 Chrome/130.0.0.0 Electron/33.0.0 Safari/537.36',
  // More Chromium browsers.
  opera: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0',
  androidWebView: 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  // More WebKit browsers.
  iphoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/131.0.2903.68 Mobile/15E148 Safari/605.1.15',
  iphoneOpera: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 OPT/5.0 Mobile/15E148 Safari/604.1',
  iphoneGoogleApp: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/340.0.0 Mobile/15E148 Safari/604.1',
  gnomeWeb: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  playwrightWebKitLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
};

// Not Blink, with a user agent that says Chrome or reads as one (the second review round's cases,
// 2026-12-17). The first is what Safari sends with Develop > User Agent set to Chrome: Chrome's own
// string, letter for letter.
const NOT_BLINK = {
  safariDevelopMenuChrome: UA.chrome,
  webKitWithChromeToken: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/605.1.15',
  androidStockWebKit: 'Mozilla/5.0 (Linux; U; Android 4.0.3; en-us) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30',
  edgeHtml: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.19041',
};

// What a page's global scope holds: Blink's two signs, each alone and both, and a page with neither
// (WebKit, Gecko, and a Chromium headless shell over plain http to another host).
const SCOPE = {
  clientHints: { navigator: { userAgentData: { brands: [], mobile: false, platform: 'macOS' } } },
  chromeObject: { navigator: {}, chrome: { runtime: {} } },
  both: { navigator: { userAgentData: { brands: [] } }, chrome: {} },
  neither: { navigator: { userAgent: 'x' } },
  empty: {},
} satisfies Record<string, BlinkScope>;

describe('the engine that draws the page, from its user agent', () => {
  it('the Mac app, Safari and every iPhone browser are WebKit', () => {
    for (const ua of [UA.macApp, UA.safari, UA.iphoneSafari, UA.iphoneChrome, UA.iphoneFirefox, UA.iphoneEdge, UA.iphoneOpera, UA.iphoneGoogleApp, UA.gnomeWeb, UA.playwrightWebKit, UA.playwrightWebKitLinux]) expect(renderingEngine(ua), ua).toBe('webkit');
  });
  it('Chrome, Edge and Chrome on Android are Blink', () => {
    for (const ua of [UA.chrome, UA.edge, UA.android, UA.headlessChrome, UA.electron, UA.opera, UA.androidWebView, UA.samsung]) expect(renderingEngine(ua), ua).toBe('blink');
  });
  // The log line's label is the user agent's word and stays so: the speed readings are grouped by
  // it. A WebKit that sends Chrome's string is logged as blink, as it always was; the root element's
  // name (below) is the one that asks the page too.
  it('labels by the user agent alone, whatever the page holds', () => {
    for (const ua of Object.values(NOT_BLINK)) expect(renderingEngine(ua), ua).toBe('blink');
  });
  it('Firefox on a desktop is Gecko, and an agent that names none of them has no engine', () => {
    expect(renderingEngine(UA.firefox)).toBe('gecko');
    expect(renderingEngine(UA.firefoxAndroid)).toBe('gecko');
    expect(renderingEngine('curl/8.7.1')).toBeUndefined();
    expect(renderingEngine('')).toBeUndefined();
  });
});

// A rule that differs by engine reads the engine from the root element (working-pulse.css gives
// Blink alone the masked dot, and that mask must not reach WebKit). So the root is named blink only
// where the user agent says Chromium and the page itself shows a sign of Blink; every doubt leaves
// the root unnamed, which keeps the rule every engine runs.
describe('the engine named on the root element', () => {
  const ROOT = path.resolve(__dirname, '../..');
  const rootOf = () => { const set: Array<[string, string]> = []; return { set, setAttribute: (k: string, v: string) => { set.push([k, v]); } }; };
  const named = (ua: string, scope: BlinkScope) => { const root = rootOf(); installEngineMark(root, ua, scope); return root.set; };
  const CHROMIUM = ['chrome', 'edge', 'android', 'headlessChrome', 'electron', 'opera', 'androidWebView', 'samsung'] as const;
  const WEBKIT = ['macApp', 'safari', 'playwrightWebKit', 'playwrightWebKitLinux', 'gnomeWeb', 'iphoneSafari', 'iphoneChrome', 'iphoneFirefox', 'iphoneEdge', 'iphoneOpera', 'iphoneGoogleApp'] as const;

  it('a sign of Blink is the client hints object or the chrome object, and nothing else', () => {
    expect(hasBlinkSign(SCOPE.clientHints)).toBe(true);
    expect(hasBlinkSign(SCOPE.chromeObject)).toBe(true);
    expect(hasBlinkSign(SCOPE.both)).toBe(true);
    expect(hasBlinkSign(SCOPE.neither)).toBe(false);
    expect(hasBlinkSign(SCOPE.empty)).toBe(false);
    // A name that is there and holds nothing is no sign.
    expect(hasBlinkSign({ navigator: { userAgentData: undefined }, chrome: undefined })).toBe(false);
    expect(hasBlinkSign({ navigator: { userAgentData: null }, chrome: null })).toBe(false);
  });

  it.each(CHROMIUM)('%s with a sign of Blink on the page is named blink', (agent) => {
    for (const scope of [SCOPE.clientHints, SCOPE.chromeObject, SCOPE.both]) expect(named(UA[agent], scope), JSON.stringify(scope)).toEqual([[ENGINE_ATTR, 'blink']]);
  });

  // A Chromium over plain http to another host has no client hints, and a headless shell has no
  // chrome object: with neither the page is not called Blink, and keeps every engine's rule.
  it.each(CHROMIUM)('%s with no sign of Blink on the page is left unnamed', (agent) => {
    for (const scope of [SCOPE.neither, SCOPE.empty]) expect(named(UA[agent], scope), JSON.stringify(scope)).toEqual([]);
  });

  // The must-fix of the second review round: these are WebKit (or older engines) whose user agent
  // says Chrome or reads as one. None has a sign of Blink, so none is named blink.
  it.each(Object.keys(NOT_BLINK) as Array<keyof typeof NOT_BLINK>)('%s, an engine that is not Blink, is not named blink', (agent) => {
    for (const scope of [SCOPE.neither, SCOPE.empty]) {
      expect(engineMark(NOT_BLINK[agent], scope), JSON.stringify(scope)).toBeUndefined();
      expect(named(NOT_BLINK[agent], scope), JSON.stringify(scope)).toEqual([]);
    }
  });

  // A sign alone is not enough either: the user agent has to say Chromium (a page script can make
  // a chrome object; an Android stock browser's user agent reads as Blink to the log's reader).
  it('a sign of Blink under a user agent that does not say Chromium names no Blink', () => {
    expect(named(NOT_BLINK.androidStockWebKit, SCOPE.both)).toEqual([]);
    expect(named('curl/8.7.1', SCOPE.both)).toEqual([]);
    expect(named('', SCOPE.both)).toEqual([]);
    for (const agent of WEBKIT) expect(named(UA[agent], SCOPE.both), agent).toEqual([[ENGINE_ATTR, 'webkit']]);
    expect(named(UA.firefox, SCOPE.both)).toEqual([[ENGINE_ATTR, 'gecko']]);
  });

  it.each(WEBKIT)('%s is named webkit', (agent) => {
    for (const scope of [SCOPE.neither, SCOPE.empty]) expect(named(UA[agent], scope)).toEqual([[ENGINE_ATTR, 'webkit']]);
  });

  it('Firefox is named gecko, and a user agent that names no engine leaves the root unnamed', () => {
    expect(named(UA.firefox, SCOPE.neither)).toEqual([[ENGINE_ATTR, 'gecko']]);
    expect(named(UA.firefoxAndroid, SCOPE.neither)).toEqual([[ENGINE_ATTR, 'gecko']]);
    for (const ua of ['curl/8.7.1', '']) for (const scope of Object.values(SCOPE)) expect(named(ua, scope), ua).toEqual([]);
  });

  // bootApp calls it before it makes the app's root: were it to throw, the app would not mount.
  it('never throws: a root or a page that cannot be read leaves the root unnamed', () => {
    const throwing = { setAttribute: () => { throw new Error('no attribute for you'); } };
    expect(() => installEngineMark(throwing, UA.chrome, SCOPE.both)).not.toThrow();
    const scope = Object.defineProperty({}, 'navigator', { get() { throw new Error('no navigator for you'); } }) as BlinkScope;
    const root = rootOf();
    expect(() => installEngineMark(root, UA.chrome, scope)).not.toThrow();
    expect(root.set).toEqual([]);
    expect(() => installEngineMark(undefined, UA.chrome, SCOPE.both)).not.toThrow();
  });

  it('is the attribute the stylesheet reads, and is set before the app mounts', () => {
    expect(ENGINE_ATTR).toBe('data-rendering-engine');
    const pulse = fs.readFileSync(path.join(ROOT, 'web/src/styles/working-pulse.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(pulse).toContain(`html[${ENGINE_ATTR}='blink'] `);
    // bootApp installs it before it makes the app's root: nothing the app draws comes before the name.
    // With no arguments: the page's own user agent and its own global scope.
    const main = fs.readFileSync(path.join(ROOT, 'web/src/main.tsx'), 'utf8');
    const boot = main.slice(main.indexOf('function bootApp('));
    const installed = boot.indexOf('installEngineMark();');
    expect(installed).toBeGreaterThan(0);
    expect(installed).toBeLessThan(boot.indexOf('createRoot('));
  });
});

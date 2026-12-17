/**
 * The speed budgets' line names the engine that draws the page (web/src/utils/webkit-engine.ts):
 * the Mac app and Safari are WebKit, Chrome is Blink. `client: "browser"` alone did not say which.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ENGINE_ATTR, installEngineMark, renderingEngine } from '../../web/src/utils/webkit-engine';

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
};

describe('the engine that draws the page, from its user agent', () => {
  it('the Mac app, Safari and every iPhone browser are WebKit', () => {
    for (const ua of [UA.macApp, UA.safari, UA.iphoneSafari, UA.iphoneChrome, UA.iphoneFirefox]) expect(renderingEngine(ua), ua).toBe('webkit');
  });
  it('Chrome, Edge and Chrome on Android are Blink', () => {
    for (const ua of [UA.chrome, UA.edge, UA.android]) expect(renderingEngine(ua), ua).toBe('blink');
  });
  it('Firefox on a desktop is Gecko, and an agent that names none of them has no engine', () => {
    expect(renderingEngine(UA.firefox)).toBe('gecko');
    expect(renderingEngine('curl/8.7.1')).toBeUndefined();
    expect(renderingEngine('')).toBeUndefined();
  });
});

// A rule that differs by engine reads the engine from the root element (working-pulse.css gives
// Blink alone the masked dot). The name is the one the speed budgets' line carries, so a page the
// logs call Blink is the page that gets Blink's rule, and no other.
describe('the engine named on the root element', () => {
  const ROOT = path.resolve(__dirname, '../..');
  const rootOf = () => { const set: Array<[string, string]> = []; return { set, setAttribute: (k: string, v: string) => { set.push([k, v]); } }; };

  it.each<[keyof typeof UA, string]>([
    ['chrome', 'blink'], ['edge', 'blink'], ['android', 'blink'], ['headlessChrome', 'blink'], ['electron', 'blink'],
    ['macApp', 'webkit'], ['safari', 'webkit'], ['playwrightWebKit', 'webkit'], ['iphoneSafari', 'webkit'], ['iphoneChrome', 'webkit'], ['iphoneFirefox', 'webkit'],
    ['firefox', 'gecko'],
  ])('%s is named %s', (agent, engine) => {
    const root = rootOf();
    installEngineMark(root, UA[agent]);
    expect(root.set).toEqual([[ENGINE_ATTR, engine]]);
  });

  it('a user agent that names no engine leaves the root unnamed', () => {
    for (const ua of ['curl/8.7.1', '']) {
      const root = rootOf();
      installEngineMark(root, ua);
      expect(root.set, ua).toEqual([]);
    }
  });

  it('is the attribute the stylesheet reads, and is set before the app mounts', () => {
    expect(ENGINE_ATTR).toBe('data-rendering-engine');
    const pulse = fs.readFileSync(path.join(ROOT, 'web/src/styles/working-pulse.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(pulse).toContain(`html[${ENGINE_ATTR}='blink'] `);
    // bootApp installs it before it makes the app's root: nothing the app draws comes before the name.
    const main = fs.readFileSync(path.join(ROOT, 'web/src/main.tsx'), 'utf8');
    const boot = main.slice(main.indexOf('function bootApp('));
    const installed = boot.indexOf('installEngineMark();');
    expect(installed).toBeGreaterThan(0);
    expect(installed).toBeLessThan(boot.indexOf('createRoot('));
  });
});

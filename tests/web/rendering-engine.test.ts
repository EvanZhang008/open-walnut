/**
 * The speed budgets' line names the engine that draws the page (web/src/utils/webkit-engine.ts):
 * the Mac app and Safari are WebKit, Chrome is Blink. `client: "browser"` alone did not say which.
 */
import { describe, expect, it } from 'vitest';
import { renderingEngine } from '../../web/src/utils/webkit-engine';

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

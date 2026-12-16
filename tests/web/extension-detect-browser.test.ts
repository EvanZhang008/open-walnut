/**
 * Which install steps a page shows (web/src/components/passwords/ext-browser.ts): Safari's only with
 * the experiment safari_extension on, and never for a Chromium browser, which on a Mac also says
 * "Safari/" in its user agent. Real user agent strings of each browser (public formats).
 */
import { describe, expect, it } from 'vitest'
import { detectBrowser } from '../../web/src/components/passwords/ext-browser'

const UA = {
  safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  opera: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0',
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
}

describe('detectBrowser', () => {
  it('Safari gets its own steps only while the experiment is on', () => {
    expect(detectBrowser(true, UA.safari)).toBe('safari')
    expect(detectBrowser(false, UA.safari)).toBe('chrome')
  })
  it('a Chromium browser is never Safari, though its user agent says Safari/', () => {
    for (const ua of [UA.chrome, UA.edge, UA.opera]) expect(detectBrowser(true, ua)).toBe('chrome')
  })
  it('Firefox is Firefox either way', () => {
    expect(detectBrowser(true, UA.firefox)).toBe('firefox')
    expect(detectBrowser(false, UA.firefox)).toBe('firefox')
  })
})

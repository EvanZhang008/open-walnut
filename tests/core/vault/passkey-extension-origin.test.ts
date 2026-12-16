/**
 * The pages a passkey confirm key may be made and used on (core/vault/passkey-confirm-keys.ts
 * extensionOrigin): an extension page of Chrome, Firefox or Safari, never a web site. 2026-12-16:
 * Safari's pages (safari-web-extension://) were left out, so Touch ID confirm keys from the Safari
 * extension would have been refused.
 */
import { describe, expect, it } from 'vitest'
import { extensionOrigin } from '../../../src/core/vault/passkey-confirm-keys'

describe('extensionOrigin', () => {
  it('takes the extension page of each browser the extension ships for', () => {
    expect(extensionOrigin('chrome-extension://ngkloakmnoagffcjhgkjkkmdnomkphgn')).toBe(true)
    expect(extensionOrigin('moz-extension://6f1e2d3c-4b5a-4968-8776-655443322110')).toBe(true)
    expect(extensionOrigin('safari-web-extension://6A66E6D7-00BC-4143-98E5-EFA84FE9B53B')).toBe(true)
  })
  it('never a web site, a path, or a look-alike scheme', () => {
    for (const o of ['https://example.test', 'safari-web-extension://abc/popup.html', 'safari-extension://abc', 'http://chrome-extension.example.test', '', 42]) {
      expect(extensionOrigin(o)).toBe(false)
    }
  })
})

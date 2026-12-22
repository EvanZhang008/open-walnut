/**
 * threads-pane-press-draws.spec.ts in WEBKIT, the engine of the Mac app (a WKWebView). Its own
 * file because a WebKit pin only holds at the top level of a spec file. What is counted and why:
 * threads-pane-press-page.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { definePanePressDraws } from './threads-pane-press-page'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

definePanePressDraws()

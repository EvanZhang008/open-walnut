/**
 * A walk of a chat page (the two switches of Settings flipped, the page left and come back to, a
 * passage selected): at rest after every step the page holds few state updates React has not
 * rendered, and the chat shows what the switches say. In WebKit (the Mac app's engine), in
 * whichever project runs it: CI runs its Chromium projects only, and launches WebKit for the
 * `*.webkit.spec.ts` specs. What it holds and why: tests/e2e/browser/page-held-at-rest.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { defineHeldAtRestWalk } from './page-held-at-rest'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

// Twenty: a step takes WebKit longer than Chromium here.
defineHeldAtRestWalk({ steps: 20, seed: 20261223 })

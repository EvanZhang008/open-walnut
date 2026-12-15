/**
 * The forced-layout guard of a page switch, Home > Org and Org > Home, in WebKit (the Mac app's
 * engine), in whichever project runs it: CI runs its Chromium projects only, and launches WebKit for
 * the `*.webkit.spec.ts` specs. What it counts and why: tests/e2e/browser/home-to-org-commit-reads.ts.
 */
import { devices, expect, test } from '@playwright/test'
import { defineCommitReadsTest } from './home-to-org-commit-reads'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

defineCommitReadsTest()

/**
 * The quick bar closed in the middle of a take (Cmd-Enter opens a chat and closes it): nothing is
 * sent and nothing records out of sight. Shared by quick-bar.spec.ts (Chromium) and
 * quick-bar-voice.webkit.spec.ts (the Mac app's engine), whose specs set up the synthetic mic.
 */
import { expect, test } from '@playwright/test'
import { bar, box, DRAFT, KEY, openApp, pinFlag, stubAll } from './quick-bar-helpers'

export function registerQuickBarCloseScenarios(): void {
  test('Cmd-Enter while the last words are still being written out opens the chat and sends nothing: they wait in the bar', async ({ page }) => {
    // 2026-12-16 review: the take's late words started the two-second count in a bar already gone.
    await pinFlag(page, true)
    const sends = await stubAll(page, { finalDelayMs: 1_500 })
    await openApp(page)
    await page.keyboard.press(KEY)
    await expect(bar(page)).toHaveAttribute('data-recording', 'true', { timeout: 10_000 })
    await expect(box(page)).toHaveValue(DRAFT, { timeout: 15_000 })
    // The key ends the take; its words are still being written out when Cmd-Enter comes.
    await page.keyboard.press(KEY)
    await box(page).press('Meta+Enter')
    await expect(bar(page)).toBeHidden()
    await page.waitForTimeout(4_500)
    expect(sends.bodies).toHaveLength(0)
    await expect(page.locator('.qb-count')).toHaveCount(0)
  })

  test('the bar closed while the microphone is still opening: it never opens behind it', async ({ page }) => {
    // 2026-12-16 review: Cmd-Enter while the mic was opening left it recording out of sight.
    await pinFlag(page, true)
    const sends = await stubAll(page)
    await openApp(page)
    // The browser answers the mic's request only when the test says so; every stream it gives is kept.
    // Patched on the loaded page, after every init script (the synthetic mic's): in macOS WebKit a patch from an init script was never called.
    await page.evaluate(() => {
      const w = window as unknown as { __qbMicRelease?: () => void; __qbStreams: MediaStream[] }
      w.__qbStreams = []
      const md = navigator.mediaDevices
      const real = md.getUserMedia.bind(md)
      const held = async (c?: MediaStreamConstraints): Promise<MediaStream> => {
        await new Promise<void>((resolve) => { w.__qbMicRelease = resolve })
        const stream = await real(c)
        w.__qbStreams.push(stream)
        return stream
      }
      // On the prototype as well as the instance, as fake-mic.ts does.
      Object.defineProperty(MediaDevices.prototype, 'getUserMedia', { value: held, configurable: true, writable: true })
      Object.defineProperty(md, 'getUserMedia', { value: held, configurable: true, writable: true })
    })
    await page.keyboard.press(KEY)
    await expect(bar(page)).toHaveAttribute('data-recording', 'true', { timeout: 10_000 })
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __qbMicRelease?: unknown }).__qbMicRelease)).toBe('function')
    await box(page).press('Meta+Enter')
    await expect(bar(page)).toBeHidden()
    await page.evaluate(() => (window as unknown as { __qbMicRelease: () => void }).__qbMicRelease())
    // The late answer is closed at once: no track of it stays live.
    await expect.poll(() => page.evaluate(() => {
      const streams = (window as unknown as { __qbStreams: MediaStream[] }).__qbStreams
      return { streams: streams.length, live: streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length }
    })).toEqual({ streams: 1, live: 0 })
    await page.waitForTimeout(2_600)
    expect(sends.bodies).toHaveLength(0)
    // Still only that one stream, ended: nothing asked for the mic again behind the closed bar.
    expect(await page.evaluate(() => {
      const streams = (window as unknown as { __qbStreams: MediaStream[] }).__qbStreams
      return { streams: streams.length, live: streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length }
    })).toEqual({ streams: 1, live: 0 })
  })
}

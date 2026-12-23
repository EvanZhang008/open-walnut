/** Which Mac app draws the page, as every log line of it says (web/src/utils/mac-app.ts, browser-logger.ts). */
import { describe, expect, it } from 'vitest'
import { macShell } from '../../web/src/utils/mac-app'

const WEBKIT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'
const CHROMIUM = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
const page = (userAgent: string, ...handlers: string[]): Window => ({
  navigator: { userAgent },
  ...(handlers.length ? { webkit: { messageHandlers: Object.fromEntries(handlers.map((h) => [h, {}])) } } : {}),
}) as unknown as Window

describe('macShell', () => {
  it('tells the Swift app, the Electron one beside it and the Electron one in its place apart', () => {
    expect(macShell(page(WEBKIT, 'walnutChrome', 'walnutClipboard', 'walnutUpdate'))).toBe('swift')
    expect(macShell(page(CHROMIUM, 'walnutChrome', 'walnutClipboard', 'walnutPreview'))).toBe('electron-preview')
    expect(macShell(page(CHROMIUM, 'walnutChrome', 'walnutClipboard', 'walnutUpdate'))).toBe('electron')
  })
  it('names none in a browser', () => {
    expect(macShell(page(CHROMIUM))).toBeUndefined()
    expect(macShell(page(WEBKIT))).toBeUndefined()
  })
})

/**
 * The connect page keeps asking for the extension (web/src/components/passwords/ask-for-extension.ts).
 * 2026-12-22, Safari: it stopped after 20 s, and an extension that answered later was never found.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ASK_FAST_TICKS, ASK_SLOW_EVERY, ASK_TICK_MS, MISSING_AFTER_TICKS, askForExtension } from '../../web/src/components/passwords/ask-for-extension'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('the connect page asks for the extension until one answers', () => {
  it('asks at once, every tick for 20 s, then every 2 s, for as long as it waits', () => {
    const hello = vi.fn()
    const missing = vi.fn()
    const stop = askForExtension(hello, () => true, missing)
    expect(hello).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(ASK_TICK_MS * (MISSING_AFTER_TICKS - 1))
    expect(missing).not.toHaveBeenCalled()
    vi.advanceTimersByTime(ASK_TICK_MS)
    expect(missing).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(ASK_TICK_MS * (ASK_FAST_TICKS - MISSING_AFTER_TICKS))
    expect(hello).toHaveBeenCalledTimes(1 + ASK_FAST_TICKS)
    // Ten minutes on it still asks: an extension that answers late is found without a reload.
    const before = hello.mock.calls.length
    vi.advanceTimersByTime(10 * 60_000)
    expect(hello.mock.calls.length - before).toBe((10 * 60_000) / (ASK_TICK_MS * ASK_SLOW_EVERY))
    expect(missing).toHaveBeenCalledTimes(1)
    stop()
    vi.advanceTimersByTime(60_000)
    expect(hello.mock.calls.length - before).toBe((10 * 60_000) / (ASK_TICK_MS * ASK_SLOW_EVERY))
  })

  it('stops by itself once an extension answered', () => {
    const hello = vi.fn()
    let waiting = true
    askForExtension(hello, () => waiting, () => undefined)
    vi.advanceTimersByTime(ASK_TICK_MS * 3)
    waiting = false
    const n = hello.mock.calls.length
    vi.advanceTimersByTime(60_000)
    expect(hello).toHaveBeenCalledTimes(n)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the page uses it, and counts no ticks of its own', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'web/src/pages/ConnectExtensionPage.tsx'), 'utf8')
    expect(src).toContain('askForExtension(')
    expect(src).not.toMatch(/setInterval\(/)
  })
})

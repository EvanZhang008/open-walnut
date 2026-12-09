/**
 * The window a background host update waits after this machine's last wake or network change
 * (src/providers/daemon-update-settle.ts). 2026-12-09: a deploy restarted the server 23 s after
 * a wake, so the new server saw no signal of it; the kernel's wake time read at start counts too.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  _resetMachineWokeAtForTesting, networkSettleLeftMs, noteMachineWokeAt, UPDATE_SETTLE_AFTER_SIGNAL_MS,
} from '../../src/providers/daemon-update-settle.js'
import { noteHostSignal } from '../../src/providers/daemon-reconnect-cause.js'

afterEach(() => { _resetMachineWokeAtForTesting() })

describe('network settle window', () => {
  it('is nothing on a machine that saw no wake or network change', () => {
    expect(networkSettleLeftMs()).toBe(0)
  })

  it('runs from the last signal, and the latest of a signal and the machine\'s own wake counts', () => {
    const now = Date.now()
    noteHostSignal(now - 4 * 60_000)
    expect(networkSettleLeftMs(now)).toBe(UPDATE_SETTLE_AFTER_SIGNAL_MS - 4 * 60_000)
    noteMachineWokeAt(now - 60_000)
    expect(networkSettleLeftMs(now)).toBe(UPDATE_SETTLE_AFTER_SIGNAL_MS - 60_000)
    // An older wake read later never shortens it.
    noteMachineWokeAt(now - 9 * 60_000)
    expect(networkSettleLeftMs(now)).toBe(UPDATE_SETTLE_AFTER_SIGNAL_MS - 60_000)
    expect(networkSettleLeftMs(now + UPDATE_SETTLE_AFTER_SIGNAL_MS)).toBe(0)
  })

  it('a wake the server only knows from the kernel holds it too (a restart right after the wake)', () => {
    const now = Date.now()
    noteMachineWokeAt(now - 30_000)
    expect(networkSettleLeftMs(now)).toBe(UPDATE_SETTLE_AFTER_SIGNAL_MS - 30_000)
  })

  it('never waits longer than the window, even when the clock was set back', () => {
    const now = Date.now()
    expect(networkSettleLeftMs(now, now + 60 * 60_000)).toBe(UPDATE_SETTLE_AFTER_SIGNAL_MS)
  })
})

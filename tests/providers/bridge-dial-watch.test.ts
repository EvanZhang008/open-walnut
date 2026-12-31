/**
 * When a host's "bridge not connected" means a dial under way and when it means down
 * (src/providers/bridge-dial-watch.ts).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BRIDGE_DIAL_GRACE_MS, BridgeDialWatch } from '../../src/providers/bridge-dial-watch.js'

const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(`../../src/providers/${rel}`, import.meta.url)), 'utf8')

describe('BridgeDialWatch', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('is dialing until the bridge was asked again after the wait, then down', () => {
    const ask = vi.fn()
    const watch = new BridgeDialWatch(ask)
    expect(watch.notConnected('t1')).toBe('dialing')
    vi.advanceTimersByTime(BRIDGE_DIAL_GRACE_MS - 1)
    expect(watch.notConnected('t1')).toBe('dialing') // another push meanwhile neither judges nor extends it
    expect(ask).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(watch.notConnected('t1')).toBe('down')
    vi.advanceTimersByTime(10 * 60_000)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('connected, off or a closed link ends the wait: the next one is a new dial', () => {
    const ask = vi.fn()
    const watch = new BridgeDialWatch(ask)
    watch.notConnected('t1')
    watch.clear()
    vi.advanceTimersByTime(10 * 60_000)
    expect(ask).not.toHaveBeenCalled()
    watch.notConnected('t1')
    vi.advanceTimersByTime(BRIDGE_DIAL_GRACE_MS)
    expect(watch.notConnected('t1')).toBe('down')
    watch.clear()
    expect(watch.notConnected('t1')).toBe('dialing')
  })

  it('a new token or address is a new dial, whether the old one was waiting or down', () => {
    const ask = vi.fn()
    const watch = new BridgeDialWatch(ask)
    watch.notConnected('t1')
    vi.advanceTimersByTime(BRIDGE_DIAL_GRACE_MS - 1)
    expect(watch.notConnected('t2')).toBe('dialing')
    vi.advanceTimersByTime(BRIDGE_DIAL_GRACE_MS - 1)
    expect(ask).not.toHaveBeenCalled() // the wait started over
    vi.advanceTimersByTime(1)
    expect(watch.notConnected('t2')).toBe('down')
    expect(watch.notConnected('t3')).toBe('dialing')
  })

  it('waits longer than the host lets a dial run', () => {
    const timeout = read('daemon-cloud-bridge-dial.ts').match(/WALNUT_BRIDGE_DIAL_TIMEOUT_MS, ([\d_]+)/)
    expect(timeout).not.toBeNull()
    expect(BRIDGE_DIAL_GRACE_MS).toBeGreaterThan(Number(timeout![1].replace(/_/g, '')))
  })
})

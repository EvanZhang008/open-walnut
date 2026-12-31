/** The line at a full cap of host_copy, host_http and host_mcp (src/core/hosts/place-line.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AsyncLocalStorage } from 'node:async_hooks'
import { placeLine } from '../../../src/core/hosts/place-line.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A cap of `max` places, the calls that took one, and a way to end one. */
function cap(max: number) {
  const line = placeLine()
  const held: string[] = []
  return {
    line, held,
    call: (name: string, maxMs = 10_000, gone?: AbortSignal) => line.wait({
      full: () => held.length >= max ? 'full' as const : null,
      take: () => { held.push(name); return name },
      maxMs, ...(gone ? { gone } : {}),
    }),
    end: (name: string) => { held.splice(held.indexOf(name), 1); line.freed() },
  }
}

describe('placeLine', () => {
  it('gives freed places in the order the calls came, one place to one call', async () => {
    const c = cap(2)
    expect(await c.call('a')).toEqual({ taken: 'a', waitedMs: 0 })
    await c.call('b')
    const waiting = ['c', 'd', 'e'].map((n) => c.call(n))
    expect(c.held).toEqual(['a', 'b'])
    c.end('a')
    expect(c.held).toEqual(['b', 'c'])
    // A call that comes now does not pass the ones in line.
    waiting.push(c.call('f'))
    for (const n of ['b', 'c', 'd', 'e']) c.end(n)
    expect(c.held).toEqual(['f'])
    expect(await Promise.all(waiting)).toMatchObject([{ taken: 'c' }, { taken: 'd' }, { taken: 'e' }, { taken: 'f' }])
    expect(c.line.length()).toBe(0)
  })

  it('answers the full cap once its time ran out, at once with no time, and never takes a place after', async () => {
    const c = cap(1)
    await c.call('a')
    expect(await c.call('b', 0)).toEqual({ full: 'full', waitedMs: 0 })
    const late = c.call('c', 5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await late).toEqual({ full: 'full', waitedMs: 5_000 })
    c.end('a')
    expect(c.held).toEqual([])
  })

  it('a call whose caller left takes no place, whether it left before or while it waited', async () => {
    const c = cap(1)
    await c.call('a')
    const gone = new AbortController()
    const waiting = c.call('b', 5_000, gone.signal)
    gone.abort()
    expect(await waiting).toMatchObject({ left: true })
    c.end('a')
    expect(await c.call('c', 5_000, gone.signal)).toMatchObject({ left: true })
    expect(c.held).toEqual([])
  })

  it('a place that freed without a word goes to the first in line when the next call comes, or at its deadline', async () => {
    const c = cap(1)
    await c.call('a')
    const first = c.call('b', 5_000)
    c.held.length = 0
    const second = c.call('c', 1_000)
    expect(await first).toMatchObject({ taken: 'b' })
    c.held.length = 0
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await second).toMatchObject({ taken: 'c', waitedMs: 1_000 })
  })

  it('a call that takes a freed place runs in its own async context, not in the one of the call that freed it', async () => {
    const who = new AsyncLocalStorage<string>()
    const line = placeLine()
    let full = true
    const waiting = who.run('second', () => line.wait({ full: () => full ? 'full' as const : null, take: () => who.getStore(), maxMs: 5_000 }))
    full = false
    who.run('first', () => line.freed())
    expect(await waiting).toMatchObject({ taken: 'second' })
  })

  it('a check that throws ends that call alone', async () => {
    const line = placeLine()
    await expect(line.wait({ full: () => { throw new Error('no') }, take: () => 1, maxMs: 1_000 })).rejects.toThrow('no')
    expect(line.length()).toBe(0)
  })
})

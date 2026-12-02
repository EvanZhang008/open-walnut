/**
 * The silent-link proxy counts the bytes it takes in each direction (`carried`), whatever the mode: the leader-switch
 * rehearsal says what a slowed copy cost on the wire from it (scripts/leader-switch/remote-rehearsal.ts).
 */
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { startSilentLinkProxy, type SilentLinkProxy } from '../helpers/silent-link-proxy.js'

const closers: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const c of closers.splice(0).reverse()) await c() })

describe('SilentLinkProxy.carried', () => {
  it('counts the bytes toward the target and back, and keeps counting through a slow phase', async () => {
    // A target that answers each chunk with twice as many bytes.
    const server = net.createServer((c) => { c.on('data', (b) => c.write(Buffer.alloc(b.length * 2, 7))) })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    closers.push(() => new Promise<void>((r) => server.close(() => r())))
    const proxy: SilentLinkProxy = await startSilentLinkProxy((server.address() as net.AddressInfo).port)
    closers.push(() => proxy.close())
    expect(proxy.carried()).toEqual({ up: 0, down: 0 })
    const client = net.connect(proxy.port, '127.0.0.1')
    closers.push(() => { client.destroy() })
    const got = (n: number) => new Promise<void>((resolve) => { let have = 0; const on = (b: Buffer) => { have += b.length; if (have >= n) { client.off('data', on); resolve() } }; client.on('data', on) })
    await new Promise<void>((r) => client.once('connect', () => r()))
    client.write(Buffer.alloc(10_000, 1))
    await got(20_000)
    proxy.setMode('slow', { delayMs: 0, bytesPerSec: 10_000_000 })
    client.write(Buffer.alloc(4_000, 1))
    await got(8_000)
    expect(proxy.carried()).toEqual({ up: 14_000, down: 28_000 })
  })
})

/**
 * `dropOneWay` of the silent-link proxy (tests/helpers/silent-link-proxy.ts): one direction of every connection stalls while the
 * other flows and nothing closes (a one-way loss: one side keeps hearing the other and is never heard), and lifting it lets the
 * stalled direction carry again on the same connection.
 */
import net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startSilentLinkProxy } from './silent-link-proxy.js'

const open: Array<{ close: () => unknown }> = []
afterEach(async () => { for (const o of open.splice(0).reverse()) await o.close() })

/** A target that echoes what it gets, and says "hi" at once; a client behind a proxy. */
async function pair() {
  const target = net.createServer((s) => { s.on('error', () => {}); s.on('data', (b) => s.write(`echo:${b}`)); s.write('hi') })
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r))
  open.push({ close: () => new Promise<void>((r) => target.close(() => r())) })
  const proxy = await startSilentLinkProxy((target.address() as net.AddressInfo).port)
  open.push(proxy)
  const c = net.connect(proxy.port, '127.0.0.1')
  c.on('error', () => {})
  open.push({ close: () => c.destroy() })
  const seen = { text: '', closed: false }
  c.on('data', (b) => { seen.text += String(b) })
  c.on('close', () => { seen.closed = true })
  await vi.waitFor(() => expect(seen.text).toBe('hi'))
  return { proxy, c, seen }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('silent-link proxy: dropOneWay', () => {
  it('down: what the target says never reaches the client, what the client says still reaches the target, nothing closes', async () => {
    const { proxy, c, seen } = await pair()
    expect(seen.text).toBe('hi')
    proxy.dropOneWay('down')
    c.write('one')
    await wait(150)
    expect(seen.text).toBe('hi')
    expect(seen.closed).toBe(false)
    proxy.dropOneWay(null)
    c.write('two')
    await vi.waitFor(() => expect(seen.text).toBe('hiecho:two'))
  })

  it('up: the client is never heard, the target is still heard by it', async () => {
    const { proxy, c, seen } = await pair()
    proxy.dropOneWay('up')
    c.write('lost')
    await wait(150)
    expect(seen.text).toBe('hi')
    proxy.dropOneWay(null)
    c.write('heard')
    await vi.waitFor(() => expect(seen.text).toBe('hiecho:heard'))
    expect(seen.closed).toBe(false)
  })
})

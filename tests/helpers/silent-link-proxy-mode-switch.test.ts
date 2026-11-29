/**
 * The silent-link proxy's `drain()` hands what a slow link still holds to the mode now
 * (tests/helpers/silent-link-proxy.ts). 2026-11-29: a slow test's 600 KB read left its tail in the
 * proxy's queue, still paced at 8 KB/s after the switch to pass, and the next test's 10-byte file read
 * waited behind it for over a minute (cloud-host-silent-link.spec.ts:396, "Still loading from Cloud",
 * about one full run in four). setMode alone keeps that tail on its way at the slow pace (a reply in
 * flight when a path died still lands: the daemon-connection tests rely on it), so the browser
 * fixture's pass drains.
 *
 * Members, from the source: every mode of `LinkMode`. A new mode fails here until it says what
 * draining does to the bytes a slow link was still carrying when the mode was set.
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startSilentLinkProxy, type LinkMode, type SilentLinkProxy } from './silent-link-proxy.js'

type Fate = 'delivered' | 'dropped' | 'closed'
/** What the bytes the slow link still held become, per mode set after it. */
const FATE: Record<Exclude<LinkMode, 'slow'>, Fate> = {
  pass: 'delivered',
  blackhole: 'dropped',
  severed: 'dropped',
  'drop-hold': 'closed',
}

const SOURCE = fs.readFileSync(path.join(__dirname, 'silent-link-proxy.ts'), 'utf8')
const MODES = [...(SOURCE.match(/export type LinkMode = ([^\n]+)/)?.[1] ?? '').matchAll(/'([\w-]+)'/g)].map((m) => m[1])

const BYTES = 200_000
const open: Array<{ close: () => unknown }> = []
afterEach(async () => { for (const o of open.splice(0).reverse()) await o.close() })

/** A target that writes BYTES at once, behind a proxy on a slow link (8 KB/s: about 25 s for all). */
async function slowBacklog(slow: { latencyOnly?: boolean } = {}) {
  const sockets = new Set<net.Socket>()
  const target = net.createServer((s) => { sockets.add(s); s.on('error', () => {}); s.write(Buffer.alloc(BYTES, 120)) })
  await new Promise<void>((r) => target.listen(0, '127.0.0.1', r))
  open.push({ close: () => { for (const s of sockets) s.destroy(); return new Promise<void>((r) => target.close(() => r())) } })
  const proxy: SilentLinkProxy = await startSilentLinkProxy((target.address() as net.AddressInfo).port)
  open.push(proxy)
  proxy.setMode('slow', slow.latencyOnly ? { delayMs: 30_000, bytesPerSec: 0, latencyOnly: true } : { delayMs: 50, bytesPerSec: 8 * 1024 })
  const c = net.connect(proxy.port, '127.0.0.1')
  c.on('error', () => {})
  open.push({ close: () => c.destroy() })
  const seen = { bytes: 0, closed: false }
  c.on('data', (b) => { seen.bytes += b.length })
  c.on('close', () => { seen.closed = true })
  await new Promise((r) => setTimeout(r, 700))
  return { proxy, seen }
}

describe('silent-link proxy: leaving slow, the held bytes follow the new mode', () => {
  it('every mode says what becomes of them', () => {
    expect(MODES).toContain('slow')
    expect(MODES.filter((m) => m !== 'slow').sort()).toEqual(Object.keys(FATE).sort())
  })

  for (const [mode, fate] of Object.entries(FATE) as Array<[Exclude<LinkMode, 'slow'>, Fate]>) {
    it(`${mode}: ${fate}`, async () => {
      const { proxy, seen } = await slowBacklog()
      const before = seen.bytes
      expect(before, 'the slow link still holds most of the bytes').toBeLessThan(BYTES / 2)
      proxy.setMode(mode)
      proxy.drain()
      // "At once": well inside the 25 s the slow pace would take.
      if (fate === 'delivered') await vi.waitFor(() => expect(seen.bytes).toBe(BYTES), { timeout: 1_500, interval: 20 })
      if (fate === 'dropped') {
        await new Promise((r) => setTimeout(r, 1_500))
        // At most the one slice whose timer fired in the same round as the switch; the slow pace carries 12 KB here.
        expect(seen.bytes - before, 'nothing more crosses').toBeLessThanOrEqual(4_096)
        expect(seen.closed).toBe(false)
      }
      if (fate === 'closed') {
        await vi.waitFor(() => expect(seen.closed).toBe(true), { timeout: 1_500, interval: 20 })
        expect(seen.bytes).toBeLessThan(BYTES / 2)
      }
    }, 15_000)
  }

  it('a latency-only slow link set to pass and drained delivers what it held at once', async () => {
    const { proxy, seen } = await slowBacklog({ latencyOnly: true })
    expect(seen.bytes).toBe(0)
    proxy.setMode('pass')
    proxy.drain()
    await vi.waitFor(() => expect(seen.bytes).toBe(BYTES), { timeout: 1_000, interval: 20 })
  }, 15_000)

  it('without drain, what the slow link took stays on its way at the slow pace', async () => {
    const { proxy, seen } = await slowBacklog()
    proxy.setMode('severed')
    const before = seen.bytes
    await vi.waitFor(() => expect(seen.bytes, 'still landing').toBeGreaterThan(before), { timeout: 3_000, interval: 20 })
    expect(seen.bytes).toBeLessThan(BYTES)
  }, 15_000)

  it("the browser fixture's pass drains", () => {
    const server = fs.readFileSync(path.join(__dirname, '../e2e/browser/cloud-host-server.ts'), 'utf8')
    expect(server).toMatch(/if \(m === 'pass'\) link\.drain\(\)/)
  })
})

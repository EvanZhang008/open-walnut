/**
 * A link whose target port is asked at each connection (tests/helpers/silent-link-proxy.ts, loopback-tls.ts startTlsFront) and
 * whose answer is "no such port": the rehearsal's link to B's daemon asks the forward's own port here, and refuses to guess B's
 * number when no forward of it is open (real-world.ts, transport.ts forwardedHere). That connection is closed, the link keeps
 * serving the next one, and the driver process does not crash on it.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startSilentLinkProxy } from './silent-link-proxy.js'
import { makeLoopbackCert, startTlsFront } from './loopback-tls.js'
import tls from 'node:tls'

const open: Array<{ close: () => unknown }> = []
afterEach(async () => { for (const o of open.splice(0).reverse()) await o.close() })

async function echo(): Promise<number> {
  const s = net.createServer((c) => { c.on('error', () => {}); c.pipe(c) })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  open.push({ close: () => new Promise<void>((r) => s.close(() => r())) })
  return (s.address() as net.AddressInfo).port
}

/** Connects (plain or TLS), writes `ping`, and resolves to what came back before the connection closed. */
function roundTrip(port: number, ca?: string): Promise<string> {
  return new Promise((resolve) => {
    let got = ''
    const c = ca ? tls.connect({ port, host: '127.0.0.1', ca, servername: 'localhost' }) : net.connect(port, '127.0.0.1')
    c.on(ca ? 'secureConnect' : 'connect', () => c.write('ping'))
    c.on('data', (d) => { got += d.toString(); if (got === 'ping') c.end() })
    c.on('error', () => {})
    c.on('close', () => resolve(got))
  })
}

describe('a link whose target is gone for one connection', () => {
  it('red: the silent-link proxy closes that connection and serves the next', async () => {
    const port = await echo()
    let gone = true
    const p = await startSilentLinkProxy(() => { if (gone) throw new Error('no forward of B\'s port 53092 is open'); return port })
    open.push(p)
    expect(await roundTrip(p.port)).toBe('')
    gone = false
    expect(await roundTrip(p.port)).toBe('ping')
  })
  it('red: the TLS front closes that connection and serves the next', async () => {
    const port = await echo()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-gone-'))
    open.push({ close: () => fs.rmSync(dir, { recursive: true, force: true }) })
    const cert = makeLoopbackCert(dir)
    let gone = true
    const f = await startTlsFront(cert, () => { if (gone) throw new Error('no forward of B\'s port 53092 is open'); return port })
    open.push(f)
    expect(await roundTrip(f.port, cert.cert)).toBe('')
    gone = false
    expect(await roundTrip(f.port, cert.cert)).toBe('ping')
  })
})

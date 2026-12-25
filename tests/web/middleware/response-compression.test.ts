/** Which answers stay on this machine, so go out plain (src/web/middleware/response-compression.ts). */
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLoopbackTrustForTesting, markTunnelPort, refuseLoopbackTrust, unmarkTunnelPort } from '../../../src/web/middleware/local-trust.js'
import { ANSWER_LEAVES_HEADER, staysOnThisMachine } from '../../../src/web/middleware/response-compression.js'

const PORT = 3456
const req = (headers: Record<string, string>, remoteAddress = '127.0.0.1') => ({ socket: { remoteAddress, localPort: PORT }, headers })

describe('staysOnThisMachine', () => {
  afterEach(() => { unmarkTunnelPort(PORT); _resetLoopbackTrustForTesting() })

  it.each([
    ['by name', req({ host: `localhost:${PORT}` })],
    ['over IPv6', req({ host: `[::1]:${PORT}` }, '::1')],
    ['on a listener for both families', req({ host: `127.0.0.1:${PORT}` }, '::ffff:127.0.0.1')],
    ['from its own page', req({ host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` })],
    ['from an extension', req({ host: `localhost:${PORT}`, origin: 'chrome-extension://abc' })],
  ])('is a local client that addressed the port it arrived on (%s)', (_how, r) => {
    expect(staysOnThisMachine(r)).toBe(true)
  })

  it.each([
    ['another machine', req({ host: `192.0.2.7:${PORT}` }, '192.0.2.8')],
    ['a port forward to another local port', req({ host: 'localhost:8080', origin: 'http://localhost:8080' })],
    ['a proxy on this machine that names its client', req({ host: `localhost:${PORT}`, 'x-forwarded-for': '192.0.2.8' })],
    ['a proxy that keeps the public name', req({ host: 'walnut.example' })],
    ['an empty Host', req({ host: '' })],
    ['a Host whose port is no number', req({ host: 'localhost:x' })],
    ['a Host whose port is no number, on a socket with no port', { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:x' } }],
  ])('is not %s', (_who, r) => {
    expect(staysOnThisMachine(r)).toBe(false)
  })

  it('is not a call the companion forwarded: it comes in over loopback, its answer goes up the home line', () => {
    const headers = { host: `127.0.0.1:${PORT}`, 'x-walnut-origin': 'remote-http' }
    expect(staysOnThisMachine(req({ ...headers, [ANSWER_LEAVES_HEADER]: '1' }))).toBe(false)
    // This server's own call for one server.http frame reads the answer here as text: packing it is work for nothing.
    expect(staysOnThisMachine(req(headers))).toBe(true)
  })

  it('is not a request with no Host, on port 80 either (the port a bare name means)', () => {
    expect(staysOnThisMachine({ socket: { remoteAddress: '127.0.0.1', localPort: 80 }, headers: {} })).toBe(false)
    expect(staysOnThisMachine({ socket: { remoteAddress: '127.0.0.1', localPort: 80 }, headers: { host: 'localhost' } })).toBe(true)
  })

  // `ssh -L 3456:localhost:3456`: the Host, the port and the address are a local browser's.
  describe('a port forward that keeps the port number', () => {
    const UA = {
      mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    }
    const forwarded = (userAgent: string) => req({ host: `localhost:${PORT}`, 'user-agent': userAgent })

    it('stays packed when the browser names another system than the server', () => {
      expect(staysOnThisMachine(forwarded(UA.mac), 'linux')).toBe(false)
      expect(staysOnThisMachine(forwarded(UA.windows), 'linux')).toBe(false)
      expect(staysOnThisMachine(forwarded(UA.linux), 'darwin')).toBe(false)
    })

    it('KNOWN LIMIT: goes plain between two machines of the same system, as a local browser does', () => {
      expect(staysOnThisMachine(forwarded(UA.mac), 'darwin')).toBe(true)
      expect(staysOnThisMachine(forwarded(UA.linux), 'linux')).toBe(true)
      expect(staysOnThisMachine(forwarded(UA.windows), 'win32')).toBe(true)
    })

    it('a client that names no system known here is judged by its address alone', () => {
      expect(staysOnThisMachine(forwarded('curl/8.7.1'), 'linux')).toBe(true)
    })
  })

  it('is not a tunnel port, nor any port of a host replica', () => {
    markTunnelPort(PORT)
    expect(staysOnThisMachine(req({ host: `localhost:${PORT}` }))).toBe(false)
    unmarkTunnelPort(PORT)
    refuseLoopbackTrust()
    expect(staysOnThisMachine(req({ host: `localhost:${PORT}` }))).toBe(false)
  })
})

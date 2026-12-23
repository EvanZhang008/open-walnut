/** Which answers stay on this machine, so go out plain (src/web/middleware/response-compression.ts). */
import { afterEach, describe, expect, it } from 'vitest'
import { _resetLoopbackTrustForTesting, markTunnelPort, refuseLoopbackTrust, unmarkTunnelPort } from '../../../src/web/middleware/local-trust.js'
import { staysOnThisMachine } from '../../../src/web/middleware/response-compression.js'

const PORT = 3456
const req = (headers: Record<string, string>, remoteAddress = '127.0.0.1') => ({ socket: { remoteAddress, localPort: PORT }, headers })

describe('staysOnThisMachine', () => {
  afterEach(() => { unmarkTunnelPort(PORT); _resetLoopbackTrustForTesting() })

  it('is a local client that addressed the port it arrived on', () => {
    expect(staysOnThisMachine(req({ host: `localhost:${PORT}` }))).toBe(true)
    expect(staysOnThisMachine(req({ host: `[::1]:${PORT}` }, '::1'))).toBe(true)
    expect(staysOnThisMachine(req({ host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` }))).toBe(true)
  })

  it.each([
    ['another machine', req({ host: `192.0.2.7:${PORT}` }, '192.0.2.8')],
    ['a port forward to another local port', req({ host: 'localhost:8080', origin: 'http://localhost:8080' })],
    ['a proxy on this machine that names its client', req({ host: `localhost:${PORT}`, 'x-forwarded-for': '192.0.2.8' })],
    ['a proxy that keeps the public name', req({ host: 'walnut.example' })],
    ['a request with no Host', req({})],
  ])('is not %s', (_who, r) => {
    expect(staysOnThisMachine(r)).toBe(false)
  })

  it('is not a tunnel port, nor any port of a host replica', () => {
    markTunnelPort(PORT)
    expect(staysOnThisMachine(req({ host: `localhost:${PORT}` }))).toBe(false)
    unmarkTunnelPort(PORT)
    refuseLoopbackTrust()
    expect(staysOnThisMachine(req({ host: `localhost:${PORT}` }))).toBe(false)
  })
})

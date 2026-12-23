/**
 * The door an iOS measurement goes through to its owner's REAL server
 * (scripts/ios-perf/readonly-proxy.mjs): whatever build is behind it, no write reaches the server.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error a script with no types
import { readOnlyProxy, route } from '../../scripts/ios-perf/readonly-proxy.mjs'

const reached: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders }> = []
const upstream = http.createServer((req, res) => {
  reached.push({ method: req.method, url: req.url, headers: req.headers })
  res.end('{"ok":true}')
})
let proxy: http.Server
let door = ''

const listen = async (s: http.Server) => {
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}

beforeAll(async () => {
  proxy = readOnlyProxy({ upstream: await listen(upstream), token: 'the-real-one' }).server
  door = await listen(proxy)
})
afterAll(() => { proxy.close(); upstream.close() })

describe('the read-only door', () => {
  it('answers every write itself: none reaches the server, a method nobody uses yet included', async () => {
    reached.length = 0
    const writes = http.METHODS.filter((m) => m !== 'GET' && m !== 'HEAD' && m !== 'CONNECT')
    expect(writes).toEqual(expect.arrayContaining(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']))
    for (const method of writes) {
      const status = await new Promise<number | undefined>((ok, fail) => {
        http.request(`${door}/api/v1/tasks/x/threads/y`, { method }, (r) => { r.resume(); ok(r.statusCode) }).on('error', fail).end()
      })
      expect([method, status]).toEqual([method, 403])
    }
    // An upgrade is a two-way channel: a write could go through it.
    await new Promise<void>((ok) => {
      const r = http.request(`${door}/ws`, { headers: { connection: 'Upgrade', upgrade: 'websocket' } })
      r.on('upgrade', () => { throw new Error('the door opened a socket') })
      r.on('response', (a) => { a.resume(); ok() }).on('error', () => ok()).end()
    })
    expect(reached.filter((r) => r.method !== 'GET')).toEqual([])
  })

  it('reads as a test run, with the real token and never the app\'s own', async () => {
    reached.length = 0
    const r = await fetch(`${door}/api/v1/tasks`, { headers: { authorization: 'Bearer made-up', cookie: 'a=b' } })
    expect(await r.json()).toEqual({ ok: true })
    expect(reached[0].headers).toMatchObject({ authorization: 'Bearer the-real-one', 'x-walnut-test-run': 'ios-real-scroll' })
    expect(reached[0].headers.cookie).toBeUndefined()
  })

  it('counts by route', () => {
    expect(route('/api/v1/tasks/mabcdefg-1a2b/threads/th-00ff?closed=1')).toBe('/api/v1/tasks/:task/threads/:th')
  })
})

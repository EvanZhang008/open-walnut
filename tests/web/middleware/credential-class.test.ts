/**
 * Whose a request is follows its credential (src/web/middleware/credential-class.ts), on a companion
 * and past its forward to the leader: a phone's and a browser's own pairing is the person, an API key
 * and the leader's own server token are programs, whatever else the client sends.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-credential-class', { CLOUD_MODE: true }))

import { authMiddleware } from '../../../src/web/middleware/auth.js'
import { createDevice, setDeviceInfo } from '../../../src/core/device-auth.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _resetAuthRateLimitForTesting } from '../../../src/web/middleware/auth-rate-limit.js'
import { isPersonCaller } from '../../../src/web/routes/person-caller.js'
import { forwardRequestHeaders } from '../../../src/web/v1-forward/policy.js'
import { forwardProofHeader } from '../../../src/lib/forward-proof.js'
import { attachWss, closeWss, registerMethod } from '../../../src/web/ws/handler.js'
import { inPersonCall } from '../../../src/core/session-channel/person-call.js'

const API_KEY = 'wlnt_sk_credential_class_test'
const token: Record<string, string> = { 'an API key': API_KEY }

beforeAll(async () => {
  token['the server the companion belongs to'] = (await createDevice('desk-computer', { owner: true })).token
  token['a phone'] = (await createDevice('test-phone')).token
  await setDeviceInfo('test-phone', { model: 'iPhone17,1', os: 'iOS 26.1', reportedAt: '2026-01-01T00:00:00.000Z' } as never)
  token['a browser'] = (await createDevice('browser-1a2b3c')).token
  token['another computer'] = (await createDevice('second-computer')).token
  await updateConfig({ api_keys: [{ name: 'script', key: API_KEY, created_at: '2026-01-01T00:00:00.000Z' }] })
})
beforeEach(() => _resetAuthRateLimitForTesting())

/** Who the companion reads a call as, then who the leader reads it as once it was forwarded. */
async function readAs(who: string, extra: Record<string, string> = {}): Promise<{ accepted: boolean; here: boolean; leader: boolean }> {
  const req = { socket: { remoteAddress: '203.0.113.9', localPort: 443 }, ip: '203.0.113.9', headers: { ...extra, authorization: `Bearer ${token[who]}` } as Record<string, string>, path: '/tasks', method: 'POST' }
  let accepted = false
  const res = { status: () => res, set: () => res, json: () => res }
  await authMiddleware(req as never, res as never, () => { accepted = true })
  const forwarded = { headers: { ...forwardRequestHeaders(req.headers), 'x-walnut-origin': 'remote-http', ...forwardProofHeader() }, socket: { remoteAddress: '127.0.0.1' } }
  return { accepted, here: isPersonCaller(req as never), leader: isPersonCaller(forwarded) }
}

describe('whose a request is, by its credential', () => {
  it.each(['a phone', 'a browser', 'another computer'])('%s is the person, on the companion and on the leader', async (who) => {
    expect(await readAs(who)).toEqual({ accepted: true, here: true, leader: true })
  })

  it.each(['an API key', 'the server the companion belongs to'])('%s is a program: accepted, never the person, whatever it sends', async (who) => {
    for (const extra of [{}, { 'x-walnut-caller-kind': '' }, { 'x-walnut-caller-kind': 'person' }, { 'sec-fetch-site': 'same-origin' }]) {
      expect(await readAs(who, extra as Record<string, string>)).toEqual({ accepted: true, here: false, leader: false })
    }
  })

  it('the same on a socket: only a person\'s own device runs a call as the person', async () => {
    const server = createServer()
    attachWss(server)
    registerMethod('test:whose-probe', async () => ({ person: inPersonCall() }), { personCall: true })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const whose = (who: string) => new Promise<unknown>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`, { headers: { authorization: `Bearer ${token[who]}`, 'x-forwarded-for': '203.0.113.9' } })
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'whose', method: 'test:whose-probe', payload: {} })))
      ws.on('message', (d) => { const f = JSON.parse(d.toString()); if (f.type === 'res' && f.id === 'whose') { ws.close(); resolve(f.payload?.person) } })
    })
    try {
      expect([await whose('a phone'), await whose('an API key'), await whose('the server the companion belongs to')]).toEqual([true, false, false])
    } finally { closeWss(); await new Promise((r) => server.close(r)) }
  })

  it('every place that accepts a credential marks a program\'s, or says why it needs no mark', () => {
    const root = path.join(__dirname, '../../../src')
    const UNMARKED: Record<string, string> = {
      'core/device-auth.ts': 'where a token is looked up',
      'core/device-store.ts': 'names it in a comment',
      'core/session-channel/host-credentials.ts': 'names it in a comment',
      'web/routes/auth-rpc.ts': 'only says whether a key is valid',
      'web/routes/bridge-ingest.ts': 'takes a machine credential only',
      'web/routes/git-http.ts': 'serves git, where nothing asks who the person is',
      'web/routes/system.ts': 'only whether health detail shows',
      'web/ws/daemon-tunnel.ts': 'takes a machine credential only',
      'replica/auth.ts': 'knows the person\'s own devices only: no API key and no server token reaches a host',
      'replica/front.ts': 'the same copy of devices', 'replica/console-door.ts': 'the same copy of devices', 'web/server.ts': 'hands that check to the console door',
    }
    const seen: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!/\.ts$/.test(e.name)) continue
        const src = fs.readFileSync(p, 'utf8')
        if (/\b(validateBearerCredential|verifyDeviceToken|verifyReplicaToken|validateApiKey)\b/.test(src)) seen.push(path.relative(root, p))
      }
    }
    walk(root)
    const unexplained = seen.filter((f) => !(f in UNMARKED) && !/stampCredential\(/.test(fs.readFileSync(path.join(root, f), 'utf8')))
    expect(unexplained, 'stamp the request (stampCredential) or say here why it needs none').toEqual([])
    // Both doors of the main server: each place that looks a credential up marks what it accepts.
    const count = (f: string, re: RegExp): number => (fs.readFileSync(path.join(root, f), 'utf8').match(re) ?? []).length
    for (const f of ['web/middleware/auth.ts', 'web/ws/handler.ts']) {
      expect(count(f, /\bstampCredential\(re/g), f).toBe(count(f, /await validateBearerCredential\(/g))
    }
  })
})

/**
 * The Mac's sender of a relayed approvals call (src/core/cloud-ingest.ts postToCloudApprovals),
 * against a loopback server standing in for the companion's door.
 *
 * What it must tell apart, because the relay's words to the asker depend on it
 * (src/core/approvals/led-relay.ts): nothing left this machine (proven not run), the companion's
 * own answer (handed on with its status), and a call that left and got no answer (it may have run).
 * It never retries: a consume is not idempotent.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('led-relay-send'))

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/git-sync.js', () => ({
  getCloudRemoteCredentialsAsync: async () => ({ domain: 'companion.example', token: 'owner-token', secure: true }),
}))
vi.mock('../../../src/integrations/cloud-bridge-config.js', () => ({
  recoverMachineToken: async () => 'failed',
  getBridgeConfigForHost: async () => bridgeCfg,
}))

import { _resetCloudIngestForTesting, cloudIngestResting, postToCloudApprovals } from '../../../src/core/cloud-ingest.js'
import { _resetCompanionEndpointForTesting } from '../../../src/core/companion-endpoint.js'
import { readRelayReply } from '../../../src/core/approvals/led-relay.js'

const ID = 'apr-C1Ab3_xYz09-QwErTy'
const seen: Array<{ url: string; auth: string; body: unknown }> = []
let answer: { status: number; body: string; type?: string } | 'hang' = { status: 200, body: '{}' }
const open = new Set<http.ServerResponse>()

const companion = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (c: Buffer) => chunks.push(c))
  req.on('end', () => {
    seen.push({ url: req.url ?? '', auth: req.headers.authorization ?? '', body: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') })
    if (answer === 'hang') { open.add(res); return }
    res.writeHead(answer.status, { 'Content-Type': answer.type ?? 'application/json', Connection: 'close' })
    res.end(answer.body)
  })
})
let port = 0

beforeAll(async () => {
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', r))
  port = (companion.address() as AddressInfo).port
})
afterAll(async () => {
  for (const res of open) res.destroy()
  companion.closeAllConnections()
  await new Promise<void>((r) => companion.close(() => r()))
})
beforeEach(() => {
  seen.length = 0
  answer = { status: 200, body: '{}' }
  bridgeCfg = { enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: 'machine-token-local' }
  _resetCloudIngestForTesting()
  _resetCompanionEndpointForTesting()
})

const wait = { op: 'wait', id: ID, token: 'tok', wait_ms: 0 }

describe('postToCloudApprovals', () => {
  it('posts the call as it is to the companion\'s approvals door with this Mac\'s machine credential, once', async () => {
    answer = { status: 200, body: JSON.stringify({ approval: { id: ID, status: 'pending' }, used: false }) }
    const r = await postToCloudApprovals(wait, { timeoutMs: 5_000 })
    expect(r).toEqual({ sent: true, status: 200, body: { approval: { id: ID, status: 'pending' }, used: false } })
    expect(seen).toEqual([{ url: '/bridge/approvals', auth: 'Bearer machine-token-local', body: wait }])
  })

  it('the store\'s own refusal is the answer, with its status and code; a 403 with a code is no credential refusal', async () => {
    answer = { status: 403, body: JSON.stringify({ error: 'Only the asker can consume this approval.', code: 'bad_token' }) }
    const r = await postToCloudApprovals({ op: 'consume', id: ID }, { timeoutMs: 5_000 })
    expect(r).toEqual({ sent: true, status: 403, body: { error: 'Only the asker can consume this approval.', code: 'bad_token' } })
    expect(cloudIngestResting()).toBe(false)
    expect(seen).toHaveLength(1)
  })

  it('a refused credential ran nothing: said as not sent, and the lanes rest as on the journal\'s', async () => {
    answer = { status: 403, body: JSON.stringify({ error: 'not_primary' }) }
    const r = await postToCloudApprovals(wait, { timeoutMs: 5_000 })
    expect(r).toMatchObject({ sent: false, why: expect.stringMatching(/credential \(403\)/) })
    expect(cloudIngestResting()).toBe(true)
    // While it rests nothing more is sent.
    expect(await postToCloudApprovals(wait, { timeoutMs: 5_000 })).toMatchObject({ sent: false })
    expect(seen).toHaveLength(1)
    expect(readRelayReply({ id: ID }, r)).toMatchObject({ status: 503, body: { code: 'owner_unreachable', notRun: true } })
  })

  it('an answer that is no JSON (an older companion, a proxy\'s page) is handed on with a null body', async () => {
    answer = { status: 404, body: '<html>Not found</html>', type: 'text/html' }
    expect(await postToCloudApprovals(wait, { timeoutMs: 5_000 })).toEqual({ sent: true, status: 404, body: null })
  })

  it('no companion set up, or a connection that was never made: nothing left this machine', async () => {
    bridgeCfg = { enabled: false }
    _resetCompanionEndpointForTesting()
    expect(await postToCloudApprovals(wait, { timeoutMs: 5_000 })).toEqual({ sent: false, why: 'no cloud companion is set up' })
    // A port nothing listens on.
    const closed = http.createServer()
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r))
    const dead = (closed.address() as AddressInfo).port
    await new Promise<void>((r) => closed.close(() => r()))
    bridgeCfg = { enabled: true, url: `ws://127.0.0.1:${dead}/bridge`, token: 'machine-token-local' }
    _resetCompanionEndpointForTesting()
    const refused = await postToCloudApprovals(wait, { timeoutMs: 5_000 })
    expect(refused.sent).toBe(false)
    expect(seen).toEqual([])
  })

  it('a call that left and got no answer inside its deadline is lost, never "not sent", and is not sent again', async () => {
    // The stand-in never answers: only the call's own deadline can end it (without one this test would not return).
    answer = 'hang'
    const r = await postToCloudApprovals({ op: 'consume', id: ID, token: 'tok' }, { timeoutMs: 400 })
    expect(r).toMatchObject({ sent: true, lost: expect.any(String) })
    expect(seen).toHaveLength(1)
    const out = readRelayReply({ id: ID }, r)
    expect(out.status).toBe(503)
    expect(out.body.notRun).toBeUndefined()
  })
})

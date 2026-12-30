/**
 * The companion's half of the forward (src/web/v1-forward/proxy.ts), with a
 * real Express app: the middleware in front of a stand-in for the companion's
 * own routes, and a stand-in for the bridge call to the Mac.
 *
 * The decision table it pins:
 *   - the Mac answers (bridge, fresh heartbeat, not led, allowed): forwarded,
 *     the Mac's status, headers and body as they came;
 *   - a route the companion keeps, the Mac silent or unheard, the companion
 *     leading, the user not allowing it, the forward turned off: answered here,
 *     the Mac never asked;
 *   - the Mac refused before running it, or the call never left: answered here;
 *   - an old Mac: answered here, and not asked again for a while;
 *   - sent and unanswered: a read is answered here and the Mac is not asked again
 *     until it is heard; a write is a 504 that says it may have been applied;
 *   - a reply too large to carry: a read is answered here; a write says it was applied.
 */
import { vi, describe, expect, it } from 'vitest'
import express from 'express'
import request from 'supertest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { activityRef } from '../../../src/core/activity-detail.js'
import { createV1Forward, macAnswers, type CallOutcome, type PrimarySnapshot } from '../../../src/web/v1-forward/proxy.js'
import { IMAGES_DIR } from '../../../src/constants.js'

const NOW = 1_800_000_000_000

function fresh(over: Partial<PrimarySnapshot> = {}): PrimarySnapshot {
  return { bridge: true, heard: true, lastSeenAt: NOW - 5_000, leading: 0, backupAllowed: true, takeoverMs: 60_000, ...over }
}

const reply = (status: number, value: unknown, headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' }): CallOutcome => {
  const buf = Buffer.from(JSON.stringify(value))
  return { ok: true, result: { status, headers, size: buf.byteLength, data: buf.toString('base64') } }
}

function harness(opts: { primary?: () => PrimarySnapshot | null; call?: (p: Record<string, unknown>, t: number) => Promise<CallOutcome>; enabled?: boolean; ownToken?: string; bridgeBack?: (ms: number) => Promise<boolean>; ownSession?: (sessionId: string) => boolean; macAsks?: string[] } = {}) {
  let now = NOW
  const calls: Array<{ params: Record<string, unknown>; timeoutMs: number }> = []
  const fwd = createV1Forward({
    now: () => now,
    enabled: () => opts.enabled !== false,
    ownCall: (req) => opts.ownToken !== undefined && req.headers.authorization === `Bearer ${opts.ownToken}`,
    // By default the Mac was heard moments ago, whatever the clock says.
    primary: async () => (opts.primary ? opts.primary() : fresh({ lastSeenAt: now - 5_000 })),
    call: async (params, timeoutMs) => {
      calls.push({ params, timeoutMs })
      return opts.call ? opts.call(params, timeoutMs) : reply(200, { from: 'mac' })
    },
    ...(opts.bridgeBack ? { bridgeBack: opts.bridgeBack } : {}),
    ...(opts.ownSession ? { ownSession: opts.ownSession } : {}),
    ...(opts.macAsks ? { holdsMacAsk: async (id: string) => opts.macAsks!.includes(id) } : {}),
    rest: async (ms) => { now += ms },
  })
  const app = express()
  app.use(express.json())
  app.use('/api/v1', fwd.middleware)
  // The companion's own routes.
  app.all('/api/v1/*rest', (req, res) => { res.status(200).json({ from: 'companion', path: req.path }) })
  return { app, fwd, calls, advance: (ms: number) => { now += ms } }
}

describe('macAnswers', () => {
  it.each([
    ['no snapshot', null, 'no-leader'],
    ['no bridge', fresh({ bridge: false }), 'no-bridge'],
    ['never heard', fresh({ heard: false }), 'primary-unheard'],
    ['silent for three beats', fresh({ lastSeenAt: NOW - 46_000 }), 'primary-silent'],
    ['silent past a short takeover window', fresh({ lastSeenAt: NOW - 7_000, takeoverMs: 6_000 }), 'primary-silent'],
    ['the companion leads a host', fresh({ leading: 1 }), 'companion-leads'],
    ['the user does not allow it', fresh({ backupAllowed: false }), 'not-allowed'],
    ['no heartbeat said', fresh({ backupAllowed: null }), 'not-allowed'],
  ])('%s: %s', (_what, snapshot, why) => {
    expect(macAnswers(snapshot as PrimarySnapshot | null, NOW, 0, 0)).toBe(why)
  })

  it('a suspect Mac is asked again once it is heard after the failure', () => {
    expect(macAnswers(fresh({ lastSeenAt: NOW - 3_000 }), NOW, NOW - 2_000, 0)).toBe('primary-suspect')
    expect(macAnswers(fresh({ lastSeenAt: NOW - 1_000 }), NOW, NOW - 2_000, 0)).toBeNull()
    // Dialing a new bridge is being heard: no wait for the next heartbeat.
    expect(macAnswers(fresh({ lastSeenAt: NOW - 3_000, bridgeSince: NOW - 1_000 }), NOW, NOW - 2_000, 0)).toBeNull()
    // One that replaced the old bridge while the call was out counts too: the call failed only after it.
    expect(macAnswers(fresh({ lastSeenAt: NOW - 3_000, bridgeSince: NOW - 2_000 }), NOW, NOW - 2_000, 0, NOW - 2_500)).toBeNull()
  })

  it('away, for a route with a copy: no bridge, silent, suspect, or the companion leads; not when unknown', async () => {
    const away = async (snapshot: PrimarySnapshot | null, setup?: (h: ReturnType<typeof harness>) => Promise<void>) => {
      const h = harness({ primary: () => snapshot, call: async () => ({ ok: false, failure: { kind: 'bridge_offline', message: 'timed out', notSent: false } }) })
      if (setup) await setup(h)
      return h.fwd.primaryAway()
    }
    expect(await away(fresh({ bridge: false }))).toBe(true)
    expect(await away(fresh({ lastSeenAt: NOW - 120_000 }))).toBe(true)
    expect(await away(fresh({ leading: 1 }))).toBe(true)
    // A read went out and came back unanswered: away until the Mac is heard again.
    expect(await away(fresh({ lastSeenAt: NOW - 1_000 }), async (h) => { await request(h.app).get('/api/v1/usage/overview') })).toBe(true)
    // Unknown is not away: the route asks the Mac as it did.
    expect(await away(null)).toBe(false)
    expect(await away(fresh({ heard: false }))).toBe(false)
    // Up, whatever the forward itself may do.
    expect(await away(fresh())).toBe(false)
    expect(await away(fresh({ backupAllowed: false }))).toBe(false)
  })

  it('the leader presence every follower route reads (core/server-role.ts) is the same view', async () => {
    const presence = (snapshot: PrimarySnapshot | null) => harness({ primary: () => snapshot }).fwd.presence()
    expect(await presence(fresh())).toEqual({ answers: true, why: 'answers' })
    expect(await presence(fresh({ backupAllowed: false }))).toEqual({ answers: true, why: 'not-allowed' })
    expect(await presence(null)).toEqual({ answers: true, why: 'no-leader' })
    expect(await presence(fresh({ bridge: false }))).toEqual({ answers: false, why: 'no-bridge' })
    expect(await presence(fresh({ leading: 1 }))).toEqual({ answers: false, why: 'companion-leads' })
  })

  it('an old Mac rests until its time is up', () => {
    expect(macAnswers(fresh(), NOW, 0, NOW + 1)).toBe('primary-too-old')
    expect(macAnswers(fresh(), NOW, 0, NOW)).toBeNull()
  })
})

describe('the forward middleware', () => {
  it('forwards a call the companion does not keep, and sends the Mac\'s answer back as it came', async () => {
    const h = harness({ call: async () => reply(201, { ok: true, renamed: 'Acme2' }, { 'content-type': 'application/json', etag: '"e1"', 'x-walnut-api': '1' }) })
    const res = await request(h.app).patch('/api/v1/projects/Acme?x=1').set('Authorization', 'Bearer phone').send({ name: 'Acme2' })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ ok: true, renamed: 'Acme2' })
    expect(res.headers.etag).toBe('"e1"')
    expect(res.headers['x-walnut-api']).toBe('1')
    expect(res.headers['x-walnut-answered-by']).toBe('primary')
    expect(h.calls).toHaveLength(1)
    const p = h.calls[0].params
    expect(p).toMatchObject({ method: 'PATCH', url: '/api/v1/projects/Acme?x=1' })
    expect(JSON.parse(Buffer.from(String(p.data), 'base64').toString('utf8'))).toEqual({ name: 'Acme2' })
    expect(p.size).toBe(Buffer.byteLength(JSON.stringify({ name: 'Acme2' })))
    // No credential crosses.
    expect(JSON.stringify(p.headers)).not.toMatch(/phone|authorization/i)
    // A write waits longer than a read, and the Mac gives up first.
    expect(h.calls[0].timeoutMs).toBe(25_000)
    expect(p.timeoutMs).toBe(23_000)
    expect(h.fwd.status().forwarded).toBe(1)
  })

  it('every call about a session this box runs itself stays here, the Mac up; any other session\'s goes to the Mac', async () => {
    const h = harness({ ownSession: (sid) => sid === 'own-1' })
    const row = encodeURIComponent(activityRef('own-1', 'msg-1', { kind: 'tool', index: 0 }) ?? '')
    expect(row).not.toBe('')
    const own: Array<[string, string]> = [
      ['get', '/sessions/own-1'], ['patch', '/sessions/own-1'], ['post', '/sessions/own-1/interrupt'],
      ['get', '/sessions/own-1/settings?details=1'], ['delete', '/sessions/own-1/queue/m1'], ['get', `/activity/detail?ref=${row}`],
    ]
    for (const [method, url] of own) {
      const res = await request(h.app)[method as 'get'](`/api/v1${url}`)
      expect([url, res.headers['x-walnut-answered-by']]).toEqual([url, 'companion'])
    }
    expect(h.calls).toHaveLength(0)
    for (const url of ['/sessions/mac-1', '/sessions/recent', '/tasks/own-1/threads']) {
      expect((await request(h.app).get(`/api/v1${url}`)).headers['x-walnut-answered-by']).toBe('primary')
    }
  })

  it('a picture uploaded to this box goes to the Mac inline; one that is not here is refused here, the Mac never asked', async () => {
    // The console on the companion uploads to its own disk, which the Mac cannot read (2026-11-25).
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4630000000049454e44ae426082', 'hex')
    const name = `fwd-${process.pid}-${Date.now()}.png`
    await fs.mkdir(IMAGES_DIR, { recursive: true })
    await fs.writeFile(path.join(IMAGES_DIR, name), png)
    try {
      const h = harness()
      const res = await request(h.app).post('/api/v1/tasks/t1/threads').send({ text: 'see this', thread: 'th-1', imageRefs: [{ filename: name }] })
      expect(res.status).toBe(200)
      const sent = JSON.parse(Buffer.from(String(h.calls[0].params.data), 'base64').toString('utf8'))
      expect(sent).toEqual({ text: 'see this', thread: 'th-1', images: [{ data: png.toString('base64'), mediaType: 'image/png' }] })

      const gone = await request(h.app).post('/api/v1/tasks/t1/threads').send({ text: 'and this', thread: 'th-1', imageRefs: [{ filename: 'not-here-0000.png' }] })
      expect(gone.status).toBe(400)
      expect(gone.body.error.code).toBe('image_not_found')
      expect(h.calls).toHaveLength(1)

      // No pictures, or the call's own inline ones: the body goes as it came.
      await request(h.app).post('/api/v1/tasks/t1/threads').send({ text: 'words only' })
      expect(JSON.parse(Buffer.from(String(h.calls[1].params.data), 'base64').toString('utf8'))).toEqual({ text: 'words only' })
    } finally {
      await fs.rm(path.join(IMAGES_DIR, name), { force: true })
    }
  })

  it('a read waits less', async () => {
    const h = harness()
    await request(h.app).get('/api/v1/usage/overview')
    expect(h.calls[0].timeoutMs).toBe(8_000)
    expect(h.calls[0].params.data).toBeUndefined()
  })

  it('passes a 304 and a 204 through without a body', async () => {
    const h = harness({ call: async (p) => ({ ok: true, result: { status: String(p.url).endsWith('/usage/a') ? 304 : 204, headers: {}, size: 0, data: '' } }) })
    expect((await request(h.app).get('/api/v1/usage/a')).status).toBe(304)
    expect((await request(h.app).delete('/api/v1/routines/r1')).status).toBe(204)
  })

  it.each([
    ['a kept route', 'get', '/api/v1/tasks'],
    ['a stream', 'get', '/api/v1/events'],
    ['a send', 'post', '/api/v1/sessions/abc/messages'],
  ])('%s is answered here and the Mac never asked', async (_what, verb, path) => {
    const h = harness()
    const res = await (request(h.app) as unknown as Record<string, (p: string) => request.Test>)[verb](path)
    expect(res.body.from).toBe('companion')
    expect(res.headers['x-walnut-answered-by']).toBe('companion')
    expect(h.calls).toHaveLength(0)
  })

  it.each([
    ['the Mac is silent', () => fresh({ lastSeenAt: NOW - 60_000 }), 'primary-silent'],
    ['the companion leads', () => fresh({ leading: 2 }), 'companion-leads'],
    ['the user does not allow it', () => fresh({ backupAllowed: false }), 'not-allowed'],
    ['no bridge', () => fresh({ bridge: false }), 'no-bridge'],
  ])('%s: answered here', async (_what, primary, why) => {
    const h = harness({ primary })
    const res = await request(h.app).get('/api/v1/usage/overview')
    expect(res.body.from).toBe('companion')
    expect(h.calls).toHaveLength(0)
    expect(h.fwd.status().answeredHere[why]).toBe(1)
  })

  // The r4d gate's R6: a HEAD of a GET-only kept route went to the Mac.
  it('a HEAD of a kept read is answered here like its GET; a HEAD the companion does not keep is forwarded', async () => {
    const h = harness()
    for (const path of ['/api/v1/sessions/abc/messages/qm-mobile-1', '/api/v1/sessions/abc/queue']) {
      const res = await request(h.app).head(path)
      expect(res.status, path).toBe(200)
      expect(res.headers['x-walnut-answered-by'], path).toBe('companion')
    }
    expect(h.calls).toHaveLength(0)
    expect((await request(h.app).head('/api/v1/usage/overview')).status).toBe(200)
    expect(h.calls.map((c) => c.params.method)).toEqual(['HEAD'])
  })

  it('turned off: answered here', async () => {
    const h = harness({ enabled: false })
    expect((await request(h.app).get('/api/v1/usage/overview')).body.from).toBe('companion')
    expect(h.calls).toHaveLength(0)
  })

  it('this server\'s own op call keeps its own path; a phone\'s goes to the Mac', async () => {
    const h = harness({ ownToken: 'self-token' })
    const own = await request(h.app).post('/api/v1/actions/invoke').set('Authorization', 'Bearer self-token').send({ tool: 'task_list' })
    expect(own.body.from).toBe('companion')
    expect(h.calls).toHaveLength(0)
    expect(h.fwd.status().answeredHere['own-call']).toBe(1)
    const phone = await request(h.app).post('/api/v1/actions/invoke').set('Authorization', 'Bearer phone').send({ tool: 'task_list' })
    expect(phone.body.from).toBe('mac')
  })

  it('a body that is not JSON stays here', async () => {
    const h = harness()
    const res = await request(h.app).post('/api/v1/memory/global').set('Content-Type', 'text/plain').send('hello')
    expect(res.body.from).toBe('companion')
    expect(h.calls).toHaveLength(0)
  })

  it('a refusal and a call that never left are answered here, writes included', async () => {
    const refused = harness({ call: async () => ({ ok: false, failure: { kind: 'error', status: 400, code: 'forward_refused', message: 'kept' } }) })
    expect((await request(refused.app).put('/api/v1/memory/global').send({ content: 'x' })).body.from).toBe('companion')
    const notSent = harness({ call: async () => ({ ok: false, failure: { kind: 'bridge_offline', message: 'no bridge', notSent: true } }) })
    expect((await request(notSent.app).put('/api/v1/memory/global').send({ content: 'x' })).body.from).toBe('companion')
    // Neither makes the Mac suspect: the next call is forwarded again.
    expect(notSent.fwd.status().suspectAt).toBeNull()
  })

  it('an old Mac is answered here and rests for ten minutes', async () => {
    const h = harness({ call: async () => ({ ok: false, failure: { kind: 'needs_upgrade', message: 'old' } }) })
    expect((await request(h.app).get('/api/v1/usage/overview')).body.from).toBe('companion')
    expect((await request(h.app).get('/api/v1/usage/overview')).body.from).toBe('companion')
    expect(h.calls).toHaveLength(1)
    h.advance(10 * 60_000 + 1)
    await request(h.app).get('/api/v1/usage/overview')
    expect(h.calls).toHaveLength(2)
  })

  it('a read that went out unanswered is answered here, and the Mac is not asked again until it is heard', async () => {
    let lastSeenAt = NOW - 1_000
    const h = harness({
      primary: () => fresh({ lastSeenAt }),
      call: async () => ({ ok: false, failure: { kind: 'bridge_offline', message: 'timed out', notSent: false } }),
    })
    expect((await request(h.app).get('/api/v1/usage/overview')).body.from).toBe('companion')
    expect((await request(h.app).get('/api/v1/usage/overview')).body.from).toBe('companion')
    expect(h.calls).toHaveLength(1)
    expect(h.fwd.status().answeredHere['primary-suspect']).toBe(1)
    // A heartbeat after the failure: asked again.
    h.advance(2_000)
    lastSeenAt = NOW + 1_000
    await request(h.app).get('/api/v1/usage/overview')
    expect(h.calls).toHaveLength(2)
  })

  it('a write that went out unanswered is a 504 that says it may have been applied, never run here', async () => {
    const h = harness({ call: async () => ({ ok: false, failure: { kind: 'error', status: 504, code: 'forward_failed', message: 'timed out' } }) })
    const res = await request(h.app).patch('/api/v1/projects/Acme').send({ name: 'B' })
    expect(res.status).toBe(504)
    expect(res.body.error.code).toBe('primary_timeout')
    expect(res.body.error.message).toMatch(/may have applied/)
    expect(res.body.from).toBeUndefined()
    expect(h.fwd.status().unanswered).toBe(1)
  })

  it('the person\'s tap on an approval of the Mac\'s that went out unanswered is taken here when this box holds that ask: the Mac keeps one answer per ask', async () => {
    const MAC_ID = 'apr-Ab3_xYz09-Qw'
    const failed = async (): Promise<CallOutcome> => ({ ok: false, failure: { kind: 'error', status: 504, code: 'forward_failed', message: 'timed out' } })
    const tap = (h: ReturnType<typeof harness>, p: string) => request(h.app).post(p).send({ decision: 'deny' })
    // The Mac fell asleep under the call: it was asked once, and the answer is not lost.
    const held = harness({ call: failed, macAsks: [MAC_ID] })
    const kept = await tap(held, `/api/v1/approvals/${MAC_ID}/answer`)
    expect(kept.status).toBe(200)
    expect(kept.body.from).toBe('companion')
    expect(held.calls).toHaveLength(1)
    // An ask this box holds no copy of, and every other write of an approval: may have been applied, as any write.
    for (const p of ['/api/v1/approvals/apr-Zz3_xYz09-Qw/answer', `/api/v1/approvals/${MAC_ID}/consume`, `/api/v1/approvals/${MAC_ID}/cancel`]) {
      const res = await tap(harness({ call: failed, macAsks: [MAC_ID] }), p)
      expect(res.status, p).toBe(504)
      expect(res.body.error.code, p).toBe('primary_timeout')
    }
  })

  it('a reply too large to carry: a read is answered here, a write says it was applied', async () => {
    const h = harness({ call: async () => ({ ok: true, result: { status: 200, headers: {}, size: 300_000, tooLarge: true } }) })
    expect((await request(h.app).get('/api/v1/usage/recent')).body.from).toBe('companion')
    const w = await request(h.app).post('/api/v1/routines').send({ name: 'r' })
    expect(w.status).toBe(200)
    expect(w.body.from).toBeUndefined()
    expect(w.body.note).toMatch(/Applied on the Mac/)
    expect(w.headers['x-walnut-answered-by']).toBe('primary')
  })

  it('at most 16 reads are in flight; the next one is answered here', async () => {
    const releases: Array<() => void> = []
    const h = harness({ call: () => new Promise((resolve) => { releases.push(() => resolve(reply(200, { from: 'mac' }))) }) })
    const pending = Array.from({ length: 16 }, () => request(h.app).get('/api/v1/usage/overview').then((r) => r))
    while (releases.length < 16) await new Promise((r) => setTimeout(r, 5))
    const extra = await request(h.app).get('/api/v1/usage/overview')
    expect(extra.body.from).toBe('companion')
    for (const release of releases) release()
    const done = await Promise.all(pending)
    expect(done.every((r) => r.body.from === 'mac')).toBe(true)
    expect(h.fwd.status().answeredHere.busy).toBe(1)
  })
})

// The forward on a stream ('bridge-stream-v1', replica plan WP13).
//
// Real pieces end to end, in one process: the companion's stream endpoint
// (link-stream.ts), the daemon's pair table (stream-relay-core.ts, the bridge
// may open to the primary only), the Mac's endpoint, the Mac's companion door
// (stream-door.ts) and a stand-in for the Mac's own routes listening on a port.
import http from 'node:http'
import net from 'node:net'
import { WebSocketServer, WebSocket } from 'ws'
import { createStreamRelay } from '../../../src/providers/stream-relay-core.js'
import { createStreamEndpoint, type StreamEndpoint } from '../../../src/lib/link-stream.js'
import { createCompanionDoor } from '../../../src/web/v1-forward/stream-door.js'
import { forwardUpgrade } from '../../../src/host-server/proxy.js'
import { afterAll } from 'vitest'
import { responseCompression } from '../../../src/web/middleware/response-compression.js'

/** A long list as a phone reads it: 1,500 threads, about 1.2 MB of JSON. */
const THREADS = { threads: Array.from({ length: 1_500 }, (_, i) => ({ id: `th-${i}`, title: `Thread ${i}`, state: i % 3 ? 'done' : 'needs', tldr: `Where thread ${i} stands, in one line of plain words `.repeat(12) })) }

type RelayLink = { name: 'bridge' | 'primary'; ep: StreamEndpoint | null; up: boolean }

/** The Mac's own routes: echo what crossed (method, path, the caller headers, the body size). */
async function macRoutes(): Promise<{ port: number; seen: Array<Record<string, unknown>>; wss: WebSocketServer; close: () => Promise<void> }> {
  const seen: Array<Record<string, unknown>> = []
  const app = express()
  app.use(responseCompression())
  app.use(express.json({ limit: '15mb' }))
  app.all('/api/v1/*rest', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? JSON.stringify(req.body) : ''
    seen.push({ method: req.method, path: req.originalUrl, origin: req.headers['x-walnut-origin'], auth: req.headers.authorization ?? null, size: body.length })
    if (req.path === '/api/v1/big') { res.status(200).type('application/octet-stream').send(Buffer.alloc(3 * 1024 * 1024 + 5, 7)); return }
    if (req.path === '/api/v1/tasks/lead/threads') { res.json(THREADS); return }
    if (req.path === '/api/v1/slow') { setTimeout(() => { if (!res.writableEnded && !res.destroyed) res.json({ from: 'mac', slow: true }) }, 1_500); return }
    res.status(req.method === 'GET' ? 200 : 201).setHeader('x-walnut-op', 'mac').json({ from: 'mac', size: body.length })
  })
  const server = http.createServer(app)
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/api/v1/live') { socket.destroy(); return }
    seen.push({ upgrade: req.url, origin: req.headers['x-walnut-origin'], auth: req.headers.authorization ?? null })
    wss.handleUpgrade(req, socket, head, (ws) => { ws.on('message', (m) => ws.send(`mac:${m.toString()}`)) })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return { port: (server.address() as net.AddressInfo).port, seen, wss, close: () => new Promise((r) => { wss.close(); server.close(() => r()) }) }
}

/** The bridge (companion) and the Mac's link on one in-memory daemon. */
function streamHarness(macPort: () => number | null, opts: { macAccepts?: boolean; relayOrigin?: string; idleMs?: number; afterAnswerMs?: number } = {}) {
  /** What the Mac's own link carried up to the companion. */
  const up = { bytes: 0 }
  const relay = createStreamRelay<RelayLink>({
    send: (link, ev, data) => { if (link.name === 'bridge') up.bytes += JSON.stringify(data).length; queueMicrotask(() => { if (link.up) link.ep?.handle({ ev, ...data }) }) },
    log: () => {},
  })
  const bridge: RelayLink = { name: 'bridge', ep: null, up: true }
  const primary: RelayLink = { name: 'primary', ep: null, up: true }
  const opens: Array<{ to: unknown }> = []
  const daemonGets = (from: RelayLink) => (frame: Record<string, unknown>) => {
    if (!from.up) throw new Error('link down')
    queueMicrotask(() => {
      const cmd = String(frame.cmd)
      if (cmd === 'stream.open') {
        opens.push({ to: frame.to })
        // The daemon's rule (streamTarget): the bridge opens to the primary only.
        const to = from === bridge && frame.to === 'primary' && primary.up ? primary : null
        relay.open(from, frame.sid, to, { from: 'companion' }, from === bridge && frame.to !== 'primary' ? 'the companion opens streams to the primary only' : 'no primary server connected')
      } else relay.frame(from, cmd.slice('stream.'.length), frame)
    })
  }
  const door = createCompanionDoor({ root: () => (macPort() ? `http://127.0.0.1:${macPort()}` : null), idleMs: opts.idleMs, afterAnswerMs: opts.afterAnswerMs })
  bridge.ep = createStreamEndpoint({ send: daemonGets(bridge), openTimeoutMs: 2_000 })
  primary.ep = createStreamEndpoint({
    send: daemonGets(primary), openTimeoutMs: 2_000,
    accept: (info) => (info.from === 'companion' && opts.macAccepts !== false ? (s) => door.accept(s, opts.relayOrigin) : null),
  })
  return { relay, bridge, primary, door, opens, up }
}

function forwardOver(s: ReturnType<typeof streamHarness>, opts: { capable?: () => boolean; open?: () => Promise<import('node:stream').Duplex> } = {}) {
  const calls: Array<Record<string, unknown>> = []
  const fwd = createV1Forward({
    now: () => Date.now(),
    enabled: () => true,
    primary: async () => fresh({ lastSeenAt: Date.now() - 1_000 }),
    call: async (params) => { calls.push(params); return reply(200, { from: 'mac-over-server-http' }) },
    stream: { capable: opts.capable ?? (() => true), open: opts.open ?? (() => s.bridge.ep!.open('primary', { purpose: 'web' })) },
  })
  const app = express()
  app.use(express.json({ limit: '15mb' }))
  app.use('/api/v1', fwd.middleware)
  app.all('/api/v1/*rest', (req, res) => { res.status(200).json({ from: 'companion', path: req.path }) })
  return { app, fwd, calls }
}

describe('the forward on a stream (bridge-stream-v1)', () => {
  let mac: Awaited<ReturnType<typeof macRoutes>>
  const closers: Array<() => unknown> = []
  afterAll(async () => { for (const c of closers) await c(); await mac?.close() })
  const setup = async (opts?: { macAccepts?: boolean }) => {
    mac ??= await macRoutes()
    const s = streamHarness(() => mac.port, opts)
    closers.push(() => s.door.close())
    return s
  }

  it('a call goes on the stream: the Mac\'s status, headers and body; the phone\'s token never crosses', async () => {
    const s = await setup()
    const h = forwardOver(s)
    const r = await request(h.app).patch('/api/v1/projects/Acme?x=1').set('Authorization', 'Bearer phone-token').send({ name: 'Acme 2' })
    expect(r.status).toBe(201)
    expect(r.headers['x-walnut-answered-by']).toBe('primary')
    expect(r.headers['x-walnut-op']).toBe('mac')
    expect(r.body).toEqual({ from: 'mac', size: JSON.stringify({ name: 'Acme 2' }).length })
    expect(mac.seen.at(-1)).toMatchObject({ method: 'PATCH', path: '/api/v1/projects/Acme?x=1', origin: 'remote-http', auth: null })
    expect(h.calls).toHaveLength(0)
    expect(h.fwd.status()).toMatchObject({ forwarded: 1, streamed: 1 })
    expect(s.opens).toEqual([{ to: 'primary' }])
  })

  it('a long list goes up the Mac\'s line packed, and reaches the phone as it was (2026-12-25: 250 MB of one list in ten minutes)', async () => {
    const s = await setup()
    const h = forwardOver(s)
    const whole = JSON.stringify(THREADS).length
    const packed = await request(h.app).get('/api/v1/tasks/lead/threads').set('Accept-Encoding', 'gzip, deflate, br')
    expect(packed.body).toEqual(THREADS)
    expect(packed.headers['content-encoding']).toMatch(/^(br|gzip)$/)
    expect(s.up.bytes).toBeLessThan(whole / 4)
    // A phone that takes none gets it plain (an older companion never says what its phone takes, the same).
    s.up.bytes = 0
    const plain = await request(h.app).get('/api/v1/tasks/lead/threads').set('Accept-Encoding', 'identity')
    expect(plain.body).toEqual(THREADS)
    expect(plain.headers['content-encoding']).toBeUndefined()
    const head = await request(h.app).head('/api/v1/tasks/lead/threads').set('Accept-Encoding', 'gzip')
    expect(head.status).toBe(200)
    const again = await request(h.app).get('/api/v1/tasks/lead/threads').set('Accept-Encoding', 'gzip').set('If-None-Match', packed.headers.etag as string)
    expect(again.status).toBe(304)
    expect(s.up.bytes).toBeGreaterThan(whole)
  })

  it('no size cap: a 4 MB body goes to the Mac and a 3 MB reply comes back', async () => {
    const s = await setup()
    const h = forwardOver(s)
    const big = { text: 'x'.repeat(4 * 1024 * 1024) }
    const w = await request(h.app).post('/api/v1/notes/content/big.md').send(big)
    expect(w.status).toBe(201)
    expect(w.body.size).toBe(JSON.stringify(big).length)
    const r = await request(h.app).get('/api/v1/big').buffer(true).parse((res, cb) => { const parts: Buffer[] = []; res.on('data', (b: Buffer) => parts.push(b)); res.on('end', () => cb(null, Buffer.concat(parts))) })
    expect(r.status).toBe(200)
    expect((r.body as Buffer).length).toBe(3 * 1024 * 1024 + 5)
    expect(h.calls).toHaveLength(0)
    // The same body over server.http stays on the companion (its frame keeps the 1 MB cap).
    const old = forwardOver(s, { capable: () => false })
    const o = await request(old.app).post('/api/v1/notes/content/big.md').send(big)
    expect(o.body).toMatchObject({ from: 'companion' })
    expect(old.fwd.status().answeredHere).toMatchObject({ 'body-size': 1 })
  })

  it('a daemon without the cap: server.http as today', async () => {
    const s = await setup()
    const h = forwardOver(s, { capable: () => false })
    const r = await request(h.app).get('/api/v1/usage/overview')
    expect(r.body).toEqual({ from: 'mac-over-server-http' })
    expect(h.calls).toHaveLength(1)
    expect(h.fwd.status()).toMatchObject({ forwarded: 1, streamed: 0, streamRefused: 0 })
  })

  it('a stream refused at once was never sent: the call goes as one server.http frame, as before; the Mac is not suspect', async () => {
    const s = await setup()
    s.primary.up = false
    const h = forwardOver(s)
    const w = await request(h.app).put('/api/v1/memory/user').send({ content: 'x' })
    expect(w.body).toEqual({ from: 'mac-over-server-http' })
    expect(h.calls).toHaveLength(1)
    expect(h.fwd.status()).toMatchObject({ forwarded: 1, streamed: 0, streamRefused: 1, suspectAt: null })
    // ...its frame cap included: a 2 MB body stays on the companion.
    const big = await request(h.app).put('/api/v1/memory/user').send({ content: 'y'.repeat(2 * 1024 * 1024) })
    expect(big.body).toMatchObject({ from: 'companion' })
    expect(h.fwd.status().answeredHere).toMatchObject({ 'body-size': 1 })
    // A Mac whose link takes no companion stream: the same.
    const s2 = await setup({ macAccepts: false })
    const h2 = forwardOver(s2)
    expect((await request(h2.app).get('/api/v1/usage/overview')).body).toEqual({ from: 'mac-over-server-http' })
    expect(h2.calls).toHaveLength(1)
  })

  it('a stream the daemon or the Mac never answers: no second wait, the Mac is suspect until heard', async () => {
    const s = await setup()
    let opens = 0
    const h = forwardOver(s, { open: () => { opens++; return new Promise(() => { /* the daemon is frozen */ }) } })
    const started = Date.now()
    const r = await request(h.app).get('/api/v1/usage/overview')
    expect(r.body).toMatchObject({ from: 'companion' })
    expect(Date.now() - started).toBeGreaterThanOrEqual(7_500)
    expect(h.fwd.status().answeredHere).toMatchObject({ unanswered: 1 })
    expect(h.fwd.status().suspectAt).not.toBeNull()
    const r2 = await request(h.app).get('/api/v1/usage/overview')
    expect(r2.body).toMatchObject({ from: 'companion' })
    // Answered here because the Mac is suspect, with no second stream opened to wait on.
    expect(h.fwd.status().answeredHere).toMatchObject({ unanswered: 1, 'primary-suspect': 1 })
    expect(opens).toBe(1)
    expect(h.calls).toHaveLength(0)
  }, 30_000)

  // 2026-11-08: the phone cancelled a session's controls read, the cut read as the Mac's
  // silence, and the Threads read right after was refused here ("could not get them").
  it('a call the phone cancels before the Mac answers is no mark against the Mac: the next read still goes there', async () => {
    const s = await setup()
    const h = forwardOver(s)
    await expect(request(h.app).get('/api/v1/slow').timeout(300)).rejects.toThrow()
    await vi.waitFor(() => expect(h.fwd.status()).toMatchObject({ suspectAt: null, callerGone: 1 }))
    expect(h.fwd.status().answeredHere).not.toHaveProperty('unanswered')
    const next = await request(h.app).get('/api/v1/tasks/t1/threads?open=1')
    expect(next.headers['x-walnut-answered-by']).toBe('primary')
    expect(next.body).toMatchObject({ from: 'mac' })
    expect(h.fwd.status().answeredHere).not.toHaveProperty('primary-suspect')
  })

  it('a phone that leaves while the stream still opens is no mark against the Mac either, and the stream is let go', async () => {
    const s = await setup()
    let opened: import('node:stream').Duplex | null = null
    const h = forwardOver(s, {
      open: () => new Promise((resolve) => setTimeout(() => {
        void s.bridge.ep!.open('primary', { purpose: 'web' }).then((d) => { opened = d; resolve(d) })
      }, 800)),
    })
    await expect(request(h.app).get('/api/v1/slow').timeout(200)).rejects.toThrow()
    // The stream opens 800 ms in; once it does, the gone caller lets it go.
    await vi.waitFor(() => expect((opened as { destroyed: boolean } | null)?.destroyed).toBe(true), { timeout: 5_000 })
    expect(h.fwd.status()).toMatchObject({ suspectAt: null, callerGone: 1 })
    expect(opened).not.toBeNull()
    expect(opened!.destroyed).toBe(true)
  })

  it('the Mac\'s door refuses what it would not run: answered here, nothing ran there', async () => {
    const s = streamHarness(() => null)
    closers.push(() => s.door.close())
    mac ??= await macRoutes()
    const before = mac.seen.length
    const h = forwardOver(s)
    const w = await request(h.app).post('/api/v1/actions/invoke').send({ tool: 'x' })
    expect(w.body).toMatchObject({ from: 'companion' })
    expect(h.fwd.status().answeredHere).toMatchObject({ refused: 1 })
    expect(mac.seen.length).toBe(before)
    expect(s.door.stats()).toMatchObject({ refused: 1, served: 0 })
  })
})

describe('no WebSocket crosses the stream (the Mac serves none under /api/v1)', () => {
  it('an upgrade sent on a stream is refused at the door, nothing reaches the Mac\'s routes', async () => {
    const mac = await macRoutes()
    const s = streamHarness(() => mac.port)
    // A companion that handed an upgrade to the stream, as proxy.ts hands a host server's.
    const companion = http.createServer()
    companion.on('upgrade', (req, socket, head) => {
      forwardUpgrade(req, socket, head, { kind: 'leader', connect: () => s.bridge.ep!.open('primary', { purpose: 'web' }) }, () => socket.destroy())
    })
    await new Promise<void>((r) => companion.listen(0, '127.0.0.1', () => r()))
    const port = (companion.address() as net.AddressInfo).port
    try {
      for (const path of ['/api/v1/live', '/api/v1/events']) {
        const got = await new Promise<{ status: number; refused: unknown }>((resolve) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { Authorization: 'Bearer phone-token' } })
          ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode ?? 0, refused: res.headers['x-walnut-forward-refused'] }))
          ws.on('open', () => { ws.close(); resolve({ status: 101, refused: null }) })
          ws.on('error', () => resolve({ status: -1, refused: null }))
        })
        expect(got).toEqual({ status: 404, refused: '1' })
      }
      expect(mac.seen.filter((x) => 'upgrade' in x)).toHaveLength(0)
      expect(s.door.stats()).toMatchObject({ refused: 2, served: 0 })
    } finally {
      s.door.close()
      await new Promise<void>((r) => companion.close(() => r()))
      await mac.close()
    }
  })
})

describe('the Mac takes a companion stream through its own daemon only (control-host-policy.ts, as server.http)', () => {
  it('through the Mac\'s own daemon the door takes it; through another host\'s daemon it is refused at the open', async () => {
    const { companionStreamAcceptor } = await import('../../../src/web/v1-forward/stream-door.js')
    expect(typeof companionStreamAcceptor('__local__', 's-acme-1')).toBe('function')
    expect(companionStreamAcceptor('marina', 's-acme-2')).toBeNull()
    expect(companionStreamAcceptor('', 's-acme-3')).toBeNull()
  })

  it('a call acts for whom the relaying daemon acts: a paired client, never above it', async () => {
    const mac = await macRoutes()
    try {
      // The relay origin of a remote host (kept for safety, as target.ts keeps it) lowers the call.
      const s = streamHarness(() => mac.port, { relayOrigin: 'host:marina' })
      const h = forwardOver(s)
      expect((await request(h.app).get('/api/v1/usage/overview')).status).toBe(200)
      expect(mac.seen.at(-1)).toMatchObject({ origin: 'host:marina', auth: null })
      // A local origin never lifts it above a paired client.
      const s2 = streamHarness(() => mac.port, { relayOrigin: '__local__' })
      const h2 = forwardOver(s2)
      expect((await request(h2.app).get('/api/v1/usage/overview')).status).toBe(200)
      expect(mac.seen.at(-1)).toMatchObject({ origin: 'remote-http', auth: null })
      s.door.close()
      s2.door.close()
    } finally {
      await mac.close()
    }
  })
})

describe('the Mac\'s door when its own route cannot be reached (the listener closing in a shutdown)', () => {
  it('a read is answered from the copy, a write is told it may have applied; no loopback detail reaches the phone', async () => {
    // A port that took a listener and lost it: the door's own call is refused.
    const gone = http.createServer()
    await new Promise<void>((r) => gone.listen(0, '127.0.0.1', () => r()))
    const port = (gone.address() as net.AddressInfo).port
    await new Promise<void>((r) => gone.close(() => r()))
    const s = streamHarness(() => port)
    try {
      const h = forwardOver(s)
      const r = await request(h.app).get('/api/v1/usage/overview')
      expect(r.body).toMatchObject({ from: 'companion' })
      expect(h.fwd.status().answeredHere).toMatchObject({ unanswered: 1 })
      expect(h.fwd.status().suspectAt).not.toBeNull()
      const h2 = forwardOver(s)
      const w = await request(h2.app).put('/api/v1/memory/user').send({ content: 'x' })
      expect(w.status).toBe(504)
      expect(w.body.error.code).toBe('primary_timeout')
      expect(JSON.stringify(w.body)).not.toMatch(/ECONNREFUSED|127\.0\.0\.1/)
      expect(h2.calls).toHaveLength(0)
    } finally {
      s.door.close()
    }
  })
})

describe('the door closes a stream that idles (a stream has no socket timeouts)', () => {
  it('a stream that sends no request is closed; one left open after its answer is closed too', async () => {
    const mac = await macRoutes()
    const s = streamHarness(() => mac.port, { idleMs: 150, afterAnswerMs: 150 })
    try {
      const closed = (d: import('node:stream').Duplex) => new Promise<number>((resolve) => {
        const t0 = Date.now()
        d.on('close', () => resolve(Date.now() - t0))
        d.on('end', () => resolve(Date.now() - t0))
        d.on('error', () => resolve(Date.now() - t0))
        d.resume()
      })
      const quiet = await s.bridge.ep!.open('primary', { purpose: 'web' })
      expect(await closed(quiet)).toBeLessThan(3_000)
      // A keep-alive call whose companion never closes the stream after the answer.
      const kept = await s.bridge.ep!.open('primary', { purpose: 'web' })
      const answered = new Promise<string>((resolve) => { let got = ''; kept.on('data', (b: Buffer) => { got += b.toString(); if (got.includes('"from":"mac"')) resolve(got) }) })
      const done = closed(kept)
      kept.write('GET /api/v1/usage/overview HTTP/1.1\r\nHost: primary\r\nConnection: keep-alive\r\n\r\n')
      expect(await answered).toMatch(/^HTTP\/1\.1 200/)
      expect(await done).toBeLessThan(3_000)
    } finally {
      s.door.close()
      await mac.close()
    }
  })
})

describe('the door is off by boot policy: refused at the open, never a request with no answer', () => {
  it('a server that takes no companion stream refuses the open (the call goes as one server.http frame)', async () => {
    const { companionStreamAcceptor } = await import('../../../src/web/v1-forward/stream-door.js')
    const { _resetServerRoleForTesting } = await import('../../../src/core/server-role.js')
    const was = process.env.WALNUT_HOST_SERVER
    process.env.WALNUT_HOST_SERVER = '1'
    _resetServerRoleForTesting()
    try {
      expect(companionStreamAcceptor('__local__', 's-acme-9')).toBeNull()
    } finally {
      if (was === undefined) delete process.env.WALNUT_HOST_SERVER
      else process.env.WALNUT_HOST_SERVER = was
      _resetServerRoleForTesting()
    }
    expect(typeof companionStreamAcceptor('__local__', 's-acme-10')).toBe('function')
  })
})

describe('the leader\'s platform rides its answer, never the companion\'s own', () => {
  it('a Linux leader\'s header is passed on and the companion words follow it; a Mac leader\'s darwin takes them back', async () => {
    const { ownPlatform, setFollowerLeaderPlatform } = await import('../../../src/core/own-machine.js')
    const named = (platform: string) => ({ 'content-type': 'application/json', 'x-walnut-platform': platform })
    let status = 200
    let headers: Record<string, string> = named('linux')
    const h = harness({ call: async () => reply(status, { ok: status < 400 }, headers) })
    // The companion's own header (it learned a platform before) never rides the leader's answer.
    const app = express()
    app.use((_req, res, next) => { res.setHeader('x-walnut-platform', 'freebsd'); next() })
    app.use(h.app)
    setFollowerLeaderPlatform('darwin')
    const ask = () => request(app).get('/api/v1/projects').set('Authorization', 'Bearer phone')
    try {
      const fromLinux = await ask()
      expect(fromLinux.headers['x-walnut-platform']).toBe('linux')
      expect(ownPlatform({})).toBe('linux')
      // A Mac leader names its platform too: the words come back to "this Mac".
      headers = named('darwin')
      expect((await ask()).headers['x-walnut-platform']).toBe('darwin')
      expect(ownPlatform({})).toBe('darwin')
      headers = named('linux')
      await ask()
      expect(ownPlatform({})).toBe('linux')
      // An answer that names none (an older leader) says nothing new: the words stay as last known.
      headers = { 'content-type': 'application/json' }
      expect((await ask()).headers['x-walnut-platform']).toBeUndefined()
      expect(ownPlatform({})).toBe('linux')
      // Nor does a refusal, whatever it names (401, 403).
      headers = named('darwin')
      for (const refused of [401, 403]) {
        status = refused
        await ask()
        expect(ownPlatform({})).toBe('linux')
      }
      status = 200
      // A call that needs no credential says nothing of the leader's machine: the words stay.
      // (POST /v1/browser-pair, which a leader answers with no platform: auth.ts isPublicCall.)
      await request(app).post('/api/v1/browser-pair').send({ code: 'x' })
      expect(ownPlatform({})).toBe('linux')
      // Every one of them went to the leader.
      expect(h.calls).toHaveLength(7)
    } finally {
      setFollowerLeaderPlatform(null)
    }
  })
})

// A short drop of the bridge must not make the companion refuse a call only the Mac can answer: without
// a wait, it would answer every such call itself, with a refusal, until the Mac's next heartbeat.
describe('a call only the Mac can answer, across a short drop of the bridge', () => {
  const PRESS = '/api/v1/tasks/t1/threads/th-1'
  const cut: CallOutcome = { ok: false, failure: { kind: 'bridge_offline', message: 'the bridge closed', notSent: false } }

  it('waits for a bridge that just dropped, then goes to the Mac; every other call is answered here at once', async () => {
    let snap = fresh({ bridge: false, bridgeLostAt: NOW - 500 })
    let waits = 0
    const h = harness({ primary: () => snap, bridgeBack: async () => { waits++; snap = fresh({ bridgeSince: NOW }); return true } })
    expect((await request(h.app).get('/api/v1/usage/overview')).body).toMatchObject({ from: 'companion' })
    expect(waits).toBe(0)
    expect((await request(h.app).patch(PRESS).send({ ack_answers: [] })).body).toEqual({ from: 'mac' })
    expect(waits).toBe(1)
    expect(h.calls.map((c) => c.params.method)).toEqual(['PATCH'])
  })

  it('does not wait for a Mac gone longer, and answers here when the bridge stays down', async () => {
    let waits = 0
    const gone = harness({ primary: () => fresh({ bridge: false, bridgeLostAt: NOW - 60_000 }), bridgeBack: async () => { waits++; return false } })
    expect((await request(gone.app).patch(PRESS).send({})).body).toMatchObject({ from: 'companion' })
    expect(waits).toBe(0)
    const down = harness({ primary: () => fresh({ bridge: false, bridgeLostAt: NOW }), bridgeBack: async () => { waits++; return false } })
    expect((await request(down.app).patch(PRESS).send({})).body).toMatchObject({ from: 'companion' })
    expect(waits).toBe(1)
    expect(down.calls).toHaveLength(0)
  })

  it('a read cut by the drop is asked once more on the new bridge, and a press right after goes there', async () => {
    let snap = fresh({ lastSeenAt: NOW - 5_000, bridgeSince: NOW - 60_000 })
    let n = 0
    const h = harness({
      primary: () => snap,
      call: async () => (++n === 1 ? cut : reply(200, { from: 'mac' })),
      bridgeBack: async () => { snap = fresh({ lastSeenAt: NOW - 5_000, bridgeSince: NOW + 1_300 }); return true },
    })
    expect((await request(h.app).get('/api/v1/tasks/t1/threads?open=1')).body).toEqual({ from: 'mac' })
    expect((await request(h.app).patch(PRESS).send({})).body).toEqual({ from: 'mac' })
    expect(h.calls).toHaveLength(3)
    expect(h.fwd.status().answeredHere).toEqual({})
  })

  // The Mac's server restarts for a deploy in 4 to 15 s, and the phone gives up on a call after 30 s.
  it('waits long enough for a restart, and all the waits of one call stay under what the phone waits', async () => {
    let snap = fresh({ bridge: false, bridgeLostAt: NOW })
    let spent = 0
    const spend = (ms: number) => { spent += ms; h.advance(ms) }
    const waits: number[] = []
    const limits: number[] = []
    const h: ReturnType<typeof harness> = harness({
      primary: () => snap,
      bridgeBack: async (ms) => { waits.push(ms); spend(ms); snap = fresh({ lastSeenAt: NOW + spent, bridgeSince: NOW + spent }); return true },
      call: async (_p, t) => { limits.push(t); spend(t); snap = fresh({ lastSeenAt: NOW + spent, bridge: false, bridgeLostAt: NOW + spent }); return cut },
    })
    expect((await request(h.app).get('/api/v1/tasks/t1/threads?open=1')).body).toMatchObject({ from: 'companion' })
    expect(waits[0]).toBe(15_000)
    expect(limits, 'no time is left to ask a second time').toEqual([8_000])
    expect(spent).toBeLessThan(30_000)
    spent = 0
    snap = fresh({ bridge: false, bridgeLostAt: NOW + 28_000 })
    expect((await request(h.app).patch(PRESS).send({})).status).toBe(504)
    expect(spent).toBeLessThan(30_000)
  })

  // Found by using it: after a restart the Mac's daemon dials in before its server can take a call.
  it('a press that finds the bridge back and no server behind it yet is asked again till the server is up', async () => {
    const noServer: CallOutcome = { ok: false, failure: { kind: 'bridge_offline', message: 'no primary server connected', notSent: true } }
    // Linked, and its port not open yet (target.ts "This server is not listening yet").
    const notListening: CallOutcome = { ok: false, failure: { kind: 'error', status: 503, code: 'forward_refused', message: 'This server is not listening yet' } }
    let n = 0
    const back = harness({ primary: () => fresh({ bridgeSince: NOW - 500 }), call: async () => (++n < 3 ? noServer : n < 5 ? notListening : reply(200, { from: 'mac' })) })
    expect((await request(back.app).patch(PRESS).send({})).body).toEqual({ from: 'mac' })
    expect(n).toBe(5)
    // Every other call is answered here at once, and a server that stays away is not asked for ever.
    n = -1000
    expect((await request(back.app).get('/api/v1/usage/overview')).body).toMatchObject({ from: 'companion' })
    expect(n).toBe(-999)
    expect((await request(back.app).patch(PRESS).send({})).body).toMatchObject({ from: 'companion' })
    expect(n).toBeLessThan(-960)
    // A Mac whose server has been away for long is not waited for.
    const long = harness({ primary: () => fresh({ bridgeSince: NOW - 600_000 }), call: async () => { n++; return noServer } })
    n = 0
    expect((await request(long.app).patch(PRESS).send({})).body).toMatchObject({ from: 'companion' })
    expect(n).toBe(1)
  })

  it('a read cut by the restart also waits for the server behind the new bridge', async () => {
    const noServer: CallOutcome = { ok: false, failure: { kind: 'bridge_offline', message: 'no primary server connected', notSent: true } }
    let snap = fresh({ bridgeSince: NOW - 60_000 })
    let n = 0
    const h = harness({
      primary: () => snap,
      call: async () => (++n === 1 ? cut : n < 5 ? noServer : reply(200, { from: 'mac' })),
      bridgeBack: async () => { snap = fresh({ bridgeSince: NOW + 5_000, bridgeLostAt: NOW + 100 }); return true },
    })
    expect((await request(h.app).get('/api/v1/tasks/t1/threads?open=1')).body).toEqual({ from: 'mac' })
    expect(n).toBe(5)
  })

  it('a press whose phone left while it waited is not run', async () => {
    let left = () => {}
    const gone = new Promise<void>((done) => { left = done })
    let snap = fresh({ bridge: false, bridgeLostAt: NOW - 500 })
    const h = harness({
      primary: () => snap,
      bridgeBack: async () => { press.abort(); await gone; snap = fresh({ bridgeSince: NOW }); return true },
    })
    const server = h.app.listen(0)
    server.on('request', (_req, res) => { res.on('close', () => { left() }) })
    const press = request(server).patch(PRESS).send({})
    await press.catch(() => null)
    await gone
    await vi.waitFor(() => { expect(h.fwd.status().callerGone).toBe(1) })
    expect(h.calls).toHaveLength(0)
    server.close()
  })

  it('a read that ran out on a bridge still up is not asked twice, nor is a write that was cut', async () => {
    const h = harness({ primary: () => fresh({ bridgeSince: NOW - 60_000 }), call: async () => cut, bridgeBack: async () => true })
    expect((await request(h.app).get('/api/v1/tasks/t1/threads?open=1')).body).toMatchObject({ from: 'companion' })
    expect(h.calls).toHaveLength(1)
    // Suspect now, yet the press is still asked of the Mac: nothing here can answer it.
    const r = await request(h.app).patch(PRESS).send({})
    expect(r.status).toBe(504)
    expect(r.body.error).toMatchObject({ code: 'primary_timeout', sent: true })
    expect(h.calls).toHaveLength(2)
  })

  it('a list the Mac is slow with, read again and again, keeps no other call off it', async () => {
    let lastSeenAt = NOW - 5_000
    const h = harness({
      primary: () => fresh({ lastSeenAt, bridgeSince: NOW - 60_000 }),
      call: async (p) => (String(p.url).includes('/threads') ? cut : reply(200, { from: 'mac' })),
      bridgeBack: async () => true,
    })
    await request(h.app).get('/api/v1/tasks/t1/threads?open=1')
    h.advance(1_000)
    lastSeenAt = NOW + 500
    expect((await request(h.app).get('/api/v1/usage/overview')).body).toEqual({ from: 'mac' })
    await request(h.app).get('/api/v1/tasks/t1/threads?open=1')
    h.advance(1_000)
    await request(h.app).get('/api/v1/tasks/t1/threads?open=1')
    lastSeenAt = NOW + 1_500
    expect((await request(h.app).get('/api/v1/usage/overview')).body, 'the second read made no newer mark').toEqual({ from: 'mac' })
  })
})

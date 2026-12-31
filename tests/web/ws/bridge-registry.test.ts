/**
 * Cloud-side daemon bridge integration — real startServer({ port: 0 }) with
 * CLOUD_MODE, a bare `ws` client playing the daemon side of the /bridge
 * protocol, and a real phone-style SSE consumer.
 *
 * Covers: machine-token gate on /bridge (device token rejected, machine
 * accepted), machine token rejected on REST and /ws, hello registration →
 * status.bridgeHosts, POST send (this fake daemon predates session.message,
 * so the route falls back to the loss-safe direct sequence
 * status→send→appendUserMarker — marker strictly AFTER delivery),
 * daemon jsonl events reaching the phone SSE (including the additive tool
 * input/result previews), 409 session_dead, disconnect →
 * 503 + bridge-offline, and same-host replacement (code 4000).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { WebSocket } from 'ws'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-bridge-test', { CLOUD_MODE: true }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { createDevice, revokeDevice, notifyRevoked, setCompanionOwner, verifyDeviceToken, _resetDeviceAuthForTesting } from '../../../src/core/device-auth.js'
import { _resetAuthRateLimitForTesting } from '../../../src/web/middleware/auth-rate-limit.js'
import { OFFLINE_ANNOUNCE_DELAY_MS } from '../../../src/web/ws/bridge-presence.js'
import { watchTimers } from '../../helpers/wall-clock-cures.js'

let server: HttpServer
let port: number
let machineToken: string
let deviceToken: string
/** The leader's own server: the companion's owner, and a program (middleware/credential-class.ts). */
let ownerToken: string

const SID = 'bridge-test-session-01'
/** Credential-shaped fixture for the masking assertion (not a real key). */
const ACCESS_KEY_ID = 'AKIA' + 'ZZ4EXAMPLE7DEMO99' // split so the repo scanner never sees a key-shaped literal
const HOST = 'testhost'

function apiUrl(p: string): string {
  return `http://localhost:${port}${p}`
}

// ── Fake daemon: a ws client that answers the daemon RPC protocol ──

interface FakeDaemon {
  ws: WebSocket
  received: Array<Record<string, unknown>>
  closedWith: { code: number } | null
  send: (obj: Record<string, unknown>) => void
  close: () => void
}

function connectFakeDaemon(token: string, hostAlias: string, opts?: {
  alive?: boolean
  sendResult?: Record<string, unknown>
  ignorePing?: boolean
  deferHello?: boolean
  helloFields?: Record<string, unknown>
}): Promise<FakeDaemon> {
  const ws = new WebSocket(`ws://localhost:${port}/bridge?token=${token}`)
  const daemon: FakeDaemon = {
    ws,
    received: [],
    closedWith: null,
    send: (obj) => ws.send(JSON.stringify(obj)),
    close: () => ws.close(),
  }
  ws.on('close', (code) => { daemon.closedWith = { code } })
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString()) as Record<string, unknown>
    daemon.received.push(msg)
    const { id, cmd, sid } = msg as { id?: number; cmd?: string; sid?: string }
    if (typeof id !== 'number') return
    // Answer like a live daemon whose session SID exists and runs.
    if (cmd === 'ping') {
      if (!opts?.ignorePing) daemon.send({ id, ok: true, pong: true, nonce: msg.nonce })
    } else if (cmd === 'status') {
      daemon.send({ id, ok: true, exists: sid === SID, alive: (sid === SID) && (opts?.alive ?? true), pid: 4242, state: 'running' })
    } else if (cmd === 'appendUserMarker') {
      daemon.send({ id, ok: true, size: 1024 })
    } else if (cmd === 'send') {
      daemon.send({ id, ...(opts?.sendResult ?? { ok: true }) })
    } else if (cmd === 'attach') {
      daemon.send({ id, ok: true, alive: true, offset: 0 })
    } else if (cmd === 'read-history') {
      daemon.send({
        id, ok: true, subagents: {},
        main: [
          JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello from web' }, timestamp: '2026-07-10T00:00:00Z' }),
          JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] }, timestamp: '2026-07-10T00:00:01Z' }),
        ].join('\n'),
      })
    } else {
      daemon.send({ id, ok: false, error: `unknown command: ${cmd}` })
    }
  })
  return new Promise((resolve, reject) => {
    ws.on('open', () => {
      if (!opts?.deferHello) daemon.send({ ev: 'hello', hostAlias, version: 'test-1', instanceId: 'i-test', sids: [SID], ...opts?.helloFields })
      // Give the server a beat to register before tests fire requests.
      setTimeout(() => resolve(daemon), 150)
    })
    ws.on('error', reject)
  })
}

async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  for (;;) {
    if (await pred()) return
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}

// ── SSE consumer (same minimal client as api-v1-session-talk.test.ts) ──

interface SseEvt { event: string; data: Record<string, unknown> }
interface SseConn { events: SseEvt[]; waitFor: (pred: (e: SseEvt) => boolean, timeoutMs?: number) => Promise<SseEvt>; close: () => void }

async function connectSse(url: string, headers?: Record<string, string>): Promise<SseConn> {
  const controller = new AbortController()
  const res = await fetch(url, { headers, signal: controller.signal })
  if (res.status !== 200 || !res.body) {
    controller.abort()
    throw new Error(`SSE connect failed: ${res.status}`)
  }
  const events: SseEvt[] = []
  const waiters: Array<{ pred: (e: SseEvt) => boolean; resolve: (e: SseEvt) => void }> = []
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 2)
          let event = ''
          let data = ''
          for (const line of frame.split('\n')) {
            if (line.startsWith(':')) continue
            if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) data = line.slice(6)
          }
          if (!event) continue
          const evt: SseEvt = { event, data: data ? JSON.parse(data) : {} }
          events.push(evt)
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].pred(evt)) { waiters[i].resolve(evt); waiters.splice(i, 1) }
          }
        }
      }
    } catch { /* aborted */ }
  })()
  return {
    events,
    waitFor: (pred, timeoutMs = 5000) => {
      const existing = events.find(pred)
      if (existing) return Promise.resolve(existing)
      return new Promise<SseEvt>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SSE waitFor timed out')), timeoutMs)
        waiters.push({ pred, resolve: (e) => { clearTimeout(timer); resolve(e) } })
      })
    },
    close: () => controller.abort(),
  }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetDeviceAuthForTesting()
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  ;({ token: deviceToken } = await createDevice('phone'))
  ;({ token: ownerToken } = await createDevice('mac'))
  await setCompanionOwner('mac')
  ;({ token: machineToken } = await createDevice(`bridge-${HOST}`, { kind: 'machine' }))

  // Session projection file: the cloud endpoints look up session→host here.
  const projDir = path.join(WALNUT_HOME, 'sessions')
  await fs.mkdir(projDir, { recursive: true })
  await fs.writeFile(path.join(projDir, 'projection.json'), JSON.stringify({
    version: 1,
    exportedAt: new Date().toISOString(),
    sessions: [{
      id: SID, host: HOST, process_status: 'running',
      started_at: '2026-07-10T00:00:00Z', last_active_at: '2026-07-10T00:00:00Z', message_count: 1,
    }],
  }))
}, 30_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => {
  _resetAuthRateLimitForTesting()
})

describe('machine token scoping', () => {
  it('machine token is REJECTED on REST routes', async () => {
    const res = await fetch(apiUrl('/api/tasks'), {
      headers: { Authorization: `Bearer ${machineToken}` },
    })
    expect(res.status).toBe(401)
  })

  it('machine token is REJECTED on the /ws browser upgrade', async () => {
    const failed = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://localhost:${port}/ws?token=${machineToken}`)
      ws.on('open', () => { ws.close(); resolve(false) })
      ws.on('error', () => resolve(true))
    })
    expect(failed).toBe(true)
  })

  it('device token is REJECTED on /bridge', async () => {
    const failed = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://localhost:${port}/bridge?token=${deviceToken}`)
      ws.on('open', () => { ws.close(); resolve(false) })
      ws.on('error', () => resolve(true))
    })
    expect(failed).toBe(true)
  })
})

describe('outbound host status and revocation', () => {
  const headers = () => ({ Authorization: `Bearer ${ownerToken}` })

  it('persists the owner-minted status-only scope and denies broader bridge traffic', async () => {
    const host = 'scoped-peer'
    const minted = await fetch(apiUrl('/api/devices'), {
      method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `bridge-${host}`, kind: 'machine', bridge_scope: 'status-only' }),
    })
    expect(minted.status).toBe(201)
    const { token } = await minted.json() as { token: string }
    expect(await verifyDeviceToken(token, { touch: false })).toMatchObject({ bridgeScope: 'status-only' })
    const { bridgeHosts, bridgeRequest } = await import('../../../src/web/ws/bridge-registry.js')
    const daemon = await connectFakeDaemon(token, host, { helloFields: { scope: 'full', bridgeScope: 'full', uplink: 1 } })
    try {
      expect(bridgeHosts().some((h) => h.hostAlias === host)).toBe(true)
      expect(bridgeHosts({ executionOnly: true }).some((h) => h.hostAlias === host)).toBe(false)
      expect((await fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() })).status).toBe(200)
      for (const cmd of ['leader.witness', 'leader.claim', 'send', 'fs.read', 'attach']) {
        await expect(bridgeRequest(host, cmd)).rejects.toThrow('Status-only bridge refuses this command')
      }
      await expect(bridgeRequest(host, 'ping', { cmd: 'send' })).rejects.toThrow('Status-only bridge refuses these parameters')
      await expect(bridgeRequest(host, 'status', { sid: 'foreign' })).rejects.toThrow('Status-only bridge refuses these parameters')
      expect(daemon.received.every((msg) => msg.cmd === 'ping')).toBe(true)
      daemon.send({ ev: 'gateway-request', relayId: 1, capability: 'tools.call', walnutId: 'foreign', epoch: 1,
        payload: { name: 'task_create', args: { title: 'Should not exist', record_only: true } } })
      await waitFor(() => daemon.closedWith !== null)
      expect(daemon.closedWith?.code).toBe(4001)
    } finally { daemon.close() }
    for (const ev of ['stream-open', 'mobile-event', 'chunk', 'session_state']) {
      const peer = await connectFakeDaemon(token, host)
      try {
        peer.send({ ev, from: 'follower', sid: 'foreign', data: {} })
        await waitFor(() => peer.closedWith !== null)
        expect(peer.closedWith?.code).toBe(4001)
      } finally { peer.close() }
    }
  })

  it('a paired non-owner cannot mint a status-only credential', async () => {
    const { token } = await createDevice('guest-client')
    const res = await fetch(apiUrl('/api/devices'), {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'bridge-guest', kind: 'machine', bridge_scope: 'status-only' }),
    })
    expect(res.status).toBe(409)
  })

  it('rejects unsupported credential scopes rather than silently minting broad authority', async () => {
    const res = await fetch(apiUrl('/api/devices'), {
      method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'bridge-invalid-scope', kind: 'machine', bridge_scope: 'unrecognized' }),
    })
    expect(res.status).toBe(400)
  })

  it('requires client authentication and refuses a machine token on status', async () => {
    expect((await fetch(apiUrl(`/api/hosts/${HOST}/status`))).status).toBe(401)
    expect((await fetch(apiUrl(`/api/hosts/${HOST}/status`), {
      headers: { Authorization: `Bearer ${machineToken}` },
    })).status).toBe(401)
  })

  it('confirms fresh concurrent round trips and recovers after disconnect', async () => {
    const host = 'status-peer'
    const { token } = await createDevice(`bridge-${host}`, { kind: 'machine' })
    const first = await connectFakeDaemon(token, host)
    try {
      const replies = await Promise.all(Array.from({ length: 12 }, async () => {
        const res = await fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() })
        expect(res.status).toBe(200)
        return res.json()
      }))
      expect(replies).toEqual(Array.from({ length: 12 }, () => ({ host, connected: true, transport: 'outbound_bridge' })))
      const pings = first.received.filter((m) => m.cmd === 'ping')
      expect(new Set(pings.map((m) => m.nonce)).size).toBe(12)
      first.close()
      await waitFor(() => first.closedWith !== null)
      const offline = await fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() })
      expect(offline.status).toBe(503)
      expect(await offline.json()).toEqual({ host, connected: false, code: 'bridge_offline' })
      const second = await connectFakeDaemon(token, host)
      try {
        expect((await fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() })).status).toBe(200)
      } finally { second.close() }
    } finally { first.close() }
  })

  it('answers degraded when a registered peer does not answer within five seconds', async () => {
    const host = 'silent-peer'
    const { token } = await createDevice(`bridge-${host}`, { kind: 'machine' })
    const daemon = await connectFakeDaemon(token, host, { ignorePing: true })
    try {
      // The peer never answers its ping: only a deadline ends the wait. The route's own is 5 s: its
      // timer is the one that ran out (one it forgot, or any longer one, arms another delay, so no
      // 5 s timer would run out before the answer), and the lower bound says it was not shorter.
      // Only a bridge request's own timeout counts (its callback names it): the server shares this
      // process, and any other 5 s timer of it running out would say nothing of this route.
      const deadline = watchTimers(5_000, (fn) => String(fn).includes('bridge request timed out'))
      const started = performance.now()
      const res = await fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() }).finally(() => deadline.stop())
      expect(performance.now() - started).toBeGreaterThanOrEqual(4_900)
      expect(deadline.fired(), 'the 5 s ping deadline ended the wait').toBeGreaterThanOrEqual(1)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ host, connected: false, code: 'bridge_unavailable' })
    } finally { daemon.close() }
  }, 15_000)

  it('revocation cuts an established peer and its pending status request, and rejects the old token', async () => {
    const host = 'revoked-peer'
    const name = `bridge-${host}`
    const { token } = await createDevice(name, { kind: 'machine' })
    const daemon = await connectFakeDaemon(token, host, { ignorePing: true })
    try {
      const pending = fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() })
      await waitFor(() => daemon.received.some((m) => m.cmd === 'ping'))
      expect(await revokeDevice(name)).toBe(true)
      await waitFor(() => daemon.closedWith !== null)
      expect(daemon.closedWith?.code).toBe(4001)
      const res = await pending
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ host, connected: false, code: 'bridge_unavailable' })
      const denied = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`ws://localhost:${port}/bridge`, { headers: { Authorization: `Bearer ${token}` } })
        ws.on('open', () => { ws.close(); resolve(false) })
        ws.on('error', () => resolve(true))
      })
      expect(denied).toBe(true)
      const { token: replacement } = await createDevice(name, { kind: 'machine' })
      const fresh = await connectFakeDaemon(replacement, host)
      try {
        notifyRevoked([name])
        expect((await fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() })).status).toBe(200)
        expect(fresh.closedWith).toBeNull()
      } finally { fresh.close() }
    } finally { daemon.close() }
  })

  it('revocation cuts a peer before hello', async () => {
    const host = 'waiting-peer'
    const name = `bridge-${host}`
    const { token } = await createDevice(name, { kind: 'machine' })
    const daemon = await connectFakeDaemon(token, host, { deferHello: true })
    try {
      expect(await revokeDevice(name)).toBe(true)
      await waitFor(() => daemon.closedWith !== null)
      expect(daemon.closedWith?.code).toBe(4001)
      const res = await fetch(apiUrl(`/api/hosts/${host}/status`), { headers: headers() })
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ host, connected: false, code: 'bridge_offline' })
    } finally { daemon.close() }
  })
})

describe('bridge lifecycle + proxied send + streaming', () => {
  it('hello registers the host; status reports bridgeHosts; send proxies the 3-step sequence; jsonl reaches the phone SSE', async () => {
    const daemon = await connectFakeDaemon(machineToken, HOST)
    try {
      // status.bridgeHosts flips
      await waitFor(async () => {
        const res = await fetch(apiUrl('/api/v1/status'), { headers: { Authorization: `Bearer ${deviceToken}` } })
        const body = await res.json() as { bridgeHosts?: Array<{ hostAlias: string }> }
        return !!body.bridgeHosts?.some((b) => b.hostAlias === HOST)
      })

      // Phone opens the stream first → bridge-online + attach sent to daemon.
      const sse = await connectSse(apiUrl(`/api/v1/sessions/${SID}/stream`), {
        Authorization: `Bearer ${deviceToken}`,
      })
      try {
        await sse.waitFor((e) => e.event === 'bridge-online')
        await waitFor(() => daemon.received.some((m) => m.cmd === 'attach' && m.sid === SID))

        // Send: 202. This fake daemon predates session.message (answers
        // unknown-command), so the route takes the direct fallback — which is
        // now LOSS-SAFE ordered: status → send → appendUserMarker. Marker
        // strictly AFTER the confirmed delivery (the old marker-first order
        // produced ghost user bubbles when the daemon died between the steps —
        // the 2026-08-13 data-loss family).
        const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
          body: JSON.stringify({ text: 'hello from the phone' }),
        })
        expect(res.status).toBe(202)
        const { messageId } = await res.json() as { messageId: string }
        expect(messageId).toMatch(/^qm-mobile-/)
        const cmds = daemon.received.filter((m) => typeof m.id === 'number').map((m) => m.cmd)
        expect(cmds).toContain('session.message') // durable relay attempted first
        const statusIdx = cmds.indexOf('status')
        const markerIdx = cmds.indexOf('appendUserMarker')
        const sendIdx = cmds.indexOf('send')
        expect(statusIdx).toBeGreaterThanOrEqual(0)
        expect(sendIdx).toBeGreaterThan(statusIdx)
        expect(markerIdx).toBeGreaterThan(sendIdx)
        const marker = daemon.received.find((m) => m.cmd === 'appendUserMarker')!
        expect(marker.message).toBe('hello from the phone')
        expect(marker.messageId).toBe(messageId)

        // Daemon pushes jsonl → phone sees SSE events (main lane only).
        daemon.send({ ev: 'jsonl', sid: SID, v: 100, line: JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi ' } } }) })
        daemon.send({ ev: 'jsonl', sid: SID, v: 200, line: JSON.stringify({ type: 'assistant', parent_tool_use_id: 'tu-sub', message: { content: [{ type: 'tool_use', id: 'tu-x', name: 'SubagentTool' }] } }) })
        daemon.send({ ev: 'jsonl', sid: SID, v: 300, line: JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'ls docs/', description: 'List docs' } }] } }) })
        // Its result, then three edge shapes for the additive previews: a tool with
        // no input at all, a whitespace-only result, an over-long result, and a
        // result carrying a credential.
        daemon.send({ ev: 'jsonl', sid: SID, v: 310, line: JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: [{ type: 'text', text: 'a.md\nb.md' }] }] } }) })
        daemon.send({ ev: 'jsonl', sid: SID, v: 320, line: JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-2', name: 'BareTool' }] } }) })
        daemon.send({ ev: 'jsonl', sid: SID, v: 330, line: JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-2', content: '   \n\t ' }] } }) })
        daemon.send({ ev: 'jsonl', sid: SID, v: 340, line: JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-3', content: 'x'.repeat(5_000) }] } }) })
        daemon.send({ ev: 'jsonl', sid: SID, v: 350, line: JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-4', content: `key=${ACCESS_KEY_ID}\npassword=hunter2abcdef\n` }] } }) })
        // A SUBAGENT's result must stay off the phone lane, same as its tool_use.
        daemon.send({ ev: 'jsonl', sid: SID, v: 360, line: JSON.stringify({ type: 'user', parent_tool_use_id: 'tu-sub', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-x', content: 'SUBAGENT-OUTPUT-ONLY' }] } }) })
        daemon.send({ ev: 'jsonl', sid: SID, v: 400, line: JSON.stringify({ type: 'result', subtype: 'success', result: 'done' }) })

        await sse.waitFor((e) => e.event === 'text-delta' && e.data.delta === 'Hi ')
        const tool = await sse.waitFor((e) => e.event === 'tool')
        expect(tool.data.name).toBe('Bash') // subagent lane filtered
        // `detail` is the collapsed one-liner (Bash prefers `description`), so the
        // command itself only reaches the phone through `inputPreview`.
        expect(tool.data.detail).toBe('List docs')
        expect(tool.data.inputPreview).toBe('command: ls docs/\ndescription: List docs')

        const res1 = await sse.waitFor((e) => e.event === 'tool-result' && e.data.toolUseId === 'tu-1')
        expect(res1.data.resultPreview).toBe('a.md\nb.md')

        // Nothing to show ⇒ no key at all (an empty key would claim the tool
        // produced an empty string).
        const bare = await sse.waitFor((e) => e.event === 'tool' && e.data.toolUseId === 'tu-2')
        expect('inputPreview' in bare.data).toBe(false)
        const res2 = await sse.waitFor((e) => e.event === 'tool-result' && e.data.toolUseId === 'tu-2')
        expect(res2.data).toEqual({ toolUseId: 'tu-2' })

        // Bounded to the documented 700 + the ellipsis.
        const res3 = await sse.waitFor((e) => e.event === 'tool-result' && e.data.toolUseId === 'tu-3')
        const long = res3.data.resultPreview as string
        expect(long.length).toBeLessThanOrEqual(701)
        expect(long.endsWith('…')).toBe(true)

        // Masked by the same rule the history row uses (a tool's output leaks as
        // readily as its input) before it crosses the wire to the phone.
        const res4 = await sse.waitFor((e) => e.event === 'tool-result' && e.data.toolUseId === 'tu-4')
        const secret = res4.data.resultPreview as string
        expect(secret).toContain('[REDACTED]')
        expect(secret).not.toContain(ACCESS_KEY_ID)
        expect(secret).not.toContain('hunter2abcdef')

        await sse.waitFor((e) => e.event === 'turn-end')
        expect(sse.events.some((e) => e.event === 'tool' && e.data.name === 'SubagentTool')).toBe(false)
        const blob = JSON.stringify(sse.events)
        expect(blob).not.toContain('SUBAGENT-OUTPUT-ONLY')
        expect(blob).not.toContain(ACCESS_KEY_ID)
        expect(blob).not.toContain('hunter2abcdef')

        // fresh transcript rides the bridge (read-history)
        const tRes = await fetch(apiUrl(`/api/v1/sessions/${SID}/transcript?fresh=1`), {
          headers: { Authorization: `Bearer ${deviceToken}` },
        })
        expect(tRes.status).toBe(200)
        const transcript = await tRes.json() as { messages: Array<{ role: string; text: string }> }
        expect(transcript.messages.some((m) => m.role === 'assistant' && m.text === 'hi there')).toBe(true)
        expect(daemon.received.some((m) => m.cmd === 'read-history')).toBe(true)
      } finally {
        sse.close()
      }
    } finally {
      daemon.close()
    }
  })

  // Regression (2026-08-23 dogfood): a cold `--resume` respawn creates a NEW
  // daemon-side watcher whose subscribers set contains only the spawn caller
  // (the primary walnut server). This bridge conn was subscribed to the OLD
  // watcher (or, if it attached while the CLI was dead, to nothing at all —
  // cmdAttach's `if (alive)` gate), so every jsonl line of the resumed turn
  // bypassed the phone: the reply streamed to the Mac while the app showed
  // Idle + no assistant bubble until a full history reload. The fix: a
  // `session_state: running` push for an attachSent sid re-sends `attach` to
  // join the new watcher.
  it('session_state running (respawn) → bridge re-attaches so resumed-turn jsonl still reaches the phone', async () => {
    const daemon = await connectFakeDaemon(machineToken, HOST)
    try {
      const sse = await connectSse(apiUrl(`/api/v1/sessions/${SID}/stream`), {
        Authorization: `Bearer ${deviceToken}`,
      })
      try {
        await sse.waitFor((e) => e.event === 'bridge-online')
        await waitFor(() => daemon.received.some((m) => m.cmd === 'attach' && m.sid === SID))
        const attachesBefore = daemon.received.filter((m) => m.cmd === 'attach' && m.sid === SID).length

        // The daemon respawns the CLI (cold --resume triggered by a send).
        daemon.send({ ev: 'session_state', sid: SID, state: 'running', pid: 9999 })

        // The phone header learns the turn started…
        await sse.waitFor((e) => e.event === 'status' && e.data.processStatus === 'running')
        // …and the bridge re-attached to the NEW watcher.
        await waitFor(() =>
          daemon.received.filter((m) => m.cmd === 'attach' && m.sid === SID).length > attachesBefore)

        // attachSent survived the re-attach: resumed-turn jsonl still forwards.
        daemon.send({ ev: 'jsonl', sid: SID, v: 500, line: JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'resumed reply' } } }) })
        await sse.waitFor((e) => e.event === 'text-delta' && e.data.delta === 'resumed reply')

        // A death push must NOT re-attach (nothing to tail on a dead CLI).
        const attachesAfter = daemon.received.filter((m) => m.cmd === 'attach' && m.sid === SID).length
        daemon.send({ ev: 'session_state', sid: SID, state: 'dead' })
        await sse.waitFor((e) => e.event === 'status' && e.data.processStatus === 'stopped')
        expect(daemon.received.filter((m) => m.cmd === 'attach' && m.sid === SID).length).toBe(attachesAfter)
      } finally {
        sse.close()
      }
    } finally {
      daemon.close()
    }
  })

  it('dead CLI → 409 session_dead', async () => {
    const daemon = await connectFakeDaemon(machineToken, HOST, { alive: false })
    try {
      const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
        body: JSON.stringify({ text: 'anyone home?' }),
      })
      expect(res.status).toBe(409)
      const body = await res.json() as { error: { code: string } }
      expect(body.error.code).toBe('session_dead')
    } finally {
      daemon.close()
    }
  })

  it('no bridge → send is BANKED (202 queued), stream still 200 with bridge-offline event', async () => {
    // (no fake daemon connected for HOST at this point — previous tests closed theirs)
    await waitFor(async () => {
      const res = await fetch(apiUrl('/api/v1/status'), { headers: { Authorization: `Bearer ${deviceToken}` } })
      const body = await res.json() as { bridgeHosts?: Array<{ hostAlias: string }> }
      return !body.bridgeHosts?.some((b) => b.hostAlias === HOST)
    })

    const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
      body: JSON.stringify({ text: 'hello?' }),
    })
    // This assertion USED to be 503. With no socket the primary provably never
    // saw the message, so the replica now banks it (core/send-queue.ts) and
    // fast-accepts — a text send is never lost to a bridge outage, however long
    // it lasts (2026-08-20: a ~7-minute outage outlived the phone's own retry
    // budget and surfaced as "Not sent" on a healthy streaming session).
    expect(res.status).toBe(202)
    const body = await res.json() as { messageId: string; queued?: boolean }
    expect(body.messageId).toMatch(/^qm-mobile-/)
    expect(body.queued).toBe(true)
    // The STREAM still reports the honest transport state — accepting the write
    // must not paint the session as online.

    const sse = await connectSse(apiUrl(`/api/v1/sessions/${SID}/stream`), {
      Authorization: `Bearer ${deviceToken}`,
    })
    try {
      // The previous test's daemon closed a moment ago, so this page may open
      // inside the offline grace window (ws/bridge-presence.ts): it is then told
      // online first and hears bridge-offline once the host has stayed away.
      await sse.waitFor((e) => e.event === 'bridge-offline', OFFLINE_ANNOUNCE_DELAY_MS + 3_000)
    } finally {
      sse.close()
    }
  }, 30_000)

  it('second dial for the same host REPLACES the first (code 4000)', async () => {
    const first = await connectFakeDaemon(machineToken, HOST)
    const second = await connectFakeDaemon(machineToken, HOST)
    try {
      await waitFor(() => first.closedWith !== null)
      expect(first.closedWith?.code).toBe(4000)
      // The replacement serves requests.
      const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
        body: JSON.stringify({ text: 'still here?' }),
      })
      expect(res.status).toBe(202)
      // The 202 can reach the test before the relayed frame does (a loaded CI
      // runner, 2026-10-13 run 38449733579): wait for the send on the new link.
      await waitFor(() => second.received.some((m) => m.cmd === 'send'))
    } finally {
      second.close()
      first.close()
    }
  })

  // Security regression (HIGH-3): a machine token is minted per host as
  // `bridge-<alias>`, so the token's device name IS its host identity. A hello
  // claiming a DIFFERENT hostAlias must be refused (code 4001) — otherwise a
  // leaked/reused token could evict and impersonate any other host's daemon.
  it('hello with a hostAlias that mismatches the token identity is REJECTED (code 4001)', async () => {
    const imposter = await connectFakeDaemon(machineToken, 'someone-elses-host')
    try {
      await waitFor(() => imposter.closedWith !== null)
      expect(imposter.closedWith?.code).toBe(4001)
      // It never entered the registry: the impersonated host is not listed.
      const res = await fetch(apiUrl('/api/v1/status'), {
        headers: { Authorization: `Bearer ${deviceToken}` },
      })
      const body = await res.json() as { bridgeHosts?: Array<{ hostAlias: string }> }
      expect(body.bridgeHosts?.some((b) => b.hostAlias === 'someone-elses-host')).toBeFalsy()
    } finally {
      imposter.close()
    }
  })
})

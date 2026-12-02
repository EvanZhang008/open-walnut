/**
 * Cloud file-content relay E2E — the FULL production chain, zero HTTP mocks:
 *
 *   phone-style fetch (Bearer device token)
 *     → REAL startServer() in CLOUD_MODE (GET /api/v1/file-content)
 *       → REAL /bridge WS upgrade (machine token, bridge-registry)
 *         → REAL standalone daemon process (fs.readBounded,
 *           host-side sandbox + 2MB cap)
 *
 * This is the local pre-verification for the phone HTML preview through the
 * cloud companion (the P1 "File previews aren't available through the cloud
 * companion" dead end): a real HTML file's bytes come back with text/html
 * (raw=1) and as the JSON viewer payload; oversize → 413 too_large; secret
 * path → 403; missing → viewer not-found contract; daemon offline → 503
 * bridge_offline.
 *
 * MACHINE SAFETY: isolated WALNUT_DAEMON_DIR + mock-constants WALNUT_HOME
 * temp dirs; daemon killed in afterAll; never touches /tmp/open-walnut or
 * prod :3456.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { Server as HttpServer } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { guardedPath } from '../setup/exec-guard.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-cloud-fileread-relay', { CLOUD_MODE: true }))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createDevice, _resetDeviceAuthForTesting } from '../../src/core/device-auth.js'
import { testBun } from '../helpers/bun-runtime.js'
import { withPreviewBridge } from '../../src/web/preview-bridge.js'
import { onDaemonEarlyExit } from '../helpers/daemon-early-exit.js'
import { bridgeForHost, bridgeHosts, lastBridgeLossAt } from '../../src/web/ws/bridge-registry.js'

const HOST_ALIAS = 'relaybox'
const BUN = testBun()
const ROOT = path.resolve(import.meta.dirname, '../..')
const HTML = '<!doctype html>\n<html><body><h1>works from anywhere</h1></body></html>\n'
// Byte-contract data only, not a playable encoded video.
const MEDIA_BYTES = Buffer.alloc(3 * 1024 * 1024 + 73)
for (let i = 0; i < MEDIA_BYTES.length; i++) MEDIA_BYTES[i] = i % 251

let server: HttpServer
let port: number
let deviceToken: string
let machineToken: string
let daemonProc: ChildProcess | null = null
let daemonPort = 0
let ctl: WebSocket | null = null
let daemonDir: string
let filesDir: string

function apiUrl(p: string): string {
  return `http://127.0.0.1:${port}${p}`
}

function authedFetch(p: string): Promise<Response> {
  return fetch(apiUrl(p), { headers: { Authorization: `Bearer ${deviceToken}` } })
}

async function spawnDaemon(): Promise<void> {
  const proc = spawn(BUN!, [path.join(ROOT, 'src/providers/daemon-standalone.ts'), '--start'], {
    cwd: ROOT,
    env: { ...process.env, WALNUT_DAEMON_DIR: daemonDir, WALNUT_HOME_OVERRIDE: filesDir,
      HOME: filesDir, SHELL: '/bin/sh', PATH: guardedPath([], '/usr/bin:/bin'), WALNUT_DAEMON_PARENT_PID: String(process.pid) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  daemonProc = proc
  daemonPort = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('daemon spawn timeout')), 30_000)
    proc.stdout?.on('data', (chunk) => {
      const m = chunk.toString().trim().match(/^\d+$/m)
      if (m) { clearTimeout(timer); resolve(parseInt(m[0], 10)) }
    })
    proc.on('error', (err) => { clearTimeout(timer); reject(err) })
    onDaemonEarlyExit(proc, { daemonDir: daemonDir }, (err) => { clearTimeout(timer); reject(err) })
  })
}

function rpc(ws: WebSocket, id: number, cmd: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`rpc timeout: ${cmd}`)), 20_000)
    const onMessage = (data: Buffer) => {
      const msg = JSON.parse(data.toString()) as Record<string, unknown>
      if (msg.id === id) { clearTimeout(timer); ws.off('message', onMessage); resolve(msg) }
    }
    ws.on('message', onMessage)
    ws.send(JSON.stringify({ id, cmd, ...params }))
  })
}

async function waitFor(pred: () => boolean | Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const start = Date.now()
  for (;;) {
    if (await pred()) return
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function bridgeConnected(): Promise<boolean> {
  const res = await authedFetch('/api/v1/file-content?path=/definitely/missing.txt&host=' + HOST_ALIAS)
  // Any answer other than bridge_offline means the bridge is up (the file
  // doesn't exist, so a live bridge yields the 200 viewer not-found payload).
  if (res.status !== 503) { await res.text(); return true }
  await res.text()
  return false
}

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetDeviceAuthForTesting()

  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  ;({ token: deviceToken } = await createDevice('phone'))
  ;({ token: machineToken } = await createDevice(`bridge-${HOST_ALIAS}`, { kind: 'machine' }))

  // Target files served by the daemon.
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-relay-files-'))
  fs.writeFileSync(path.join(filesDir, 'index.html'), HTML)
  fs.writeFileSync(path.join(filesDir, 'whale.html'), Buffer.alloc(2 * 1024 * 1024 + 16, 0x61))
  fs.writeFileSync(path.join(filesDir, 'server.pem'), 'FAKE PEM\n')
  fs.writeFileSync(path.join(filesDir, 'bytes.mp4'), MEDIA_BYTES)
  fs.mkdirSync(path.join(filesDir, '.ssh'))
  fs.writeFileSync(path.join(filesDir, '.ssh', 'private.mp4'), 'private fixture')
  fs.symlinkSync(path.join(filesDir, '.ssh', 'private.mp4'), path.join(filesDir, 'linked.mp4'))

  // Real daemon process dialing the REAL /bridge endpoint.
  daemonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-relay-dir-'))
  await spawnDaemon()
  ctl = await new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemonPort}`)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
  const conf = await rpc(ctl, 1, 'bridge.configure', {
    enabled: true,
    url: `ws://127.0.0.1:${port}/bridge`,
    token: machineToken,
    hostAlias: HOST_ALIAS,
  })
  expect(conf.ok).toBe(true)
  await waitFor(bridgeConnected)
}, 90_000)

afterAll(async () => {
  try { ctl?.close() } catch { /* already closed */ }
  if (daemonProc && daemonProc.exitCode === null && daemonProc.signalCode === null) {
    const child = daemonProc
    child.kill('SIGTERM')
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Owned relay daemon did not exit')), 10_000)
      child.once('exit', () => { clearTimeout(t); resolve() })
      if (child.exitCode !== null || child.signalCode !== null) { clearTimeout(t); resolve() }
    })
  }
  await stopServer()
  fs.rmSync(daemonDir, { recursive: true, force: true })
  fs.rmSync(filesDir, { recursive: true, force: true })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.skipIf(!BUN)('phone → cloud server → /bridge → real daemon → file bytes', () => {
  it('streams media bytes larger than 2 MB across the real bridge, seeks, and probes HEAD', async () => {
    const p = encodeURIComponent(path.join(filesDir, 'bytes.mp4'))
    const url = apiUrl(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}&raw=1`)
    const headers = { Authorization: `Bearer ${deviceToken}` }
    const full = await fetch(url, { headers })
    expect(full.status).toBe(200)
    expect(full.headers.get('content-type')).toBe('video/mp4')
    expect(full.headers.get('content-length')).toBe(String(MEDIA_BYTES.length))
    expect(Buffer.from(await full.arrayBuffer()).equals(MEDIA_BYTES)).toBe(true)
    for (const [range, start, end] of [
      ['bytes=1048573-2097193', 1048573, 2097193],
      ['bytes=-71', MEDIA_BYTES.length - 71, MEDIA_BYTES.length - 1],
    ] as const) {
      const part = await fetch(url, { headers: { ...headers, Range: range } })
      expect(part.status).toBe(206)
      expect(part.headers.get('content-range')).toBe(`bytes ${start}-${end}/${MEDIA_BYTES.length}`)
      expect(Buffer.from(await part.arrayBuffer()).equals(MEDIA_BYTES.subarray(start, end + 1))).toBe(true)
    }
    const head = await fetch(url, { method: 'HEAD', headers })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(MEDIA_BYTES.length))
    expect((await head.arrayBuffer()).byteLength).toBe(0)
    const unsatisfiable = await fetch(url, { headers: { ...headers, Range: `bytes=${MEDIA_BYTES.length}-` } })
    expect(unsatisfiable.status).toBe(416)
    expect(unsatisfiable.headers.get('content-range')).toBe(`bytes */${MEDIA_BYTES.length}`)
    await unsatisfiable.arrayBuffer()
    const linked = encodeURIComponent(path.join(filesDir, 'linked.mp4'))
    const secret = await authedFetch(`/api/v1/file-content?path=${linked}&host=${HOST_ALIAS}&raw=1`)
    expect(secret.status).toBe(403)
    await secret.text()
  })

  it('keeps a phone download byte-exact when the real bridge redials halfway through', async () => {
    const proxy = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((resolve) => proxy.once('listening', resolve))
    const proxyPort = (proxy.address() as { port: number }).port
    const upstreams = new Set<WebSocket>()
    let dropped = false
    let dials = 0
    proxy.on('connection', (client, req) => {
      dials++
      const upstream = new WebSocket(`ws://127.0.0.1:${port}${req.url}`)
      upstreams.add(upstream)
      const queued: string[] = []
      client.on('error', () => {})
      upstream.on('error', () => {})
      upstream.on('open', () => { for (const frame of queued) upstream.send(frame) })
      client.on('message', (frame) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(frame.toString())
        else queued.push(frame.toString())
      })
      upstream.on('message', (frame) => {
        const msg = JSON.parse(frame.toString())
        if (!dropped && msg.cmd === 'fs.readBounded' && msg.offset === 1024 * 1024) {
          dropped = true
          upstream.terminate()
          client.terminate()
          return
        }
        if (client.readyState === WebSocket.OPEN) client.send(frame.toString())
      })
      client.on('close', () => upstream.terminate())
      upstream.on('close', () => { upstreams.delete(upstream); client.terminate() })
    })
    try {
      const previousSince = bridgeHosts().find((b) => b.hostAlias === HOST_ALIAS)?.since
      expect((await rpc(ctl!, 10, 'bridge.configure', {
        enabled: true, url: `ws://127.0.0.1:${proxyPort}/bridge`, token: machineToken, hostAlias: HOST_ALIAS,
      })).ok).toBe(true)
      await waitFor(() => dials > 0 && bridgeHosts().some((b) => b.hostAlias === HOST_ALIAS && b.since !== previousSince))
      const p = encodeURIComponent(path.join(filesDir, 'bytes.mp4'))
      const res = await authedFetch(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}&raw=1`)
      expect(res.status).toBe(200)
      expect(Buffer.from(await res.arrayBuffer()).equals(MEDIA_BYTES)).toBe(true)
      expect(dropped).toBe(true)
      expect(dials).toBeGreaterThanOrEqual(2)
    } finally {
      await rpc(ctl!, 11, 'bridge.configure', {
        enabled: true, url: `ws://127.0.0.1:${port}/bridge`, token: machineToken, hostAlias: HOST_ALIAS,
      })
      for (const socket of proxy.clients) socket.terminate()
      for (const socket of upstreams) socket.terminate()
      await new Promise<void>((resolve) => proxy.close(() => resolve()))
      await waitFor(bridgeConnected)
    }
  }, 30_000)

  it('raw=1 serves the HTML bytes with text/html (the WKWebView preview URL)', async () => {
    const p = encodeURIComponent(path.join(filesDir, 'index.html'))
    const res = await authedFetch(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}&raw=1`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    // The file's bytes with the Files preview's bridge put in first (src/web/preview-bridge.ts),
    // as every HTML document the raw route serves; the bridge does nothing without a parent.
    expect(await res.text()).toBe(withPreviewBridge(HTML))
  })

  it('JSON mode serves the viewer payload with contentHash', async () => {
    const p = encodeURIComponent(path.join(filesDir, 'index.html'))
    const res = await authedFetch(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}`)
    expect(res.status).toBe(200)
    const body = await res.json() as Record<string, unknown>
    expect(body.content).toBe(HTML)
    expect(body.binary).toBe(false)
    expect(body.truncated).toBe(false)
    expect(typeof body.contentHash).toBe('string')
  })

  it('a >2MB file answers 413 too_large with the friendly message', async () => {
    const p = encodeURIComponent(path.join(filesDir, 'whale.html'))
    const res = await authedFetch(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}&raw=1`)
    expect(res.status).toBe(413)
    const body = await res.json() as { error: { code: string; message: string } }
    expect(body.error.code).toBe('too_large')
    expect(body.error.message).toContain('open it on your Mac')
  })

  it('a key file answers 403 (daemon host-side denylist)', async () => {
    const p = encodeURIComponent(path.join(filesDir, 'server.pem'))
    const res = await authedFetch(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}`)
    expect(res.status).toBe(403)
    const body = await res.json() as { error: { code: string } }
    expect(body.error.code).toBe('not_supported_cloud')
  })

  it('a missing file keeps the legacy viewer contract (200 + error) in JSON mode', async () => {
    const p = encodeURIComponent(path.join(filesDir, 'gone.html'))
    const res = await authedFetch(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}`)
    expect(res.status).toBe(200)
    const body = await res.json() as Record<string, unknown>
    expect(body.error).toBe('File not found')
    expect(body.content).toBeNull()
  })

  it('an unknown host answers 503 bridge_offline (degraded, not a hang)', async () => {
    const p = encodeURIComponent(path.join(filesDir, 'index.html'))
    // Never linked and never dropped: the read may not wait for the host to dial in again
    // (leader-read-recovery.ts mayTryLeaderReadAgain needs a recent drop), so it is answered at once.
    expect(bridgeForHost('no-such-host').connected).toBe(false)
    expect(lastBridgeLossAt('no-such-host')).toBeNull()
    const res = await authedFetch(`/api/v1/file-content?path=${p}&host=no-such-host`)
    expect(res.status).toBe(503)
    const body = await res.json() as { error: { code: string; message: string } }
    expect(body.error.code).toBe('bridge_offline')
    // Nothing was sent (no live bridge), not a request that waited out the relay timeout.
    expect(body.error.message).toContain('No live bridge for host: no-such-host')
  })

  it('daemon gone → 503 bridge_offline for the real host too', async () => {
    const child = daemonProc!
    child.kill('SIGTERM')
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Owned relay daemon did not exit')), 10_000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
      if (child.exitCode !== null || child.signalCode !== null) { clearTimeout(timer); resolve() }
    })
    await waitFor(async () => {
      const p = encodeURIComponent(path.join(filesDir, 'index.html'))
      const res = await authedFetch(`/api/v1/file-content?path=${p}&host=${HOST_ALIAS}`)
      const ok = res.status === 503
      await res.text()
      return ok
    }, 15_000)
  })
})

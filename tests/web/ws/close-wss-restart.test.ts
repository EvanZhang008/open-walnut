/**
 * closeWss (src/web/ws/handler.ts) at a server stop: every page socket gets a close frame
 * with 1012 "service restart" (so the page retries fast, web/src/api/ws.ts) instead of a bare
 * cut (1006), and a peer that never answers the close is cut shortly after.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createServer, type Server as HttpServer } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import { WebSocket } from 'ws'
import { randomBytes } from 'node:crypto'
import { attachWss, closeWss, clientCount } from '../../../src/web/ws/handler.js'

let server: HttpServer | null = null

async function start(): Promise<number> {
  server = createServer()
  attachWss(server)
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  return typeof addr === 'object' && addr ? addr.port : 0
}

afterEach(async () => {
  closeWss()
  if (server) await new Promise<void>((r) => server!.close(() => r()))
  server = null
})

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms
  while (!cond()) {
    if (Date.now() > until) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** Unmasked server frames (RFC 6455 5.2). */
function parseFrames(b: Buffer): Array<{ opcode: number; payload: Buffer }> {
  const out: Array<{ opcode: number; payload: Buffer }> = []
  let i = 0
  while (i + 2 <= b.length) {
    const opcode = b[i]! & 0x0f
    let len = b[i + 1]! & 0x7f
    let off = i + 2
    if (len === 126) { len = b.readUInt16BE(off); off += 2 }
    else if (len === 127) { len = Number(b.readBigUInt64BE(off)); off += 8 }
    out.push({ opcode, payload: b.subarray(off, off + len) })
    i = off + len
  }
  return out
}

describe('closeWss', () => {
  it('closes every socket with 1012 service restart', async () => {
    const port = await start()
    const socks = await Promise.all([0, 1].map(() => new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
      ws.on('open', () => resolve(ws))
      ws.on('error', reject)
    })))
    await waitFor(() => clientCount() === 2)
    const codes = socks.map((ws) => new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() }))))
    closeWss()
    expect(clientCount()).toBe(0)
    for (const c of await Promise.all(codes)) expect(c).toEqual({ code: 1012, reason: 'server_restart' })
  })

  it('a peer that never answers the close frame is cut within the flush time', async () => {
    const port = await start()
    // A raw client: it upgrades, then reads frames and never replies to a close.
    const raw: Socket = netConnect(port, '127.0.0.1')
    let buf = Buffer.alloc(0)
    raw.on('data', (d) => { buf = Buffer.concat([buf, d]) })
    let ended = 0
    raw.on('close', () => { ended = Date.now() })
    await new Promise<void>((r) => raw.on('connect', () => r()))
    raw.write([
      'GET /ws HTTP/1.1', `Host: 127.0.0.1:${port}`, 'Upgrade: websocket', 'Connection: Upgrade',
      `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`, 'Sec-WebSocket-Version: 13', '', '',
    ].join('\r\n'))
    await waitFor(() => buf.includes('\r\n\r\n') && clientCount() === 1)
    expect(buf.toString('latin1')).toMatch(/^HTTP\/1\.1 101/)
    const headerEnd = buf.indexOf('\r\n\r\n') + 4
    const closedAt = Date.now()
    closeWss()
    await waitFor(() => ended > 0, 3000)
    // The close frame came first: opcode 0x8, then the 1012 code.
    const frames = parseFrames(buf.subarray(headerEnd))
    const close = frames.find((f) => f.opcode === 0x8)
    expect(close).toBeDefined()
    expect(close!.payload.readUInt16BE(0)).toBe(1012)
    // Cut by the flush timer (200 ms), not the library's 30 s close timeout.
    expect(ended - closedAt).toBeLessThan(1500)
    raw.destroy()
  })
})

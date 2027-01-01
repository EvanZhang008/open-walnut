/**
 * A cloud companion as a process manager under test sees it: a /bridge server the process manager
 * dials (bridge.configure), and the companion's commands to it over that link (`request`), as the
 * real bridge protocol carries them (hello, ping markers, commands). `close` takes the companion
 * away for good: no new link, the open one dropped.
 *
 * Used by the leader-back twins (tests/providers/leader-back-*-twins-e2e.test.ts).
 */
import { WebSocket, WebSocketServer } from 'ws'
import type net from 'node:net'

export interface CompanionBridge {
  /** The port the process manager dials (ws://127.0.0.1:<port>/bridge). */
  port: number
  /** The process manager's link to it is up. */
  linked: () => boolean
  /** What the process manager's hello on that link said it can do. */
  capabilities: () => string[]
  /** One companion command over the link, answered by the process manager. */
  request: (cmd: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>
  /** The companion goes away: it takes no new link, and the open one is dropped. */
  close: () => Promise<void>
}

/** `onCall`: the fields of the companion's `gateway-result` to a call this machine hands it; null: it does not answer. */
export async function startCompanionBridge(o: { onCall?: (frame: Record<string, any>) => Record<string, unknown> | null } = {}): Promise<CompanionBridge> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((r) => wss.on('listening', () => r()))
  let bridge: WebSocket | null = null
  let closed = false
  let said: string[] = []
  const replies = new Map<number, (m: Record<string, unknown>) => void>()
  let nextId = 10_000
  wss.on('connection', (ws) => {
    ws.on('message', (d) => {
      let f: Record<string, unknown>
      try { f = JSON.parse(String(d)) } catch { return }
      if (f.ev === 'hello') { bridge = ws; said = Array.isArray(f.capabilities) ? f.capabilities as string[] : []; return }
      if (f.ev === 'gateway-request' && o.onCall) {
        const answer = o.onCall(f)
        if (answer) ws.send(JSON.stringify({ id: nextId++, cmd: 'gateway-result', relayId: f.relayId, ...answer }))
        return
      }
      if (f.ev === 'bridge-ping') { try { ws.send(JSON.stringify({ id: nextId++, cmd: 'ping', ackSeq: f.seq })) } catch { /* closed */ } return }
      if (typeof f.id === 'number' && replies.has(f.id)) { const r = replies.get(f.id)!; replies.delete(f.id); r(f) }
    })
    ws.on('close', () => { if (bridge === ws) bridge = null })
  })
  return {
    port: (wss.address() as net.AddressInfo).port,
    linked: () => bridge !== null,
    capabilities: () => said,
    request: (cmd, params) => {
      const id = nextId++
      return new Promise((resolve, reject) => {
        if (!bridge) return reject(new Error(`no bridge for ${cmd}`))
        const timer = setTimeout(() => { replies.delete(id); reject(new Error(`bridge request timed out: ${cmd}`)) }, 10_000)
        replies.set(id, (m) => { clearTimeout(timer); resolve(m) })
        bridge.send(JSON.stringify({ id, cmd, ...params }))
      })
    },
    close: async () => {
      if (closed) return
      closed = true
      const gone = new Promise<void>((r) => wss.close(() => r()))
      for (const c of wss.clients) c.terminate()
      await gone
    },
  }
}

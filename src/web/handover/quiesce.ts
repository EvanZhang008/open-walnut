/**
 * The old server's first steps once the new one said "go" (protocol.ts), at the entry of its stop:
 * every new connection reaches the new server's gate from here, and nothing reaches this one's
 * routes any more. The rest of the stop runs as for any restart (web/server.ts stopServer).
 *
 *   1. its clocks and event writers of the home stop (lib/leader-clocks.ts), as a switch stop's do;
 *   2. its second-writer watchdog stops (the new server opens the task database next);
 *   3. the launcher's leaving mark: this server is going on purpose (the launcher keeps the new one);
 *   4. its listener closes;
 *   5. a request still arriving on an open connection gets 503 with `Connection: close` and
 *      `x-walnut-handover: 1` (the web client asks again at once), an upgrade the same;
 *   6. idle keep-alive connections close;
 *   7. the websocket RPCs in flight answer (bounded), then every socket closes with 4003.
 * Requests in flight run on; the stop's HTTP close drains them as before.
 */
import type { Server as HttpServer, IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { stopLeaderClocks } from '../../lib/leader-clocks.js'
import { HANDOVER_HEADER } from './protocol.js'
import type { PortFront } from './front.js'

/** How long the websocket RPCs in flight may take to answer before the sockets close (ms). */
export const RPC_ANSWER_MS = 300

export interface QuiesceOptions {
  front: PortFront | null
  http: HttpServer | null
  stopWatchdog(): void
  leavingMark(): void | Promise<void>
  closeSockets(answerMs: number): Promise<number>
}

function turnAway(_req: IncomingMessage, res: ServerResponse): void {
  try {
    res.writeHead(503, { Connection: 'close', 'Retry-After': '0', [HANDOVER_HEADER]: '1', 'Content-Type': 'application/json' })
    res.end('{"error":"server_handover"}')
  } catch { /* gone */ }
}

function turnAwayUpgrade(_req: IncomingMessage, socket: Duplex): void {
  try { socket.end(`HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 0\r\n${HANDOVER_HEADER}: 1\r\nContent-Length: 0\r\n\r\n`) } catch { socket.destroy() }
}

export async function quiesceForHandover(o: QuiesceOptions): Promise<{ sockets: number; ms: number }> {
  const t0 = Date.now()
  stopLeaderClocks()
  try { o.stopWatchdog() } catch { /* never the stop's problem */ }
  try { await o.leavingMark() } catch { /* the same */ }
  await o.front?.closeListener()
  if (o.http) {
    o.http.removeAllListeners('request')
    o.http.on('request', turnAway)
    o.http.removeAllListeners('upgrade')
    o.http.on('upgrade', turnAwayUpgrade)
    o.http.closeIdleConnections?.()
  }
  const sockets = await o.closeSockets(RPC_ANSWER_MS)
  return { sockets, ms: Date.now() - t0 }
}

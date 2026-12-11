/**
 * The old server's first steps once the new one said "go" (protocol.ts), at the entry of its stop:
 * every new connection reaches the new server's gate from here, and nothing reaches this one's
 * routes any more. The rest of the stop runs as for any restart (web/server.ts stopServer).
 *
 *   1. its clocks and event writers of the home stop (lib/leader-clocks.ts), as a switch stop's do;
 *   2. its second-writer watchdog stops (the new server opens the task database next);
 *   3. its listener closes (the launcher's leaving mark was written at go, server-glue.ts);
 *   4. every keep-alive connection with no request in flight closes (a client asks again on a new
 *      connection, which reaches the new server), and a busy one closes after its last answer;
 *   5. a request that still arrives on a busy connection gets 503 with `Connection: close` and
 *      `x-walnut-handover: 1` (the web client asks again at once; its body is read first), an
 *      upgrade a raw 503;
 *   6. the websocket RPCs in flight answer (bounded), then every socket closes with 4003.
 * Requests in flight run on; the stop's HTTP close drains them as before.
 */
import type { Server as HttpServer, IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { stopLeaderClocks } from '../../lib/leader-clocks.js'
import { HANDOVER_HEADER, HANDOVER_RAW_503 } from './protocol.js'
import type { PortFront } from './front.js'

/** How long the websocket RPCs in flight may take to answer before the sockets close (ms). */
export const RPC_ANSWER_MS = 300

export interface QuiesceOptions {
  front: PortFront | null
  http: HttpServer | null
  stopWatchdog(): void
  closeSockets(answerMs: number): Promise<number>
}

function turnAway(req: IncomingMessage, res: ServerResponse): void {
  // Read what the client sends, so a large upload ends on the 503, not on a reset.
  req.resume()
  try {
    res.writeHead(503, { Connection: 'close', 'Retry-After': '0', [HANDOVER_HEADER]: '1', 'Content-Type': 'application/json' })
    res.end('{"error":"server_handover"}')
  } catch { /* gone */ }
}

function turnAwayUpgrade(_req: IncomingMessage, socket: Duplex): void {
  try { socket.end(HANDOVER_RAW_503) } catch { socket.destroy() }
}

export async function quiesceForHandover(o: QuiesceOptions): Promise<{ idle: number; sockets: number; ms: number }> {
  const t0 = Date.now()
  stopLeaderClocks()
  try { o.stopWatchdog() } catch { /* never the stop's problem */ }
  await o.front?.closeListener()
  let idle = 0
  if (o.http) {
    const keep = o.front?.requestTracker
    for (const l of o.http.listeners('request')) if (l !== keep) o.http.off('request', l as (...a: unknown[]) => void)
    o.http.on('request', turnAway)
    o.http.removeAllListeners('upgrade')
    o.http.on('upgrade', turnAwayUpgrade)
    idle = o.front?.quiesce() ?? 0
  }
  const sockets = await o.closeSockets(RPC_ANSWER_MS)
  return { idle, sockets, ms: Date.now() - t0 }
}

/**
 * The handover between an old and a new Walnut server on one data home (experiment
 * restart_handover; docs/reference/production-server.md "Restart by handover").
 *
 * The old server opens a door (a unix socket in a 0700 folder of the home's `local/`) and writes a
 * fresh token beside it once it serves through its port front. A new server started for a handover
 * (WALNUT_HANDOVER_FROM set by the service launcher) reads the token and speaks, one JSON object a
 * line:
 *
 *   new -> old  {"t":"hello","token":..,"pid":..,"build":..}
 *   old -> new  {"t":"ok","pid":<old server pid>}            or {"t":"refused","why":..}
 *   a host's one Walnut service says `"prepares":true` with its ok, and before the port is opened:
 *     new -> old  {"t":"prepare"}
 *     old -> new  {"t":"preparing","ms":..}   it refuses new commands and waits for those in flight, at
 *                 most this long, its port answered by itself alone; then {"t":"prepared"}, or
 *                 {"t":"refused"}: it takes commands again and serves on
 *   new         binds the port beside the old (SO_REUSEPORT front, its gate closed)
 *   new -> old  {"t":"go","bound":true|false}
 *   old         closes its listener, its sockets (4003), stops as for a restart, fences its writes
 *   old -> new  {"t":"released","pid":..}                   then exits
 *
 * Until "go" the old changes nothing it does not take back: a new server that dies or never says "go" leaves it serving.
 */
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

/** macOS keeps a unix socket path to 104 bytes. */
const SUN_PATH_MAX = 100

/** The env the service launcher starts a handover's new server with (the old one's pid there). */
export const HANDOVER_FROM_ENV = 'WALNUT_HANDOVER_FROM'
/** Close code of a page socket the old server closes at a handover: the page reconnects at once. */
export const WS_SERVER_HANDOVER = 4003
/** The header of a request the old server turned away during the handover (the client asks again). */
export const HANDOVER_HEADER = 'x-walnut-handover'

/** How long the old waits for "go" after it said "ok" (ms). */
export const GO_WAIT_MS = 5_000
/** How long the new waits for "ok" after it said hello (ms). */
export const OK_WAIT_MS = 3_000
/** A host's one Walnut service, asked to let go: how long work that holds it (a relay, a run on its pipes) is waited for (ms). */
export const PREPARE_BUSY_MS = 20_000
/** The longest its whole preparation takes (ms): that wait, then the drain's own 15 s. */
export const PREPARE_MAX_MS = PREPARE_BUSY_MS + 16_000
/** How long the new waits for "released" after "go" (ms): the old's stop has a 7 s bail. */
export const RELEASED_WAIT_MS = 15_000
/** After "released", how long the new waits for the old process to exit before it takes the home (ms). */
export const EXIT_AFTER_RELEASED_MS = 3_000

/** The raw 503 a socket gets that no route may answer during a handover (the gate's timeout, a late upgrade). */
export const HANDOVER_RAW_503 = `HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nRetry-After: 0\r\nContent-Length: 0\r\n${HANDOVER_HEADER}: 1\r\n\r\n`

export function handoverDir(home: string): string {
  return path.join(home, 'local', 'handover')
}

export function handoverTokenFile(home: string): string {
  return path.join(handoverDir(home), 'token')
}

/** Where the door listens: under the data home, or a short private path when that is too long. */
export function handoverSocketPath(home: string): string {
  const p = path.join(handoverDir(home), 'door.sock')
  if (Buffer.byteLength(p) <= SUN_PATH_MAX) return p
  const tag = crypto.createHash('sha256').update(path.resolve(home)).digest('hex').slice(0, 12)
  return path.join(os.tmpdir(), `walnut-handover-${tag}`, 'door.sock')
}

export type HandoverMessage =
  | { t: 'hello'; token: string; pid: number; build?: string }
  | { t: 'ok'; pid: number; /** It prepares first: ask with `prepare`, bind and say `go` after its `prepared`. */ prepares?: boolean }
  | { t: 'prepare' }
  | { t: 'refused'; why: string }
  | { t: 'go'; bound: boolean }
  | { t: 'preparing'; ms: number }
  | { t: 'prepared' }
  | { t: 'released'; pid: number }

export function encode(m: HandoverMessage): string {
  return JSON.stringify(m) + '\n'
}

/** Split a stream into messages; a line that is no message is dropped. */
export function lineReader(onMessage: (m: HandoverMessage) => void): (chunk: Buffer | string) => void {
  let buf = ''
  return (chunk) => {
    buf += chunk.toString()
    if (buf.length > 64 * 1024) buf = ''
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      try {
        const m = JSON.parse(line) as HandoverMessage
        if (m && typeof m === 'object' && typeof m.t === 'string') onMessage(m)
      } catch { /* not a message */ }
    }
  }
}

export function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y)
}

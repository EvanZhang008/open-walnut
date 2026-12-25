/**
 * Compression of the server's answers, for every caller the bytes cross a network to; a caller on this
 * machine gets them as they are.
 *
 * The big answers (/api/tasks, /api/sessions, a session's history) are megabytes of repetitive JSON,
 * and packing them (brotli for a browser that offers it, else gzip) cuts what a phone or a tunnel
 * carries several times over. Over this machine's own loopback there is nothing to save, and packing
 * is at least half of the answer's time: a chat's open asks for its last 400 rows, and on a loaded test
 * host 1.3 MB of them took 15 ms plain and 70 ms as brotli, 0.76 MB took 15 ms and 30 ms. It also
 * comes out in pieces, each one a job on the four threads the file reads use too and a turn of this
 * event loop, so a busy server makes the answer wait its queue once a piece. Plain, it is one write.
 *
 * "This machine" is where the bytes go, not who may act (local-trust.ts fromThisMachine), so a tunnel, a
 * proxy that names itself and a host replica's ports keep compression. A port forward reads as local
 * there though its bytes cross a link, so two things a forward often shows bring compression back: the
 * Host names another port than the one the request arrived on (`ssh -L 8080:localhost:3456`), or the
 * browser names another system than this server's (a Mac's browser on a Linux server).
 *
 * A call the companion forwards comes in over loopback too (v1-forward/stream-door.ts), and its answer goes
 * up the user's own home line: the door marks it, and it is packed (2026-12-25: a phone reading one list
 * again and again took 250 MB up that line in ten minutes, all of it plain).
 *
 * Limit: a forward that keeps the port number, between two machines of the same system, cannot be told
 * from a local browser and gets its answers plain. The README's command carries `-C` for it: ssh then
 * compresses the link itself.
 */
import compression from 'compression'
import type { Request, RequestHandler, Response } from 'express'
import { fromThisMachine, hostHeaderPort, type RequestLike } from './local-trust.js'

/** Set by the companion's door on a call whose answer leaves this machine as the bytes it is. It decides packing only. */
export const ANSWER_LEAVES_HEADER = 'x-walnut-answer-leaves'

/** Answers under this many bytes go out plain to everyone: packing them saves nothing. */
const THRESHOLD_BYTES = 1024

/** The system a browser's User-Agent names, as Node names it; undefined for none, or one not told apart here. */
function platformOf(userAgent: string | undefined): NodeJS.Platform | undefined {
  if (!userAgent) return undefined
  if (/Windows NT/.test(userAgent)) return 'win32'
  if (/Macintosh/.test(userAgent)) return 'darwin'
  return /Linux/.test(userAgent) && !/Android/.test(userAgent) ? 'linux' : undefined
}

/** Whether the answer never leaves this machine, as far as the request shows (the limit is in the header). */
export function staysOnThisMachine(req: RequestLike, platform: NodeJS.Platform = process.platform): boolean {
  const { host, 'user-agent': userAgent } = req.headers
  if (!host || !fromThisMachine(req)) return false
  if (req.headers[ANSWER_LEAVES_HEADER] !== undefined) return false
  const addressed = hostHeaderPort(host)
  if (addressed === undefined || addressed !== req.socket?.localPort) return false
  return (platformOf(userAgent) ?? platform) === platform
}

export function responseCompression(): RequestHandler {
  return compression({
    threshold: THRESHOLD_BYTES,
    filter: (req: Request, res: Response) => !staysOnThisMachine(req) && compression.filter(req, res),
  })
}

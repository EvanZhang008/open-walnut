/**
 * gzip of the server's answers, for every caller the bytes cross a network to; a caller on this
 * machine gets them as they are.
 *
 * The big answers (/api/tasks, /api/sessions, a session's history) are megabytes of repetitive JSON,
 * and gzip cuts what a phone or a tunnel carries several times over. Over this machine's own loopback
 * there is nothing to save, and packing is most of the answer's time: a chat's open asks for its last
 * 400 rows, about 1.3 MB, and of a 90 ms answer from memory about 70 ms were gzip (reading and
 * building the JSON took the rest). It comes out in pieces of 16 KB, each one a job on the four
 * threads the file reads use too and a turn of this event loop, so a busy server waits its whole
 * queue once a piece. Plain, the same answer is one write.
 *
 * "This machine" is the credential rule's own (local-trust.ts), so a tunnel, a proxy that names itself
 * and a host replica's ports keep gzip. So does a port forward to another local port
 * (`ssh -L 8080:localhost:3456`): it reads as local there, but its bytes cross a link, and the port its
 * Host names is not the one the request arrived on.
 */
import compression from 'compression'
import type { Request, RequestHandler, Response } from 'express'
import { classifyLocalRequest, hostHeaderPort, type RequestLike } from './local-trust.js'

/** Answers under this many bytes go out plain to everyone: packing them saves nothing. */
const THRESHOLD_BYTES = 1024

/** Whether the answer never leaves this machine: a local client that addressed the port it arrived on. */
export function staysOnThisMachine(req: RequestLike): boolean {
  return classifyLocalRequest(req).trusted && hostHeaderPort(req.headers.host ?? '') === req.socket?.localPort
}

export function responseCompression(): RequestHandler {
  return compression({
    threshold: THRESHOLD_BYTES,
    filter: (req: Request, res: Response) => !staysOnThisMachine(req) && compression.filter(req, res),
  })
}

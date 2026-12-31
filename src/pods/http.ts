/**
 * The controller's HTTP, on 127.0.0.1 only, every call with the token (protocol.ts). No other
 * address is ever bound: the leader comes in over the host network to this pod's own loopback.
 */
import http from 'node:http'
import crypto from 'node:crypto'
import { PodsError, type CloseRequest, type FileUrlRequest, type OpenRequest, type SaveUrlRequest } from './protocol.js'
import type { PodController } from './controller.js'

const MAX_BODY = 16 * 1024

/** The controller knows only the token's SHA-256 (hex): the token itself never leaves the leader's machine. */
export function tokenMatches(header: string | undefined, sha256: string): boolean {
  const given = /^Bearer (\S{32,})$/.exec(header ?? '')?.[1]
  if (!given || !/^[0-9a-f]{64}$/.test(sha256)) return false
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(given).digest(), Buffer.from(sha256, 'hex'))
}

async function bodyOf(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY) throw new PodsError(400, 'bad_request', 'The body is too large')
    parts.push(c as Buffer)
  }
  if (!size) return {}
  try {
    const v = JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch { /* below */ }
  throw new PodsError(400, 'bad_request', 'The body must be a JSON object')
}

export function podServer(controller: PodController, tokenSha256: string): http.Server {
  if (!/^[0-9a-f]{64}$/.test(tokenSha256)) throw new Error('The token\'s SHA-256 (64 hex characters) is needed')
  return http.createServer((req, res) => {
    void (async () => {
      if (!tokenMatches(req.headers.authorization, tokenSha256)) throw new PodsError(401, 'unauthorized', 'A token is needed')
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/v1/pods') { const s = await controller.status(url.searchParams.get('idle') ?? undefined); controller.heard(); return s }
      const file = /^\/v1\/files\/([^/]+)\/url$/.exec(url.pathname)
      if (req.method === 'POST' && file) { controller.heard(); return controller.fileUrl(file[1], await bodyOf(req) as unknown as FileUrlRequest) }
      const m = /^\/v1\/pods\/([^/]+)\/(open|sleep|wake|recover|close|set-aside|save-url)$/.exec(url.pathname)
      if (req.method !== 'POST' || !m) throw new PodsError(404, 'not_found', 'No such call')
      const body = await bodyOf(req)
      controller.heard()
      const name = decodeURIComponent(m[1])
      switch (m[2]) {
        case 'open': return controller.open(name, body as unknown as OpenRequest)
        case 'sleep': return controller.sleep(name)
        case 'wake': return controller.wake(name)
        case 'recover': return controller.recover(name)
        case 'save-url': return controller.saveUrl(name, body as unknown as SaveUrlRequest)
        case 'set-aside': return controller.setAside(name, (body as unknown as CloseRequest).confirm)
        default: return controller.close(name, (body as unknown as CloseRequest).confirm)
      }
    })().then(
      (v) => send(res, 200, v),
      (err: unknown) => err instanceof PodsError
        ? send(res, err.status, { error: err.message, code: err.code })
        : send(res, 502, { error: (err as Error).message, code: 'cluster' }),
    )
  })
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

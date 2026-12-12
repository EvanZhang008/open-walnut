/**
 * One Vite for every worker slot's fixture server (pw-fixture-servers.ts).
 *
 * Each slot has a backend of its own (test-server.ts with PW_API_PORT: the Walnut server and its
 * seeded data, no Vite). This process compiles the SPA once and listens on every slot's port
 * (PW_FRONT_ROUTES): a request for /api or /ws goes to that slot's backend, restated as the dev
 * proxy restated it, and everything else to the one Vite, which serves the same SPA to every slot.
 * So a page on slot 2's port talks to slot 2's data only, and the run pays for one compile.
 *
 * Until the SPA is compiled (fixture-warm.ts) every slot port answers 503, its /api and /ws too, as
 * the warm gate held the dev proxy before: the runner's probe of the first slot's port
 * (playwright.config.ts webServer) waits for it, and no spec meets a half-compiled SPA.
 */
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import { backendHeaders, frontRoutes, toBackend } from './pw-fixture-servers.js'

const routes = frontRoutes(process.env.PW_FRONT_ROUTES ?? '')
if (routes.length === 0) throw new Error('fixture-front.ts: PW_FRONT_ROUTES names no slot')

// Its own tmp dir: the Vite cache, and owner.pid so pw-gate's orphan reap knows it as a fixture's
// (pw-concurrency.ts recordedFixturePids). A front SIGKILLed before its shutdown left one behind:
// reclaimed first, as test-server.ts reclaims its homes.
const { sweepStaleTmpDirs, writeOwnerPid } = await import('../../setup/stale-tmp.js')
sweepStaleTmpDirs([{ prefix: 'walnut-pw-front-', name: /^walnut-pw-front-\d+-\w+$/, pidFrom: 'owner-file' }])
const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), `walnut-pw-front-${routes[0]!.port}-`))
writeOwnerPid(tmpBase)

const { createServer: createViteServer } = await import('vite')
const { holdUntilWarm } = await import('./fixture-warm.js')
const warm = holdUntilWarm()
const viteServer = await createViteServer({
  root: path.resolve(import.meta.dirname, '../../../web'),
  plugins: [warm.plugin],
  // Its own dependency cache (test-server.ts says why).
  cacheDir: path.join(tmpBase, 'vite-cache'),
  // Only this process reaches it; pages reach it through the slot ports below.
  server: { host: '127.0.0.1', port: 0, strictPort: false },
  logLevel: 'warn',
})
await viteServer.listen()
const viteAddress = viteServer.httpServer?.address()
if (!viteAddress || typeof viteAddress === 'string') throw new Error('fixture-front.ts: Vite did not bind a TCP port')
const vitePort = viteAddress.port

function forward(req: http.IncomingMessage, res: http.ServerResponse, port: number, headers: http.OutgoingHttpHeaders): void {
  // A connection of its own per request, as the dev proxy had: a kept-alive socket the backend
  // closed while idle would fail the next request on it with a 502 nobody retries.
  const out = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers, agent: false }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.statusMessage, up.headers)
    // A backend that stops mid-answer ends the page's request too, never leaves it waiting.
    up.on('aborted', () => res.destroy())
    up.on('error', () => res.destroy())
    up.pipe(res)
  })
  out.on('error', (error) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' })
    res.end(`fixture front: ${String(error.message)}`)
  })
  // A page that left (an aborted fetch, a closed event stream) ends the backend's request too.
  res.on('close', () => { if (!res.writableFinished) out.destroy() })
  req.pipe(out)
}

function forwardUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer, port: number, headers: Record<string, string | string[]>): void {
  const up = net.connect(port, '127.0.0.1')
  const end = (): void => { up.destroy(); socket.destroy() }
  up.on('error', end)
  socket.on('error', end)
  up.on('close', end)
  socket.on('close', end)
  up.on('connect', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${one}`)
    up.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head.length > 0) up.write(head)
    up.pipe(socket)
    socket.pipe(up)
  })
}

/** The warm gate's answer (fixture-warm.ts), for what reaches a slot port before the SPA is compiled. */
function holdOff(res: http.ServerResponse): void {
  res.writeHead(503, { 'retry-after': '1', 'content-type': 'text/plain' })
  res.end('fixture warming: compiling the SPA')
}

const servers = routes.map(({ port, backend }) => {
  const server = http.createServer((req, res) => {
    if (!warm.isWarm()) { holdOff(res); return }
    if (toBackend(req.url)) forward(req, res, backend, backendHeaders(req.headers, backend))
    else forward(req, res, vitePort, req.headers)
  })
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!warm.isWarm()) { socket.end('HTTP/1.1 503 Service Unavailable\r\nretry-after: 1\r\ncontent-length: 0\r\n\r\n'); return }
    if (toBackend(req.url)) forwardUpgrade(req, socket, head, backend, backendHeaders(req.headers, backend))
    else forwardUpgrade(req, socket, head, vitePort, asSent(req.headers))
  })
  return server
})

/** A request's headers as they came, for Vite (its HMR socket included). */
function asSent(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) out[k] = v
  return out
}

await Promise.all(servers.map((server, i) => new Promise<void>((resolve, reject) => {
  server.once('error', reject)
  server.listen(routes[i]!.port, '127.0.0.1', () => resolve())
})))
await warm.warm(viteServer)
console.log(`Playwright fixture front ready on ${routes.map((r) => `:${r.port} -> :${r.backend}`).join(', ')}`)

let shuttingDown = false
const shutdown = async (): Promise<void> => {
  if (shuttingDown) return
  shuttingDown = true
  for (const server of servers) server.closeAllConnections?.()
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  await viteServer.close().catch(() => {})
  await fs.rm(tmpBase, { recursive: true, force: true }).catch(() => {})
  process.exit(0)
}
process.on('SIGTERM', () => { void shutdown() })
process.on('SIGINT', () => { void shutdown() })

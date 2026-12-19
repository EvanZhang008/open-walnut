/**
 * A front for one browser test: the fixture's console on another loopback port, with the faults a
 * file of a start can meet put where they happen in real use.
 *
 * The files under /assets/ are served here, by the product's own static stack
 * (src/web/static-root.ts and static-failure-log.ts) over the build the fixture serves, so a
 * fault is one that stack answers and writes its line for:
 *
 *   '404'    no root holds the file (the stack's own miss)
 *   '500'    the disk will not open it (EMFILE as the file is opened, after its headers were written)
 *   'abort'  the connection is cut before a byte of the answer
 *   'html'   the page's HTML in the file's place, as something between the browser and the server
 *            would send it; the stack never saw a failure, so it writes no line ('html no-store':
 *            the same, forbidding a cache to keep it; 'html kept': the same, with a year of
 *            `immutable`)
 *   'kept'   an error that tells a cache to keep it (a 500 with a year of `immutable`), as this
 *            server answered a file it could not read before static-root.ts, and as something
 *            between may still; not the stack's answer either, so no line
 *
 * Everything else (the page, /api, the socket) goes on to the fixture server untouched. There is
 * no Playwright route, which would turn the browser's HTTP cache off: what the browser keeps of
 * a failed answer is part of what is tested, and what reached the server is this front's own
 * record (`hits`), not the browser's word.
 */
import fs from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import express from 'express'
import { staticFailureLog, type StaticFailure } from '../../../src/web/static-failure-log.js'
import { neverCached, staticRoot } from '../../../src/web/static-root.js'

export type Kind = 'abort' | '404' | '500' | 'html' | 'html no-store' | 'html kept' | 'kept'

export interface Hit {
  /** The file's name, and its address as asked (a query included). */
  file: string
  address: string
  /** Which request for this file it is. */
  nth: number
  /** The fault it met, if any, and how it ended: a status, or 'cut' (no answer was written). */
  fault: Kind | null
  status: number | 'cut'
  /** Asked for past the caches (`fetch` with `cache: 'reload'` sends this header). */
  pastCaches: boolean
  at: number
  /** How many documents the browser had asked this front for when the request came (1: the first). */
  document: number
}

export interface Front {
  origin: string
  hits: Hit[]
  /** The lines the static stack wrote for what it did not hand over. */
  lines: StaticFailure[]
  /** How many documents (the page itself) the browser has asked this front for. */
  documents: () => number
  /** Every write of the stored preferences the page sent: its keys, and those it deleted (a null value). */
  prefsWrites: Array<{ keys: string[]; deleted: string[] }>
  /** A request for a file under /assets/ whose path matches `re` meets `kind` when `on` says so (asked once per request). */
  fail(re: RegExp, kind: Kind, on: (ask: { pastCaches: boolean }) => boolean): void
  /** Requests for `pathname` wait for `until` before they go on. */
  hold(pathname: string | RegExp, until: Promise<void>): void
  close(): Promise<void>
}

const PAGE = '<!DOCTYPE html><html><body><div id="root"></div></body></html>'

/** Paths the disk refuses to open right now. One patch of fs for the process, read as each file is opened. */
const refused = new Set<string>()
let patched = false
function refuseOpens(): void {
  if (patched) return
  patched = true
  const open = fs.createReadStream
  ;(fs as { createReadStream: typeof fs.createReadStream }).createReadStream = ((target: fs.PathLike, options?: unknown) => {
    if (!refused.has(String(target))) return open(target, options as never)
    const stream = new Readable({ read() {} })
    process.nextTick(() => stream.destroy(Object.assign(new Error(`EMFILE: too many open files, open '${String(target)}'`), { code: 'EMFILE', syscall: 'open' })))
    return stream as unknown as fs.ReadStream
  }) as typeof fs.createReadStream
}

/**
 * `upstream`: the fixture server. `staticDir`: the build it serves. The console's stored
 * preferences are answered here as todo-panel-helpers.ts `isolateUiPrefs` answers them (nothing
 * adopted from another spec, nothing written for one), without its route.
 */
export async function startFront(upstream: string, staticDir: string): Promise<Front> {
  refuseOpens()
  const to = new URL(upstream)
  const hits: Hit[] = []
  const lines: StaticFailure[] = []
  const prefsWrites: Front['prefsWrites'] = []
  const faults: Array<{ re: RegExp; kind: Kind; on: (ask: { pastCaches: boolean }) => boolean }> = []
  const holds: Array<{ at: string | RegExp; until: Promise<void> }> = []
  const sockets = new Set<net.Socket>()
  const faultOf = new WeakMap<http.IncomingMessage, Kind>()
  let documents = 0

  const app = express()
  app.disable('x-powered-by')

  app.use((req, _res, next) => {
    const held = holds.find((h) => (typeof h.at === 'string' ? h.at === req.path : h.at.test(req.path)))
    if (held) void held.until.then(() => next())
    else next()
  })

  app.use('/api/ui-prefs', (req, res) => {
    if (req.method === 'GET') {
      req.resume()
      res.json({ prefs: { 'open-walnut-home-chat-visible': { v: 'false', ts: 1 } } })
      return
    }
    const body: Buffer[] = []
    req.on('data', (chunk: Buffer) => { body.push(chunk) })
    req.on('end', () => {
      let prefs: Record<string, { v?: unknown } | null> = {}
      try { prefs = (JSON.parse(Buffer.concat(body).toString('utf8')) as { prefs?: typeof prefs }).prefs ?? {} } catch { /* not a write of prefs */ }
      const keys = Object.keys(prefs)
      prefsWrites.push({ keys, deleted: keys.filter((key) => prefs[key]?.v === null) })
      res.json({ ok: true })
    })
  })

  // Everything but the build's hashed files: the fixture server's, as it answers it.
  app.use((req, res, next) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path.startsWith('/assets/')) { next(); return }
    // A navigation: the page, asked for as a document (an engine that does not say so asks for HTML).
    const dest = req.headers['sec-fetch-dest']
    if (req.method === 'GET' && (dest === 'document' || (dest === undefined && /text\/html/.test(String(req.headers.accept ?? ''))))) documents++
    const ask = http.request({ host: to.hostname, port: to.port, method: req.method, path: req.originalUrl, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.rawHeaders)
      answer.pipe(res)
    })
    ask.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
    req.pipe(ask)
  })

  app.use((req, res, next) => {
    const file = req.path.slice(req.path.lastIndexOf('/') + 1)
    const pastCaches = /no-cache/.test(String(req.headers['cache-control'] ?? ''))
    const fault = faults.find((f) => f.re.test(req.path) && f.on({ pastCaches }))?.kind ?? null
    const hit: Hit = { file, address: req.originalUrl, nth: hits.filter((h) => h.file === file).length + 1, fault, status: 'cut', pastCaches, at: Date.now(), document: documents }
    hits.push(hit)
    res.once('finish', () => { hit.status = res.statusCode })
    // 'html': a page with 200 and no word about caching (Express adds an ETag): a cache may keep it.
    // 'html no-store': the same page forbidding it, as a sign-in or block page of a proxy mostly does.
    if (fault === 'html') { res.status(200).type('html').send(PAGE); return }
    if (fault === 'html no-store') { res.status(200).set('Cache-Control', 'no-store').type('html').send(PAGE); return }
    // 'html kept': the same page with a year of `immutable`, as a cache in between would be told to keep it.
    if (fault === 'html kept') { res.status(200).set('Cache-Control', 'public, max-age=31536000, immutable').type('html').send(PAGE); return }
    if (fault === 'kept') { res.status(500).set('Cache-Control', 'public, max-age=31536000, immutable').type('txt').send('not the file'); return }
    if (fault) faultOf.set(req, fault)
    next()
  })
  app.use(staticFailureLog((failure) => { lines.push(failure) }))
  const root = staticRoot(staticDir)
  app.use((req, res, next) => {
    const fault = faultOf.get(req)
    if (fault === 'abort') { res.socket?.destroy(); return }
    if (fault === '404') { next(); return }
    if (fault === '500') {
      const onDisk = path.join(staticDir, decodeURIComponent(req.path))
      refused.add(onDisk)
      res.once('close', () => { refused.delete(onDisk) })
    }
    root(req, res, next)
  })
  // As src/web/server.ts: a file no root holds is a 404 no cache keeps, never the page.
  app.use((_req, res, next) => { neverCached(res); next() })
  app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message ?? 'Internal server error' })
  })

  const server = http.createServer(app)
  server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  // The console's socket: handed on byte for byte.
  server.on('upgrade', (req, socket, head) => {
    const up = net.connect(Number(to.port), to.hostname, () => {
      const start = [`${req.method} ${req.url} HTTP/${req.httpVersion}`]
      for (let i = 0; i < req.rawHeaders.length; i += 2) start.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
      up.write(`${start.join('\r\n')}\r\n\r\n`)
      if (head.length) up.write(head)
      up.pipe(socket)
      socket.pipe(up)
    })
    sockets.add(up)
    const end = (): void => { up.destroy(); socket.destroy(); sockets.delete(up) }
    up.on('error', end)
    up.on('close', end)
    socket.on('error', end)
    socket.on('close', end)
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })

  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hits,
    lines,
    documents: () => documents,
    prefsWrites,
    fail: (re, kind, on) => { faults.push({ re, kind, on }) },
    hold: (at, until) => { holds.push({ at, until }) },
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
      for (const socket of sockets) socket.destroy()
    }),
  }
}

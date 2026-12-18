/**
 * A static file the server did not hand over writes one line (src/web/static-failure-log.ts),
 * mounted as server.ts mounts it: before the static roots (static-root.ts), each root noting the error it passed on.
 */
import fs from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LINES_PER_MINUTE, staticFailureLog, type StaticFailure } from '../../src/web/static-failure-log.js'
import { isStaticAssetPath } from '../../src/web/static-asset-path.js'
import { staticRoot } from '../../src/web/static-root.js'

let root: string
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-static-log-'))
  fs.mkdirSync(path.join(root, 'assets'))
  fs.writeFileSync(path.join(root, 'assets', 'app-1.css'), 'body { color: red }')
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><div id="root"></div>')
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

function server(opts: { clock?: () => number } = {}) {
  const lines: StaticFailure[] = []
  const app = express()
  app.get('/api/thing.json', (_req, res) => { res.status(404).json({ error: 'not found' }) })
  app.use(staticFailureLog((failure) => { lines.push(failure) }, opts.clock))
  app.use(staticRoot(root))
  // As server.ts: a file no root holds is never answered with the page.
  app.use((req, res, next) => { if (req.method !== 'GET' || isStaticAssetPath(req.path)) { next(); return } res.sendFile('index.html', { root }) })
  app.use((err: { status?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status ?? 500).json({ error: err.message })
  })
  return { app, lines }
}

describe('the static failure line', () => {
  it('a file that is served writes none', async () => {
    const { app, lines } = server()
    const res = await request(app).get('/assets/app-1.css')
    expect(res.status).toBe(200)
    expect(lines).toEqual([])
  })

  it('a missing file under /assets/ is a 404, never the page, and writes its name and status', async () => {
    const { app, lines } = server()
    const res = await request(app).get('/assets/gone-1.css?v=2')
    expect(res.status).toBe(404)
    expect(res.text).not.toContain('<div id="root">')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ file: 'gone-1.css', status: 404, code: null, aborted: false })
    expect(typeof lines[0]!.ms).toBe('number')
  })

  it('a file the disk would not open writes the status the error handler answered and the error\'s code', async () => {
    const onDisk = path.join(root, 'assets', 'app-1.css')
    const open = fs.createReadStream
    // The root has found the file (and send has written its headers) when the open fails.
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((target: fs.PathLike, options?: unknown) => {
      if (String(target) !== onDisk) return open(target, options as never)
      const stream = new Readable({ read() {} })
      process.nextTick(() => stream.destroy(Object.assign(new Error(`EMFILE: too many open files, open '${onDisk}'`), { code: 'EMFILE', syscall: 'open' })))
      return stream as unknown as fs.ReadStream
    }) as typeof fs.createReadStream)
    try {
      const { app, lines } = server()
      const res = await request(app).get('/assets/app-1.css')
      expect(res.status).toBe(500)
      expect(lines).toEqual([expect.objectContaining({ file: 'app-1.css', status: 500, code: 'EMFILE', aborted: false })])
      // And nothing of the file rides on the error (static-root.ts).
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers['last-modified']).toBeUndefined()
      expect(res.headers['content-type']).toContain('application/json')
    } finally {
      spy.mockRestore()
    }
  })

  it('a connection that went away with the file half sent writes the file, the status it had, and that it was cut', async () => {
    // Larger than what the sockets between the two ends hold, so the answer cannot be written whole.
    fs.writeFileSync(path.join(root, 'assets', 'big-1.js'), Buffer.alloc(24 * 1024 * 1024, 0x2f))
    const { app, lines } = server()
    const listening = http.createServer(app)
    await new Promise<void>((resolve) => { listening.listen(0, '127.0.0.1', resolve) })
    try {
      const { port } = listening.address() as AddressInfo
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => { socket.write('GET /assets/big-1.js HTTP/1.1\r\nHost: localhost\r\n\r\n') })
        socket.once('data', () => { socket.destroy(); resolve() })
        socket.once('error', reject)
      })
      await vi.waitFor(() => { expect(lines).toHaveLength(1) }, { timeout: 5_000 })
      expect(lines[0]).toMatchObject({ file: 'big-1.js', status: 200, code: null, aborted: true })
    } finally {
      await new Promise<void>((resolve) => { listening.close(() => resolve()); listening.closeAllConnections() })
    }
  })

  it('writes the name of the file only, never the folders before it', async () => {
    const { app, lines } = server()
    const res = await request(app).get('/files/raw/Users/someone/private/notes.txt')
    expect(res.status).toBe(404)
    expect(lines).toEqual([expect.objectContaining({ file: 'notes.txt', status: 404 })])
  })

  it('a page route and an API answer are not static files', async () => {
    const { app, lines } = server()
    expect((await request(app).get('/sessions')).status).toBe(200)
    expect((await request(app).get('/api/thing.json')).status).toBe(404)
    expect(lines).toEqual([])
  })

  it(`writes at most ${LINES_PER_MINUTE} lines a minute, and the next one says how many were left out`, async () => {
    let now = 5_000_000
    const { app, lines } = server({ clock: () => now })
    for (let i = 0; i < LINES_PER_MINUTE + 7; i++) await request(app).get(`/assets/gone-${i}.js`)
    expect(lines).toHaveLength(LINES_PER_MINUTE)
    now += 60_000
    await request(app).get('/assets/gone-later.js')
    expect(lines).toHaveLength(LINES_PER_MINUTE + 1)
    expect(lines[LINES_PER_MINUTE]).toMatchObject({ file: 'gone-later.js', suppressed: 7 })
  })

  it('server.ts mounts it before the static roots, and every root is a static-root.ts root', () => {
    const src = fs.readFileSync(new URL('../../src/web/server.ts', import.meta.url), 'utf8')
    const log = src.indexOf('app.use(staticFailureLog())')
    const primary = src.indexOf('app.use(staticRoot(staticDir))')
    expect(log).toBeGreaterThan(0)
    expect(primary).toBeGreaterThan(log)
    // A kept build's root too: a bare express.static would pass its error on unnoted, the file's headers still on it.
    expect(src).toContain('serve = staticRoot(root)')
    expect(src).not.toContain('express.static(')
  })
})

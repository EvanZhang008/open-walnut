/**
 * A static file the server did not hand over writes one line (src/web/static-failure-log.ts),
 * mounted as server.ts mounts it: before the static roots (static-root.ts), each root noting the error it passed on.
 */
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LINES_PER_MINUTE, noteStaticError, staticFailureLog, type StaticFailure } from '../../src/web/static-failure-log.js'
import { log } from '../../src/logging/index.js'
import { isStaticAssetPath } from '../../src/web/static-asset-path.js'
import { staticRoot } from '../../src/web/static-root.js'
import { stripComments } from './strip-comments'

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'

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

  it('a file a later root handed over whole writes none, though the root before it could not read its copy', async () => {
    // Not how server.ts chains its roots today (a root's error ends there, see the last case): a
    // chain that tried the next root after an error. The line must follow the answer, a 200.
    const second = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-static-log-second-'))
    fs.mkdirSync(path.join(second, 'assets'))
    fs.writeFileSync(path.join(second, 'assets', 'app-1.css'), 'body { color: red }')
    const onDisk = path.join(root, 'assets', 'app-1.css')
    const open = fs.createReadStream
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((target: fs.PathLike, options?: unknown) => {
      if (String(target) !== onDisk) return open(target, options as never)
      const stream = new Readable({ read() {} })
      process.nextTick(() => stream.destroy(Object.assign(new Error(`EMFILE: too many open files, open '${onDisk}'`), { code: 'EMFILE', syscall: 'open' })))
      return stream as unknown as fs.ReadStream
    }) as typeof fs.createReadStream)
    try {
      const lines: StaticFailure[] = []
      const app = express()
      app.use(staticFailureLog((failure) => { lines.push(failure) }))
      const first = staticRoot(root)
      const next = staticRoot(second)
      app.use((req, res, done) => { first(req, res, () => { next(req, res, done) }) })
      const res = await request(app).get('/assets/app-1.css')
      expect(res.status).toBe(200)
      expect(res.text).toBe('body { color: red }')
      // The file's own headers, not what the first root left on the response for its error.
      expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(lines, 'a line for a file that was served').toEqual([])
    } finally {
      spy.mockRestore()
      fs.rmSync(second, { recursive: true, force: true })
    }
  })

  it('a connection that went away with the file half sent writes the file, the status it had, and that it was cut', async () => {
    // Far more than the sockets between the two ends hold, however large their buffers are set,
    // so the answer cannot be written whole. A length with no bytes on disk.
    const big = path.join(root, 'assets', 'big-1.js')
    fs.writeFileSync(big, '')
    fs.truncateSync(big, 256 * 1024 * 1024)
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
      fs.rmSync(big, { force: true })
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

  it('connections cut short do not use up the lines of the files that were not served', () => {
    let now = 9_000_000
    const lines: StaticFailure[] = []
    const line = staticFailureLog((failure) => { lines.push(failure) }, () => now)
    /** One static request ended: answered whole with `status`, or the connection gone while a 200 was being sent. */
    const ended = (file: string, status: number, whole: boolean): void => {
      const res = Object.assign(new EventEmitter(), { statusCode: status, writableFinished: whole })
      line({ method: 'GET', path: `/assets/${file}`, headers: { 'user-agent': BROWSER } } as unknown as express.Request, res as unknown as express.Response, () => {})
      res.emit(whole ? 'finish' : 'close')
    }
    // A reload in the middle of a start cuts every transfer in flight, more than a minute's lines of them.
    for (let i = 0; i < LINES_PER_MINUTE + 15; i++) ended(`chunk-${i}.js`, 200, false)
    // Then the file whose failure the page reloaded for is asked again and is still not there.
    ended('global-styles-1.css', 404, true)
    expect(lines.filter((l) => l.aborted)).toHaveLength(LINES_PER_MINUTE)
    expect(lines.at(-1), 'the failure was left out behind the cut connections').toMatchObject({ file: 'global-styles-1.css', status: 404, aborted: false })
    expect(lines.at(-1)!.suppressed, 'the cut connections left out are counted on a line of their kind').toBeUndefined()
    // The files not served have their own minute too.
    for (let i = 0; i < LINES_PER_MINUTE + 2; i++) ended(`gone-${i}.js`, 404, true)
    expect(lines.filter((l) => !l.aborted)).toHaveLength(LINES_PER_MINUTE)
    now += 60_000
    ended('chunk-later.js', 200, false)
    expect(lines.at(-1)).toMatchObject({ file: 'chunk-later.js', aborted: true, suppressed: 15 })
    ended('gone-later.js', 404, true)
    expect(lines.at(-1)).toMatchObject({ file: 'gone-later.js', aborted: false, suppressed: 3 })
  })

  // 2026-12-26: a check fetched every `X.js` it found in the bundle's text, and 40 warnings raised
  // the log-spike alarm though no window missed a file.
  it('a missing file is a warning when a page asked and an info line when a script did, each saying who', async () => {
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    const info = vi.spyOn(log.web, 'info').mockImplementation(() => {})
    try {
      const app = express()
      app.use(staticFailureLog())
      app.use(staticRoot(root))
      app.get('/assets/broken.js', (_req, res) => { res.status(500).end() })
      app.get('/assets/vanished.js', (_req, res) => { noteStaticError(res, { code: 'ENOENT' }); res.status(404).end() })
      const get = async (file: string, headers: Record<string, string>): Promise<void> => {
        warn.mockClear()
        info.mockClear()
        await request(app).get(`/assets/${file}`).set(headers)
      }
      const scripts: Record<string, string>[] = [{ 'user-agent': 'curl/8.7.1' }, { 'user-agent': 'Bun/1.4.4' }, {}]
      for (const headers of scripts) {
        await get('Kn.js', headers)
        expect(warn, JSON.stringify(headers)).not.toHaveBeenCalled()
        expect(info).toHaveBeenCalledExactlyOnceWith('a script asked for a static file that does not exist',
          expect.objectContaining({ file: 'Kn.js', status: 404, page: false, caller: 'unnamed', ua: headers['user-agent'] ?? '(none)' }))
      }
      const pages: Record<string, string>[] = [
        { 'user-agent': BROWSER },
        { 'user-agent': 'replaced', 'sec-fetch-site': 'same-origin' },
        { 'user-agent': 'replaced', referer: 'http://192.168.1.5:3456/' },
      ]
      for (const headers of pages) {
        await get('SessionPanel-1.js', headers)
        expect(info, JSON.stringify(headers)).not.toHaveBeenCalled()
        expect(warn).toHaveBeenCalledExactlyOnceWith('a static file was not served',
          expect.objectContaining({ file: 'SessionPanel-1.js', status: 404, page: true, caller: expect.any(String) }))
      }
      // The server's own failure is one whoever asked.
      await get('broken.js', { 'user-agent': 'curl/8.7.1' })
      expect(warn).toHaveBeenCalledExactlyOnceWith('a static file was not served', expect.objectContaining({ status: 500, page: false }))
      // And so is a file that went between being found and being opened.
      await get('vanished.js', { 'user-agent': 'curl/8.7.1' })
      expect(warn).toHaveBeenCalledExactlyOnceWith('a static file was not served', expect.objectContaining({ status: 404, code: 'ENOENT', page: false }))
    } finally {
      warn.mockRestore()
      info.mockRestore()
    }
  })

  it('names a script tried do not use up the lines of the files a page missed', async () => {
    const { app, lines } = server({ clock: () => 5_000_000 })
    for (let i = 0; i < LINES_PER_MINUTE + 5; i++) await request(app).get(`/assets/N${i}.js`).set('user-agent', 'curl/8.7.1')
    await request(app).get('/assets/gone-1.js').set('user-agent', BROWSER)
    expect(lines).toHaveLength(LINES_PER_MINUTE + 1)
    expect(lines.at(-1)).toMatchObject({ file: 'gone-1.js', page: true })
    expect(lines.at(-1)!.suppressed).toBeUndefined()
  })

  it('server.ts mounts it before the static roots, and every root is a static-root.ts root', () => {
    // Read as code: a comment that names one of these is not a mount.
    const src = stripComments(fs.readFileSync(new URL('../../src/web/server.ts', import.meta.url), 'utf8'), 'server.ts')
    const log = src.indexOf('app.use(staticFailureLog())')
    const primary = src.indexOf('app.use(staticRoot(staticDir))')
    expect(log).toBeGreaterThan(0)
    expect(primary).toBeGreaterThan(log)
    // A kept build's root too: a bare express.static would pass its error on unnoted, the file's headers still on it.
    expect(src).toContain('serve = staticRoot(root)')
    expect(src).not.toContain('express.static(')
    // And a root's error ends the chain of kept builds: no later root answers after it
    // (tests/web/static-mirror-previous-build.test.ts reads that through the server).
    expect(src).toMatch(/const tryNext = \(err\?: unknown\): void => \{\s*if \(err\) \{ next\(err\); return \}/)
  })
})

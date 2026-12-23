/**
 * A browser spec takes a port for a server it starts from tests/e2e/browser/fixture-port.ts, never
 * by listening on port 0, closing and handing the number on: that number is an ephemeral port the
 * child's own port-0 listeners can take before it binds it (2026-11-26, plugin-update-round3.spec:
 * the fixture server's daemon door got the port and answered its readiness probe). This fails when
 * a file under tests/e2e/browser reserves a port that way again.
 *
 * And a browser test file reaches the fixture server through PW_TEST_PORT (or baseURL), never by a
 * port number of its own: a run starts one fixture server per worker slot, each worker's on its own
 * port (pw-fixture-servers.ts), so a spec that names 3457 talks to another worker's server while its
 * page is on its own (2026-12-11: 25 files did, `const API = 'http://localhost:3457'`).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { apiPort, backendHeaders, fixtureServerCount, frontRoutes, frontRoutesSpec, slotPort, toBackend, workersFromArgv } from '../e2e/browser/pw-fixture-servers'

const DIR = path.resolve(import.meta.dirname, '../e2e/browser')

/**
 * A server that answers the spec itself, so its port is never given away: made with a request handler
 * and closed only in the `finally` after its use (electron-shell.spec's stand-in for another program).
 */
function servesTillFinally(lines: string[], listens: number, closes: number): boolean {
  const name = /(\w+)\.listen\(0\b/.exec(lines[listens]!)?.[1]
  if (!name || !new RegExp(`\\bfinally\\s*\\{\\s*${name}\\.close\\(`).test(lines[closes]!)) return false
  // Used while it answers: something is awaited between the listen and the `finally`, so the number alone is not what it is for.
  if (!lines.slice(listens + 1, closes).some((l) => /\bawait\b/.test(l))) return false
  const handler = new RegExp(`\\b${name}\\s*=\\s*(?:\\w+\\.)?createServer\\(\\s*[^)\\s]`)
  return lines.slice(Math.max(0, listens - 8), listens + 1).some((l) => handler.test(l))
}

/** `listen(0` whose server is closed within a few lines with its port read: a reserve-and-release. */
function releasedPorts(text: string): number[] {
  const lines = text.split('\n')
  const hits: number[] = []
  lines.forEach((line, i) => {
    if (!/\.listen\(0\b/.test(line)) return
    const window = lines.slice(i, i + 9)
    const at = window.findIndex((l) => /\.close\(/.test(l) && !/^\s*close:/.test(l))
    if (at < 0 || servesTillFinally(lines, i, i + at)) return
    if (window.slice(0, at + 3).some((l) => /\bport\b/.test(l) && !/^\s*\/\//.test(l))) hits.push(i + 1)
  })
  return hits
}

describe('browser specs take a fixture port from fixture-port.ts', () => {
  it('no file reserves a port with listen(0) and close', () => {
    const found: string[] = []
    for (const name of fs.readdirSync(DIR)) {
      if (!name.endsWith('.ts') || name === 'fixture-port.ts') continue
      for (const line of releasedPorts(fs.readFileSync(path.join(DIR, name), 'utf8'))) found.push(`${name}:${line}`)
    }
    expect(found).toEqual([])
  })

  it('the scan finds the shapes the specs used, and leaves a server that keeps listening alone', () => {
    const fn = [
      'async function reservePort(): Promise<number> {',
      '  const server = net.createServer()',
      '  await new Promise<void>((resolve, reject) => { server.once(\'error\', reject); server.listen(0, \'127.0.0.1\', resolve) })',
      '  const address = server.address()',
      '  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))',
      '  return address.port',
      '}',
    ].join('\n')
    const inline = "srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => resolve(p)) })"
    const kept = [
      "await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))",
      'const { port } = server.address() as { port: number }',
      'return {',
      '  url: `http://127.0.0.1:${port}/`,',
      '  close: () => new Promise<void>((resolve) => server.close(() => resolve())),',
      '}',
    ].join('\n')
    expect(releasedPorts(fn)).toEqual([3])
    expect(releasedPorts(inline)).toEqual([1])
    expect(releasedPorts(kept)).toEqual([])
    // A server that answers the spec until the `finally` holds its port the whole time.
    const used = (made: string, close: string) => [
      `const server = http.createServer(${made})`,
      "await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))",
      'try {',
      '  const a = await launch(String((server.address() as AddressInfo).port))',
      close,
    ].join('\n')
    expect(releasedPorts(used('(_q, r) => { r.end(title) }', '} finally { server.close() }'))).toEqual([])
    // One that reads its number and closes, handler or not, gives the number away.
    expect(releasedPorts(used('(_q, r) => { r.end(title) }', '} finally { server.close() }').replace(/const a = await launch\((.*)\)$/m, 'port = $1'))).toEqual([2])
    // Without a handler it only holds the number, and closed before the `finally` it gives it away.
    expect(releasedPorts(used('', '} finally { server.close() }'))).toEqual([2])
    expect(releasedPorts(used('(_q, r) => { r.end(title) }', '  server.close()'))).toEqual([2])
  })
})

/**
 * Lines that name the fixture's port as a number of their own. Allowed: the default after `??`
 * (`PW_TEST_PORT ?? 3457`), baseURL's fallback, and a check that refuses that port. Comments are
 * skipped.
 */
function ownFixturePorts(text: string): number[] {
  const allowed = [/\?\?\s*'?3457'?/g, /baseURL\s*\?\?\s*'http:\/\/(?:localhost|127\.0\.0\.1):3457'/g, /===\s*3457\b/g]
  const hits: number[] = []
  text.split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
    const rest = allowed.reduce((l, re) => l.replace(re, ''), line)
    if (/(?<![\d.])3457(?!\d)/.test(rest)) hits.push(i + 1)
  })
  return hits
}

describe('browser test files reach the fixture server by PW_TEST_PORT', () => {
  it('no file names the fixture port as a number of its own', () => {
    const found: string[] = []
    for (const name of fs.readdirSync(DIR)) {
      if (!name.endsWith('.ts')) continue
      for (const line of ownFixturePorts(fs.readFileSync(path.join(DIR, name), 'utf8'))) found.push(`${name}:${line}`)
    }
    expect(found).toEqual([])
  })

  it('the scan finds the shapes the specs used, and leaves the default and a refusal alone', () => {
    expect(ownFixturePorts("const API = 'http://localhost:3457'")).toEqual([1])
    expect(ownFixturePorts("await page.evaluate(() => { location.href = 'http://localhost:3457/'; });")).toEqual([1])
    expect(ownFixturePorts('const TEST_PORT = 3457')).toEqual([1])
    expect(ownFixturePorts('src="http://127.0.0.1:3457/api/local-image"')).toEqual([1])
    expect(ownFixturePorts('const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`')).toEqual([])
    expect(ownFixturePorts("base = String(info.project.use.baseURL ?? 'http://localhost:3457')")).toEqual([])
    expect(ownFixturePorts('if (port === 3456 || port === 3457) throw new Error()')).toEqual([])
    expect(ownFixturePorts('const white = [0.3457 / 0.3585, 1]')).toEqual([])
    expect(ownFixturePorts(' * the shared :3457 fixture')).toEqual([])
  })
})

describe('one fixture server per worker slot (pw-fixture-servers.ts)', () => {
  it('starts one server per worker, or what --workers / -j asks, or PW_FIXTURE_SERVERS', () => {
    expect(fixtureServerCount(4, [], {})).toBe(4)
    expect(fixtureServerCount(4, ['test', '--workers=1'], {})).toBe(1)
    expect(fixtureServerCount(4, ['test', '--workers', '2'], {})).toBe(2)
    expect(fixtureServerCount(4, ['test', '-j', '3'], {})).toBe(3)
    expect(fixtureServerCount(4, ['test', '-j1'], {})).toBe(1)
    expect(fixtureServerCount(4, ['test'], { PW_FIXTURE_SERVERS: '1' })).toBe(1)
    expect(fixtureServerCount(1, [], {})).toBe(1)
    expect(workersFromArgv(['test', 'a.spec.ts'])).toBeUndefined()
  })

  it('a worker slot, and a worker started again in it, takes its own server', () => {
    expect([0, 1, 2, 3].map((slot) => slotPort(3457, 4, slot))).toEqual([3457, 3458, 3459, 3460])
    expect(slotPort(3457, 1, 3)).toBe(3457)
  })

  it('each slot\'s backend listens after the slots\' ports, and the front reads the same routes back', () => {
    const backends = [0, 1, 2, 3].map((slot) => apiPort(3457, 4, slot))
    expect(backends).toEqual([3461, 3462, 3463, 3464])
    const routes = [3457, 3458, 3459, 3460].map((port, slot) => ({ port, backend: backends[slot]! }))
    expect(frontRoutesSpec(routes)).toBe('3457=3461,3458=3462,3459=3463,3460=3464')
    expect(frontRoutes(frontRoutesSpec(routes))).toEqual(routes)
    expect(() => frontRoutes('3457:3461')).toThrow(/slot port/)
  })
})

describe('the slots\' one front (fixture-front.ts) sends a slot\'s API to its own backend, as the dev proxy did', () => {
  it('sends what the dev proxy sent, by the same plain prefix, and the rest to Vite', () => {
    for (const url of ['/api/dashboard', '/api/v1/tasks?x=1', '/ws', '/ws?token=a']) expect(toBackend(url)).toBe(true)
    for (const url of ['/', '/src/main.tsx', '/@vite/client', '/?token=hmr', '/node_modules/.vite/deps/react.js', undefined]) expect(toBackend(url)).toBe(false)
  })

  it('restates the page\'s own Origin as the backend\'s and leaves any other Origin as it came', () => {
    const own = backendHeaders({ host: 'localhost:3458', origin: 'http://localhost:3458', cookie: 'a=1' }, 3462)
    expect(own).toEqual({ host: '127.0.0.1:3462', origin: 'http://127.0.0.1:3462', cookie: 'a=1' })
    const other = backendHeaders({ host: 'localhost:3458', origin: 'http://localhost:3457' }, 3462)
    expect(other).toEqual({ host: '127.0.0.1:3462', origin: 'http://localhost:3457' })
    expect(backendHeaders({ host: 'localhost:3458' }, 3462)).toEqual({ host: '127.0.0.1:3462' })
  })
})

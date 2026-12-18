/**
 * A browser fixture server is ready only once its own boot is done (tests/e2e/browser/fixture-ready-gate.ts).
 *
 * Since the specs run on a build (2026-12-14) the fixture server is the page's front, and it
 * answered its readiness probe as soon as it listened: before its plugins loaded and before
 * test-server.ts seeded what it seeds after startServer(). plugin-mcp-servers.spec.ts then read a
 * list without its plugin's servers, every run. The guard keeps the probe behind the boot: the
 * shared fixture opens its gate only right before its ready line, and every probe of it asks the
 * gated route.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { READY_PROBE, holdProbeUntilBooted } from '../e2e/browser/fixture-ready-gate'

const REPO = path.resolve(import.meta.dirname, '../..')
const BROWSER_DIR = path.join(REPO, 'tests/e2e/browser')
const read = (file: string) => fs.readFileSync(file, 'utf8')

function call(gate: ReturnType<typeof holdProbeUntilBooted>, method: string, url: string): { status?: number; passed: boolean } {
  const out: { status?: number; passed: boolean } = { passed: false }
  const res = {
    status(code: number) { out.status = code; return res },
    set() { return res },
    json() { return res },
  }
  gate.handler({ method, path: url } as never, res as never, () => { out.passed = true })
  return out
}

describe('a browser fixture is ready only once its boot is done', () => {
  it('the probe answers 503 until the gate opens; every other request goes through', () => {
    const gate = holdProbeUntilBooted()
    expect(call(gate, 'GET', READY_PROBE)).toEqual({ status: 503, passed: false })
    expect(call(gate, 'GET', '/api/mcp/servers')).toEqual({ passed: true })
    expect(call(gate, 'POST', READY_PROBE)).toEqual({ passed: true })
    gate.open()
    expect(gate.isOpen()).toBe(true)
    expect(call(gate, 'GET', READY_PROBE)).toEqual({ passed: true })
  })

  it('the shared fixture holds its probe from startServer() to its ready line', () => {
    const text = read(path.join(BROWSER_DIR, 'test-server.ts'))
    const start = text.search(/await startServer\(\{[^\n]*beforeRoutes: readyGate\.handler/)
    const open = text.indexOf('readyGate.open()')
    // The console.log that prints the ready line.
    const ready = text.lastIndexOf('console.log(', text.indexOf('Playwright test server ready'))
    expect(start, 'startServer({ ..., beforeRoutes: readyGate.handler })').toBeGreaterThan(-1)
    expect(text.match(/readyGate\.open\(\)/g) ?? [], 'one readyGate.open()').toHaveLength(1)
    expect(open, 'readyGate.open() after the boot, right before the ready line').toBeGreaterThan(start)
    expect(text.slice(open, ready).split('\n').length, 'nothing runs between readyGate.open() and the ready line').toBeLessThanOrEqual(2)
    // The dev server's warm compile is part of the boot: the gate opens after it.
    expect(open).toBeGreaterThan(text.indexOf('await warm.warm(viteServer)'))
  })

  it('every probe of the shared fixture asks the gated route', () => {
    const config = read(path.join(REPO, 'playwright.config.ts'))
    const urls = [...config.matchAll(/url: `([^`]*)`/g)].map((m) => m[1]!)
    const backends = urls.filter((u) => /backendPorts\[slot\]|\$\{port\}\//.test(u) && !u.endsWith('}/'))
    expect(backends.length, 'the webServer entries of test-server.ts').toBeGreaterThan(0)
    for (const url of backends) expect(url.endsWith(READY_PROBE), url).toBe(true)
    const spawners = fs.readdirSync(BROWSER_DIR).filter((f) => f.endsWith('.ts'))
      .filter((f) => /spawn\([^\n]*\['tests\/e2e\/browser\/test-server\.ts'\]/.test(read(path.join(BROWSER_DIR, f))))
    expect(spawners.length, 'specs and helpers that start a fixture of their own').toBeGreaterThan(0)
    const off = spawners.filter((f) => !read(path.join(BROWSER_DIR, f)).includes(`}${READY_PROBE}\``))
    expect(off, `wait for the fixture with a GET of ${READY_PROBE}, the route its gate holds until its boot is done`).toEqual([])
  })
})

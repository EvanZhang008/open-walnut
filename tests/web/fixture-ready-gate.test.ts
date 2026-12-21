/**
 * A browser fixture server is ready only once its own boot is done (tests/e2e/browser/fixture-ready-gate.ts).
 *
 * Since the specs run on a build (2026-12-14) the fixture server is the page's front, and it
 * answered its readiness probe as soon as it listened: before its plugins loaded and before
 * test-server.ts seeded what it seeds after startServer(). plugin-mcp-servers.spec.ts then read a
 * list without its plugin's servers, every run. The guard keeps the probe behind the boot: the
 * shared fixture opens its gate only right before its ready line, and every probe of it asks the
 * gated route.
 *
 * Ready also means the server's delayed startup steps that write tasks or projects have written
 * (tests/e2e/browser/fixture-boot-writers.ts): 2026-12-19, the chat-to-ask pass made a project and
 * three tasks 20 s after start, under corner-stack-room's rail walk on Home.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { READY_PROBE, holdProbeUntilBooted } from '../e2e/browser/fixture-ready-gate'
import { DELAYED_STARTUP_STEPS } from '../e2e/browser/fixture-boot-writers'
import { bootPolicy } from '../../src/core/boot-policy'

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

  it('every one-shot timer of startServer() is listed, and the fixture runs each that writes tasks before its gate opens', () => {
    const timers = delayedStartupTimers(read(path.join(REPO, 'src/web/server.ts')))
    expect(Object.keys(timers).length, 'the scan still finds the startup timers').toBeGreaterThan(5)
    const counts = Object.fromEntries(Object.entries(timers).map(([k, lines]) => [k, lines.length]))
    const listed = Object.fromEntries(Object.entries(DELAYED_STARTUP_STEPS).map(([k, v]) => [k, v.timers]))
    expect(counts, 'list each timer of startServer() in tests/e2e/browser/fixture-boot-writers.ts (its marker, how many, what it writes)').toEqual(listed)
    const text = read(path.join(BROWSER_DIR, 'test-server.ts'))
    for (const [key, step] of Object.entries(DELAYED_STARTUP_STEPS)) {
      if (step.writes === 'off-on-fixture') expect(bootPolicy(step.job as never, 'mac', new Set<never>(), 'normal'), `${key} is off on a leader`).toBe(false)
      if (step.writes === 'off-on-ephemeral') {
        for (const line of timers[key]!) expect(line, `${key}: its timer is armed only off an ephemeral server`).toContain('!IS_EPHEMERAL')
        // A pattern, not the line itself: account-doors-isolation.test.ts reads every file under tests/ for that call.
        expect(text, 'the shared fixture is an ephemeral server').toMatch(/process\.argv\.push\('--_ephemeral-child'/)
      }
    }
    expect(Object.values(DELAYED_STARTUP_STEPS).some((s) => s.writes === 'tasks')).toBe(true)
    // The fixture runs them after its boot, before the gate.
    const runs = text.indexOf('await runDelayedTaskWriters()')
    expect(runs, 'test-server.ts awaits runDelayedTaskWriters()').toBeGreaterThan(text.indexOf('await warm.warm(viteServer)'))
    expect(runs).toBeLessThan(text.indexOf('readyGate.open()'))
  })

  it('reads the shapes of a timer', () => {
    const src = [
      'export async function startServer(options) {',
      "  if (bootPolicy('alpha')) setTimeout(() => go(), 20_000)",
      '  // -- Beta pass --',
      '  for (const ms of [1, 2]) setTimeout(() => go(), ms)',
      '  setInterval(() => go(), 1000)',
      '}',
      'function later() { setTimeout(() => go(), 5) }',
    ].join('\n')
    expect(delayedStartupTimers(src)).toEqual({
      'bootPolicy:alpha': ["  if (bootPolicy('alpha')) setTimeout(() => go(), 20_000)"],
      'section:Beta pass': ['  for (const ms of [1, 2]) setTimeout(() => go(), ms)'],
    })
  })
})

/**
 * Each setTimeout( or armKept( (a one-shot timer kept for a test's end, src/lib/kept-work.ts) in
 * startServer()'s body (its source line), by the marker nearest above it: a `bootPolicy('<job>')`
 * gate or a `// -- <section> --` header.
 */
function delayedStartupTimers(server: string): Record<string, string[]> {
  const start = server.indexOf('export async function startServer(')
  const body = server.slice(start, server.indexOf('\n}\n', start))
  const out: Record<string, string[]> = {}
  for (const m of body.matchAll(/\b(?:setTimeout|armKept)\(/g)) {
    const before = body.slice(0, m.index)
    const marks = [
      ...[...before.matchAll(/bootPolicy\('([\w-]+)'\)/g)].map((x) => [x.index!, `bootPolicy:${x[1]}`] as const),
      ...[...before.matchAll(/^\s*\/\/ -- (.+?) --\s*$/gm)].map((x) => [x.index!, `section:${x[1]}`] as const),
    ].sort((a, b) => a[0] - b[0])
    const key = marks.at(-1)?.[1] ?? 'none'
    const line = body.slice(body.lastIndexOf('\n', m.index) + 1, body.indexOf('\n', m.index))
    ;(out[key] ??= []).push(line)
  }
  return out
}

/**
 * A dial waited for at most so long goes through linkWithin (src/core/hosts/link-within.ts), never a
 * `Promise.race` of the caller's own around link(host).
 *
 * 2026-12-15, a log.spike alarm: the spawn pre-flight (providers/cwd-check.ts) raced link(host) with
 * its own `new Error('cwd check timed out')`. That error was no link failure (providers/link-failure.ts),
 * so the logger could not fold its warn into the host's outage (src/logging/outage-repeat.ts), and
 * every try of a send to a host that was away all day warned again: 165 in a day for one host. Four
 * more callers raced their own untagged "dial timeout" the same way.
 *
 * The scan is over the TypeScript AST: a `Promise.race` whose array holds a call of `link(...)` (or
 * `.link(...)`), or a variable that was given one, fails outside link.ts and link-within.ts. The behaviour: linkWithin's
 * running out is a `no-link` failure, and the pre-flight's warn is told once per host outage.
 *
 * Known shapes the scan does not see, each already a tagged link failure: a dial handed in as a
 * function (host-exec.ts dialOn's `open`, its awake-counted deadline tagged `no-link`) and a helper
 * of its own (door-daemon-link.ts `within`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'

vi.mock('../../../src/logging/logger.js', () => ({ writeLogEntry: vi.fn() }))
const dial = vi.hoisted(() => ({ connect: (): Promise<unknown> => new Promise(() => {}) }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getDaemonConnection: () => dial.connect() }))

import { linkWithin } from '../../../src/core/hosts/link-within.js'
import { linkFailureKind } from '../../../src/providers/link-failure.js'
import { setLogLevelTap } from '../../../src/logging/subsystem.js'
import { resetOutageRepeatsForTests } from '../../../src/logging/outage-repeat.js'

const repoRoot = path.resolve(__dirname, '../../..')

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : []
  })
}

/** `link(...)` or `x.link(...)`, through any `await` or parentheses. */
function isLinkCall(node: ts.Node): boolean {
  let n: ts.Node = node
  while (ts.isAwaitExpression(n) || ts.isParenthesizedExpression(n)) n = n.expression
  if (!ts.isCallExpression(n)) return false
  const callee = n.expression
  return (ts.isIdentifier(callee) && callee.text === 'link') || (ts.isPropertyAccessExpression(callee) && callee.name.text === 'link')
}

/** Every `Promise.race([...])` in `file` that races a dial of its own. */
function ownDialRaces(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8')
  if (!/\blink\(/.test(text) || !/Promise\.race\(/.test(text)) return []
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const dialVars = new Set<string>()
  const races: ts.ArrayLiteralExpression[] = []
  const walk = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isLinkCall(node.initializer)) dialVars.add(node.name.text)
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Promise'
      && node.expression.name.text === 'race' && node.arguments[0] && ts.isArrayLiteralExpression(node.arguments[0])) races.push(node.arguments[0])
    ts.forEachChild(node, walk)
  }
  walk(sf)
  return races
    .filter((arr) => arr.elements.some((e) => isLinkCall(e) || (ts.isIdentifier(e) && dialVars.has(e.text))))
    .map((arr) => `${path.relative(repoRoot, file)}:${sf.getLineAndCharacterOfPosition(arr.getStart()).line + 1}`)
}

describe('a bounded dial waits in linkWithin, never in a race of its own', () => {
  it('no file but the link layer races link(host) against its own deadline', () => {
    const found = sourceFiles(path.join(repoRoot, 'src'))
      .filter((f) => !['src/core/hosts/link.ts', 'src/core/hosts/link-within.ts'].includes(path.relative(repoRoot, f)))
      .flatMap(ownDialRaces)
    expect(found, 'wait for a dial with linkWithin(host, ms) (src/core/hosts/link-within.ts): its running out is a no-link failure').toEqual([])
  })

  it('the scan sees both shapes (a direct call and a variable given one)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-within-scan-'))
    const tmp = path.join(dir, 'sample.ts')
    fs.writeFileSync(tmp, [
      "const a = await Promise.race([link(host), late])",
      "const d = (await import('./link.js')).link(host)",
      "const b = await Promise.race([d, late])",
      "const c = await Promise.race([work(host), late])",
    ].join('\n'))
    try {
      expect(ownDialRaces(tmp).map((w) => w.split(':').pop())).toEqual(['1', '3'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('linkWithin', () => {
  afterEach(() => { dial.connect = () => new Promise(() => {}) })

  it('a dial that does not come up in time is a no-link failure, its late failure kept by the pool', async () => {
    let fail: ((err: Error) => void) | undefined
    dial.connect = () => new Promise((_, reject) => { fail = reject })
    const err = await linkWithin('__local__', 20).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect(linkFailureKind(err)).toBe('no-link')
    // The dial reaches the pool (its imports may outlast the wait), and failing later rejects nothing unhandled.
    await vi.waitFor(() => expect(fail).toBeDefined())
    fail!(new Error('late'))
    await new Promise((r) => setTimeout(r, 5))
  })

  it('a dial that comes up answers its connection', async () => {
    const conn = { connected: true }
    dial.connect = () => Promise.resolve(conn)
    await expect(linkWithin('__local__', 1_000)).resolves.toBe(conn)
  })
})

describe('the spawn pre-flight against a host that is away', () => {
  const tapped: string[] = []
  let stderrSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    resetOutageRepeatsForTests()
    tapped.length = 0
    setLogLevelTap((level, _subsystem, message) => { if (level === 'warn') tapped.push(message) })
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => {
    setLogLevelTap(null)
    stderrSpy.mockRestore()
    vi.doUnmock('../../../src/core/hosts/link-within.js')
    vi.resetModules()
  })

  async function preflight(linkWithinImpl: () => Promise<unknown>) {
    vi.resetModules()
    vi.doMock('../../../src/core/hosts/link-within.js', () => ({ linkWithin: linkWithinImpl }))
    // The logger the pre-flight loads after the reset: the same sink and tap (globalThis).
    const { checkCwdExists } = await import('../../../src/providers/cwd-check.js')
    return checkCwdExists
  }

  it('is told once per host outage over every try, a dial running out or a host not answering', async () => {
    const { markLinkFailure } = await import('../../../src/providers/link-failure.js')
    const noLink = await preflight(() => Promise.reject(markLinkFailure(new Error('no link to devbox within 5 s'), 'no-link')))
    for (let i = 0; i < 20; i++) expect(await noLink('/work/repo', 'devbox', { hostname: 'devbox' })).toEqual({ ok: true })
    expect(tapped.filter((m) => m === 'remote cwd check failed, allowing spawn')).toHaveLength(1)

    tapped.length = 0
    resetOutageRepeatsForTests()
    vi.useFakeTimers()
    try {
      // Linked, but the read never answers: the pre-flight's own bound, a no-answer failure.
      const silent = await preflight(() => Promise.resolve({ send: () => new Promise(() => {}) }))
      for (let i = 0; i < 5; i++) {
        const run = silent('/work/repo', 'devbox', { hostname: 'devbox' })
        await vi.advanceTimersByTimeAsync(6_000)
        expect(await run).toEqual({ ok: true })
      }
    } finally {
      vi.useRealTimers()
    }
    expect(tapped.filter((m) => m === 'remote cwd check failed, allowing spawn')).toHaveLength(1)
  })

  it('a failure that is not the link stays a warn on every try', async () => {
    const broken = await preflight(() => Promise.reject(new Error('something else broke')))
    for (let i = 0; i < 3; i++) await broken('/work/repo', 'devbox', { hostname: 'devbox' })
    expect(tapped.filter((m) => m === 'remote cwd check failed, allowing spawn')).toHaveLength(3)
  })
})

/**
 * A test that silences a host link a real Walnut server uses (startServer, then a proxy set to
 * 'blackhole') proves which closer drops it: the read's probe or the ping loop. Both stand back
 * while this Mac still counts as sending on the link (busySending in daemon-connection.ts), and a
 * real server sends on its own (a session's start, a copy pushed to the host), so such a case first
 * waits until the link is idle (linkBusySending false). 2026-12-03: host-read-silent-link-e2e
 * blackholed the link right after a session start; the probe said `stillSending: true` and kept the
 * link, the ping loop dropped it 24 s later, and main's CI went red on a test that was right.
 *
 * Every `it` that sets a proxy to 'blackhole' in a file that starts a real server must call
 * untilLinkIdle( or linkBusySending( before it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const BLACKHOLE = /\.setMode\(\s*['"]blackhole['"]/
const IDLE_FIRST = /\buntilLinkIdle\(|\blinkBusySending\(/

function testFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) testFiles(p, out)
    else if (/\.(test|spec)\.ts$/.test(e.name)) out.push(p)
  }
  return out
}

/** The `it` blocks of a file (each from its `it(` to the next one) that silence a link before checking it is idle. */
function blackholesWithoutIdle(src: string): string[] {
  if (!/\bstartServer\(/.test(src) || !BLACKHOLE.test(src)) return []
  const out: string[] = []
  const starts = [...src.matchAll(/\bit(?:\.\w+)?\(\s*(['"`])((?:(?!\1).)*)\1/g)]
  starts.forEach((m, i) => {
    const body = src.slice(m.index!, starts[i + 1]?.index ?? src.length)
    const at = body.search(BLACKHOLE)
    if (at >= 0 && !IDLE_FIRST.test(body.slice(0, at))) out.push(m[2]!)
  })
  return out
}

describe('a test silencing a real server\'s host link waits for it to be idle first', () => {
  it('the detector sees a blackhole with no idle wait before it, and passes one with it', () => {
    const server = "await startServer({ port: 0, dev: true })\n"
    expect(blackholesWithoutIdle(`${server}it('a', async () => {\n  proxy.setMode('blackhole')\n})\n`)).toEqual(['a'])
    expect(blackholesWithoutIdle(`${server}it('a', async () => {\n  await untilLinkIdle()\n  proxy.setMode('blackhole')\n})\n`)).toEqual([])
    // The wait must come before the silence, in the same case.
    expect(blackholesWithoutIdle(`${server}it('a', async () => { await untilLinkIdle() })\nit('b', async () => {\n  proxy.setMode('blackhole')\n  await untilLinkIdle()\n})\n`)).toEqual(['b'])
    // No real server: the test owns every byte on the link.
    expect(blackholesWithoutIdle("it('a', async () => {\n  proxy.setMode('blackhole')\n})\n")).toEqual([])
  })

  it('no file in the repo silences a real server\'s link without the wait', () => {
    // This file's own samples above are the detector's fixtures, not cases.
    const misses = testFiles(path.join(ROOT, 'tests')).filter((f) => f !== import.meta.filename).flatMap((f) =>
      blackholesWithoutIdle(fs.readFileSync(f, 'utf8')).map((name) => `${path.relative(ROOT, f)}: ${name}`))
    expect(misses).toEqual([])
  })

  it('the repo has a member of the class, so the scan is not vacuous', () => {
    const src = fs.readFileSync(path.join(ROOT, 'tests/e2e/host-read-silent-link-e2e.test.ts'), 'utf8')
    expect(/\bstartServer\(/.test(src) && BLACKHOLE.test(src)).toBe(true)
  })
})

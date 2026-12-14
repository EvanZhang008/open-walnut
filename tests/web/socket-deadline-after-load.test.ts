/**
 * A browser spec that times the console's live socket starts that clock once the console's code is
 * in. The console opens its socket only after its code has loaded, and in the dev server (where the
 * browser specs run) the page's load event waits for that code (web/src/boot-shell.ts
 * holdLoadForApp): page.goto and page.reload wait for it, and after a reload the page makes itself
 * (a sign-in) the spec waits for it with signedInPageLoaded (tests/e2e/browser/sign-in-state.ts).
 * Waiting for domcontentloaded only, the clock ran while the console's modules still came in
 * (2026-12-14, browser-access-tunnel.spec.ts: through the tunnel about 3,000 modules took 9 to 23 s
 * to load on a busy host, and the 30 s for the socket's first frame ran out before the page had
 * opened it).
 *
 * A tripwire on that shape: in a test that records socket frames, a wait for domcontentloaded must
 * follow a goto or a reload, which have already waited for the load.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const BROWSER = path.join(ROOT, 'tests/e2e/browser')

function specFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name)
    if (d.isDirectory()) return specFiles(p)
    return /\.ts$/.test(d.name) ? [p] : []
  })
}

/** Each test of a file (`test('title'`, `test.only(`, `test.fixme(`, `test.skip('title'`; never `test.step`), with its first line. */
function testBlocks(src: string): Array<{ line: number; text: string }> {
  const starts = [...src.matchAll(/^\s*test(\.(only|fixme|skip))?\(\s*['"`]/gm)].map((m) => m.index!)
  return starts.map((at, i) => ({ line: src.slice(0, at).split('\n').length, text: src.slice(at, starts[i + 1] ?? src.length) }))
}

const DOM_CONTENT_LOADED = /waitForLoadState\(\s*['"`]domcontentloaded['"`]/

/** The waits for domcontentloaded in `text` whose statement before is no goto or reload. */
function earlyClockStarts(text: string): string[] {
  const lines = text.split('\n')
  const out: string[] = []
  lines.forEach((l, i) => {
    if (!DOM_CONTENT_LOADED.test(l)) return
    // Back to the line the statement before starts on: a goto written over several lines too.
    let j = i - 1
    while (j >= 0 && (!lines[j]!.trim() || lines[j]!.trim().startsWith('//'))) j--
    while (j > 0 && !/\bawait\b|^\s*(const|let)\b/.test(lines[j]!)) j--
    if (j < 0 || !/\.(goto|reload)\(/.test(lines[j]!)) out.push(`${l.trim()} after: ${(lines[j] ?? '').trim().slice(0, 80)}`)
  })
  return out
}

describe("a deadline on the console's socket starts once the console's code is in", () => {
  it('no test that records socket frames waits for domcontentloaded after a reload the page made itself', () => {
    const hits = specFiles(BROWSER).flatMap((file) => {
      const src = fs.readFileSync(file, 'utf8')
      if (!src.includes('framereceived')) return []
      return testBlocks(src)
        .filter((b) => b.text.includes('framereceived'))
        .flatMap((b) => earlyClockStarts(b.text).map((w) => `${path.relative(ROOT, file)}:${b.line} ${w}`))
    })
    expect(hits).toEqual([])
  })

  it('the shape check sees the case it guards', () => {
    const before = [
      "    await expect.poll(() => phone.evaluate(() => localStorage.getItem('walnut.deviceToken'))).toMatch(/.{20,}/)",
      "    await phone.waitForLoadState('domcontentloaded')",
    ].join('\n')
    expect(earlyClockStarts(before)).toHaveLength(1)
    expect(earlyClockStarts(before.replace("('domcontentloaded')", '("domcontentloaded")'))).toHaveLength(1)
    const afterGoto = ["    await page.goto('/')", '', "    await page.waitForLoadState('domcontentloaded')"].join('\n')
    expect(earlyClockStarts(afterGoto)).toEqual([])
    const afterLongGoto = ['    await page.goto(', "      '/settings',", '    )', "    await page.waitForLoadState('domcontentloaded')"].join('\n')
    expect(earlyClockStarts(afterLongGoto)).toEqual([])
    // A step inside a test is part of that test, never a test of its own.
    const steps = "test('t', async () => {\n  await test.step('a', async () => {})\n  await test.step('b', async () => {})\n})\n"
    expect(testBlocks(steps)).toHaveLength(1)
  })

  it('the tunnel phone marks its documents and waits for the signed-in one to load', () => {
    const helpers = fs.readFileSync(path.join(BROWSER, 'sign-in-state.ts'), 'utf8')
    expect(helpers).toMatch(/document\.readyState === 'complete'\s*&& \(window as unknown as \{ __walnutBootedSignedIn\?: boolean \}\)\.__walnutBootedSignedIn === true/)
    const spec = fs.readFileSync(path.join(BROWSER, 'browser-access-tunnel.spec.ts'), 'utf8')
    expect(spec).toMatch(/newContext\(\{ viewport: \{ width: 390, height: 844 \} \}\)\s*await markSignedInBoots\(context\)/)
  })
})

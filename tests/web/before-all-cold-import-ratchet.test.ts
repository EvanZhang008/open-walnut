/**
 * A web test's beforeAll that imports the app's modules cold races the hook's 15 s limit on a loaded
 * host: 2026-12-14, chat-message-text-source.test.ts failed two land checks on clouddev (5-min load
 * 94 to 112), every case skipped on `Hook timed out in 15000ms`, while it passed 15 runs of 15 alone.
 * The import is no step under test: load the modules while the file is collected (top level, after
 * any document the import needs), where no hook limit applies.
 *
 * The class: a beforeAll in tests/web that awaits a dynamic import. Files that still do it are
 * counted; the count only goes down (move one to the top level when you touch it).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(__dirname)
/** Files that still import cold in a beforeAll (2026-12-23). Lower it when one moves; never raise it. */
const MAX = 60

function testFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : testFiles(p)
    return /\.test\.tsx?$/.test(e.name) ? [p] : []
  })
}

/** The body of each `beforeAll(async ...)`: from its opening brace to the brace that closes it. */
export function beforeAllBodies(src: string): string[] {
  const out: string[] = []
  const re = /\bbeforeAll\(\s*async\b[^{]*\{/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1
    let i = re.lastIndex
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') depth--
    }
    out.push(src.slice(re.lastIndex, i))
  }
  return out
}

describe('no web test imports the app cold inside a beforeAll', () => {
  it('finds a dynamic import inside a beforeAll, and none at the top level', () => {
    expect(beforeAllBodies("beforeAll(async () => {\n  if (x) { y() }\n  ;({ A } = await import('./a'))\n})").some((b) => /\bawait import\(/.test(b))).toBe(true)
    expect(beforeAllBodies("const { A } = await import('./a')\nbeforeAll(async () => { await setup() })").some((b) => /\bawait import\(/.test(b))).toBe(false)
  })

  it('the files that still do it only get fewer', () => {
    const self = path.join(ROOT, 'before-all-cold-import-ratchet.test.ts')
    const doing = testFiles(ROOT).filter((f) => f !== self)
      .filter((f) => beforeAllBodies(fs.readFileSync(f, 'utf8')).some((b) => /\bawait import\(/.test(b)))
      .map((f) => path.relative(ROOT, f))
    expect(doing).not.toContain('chat-message-text-source.test.ts')
    expect(doing).not.toContain('session-text-image-source.test.ts')
    expect(doing.length, doing.join('\n')).toBeLessThanOrEqual(MAX)
  })
})

/**
 * Guard: a helper a vi.mock factory calls is imported before anything from src.
 *
 * vitest hoists vi.mock above the imports, but the factory runs when the mocked module is first
 * imported. When an import of src above the helper's line reaches that module, the factory runs
 * before the helper is there ("Cannot access '__vi_import_2__' before initialization") and the
 * whole file fails to load. The line looks harmless until some src module in between gains an
 * import: 2026-12-23, task-start-check-e2e.test.ts imported web/v1-forward/policy.ts above
 * createMockConstants; policy.ts came to reach constants.ts, and its tests stopped running. 32 more
 * files had the same order, most of them by the sqlite wrapper.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** The helpers `source`'s vi.mock factories call that are imported below an import of src. */
function lateHelpers(source: string): string[] {
  const called = new Set([...source.matchAll(/^\s*vi\.mock\([^\n]*?=>\s*(?:await\s+)?\(?(\w+)\(/gm)].map((m) => m[1]!))
  if (!called.size) return []
  const imports = [...source.matchAll(/^import\s(?!type\b)(?:([^'"]*?)from\s*)?['"]([^'"]+)['"]/gm)]
  const firstSrc = imports.findIndex((m) => /^(?:[./]+\/(?:web\/)?src|@)\//.test(m[2]!))
  if (firstSrc < 0) return []
  return imports.slice(firstSrc + 1).flatMap((m) => [...(m[1] ?? '').matchAll(/\w+/g)].map((w) => w[0]).filter((w) => called.has(w)))
}

describe('a vi.mock factory finds its helper', () => {
  it('sees a helper imported below src, and none that comes first', () => {
    const helper = "import { makeIt } from '../helpers/make-it.js'\n"
    const src = "import { a } from '../../src/a.js'\n"
    const mock = "vi.mock('../../src/constants.js', () => makeIt('x'))\n"
    expect(lateHelpers(src + helper + mock)).toEqual(['makeIt'])
    expect(lateHelpers("import '../../src/side-effect.js'\n" + helper + mock)).toEqual(['makeIt'])
    expect(lateHelpers("import { b } from '@/utils/b'\n" + helper + mock.replace('() =>', 'async () => await'))).toEqual(['makeIt'])
    expect(lateHelpers(helper + mock + src)).toEqual([])
    expect(lateHelpers(src.replace('import', 'import type') + helper + mock)).toEqual([])
  })

  it('in every test file', () => {
    const files = execFileSync('git', ['grep', '-lE', 'vi\\.mock\\(', '--', 'tests'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => /\.test\.tsx?$/.test(f))
    expect(files.length).toBeGreaterThan(100)
    const late = files.flatMap((f) => lateHelpers(fs.readFileSync(path.join(ROOT, f), 'utf8')).map((h) => `${f}: ${h}`))
    expect(late, "Import the helper a vi.mock factory calls above the file's first import of src.").toEqual([])
  })
})

/**
 * Every module a test mocks still exists. vitest accepts a vi.mock() of a path that is gone
 * without a word, so a test that mocked a removed module went on running the real one in its
 * place (2026-11-12: a banner test still mocked the deleted useIsCloudReplica hook, its component
 * now read the role through useServerRole, and the test failed on a log mock deep in the socket
 * code, red on main). This reads each `vi.mock(` that opens a line in tests/ and resolves its
 * path, `@/` (web/src) and relative ones, the way the bundler would.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
/**
 * Mocks of a path that is gone, kept as they are: pointing them at the module's new home
 * changes what the test runs (the real cwd check runs today, and these tests pass with it).
 * Shrink only: drop the mock, or move it together with what the test expects.
 */
const KNOWN_STALE = new Set([
  'tests/providers/spawn-window-send-barrier.test.ts: ../../src/utils/cwd-check.js',
  'tests/providers/effort-pick-during-spawn.test.ts: ../../src/utils/cwd-check.js',
])

const EXTS = ['', '.ts', '.tsx', '.js', '.mjs', '.cjs', '/index.ts', '/index.tsx', '/index.js']

function testFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) testFiles(p, out)
    else if (/\.(test|spec)\.(ts|tsx|mts)$/.test(e.name)) out.push(p)
  }
  return out
}

/**
 * A path into the node_modules of an app of its own (desktop/electron), which only the machine that
 * builds it installs: while it is not installed, the package the app declares is taken as there.
 */
function ownAppDeclares(base: string): boolean {
  const m = /^(.*)\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(base.split(path.sep).join('/'))
  // Installed: the file itself is looked for, as for any path.
  if (!m || fs.existsSync(path.join(m[1]!, 'node_modules', m[2]!)) || !fs.existsSync(path.join(m[1]!, 'package.json'))) return false
  const pkg = JSON.parse(fs.readFileSync(path.join(m[1]!, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>
  return Boolean(pkg.dependencies?.[m[2]!] ?? pkg.devDependencies?.[m[2]!])
}

function resolves(spec: string, fromFile: string): boolean {
  const base = spec.startsWith('@/')
    ? path.join(ROOT, 'web', 'src', spec.slice(2))
    : path.resolve(path.dirname(fromFile), spec)
  if (ownAppDeclares(base)) return true
  const stem = base.replace(/\.(js|mjs|cjs)$/, '')
  return [base, stem].some((b) => EXTS.some((x) => fs.existsSync(b + x)))
}

/** The module paths a file mocks: `vi.mock('<path>'` at the start of a line, `@/` or relative. */
export function mockedPaths(src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/^\s*vi\.(?:mock|doMock)\(\s*['"]((?:@\/|\.{1,2}\/)[^'"]+)['"]/gm)) out.push(m[1]!)
  return out
}

describe('mocked modules exist', () => {
  it('every vi.mock of a web or relative path names a file that is there', () => {
    const missing: string[] = []
    for (const file of testFiles(path.join(ROOT, 'tests'))) {
      for (const spec of mockedPaths(fs.readFileSync(file, 'utf8'))) {
        const row = `${path.relative(ROOT, file)}: ${spec}`
        if (!resolves(spec, file) && !KNOWN_STALE.has(row)) missing.push(row)
      }
    }
    expect(missing).toEqual([])
  })

  it('takes a package an app of its own declares, and no other path there', () => {
    const at = path.join(ROOT, 'tests', 'desktop', 'x.test.ts')
    expect(resolves('../../desktop/electron/node_modules/electron/index.js', at)).toBe(true)
    expect(resolves('../../desktop/electron/node_modules/no-such-package/index.js', at)).toBe(false)
    expect(resolves('../../desktop/electron/src/no-such-file.js', at)).toBe(false)
    expect(resolves('../../node_modules/vitest/no-such-file.js', at), 'an installed package is read').toBe(false)
  })

  it('reads a mock that opens a line, and not one quoted inside a string', () => {
    expect(mockedPaths("vi.mock('@/hooks/useServerRole', () => ({}))\n  vi.mock('../x.js')")).toEqual(['@/hooks/useServerRole', '../x.js'])
    expect(mockedPaths("w('a.test.ts', \"vi.mock('@/c')\")\nvi.mock('node:fs')")).toEqual([])
  })
})

/**
 * The environment a test file asks vitest for in a comment is one this repo installs. A missing one is an error of the run
 * beside the results, not a failed test, so a file that asked for `happy-dom` never ran a test and read as no failure.
 * Read as vitest reads it: the first mark anywhere in the file, so this one writes the mark in two parts.
 */
describe('the environment a test file asks for exists', () => {
  const MARK = '@vitest' + '-environment'
  const asked = (src: string) => /@(?:vitest|jest)-environment\s+([\w-]+)\b/.exec(src)?.[1]
  it('every one is node or a package the repo declares', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>
    const there = (name: string) => name === 'node' || Boolean(pkg.dependencies?.[name] ?? pkg.devDependencies?.[name])
    const missing = testFiles(path.join(ROOT, 'tests')).flatMap((file) => {
      const name = asked(fs.readFileSync(file, 'utf8'))
      return name && !there(name) ? [`${path.relative(ROOT, file)}: ${name}`] : []
    })
    expect(missing).toEqual([])
  })
  it('reads the mark in either comment form', () => {
    expect(asked(`// ${MARK} happy-dom\nimport x`)).toBe('happy-dom')
    expect(asked(`/**\n * ${MARK} jsdom\n */`)).toBe('jsdom')
    expect(asked('const a = 1')).toBeUndefined()
  })
})

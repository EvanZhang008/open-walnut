/**
 * Every `walnut` command loads the ops catalog, so what an op module imports at the top is read and compiled
 * at the start of each command. One import of the threads model by a module that only draws answers took 135
 * more modules into dist/cli-fast.js. Here the static imports of src/ops are walked, in a second; the bundle
 * itself is measured in the slow tier (tests/scripts/cli-fast-bytecode.test.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.join(__dirname, '../..')
/** Each stands for the part of the server that comes in with it. */
const SERVER = [
  'src/core/org/threads-model.ts', 'src/core/org/threads-store.ts', 'src/core/config-manager.ts',
  'src/core/task-manager.ts', 'src/core/session-tracker.ts', 'src/web/server.ts',
]
const STATIC = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm

/** Every module `roots` load at run time, with the one that brought it in. */
function closure(roots: string[]): Map<string, string | null> {
  const from = new Map<string, string | null>(roots.map((r) => [r, null]))
  for (const file of from.keys()) {
    for (const m of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(STATIC)) {
      const at = path.join(path.dirname(file), m[1]!)
      const found = [at.replace(/\.js$/, '.ts'), at, `${at}.ts`, `${at}/index.ts`].find((f) => fs.statSync(path.join(ROOT, f), { throwIfNoEntry: false })?.isFile())
      if (found && !from.has(found)) from.set(found, file)
    }
  }
  return from
}
const chain = (all: Map<string, string | null>, file: string): string => {
  const out: string[] = []
  for (let f: string | null | undefined = file; f; f = all.get(f)) out.push(f)
  return out.join(' <- ')
}

describe('what the ops take in', () => {
  it('is no part of the server: a module they need of it is read when an op runs, or split off', () => {
    const ops = fs.readdirSync(path.join(ROOT, 'src/ops')).filter((f) => f.endsWith('.ts')).map((f) => `src/ops/${f}`)
    const all = closure(ops)
    expect(all.size).toBeGreaterThan(300)
    for (const file of SERVER) expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true)
    expect(SERVER.filter((f) => all.has(f)).map((f) => chain(all, f))).toEqual([])
  })

  it('finds one that comes in through another module', () => {
    const all = closure(['src/core/org/request-place.ts'])
    expect(chain(all, 'src/core/org/threads-model.ts')).toBe('src/core/org/threads-model.ts <- src/core/org/request-place.ts')
  })
})

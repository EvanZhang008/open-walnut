/**
 * A browser spec that goes Forward to Home seeds its chats once per tab (draft-helpers.ts seedColumnsOnce).
 *
 * `seedColumns` is an init script, so it seeds every load of the page. The browser's Back and Forward load Home again:
 * the seeded chat was drawn first, then the chat he had. thread-place-kept-columns read the first one, waited for its
 * list and never opened its task again (main CI, 2026-12-24). A real tab draws what he left at once.
 *
 * The scan: every file under tests/e2e/browser that calls `goForward(`, and the local modules it imports.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(__dirname, '../e2e/browser')
/** Where both are defined. */
const HOME = 'draft-helpers.ts'

function seededEveryLoad(files: ReadonlyMap<string, string>): { walkers: string[]; found: string[] } {
  const walkers = [...files].filter(([, src]) => /\.goForward\(/.test(src)).map(([name]) => name).sort()
  const read = new Set(walkers.flatMap((name) => [name, ...[...files.get(name)!.matchAll(/from\s+'\.\/([\w.-]+)'/g)].map((m) => `${m[1]}.ts`)]))
  read.delete(HOME)
  const found = [...read].sort().flatMap((name) => (files.get(name) ?? '').split('\n').flatMap((line, i) => (/\bseedColumns\(/.test(line) ? [`${name}:${i + 1}`] : [])))
  return { walkers, found }
}

describe('a spec that goes Forward to Home', () => {
  it('reads the shapes: the spec itself, a helper it imports, a spec that never goes Forward', () => {
    const helper = 'export const open = (page) => seedColumns(page, [A])\n'
    const spec = "import { open } from './walk-helpers'\nawait page.goForward()\n"
    expect(seededEveryLoad(new Map([['a.spec.ts', 'await seedColumns(page, [A])\nawait page.goForward()\n']])).found).toEqual(['a.spec.ts:1'])
    expect(seededEveryLoad(new Map([['a.spec.ts', spec], ['walk-helpers.ts', helper]])).found).toEqual(['walk-helpers.ts:1'])
    expect(seededEveryLoad(new Map([['a.spec.ts', spec], ['walk-helpers.ts', helper.replace('seedColumns', 'seedColumnsOnce')]])).found).toEqual([])
    expect(seededEveryLoad(new Map([['b.spec.ts', 'await seedColumns(page, [A])\nawait page.reload()\n']])).found).toEqual([])
  })

  it('seeds its chats on the first load only', () => {
    const { walkers, found } = seededEveryLoad(new Map(readdirSync(DIR).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(join(DIR, f), 'utf8')])))
    expect(walkers).toContain('thread-place-kept-columns.spec.ts')
    expect(found, 'seed with seedColumnsOnce: a load after the first draws the chats he left').toEqual([])
  })
})

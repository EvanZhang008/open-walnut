/**
 * The list of slow guards a land runs first (tests/setup/land-guards-first.txt) names test files
 * that are there, each once.
 *
 * The land tool reads that list to order the slow guards a change reaches. It takes a line as it
 * is: a path that names no file (a guard renamed or removed, a typing slip) orders nothing and
 * says nothing, so the guard it meant goes back to the end of the line, where the land's hold can
 * end before it (2026-12-20: the count of a chat panel's draws was the sixth slow guard of a land
 * and was never started). Read here as the tool reads it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(import.meta.dirname, '../..')
const LIST = 'tests/setup/land-guards-first.txt'
/** Every test file lives under this tree: a rename anywhere in it can leave a listed path behind, so a land that changes any of it runs this file. */
const TESTS = 'tests'

/** The paths of the list, as the land tool takes them: a line's text before any #, trimmed; an empty one is no path. */
function pathsOf(text: string): string[] {
  return text.split('\n').map((line) => line.replace(/#.*/, '').trim()).filter(Boolean)
}

/** What is wrong with the list: a path that is no test file of the tree, or one named again. */
function faults(text: string, isFile: (rel: string) => boolean): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const p of pathsOf(text)) {
    if (seen.has(p)) { out.push(`${p}: named twice (the first place counts)`); continue }
    seen.add(p)
    if (!p.startsWith(`${TESTS}/`) || !p.endsWith('.test.ts')) out.push(`${p}: not a test file's path from the repo root`)
    else if (!isFile(p)) out.push(`${p}: no such file (renamed or removed: follow it here)`)
  }
  return out
}

const isFile = (rel: string): boolean => { try { return fs.statSync(path.join(REPO, rel)).isFile() } catch { return false } }
const text = fs.readFileSync(path.join(REPO, LIST), 'utf8')

describe('the slow guards a land runs first', () => {
  it('are test files that exist, each named once', () => {
    expect(faults(text, isFile)).toEqual([])
  })

  it('hold the draw counts of a chat panel', () => {
    const paths = pathsOf(text)
    expect(paths).toContain('tests/web/session-panel-draws.test.ts')
    expect(paths).toContain('tests/web/session-panel-draws-random.test.ts')
  })

  it('the list is read as the land tool reads it', () => {
    expect(pathsOf('# a note\n\ntests/a.test.ts  # why\n   tests/b.test.ts\n#tests/c.test.ts\n')).toEqual(['tests/a.test.ts', 'tests/b.test.ts'])
  })

  it('a path that is gone, is no test file, or is named twice is said', () => {
    const there = (rel: string) => rel === 'tests/a.test.ts'
    expect(faults('tests/a.test.ts\n', there)).toEqual([])
    expect(faults('tests/a.test.ts\ntests/gone.test.ts\nsrc/core/a.ts\ntests/helpers/a.ts\ntests/a.test.ts # again\n/abs/tests/a.test.ts\n', there)).toEqual([
      'tests/gone.test.ts: no such file (renamed or removed: follow it here)',
      "src/core/a.ts: not a test file's path from the repo root",
      "tests/helpers/a.ts: not a test file's path from the repo root",
      'tests/a.test.ts: named twice (the first place counts)',
      "/abs/tests/a.test.ts: not a test file's path from the repo root",
    ])
  })
})

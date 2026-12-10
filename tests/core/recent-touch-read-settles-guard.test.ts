/**
 * A test that reads the person's Recent list from the prefs file settles the touch saves first.
 *
 * A create or a drain that records a person's touch waits at most `recentTouchWait.ms` (1 s) for
 * the save (src/core/recent-task-touch.ts); on a loaded host the save takes longer, the caller
 * returns, and a read of `config/share/ui-prefs.json` right after it finds no file or the old list
 * (2026-12-10: drain-companion-journal.test.ts failed on clean main with ENOENT on clouddev). So
 * every read of the prefs file in a test that checks the Recent key comes after
 * `_settleRecentTouchesForTesting()` in the same test, once per read. A file that holds every save
 * to its end at the top (`recentTouchWait.ms = <large>` at column 0) waits by itself and is exempt.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(import.meta.dirname, '..', '..')
const SELF = path.relative(ROOT, import.meta.filename)
const RECENT = /'walnut-todo-recent-opened'|\bRECENT_OPENED_KEY\b/
const BLOCK_START = /^\s*(?:it|test)(?:\.\w+)?\(\s*['"`]/gm
const READ = /\breadFile(?:Sync)?\(\s*([^,)]+)/g
const SETTLE = /_settleRecentTouchesForTesting\(/g
const HOLDS_EVERY_SAVE = /^recentTouchWait\.ms\s*=\s*[\d_]{5,}/m

/** Each read of the prefs file, in a test that checks the Recent key, with no settle before it since the last read. */
export function unsettledPrefsReads(src: string): number[] {
  if (HOLDS_EVERY_SAVE.test(src)) return []
  // Names bound to the prefs file (`const prefFile = ...UI_PREFS_FILE...`).
  const names = new Set(['UI_PREFS_FILE'])
  for (const m of src.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*[^;\n]*\bUI_PREFS_FILE\b/g)) names.add(m[1])
  const isPrefs = (arg: string) => [...names].some((n) => new RegExp(`\\b${n}\\b`).test(arg))
  const starts = [...src.matchAll(BLOCK_START)].map((m) => m.index ?? 0)
  const lineOf = (at: number) => src.slice(0, at).split('\n').length
  const bad: number[] = []
  starts.forEach((start, i) => {
    const block = src.slice(start, starts[i + 1] ?? src.length)
    if (!RECENT.test(block)) return
    const settles = [...block.matchAll(SETTLE)].map((m) => m.index ?? 0)
    let after = 0
    for (const m of block.matchAll(READ)) {
      if (!isPrefs(m[1])) continue
      const at = m.index ?? 0
      if (!settles.some((s) => s >= after && s < at)) bad.push(lineOf(start + at))
      after = at
    }
  })
  return bad
}

function testFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'fixtures' ? [] : testFiles(p)
    return /\.test\.tsx?$/.test(e.name) ? [p] : []
  })
}

describe('a Recent read from the prefs file waits for the touch saves', () => {
  it('the detector names a read with no settle before it, and passes one that settles', () => {
    const block = (body: string) => `it('a create joins Recent', async () => {\n${body}\n})\n`
    const read = `  const prefs = JSON.parse(await fsp.readFile(constantsBase.UI_PREFS_FILE as string, 'utf8'))\n  expect(prefs['walnut-todo-recent-opened']).toBeDefined()`
    expect(unsettledPrefsReads(block(`  await drain()\n${read}`))).toEqual([3])
    expect(unsettledPrefsReads(block(`  await drain()\n  await mac.recentTouch._settleRecentTouchesForTesting()\n${read}`))).toEqual([])
    // A second read after more work needs its own settle; a bound name counts as the file.
    const two = `  const prefFile = constantsBase.UI_PREFS_FILE as string\n  await mods.recentTouch._settleRecentTouchesForTesting()\n  const before = await fsp.readFile(prefFile, 'utf8')\n  expect(JSON.parse(before)['walnut-todo-recent-opened']).toBeDefined()\n  await create()\n  expect(await fsp.readFile(prefFile, 'utf8')).toBe(before)`
    expect(unsettledPrefsReads(block(two))).toEqual([7])
    // A file that holds every save to its end waits by itself.
    expect(unsettledPrefsReads(`recentTouchWait.ms = 120_000;\n${block(read)}`)).toEqual([])
  })

  it('no test reads the Recent list from the prefs file before the touch saves settled', () => {
    const offenders = testFiles(path.join(ROOT, 'tests'))
      .filter((f) => path.relative(ROOT, f) !== SELF)
      .flatMap((f) => unsettledPrefsReads(fs.readFileSync(f, 'utf8')).map((line) => `${path.relative(ROOT, f)}:${line}`))
    expect(offenders, 'await <its module graph>.recentTouch._settleRecentTouchesForTesting() before reading ui-prefs.json').toEqual([])
  })
})

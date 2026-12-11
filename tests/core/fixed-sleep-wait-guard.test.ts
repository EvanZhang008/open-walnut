/**
 * A quick-tier test never sleeps a fixed number of ms and then asserts what the
 * work it waited for produced. On a loaded host the work is not done yet, and the
 * test fails for no reason in the code (2026-11-07: the voice archive copies and
 * the plugin-load push failed 3 of 3 runs on clean main under load, which refused
 * lands). Wait on the work instead: the promise or event the code exposes, or
 * `vi.waitFor` on the state it leaves.
 *
 * The scan finds a standalone sleep statement (`await new Promise(r => setTimeout(r, N))`,
 * `await sleep(N)`, `await delay(N)`, `await setTimeout(N)`, or a call of any helper the
 * file defines or imports whose body is such a sleep, like `await settle(N)`; N a number or a
 * CONSTANT expression, not 0 or 1) with an `expect(` in the 3 lines after it. A
 * sleep that only lets time pass for a negative check ("nothing happened within
 * X"), one where the time itself is under test, and one under fake timers are
 * legitimate: they are listed in fixed-sleep-wait-allowlist.ts with a reason. The
 * list only shrinks: an entry that no longer matches a site must go.
 *
 * tests/helpers/fake-child.test.ts guards the narrower case of a fake child's exit
 * emitted right after a fixed sleep; this one covers every expect.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { SLOW_TEST_DIRS, SLOW_TEST_FILES } from '../setup/slow-tests.js'
import { FIXED_SLEEP_ALLOWLIST } from './fixed-sleep-wait-allowlist.js'

const ARG = String.raw`(?:[\d_]+|[A-Z][A-Z0-9_]*)(?:\s*[-+*/]\s*(?:[\d_]+|[A-Z][A-Z0-9_]*))*`
/** The sleep helpers every file is read for, whatever it defines. */
const BASE_SLEEPS: readonly string[] = ['sleep', 'delay', 'wait', 'pause']
const sleepRes = new Map<string, RegExp>()
function sleepRe(names: readonly string[]): RegExp {
  const key = [...new Set(names)].sort().join('|')
  let re = sleepRes.get(key)
  if (!re) {
    re = new RegExp(
      String.raw`^\s*await\s+(?:new\s+Promise(?:<[^>]*>)?\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\{?\s*setTimeout\(\s*\1\s*,\s*(${ARG})\s*\)\s*;?\s*\}?\s*\)` +
      String.raw`|(?:${key})\(\s*(${ARG})\s*\)|setTimeout\(\s*(${ARG})\s*\))\s*;?\s*(?:\/\/.*)?$`,
    )
    sleepRes.set(key, re)
  }
  return re
}
const EXPECT = /\bexpect(?:\.soft)?\s*\(/

/**
 * A function whose whole body is a setTimeout promise on its one ms parameter: a fixed sleep by
 * whatever name the file gives it (2026-12-11: `await settle(50)` in host-judged-runner.test.ts
 * failed 3 of 3 runs at load 110, unseen by a scan that knew only sleep, delay, wait and pause).
 */
const SLEEP_DEF = new RegExp(
  String.raw`(?:const|let|function)\s+(\w+)\s*(?:=\s*(?:async\s*)?)?\(\s*(\w+)\s*(?::\s*number)?\s*(?:=\s*\w+)?\s*\)\s*(?::\s*Promise<\w+>\s*)?(?:=>)?\s*\{?\s*` +
  String.raw`(?:return\s+)?(?:await\s+)?new\s+Promise(?:<\w+>)?\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\{?\s*setTimeout\(\s*\3\s*,\s*\2\s*\)`,
  'g',
)

/** The names `text` defines as a fixed sleep (SLEEP_DEF). */
export function sleepHelperNames(text: string): string[] {
  return [...new Set([...text.matchAll(SLEEP_DEF)].map((m) => m[1]))]
}

/** The names `text` imports by name from a file under tests/. */
function importedNames(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"](\.[^'"]*)['"]/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (name && /^\w+$/.test(name)) out.push(name)
    }
  }
  return out
}

/** The sleep's argument when `line` is a standalone fixed sleep of 2 ms or more, else null. */
export function fixedSleepArg(line: string, names: readonly string[] = BASE_SLEEPS): string | null {
  const m = sleepRe(names).exec(line)
  if (!m) return null
  const arg = (m[2] ?? m[3] ?? m[4] ?? '').trim()
  return /^[01]$/.test(arg) ? null : arg
}

/**
 * Sites in one file's text: the trimmed sleep line of each fixed sleep followed within 3 lines by
 * an expect. Its sleeps are the base names, the ones it defines, and `shared`: the sleep helpers
 * other test files export, as far as it imports them.
 */
export function fixedSleepSites(text: string, shared: ReadonlySet<string> = new Set()): Array<{ line: number; sleep: string }> {
  const names = [...BASE_SLEEPS, ...sleepHelperNames(text), ...importedNames(text).filter((n) => shared.has(n))]
  const lines = text.split('\n')
  const sites: Array<{ line: number; sleep: string }> = []
  lines.forEach((line, i) => {
    if (fixedSleepArg(line, names) === null) return
    if (lines.slice(i + 1, i + 4).some((next) => EXPECT.test(next))) sites.push({ line: i + 1, sleep: line.trim() })
  })
  return sites
}

/** Frontend-rooted suites the quick config leaves to their own configs (vitest.quick.config.ts). */
const FRONTEND_DIRS = ['tests/web/notes-roundtrip/', 'tests/web/diff-view/', 'tests/web/markdown/', 'tests/web/workflow-graph/']

function quickTierFiles(repo: string): string[] {
  const slowDirs = SLOW_TEST_DIRS.map((dir) => dir.replace(/\*\*$/, ''))
  const slowFiles = new Set<string>(SLOW_TEST_FILES)
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.name.endsWith('.test.ts') || entry.name.endsWith('.live.test.ts')) continue
      const rel = path.relative(repo, full).split(path.sep).join('/')
      if (slowFiles.has(rel) || [...slowDirs, ...FRONTEND_DIRS].some((dir) => rel.startsWith(dir))) continue
      out.push(rel)
    }
  }
  walk(path.join(repo, 'tests'))
  return out.sort()
}

/** The sleep helpers a file under tests/ exports (SLEEP_DEF), by name. */
function exportedSleepHelpers(repo: string): Set<string> {
  const out = new Set<string>()
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!/\.(ts|tsx|mts)$/.test(entry.name)) continue
      const text = fs.readFileSync(full, 'utf8')
      for (const name of sleepHelperNames(text)) {
        if (new RegExp(String.raw`export\s+(?:async\s+)?(?:const|let|function)\s+${name}\b`).test(text)) out.add(name)
      }
    }
  }
  walk(path.join(repo, 'tests'))
  return out
}

describe('fixed sleep then expect', () => {
  it('finds the shapes a test writes', () => {
    expect(fixedSleepArg('    await new Promise((r) => setTimeout(r, 50))')).toBe('50')
    expect(fixedSleepArg('await new Promise<void>((resolve) => setTimeout(resolve, 1_500));')).toBe('1_500')
    expect(fixedSleepArg('  await new Promise(r => { setTimeout(r, 20) })')).toBe('20')
    expect(fixedSleepArg('  await sleep(WINDOW_MS + 10) // past the window')).toBe('WINDOW_MS + 10')
    expect(fixedSleepArg('  await setTimeout(30)')).toBe('30')
    // A turn yield, a computed wait and a sleep inside a fake are not this shape.
    expect(fixedSleepArg('  await new Promise((r) => setTimeout(r, 0))')).toBeNull()
    expect(fixedSleepArg('  await sleep(ms)')).toBeNull()
    expect(fixedSleepArg("  if (op === 'x') await new Promise((r) => setTimeout(r, 6_000))")).toBeNull()
    expect(fixedSleepSites('await sleep(50)\nfoo()\n\nexpect(x).toBe(1)')).toEqual([{ line: 1, sleep: 'await sleep(50)' }])
    expect(fixedSleepSites('await sleep(50)\na()\nb()\nc()\nexpect(x).toBe(1)')).toEqual([])
    // A sleep by another name: the file's own helper, or one it imports from a helper that exports it.
    expect(sleepHelperNames('const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))')).toEqual(['settle'])
    expect(sleepHelperNames('async function tick(ms = 10): Promise<void> { return new Promise<void>((resolve) => setTimeout(resolve, ms)) }')).toEqual(['tick'])
    expect(sleepHelperNames('const later = (fn: () => void) => setTimeout(fn, 10)')).toEqual([])
    const own = 'const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))\nit(() => {\n  await settle(50)\n  expect(x).toBe(1)'
    expect(fixedSleepSites(own)).toEqual([{ line: 3, sleep: 'await settle(50)' }])
    const imported = "import { nap } from '../helpers/time.js'\n  await nap(40)\n  expect(x).toBe(1)"
    expect(fixedSleepSites(imported, new Set(['nap']))).toEqual([{ line: 2, sleep: 'await nap(40)' }])
    expect(fixedSleepSites(imported)).toEqual([])
  })

  it('no quick-tier test waits a fixed time and then asserts the work it waited for', () => {
    const repo = path.resolve(__dirname, '../..')
    const allowed = new Map<string, number>()
    const key = (file: string, sleep: string) => `${file}\t${sleep}`
    for (const entry of FIXED_SLEEP_ALLOWLIST) {
      expect(entry.reason.trim().length, `reason for ${entry.file}: ${entry.sleep}`).toBeGreaterThanOrEqual(10)
      allowed.set(key(entry.file, entry.sleep), (allowed.get(key(entry.file, entry.sleep)) ?? 0) + 1)
    }
    const offenders: string[] = []
    const shared = exportedSleepHelpers(repo)
    for (const file of quickTierFiles(repo)) {
      if (file === 'tests/core/fixed-sleep-wait-guard.test.ts') continue
      for (const site of fixedSleepSites(fs.readFileSync(path.join(repo, file), 'utf8'), shared)) {
        const k = key(file, site.sleep)
        const left = allowed.get(k) ?? 0
        if (left > 0) allowed.set(k, left - 1)
        else offenders.push(`${file}:${site.line}  ${site.sleep}`)
      }
    }
    expect(offenders, 'wait on the work (its promise or event, or vi.waitFor on its state), not on a clock; '
      + 'a legitimate negative or time-under-test wait goes in fixed-sleep-wait-allowlist.ts with its reason').toEqual([])
    const stale = [...allowed].filter(([, n]) => n > 0).map(([k, n]) => `${k.replace('\t', ': ')} (x${n})`)
    expect(stale, 'these allowlist entries match no site any more: remove them').toEqual([])
  })
})

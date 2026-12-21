/**
 * `bun run test:focus` with no path is refused (scripts/test-focus.mjs).
 *
 * The focus config collects every test file in the repo, so a focus run that names no path runs
 * them all. Twice a shell line whose file list came out empty started such a run by accident, and
 * each had to be stopped by hand. Held here: which arguments count as a path, that a run with none
 * is refused before vitest starts, and that the package script goes through the guard.
 *
 * Not seen here: a caller that starts vitest on the focus config itself, without the package script
 * (CI steps, scripts/pain-guards.mjs, tests/setup/large-run.sh): each names its own files.
 */
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { bunExecutable } from '../../scripts/bun-vitest.mjs'
import { NO_PATH, focusPlan, pathsNamed } from '../../scripts/test-focus.mjs'

const REPO = path.resolve(import.meta.dirname, '../..')

describe('which arguments of a focus run name a path', () => {
  it.each<[string, string[], string[]]>([
    ['one file', ['tests/core/a.test.ts'], ['tests/core/a.test.ts']],
    ['a folder and a part of a name', ['tests/core', 'flush-queue'], ['tests/core', 'flush-queue']],
    ['a path before a name filter', ['tests/core', '-t', 'reorder'], ['tests/core']],
    ['a path after a name filter', ['-t', 'reorder', 'tests/core'], ['tests/core']],
    ['a path after an option that takes no value', ['--no-coverage', '--silent', 'flush-queue'], ['flush-queue']],
    ['a path after an option with its value inside', ['--reporter=verbose', 'flush-queue'], ['flush-queue']],
    ['a path after an option and its value', ['--reporter', 'verbose', 'flush-queue'], ['flush-queue']],
    ['a file right after an option nobody listed', ['--someNewFlag', 'tests/core/a.test.ts'], ['tests/core/a.test.ts']],
    ['paths after the double dash', ['--', 'tests/core', '-t', 'reorder'], ['tests/core']],
  ])('%s', (_what, args, paths) => {
    expect(pathsNamed(args)).toEqual(paths)
  })

  it.each<[string, string[]]>([
    ['nothing at all', []],
    ['an empty word, as a quoted empty shell variable gives', ['']],
    ['a name filter alone', ['-t', 'reorder']],
    ['a name filter that looks like a path', ['--testNamePattern', 'tests/core/a.test.ts']],
    ['a name filter after the double dash', ['--', '-t', 'reorder']],
    ['only options', ['--reporter', 'verbose', '--no-coverage', '--maxWorkers=2']],
    ['a bare word after an option nobody listed: taken for its value', ['--someNewFlag', 'flush-queue']],
  ])('none: %s', (_what, args) => {
    expect(pathsNamed(args)).toEqual([])
  })
})

describe('what a focus run does', () => {
  it('runs vitest on the focus config with the arguments as given, when a path is named', () => {
    expect(focusPlan(['tests/core', '-t', 'reorder'], {})).toEqual({ run: ['run', '--config', 'vitest.focus.config.ts', 'tests/core', '-t', 'reorder'] })
  })

  it('refuses a run with no path, and says how to name one', () => {
    expect(focusPlan([], {})).toEqual({ refuse: NO_PATH })
    expect(focusPlan(['-t', 'reorder'], {})).toEqual({ refuse: NO_PATH })
    expect(NO_PATH).toContain('bun run test:focus tests/')
    expect(NO_PATH).toContain('WALNUT_FOCUS_ALL=1')
  })

  it('runs every file only for the one who asks by name', () => {
    expect(focusPlan([], { WALNUT_FOCUS_ALL: '1' })).toEqual({ run: ['run', '--config', 'vitest.focus.config.ts'] })
    expect(focusPlan([], { WALNUT_FOCUS_ALL: 'true' })).toEqual({ refuse: NO_PATH })
  })
})

describe('the script itself', () => {
  /** The script with these arguments, WALNUT_FOCUS_ALL unset. It ends before vitest starts when it refuses. */
  const run = (args: string[]) => {
    const env = { ...process.env }
    delete env.WALNUT_FOCUS_ALL
    return spawnSync(bunExecutable(), [path.join(REPO, 'scripts/test-focus.mjs'), ...args], { cwd: REPO, env, encoding: 'utf8', timeout: 30_000 })
  }

  it.each<[string, string[]]>([
    ['no argument', []],
    ['an empty word', ['']],
    ['a name filter alone', ['-t', 'reorder']],
  ])('ends with code 2 and the reason, and starts no test: %s', (_what, args) => {
    const r = run(args)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('no test path was named')
    // vitest's own banner (" RUN  v3...") or a test line would be on stdout.
    expect(r.stdout).toBe('')
  })

  it('is what `bun run test:focus` runs', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts['test:focus']).toBe('bun scripts/test-focus.mjs')
  })
})

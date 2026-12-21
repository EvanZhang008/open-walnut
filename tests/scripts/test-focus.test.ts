/**
 * `bun run test:focus` with no path is refused (scripts/test-focus.mjs).
 *
 * The focus config collects every test file in the repo, so a focus run that names no path runs
 * them all. Twice a shell line whose file list came out empty started such a run by accident, and
 * each had to be stopped by hand. Held here: which arguments count as a path (never an option's
 * value, never a word that holds for every test file), that a run with none is refused before
 * vitest starts, and that the package script goes through the guard.
 *
 * Not seen here: a caller that starts vitest on the focus config itself, without the package script
 * (CI steps, scripts/pain-guards.mjs, tests/setup/large-run.sh): each names its own files.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bunExecutable } from '../../scripts/bun-vitest.mjs'
import { NO_PATH, focusPlan, namesEveryFile, pathsNamed } from '../../scripts/test-focus.mjs'

const REPO = path.resolve(import.meta.dirname, '../..')

describe('which arguments of a focus run name a path', () => {
  it.each<[string, string[], string[]]>([
    ['one file', ['tests/core/a.test.ts'], ['tests/core/a.test.ts']],
    ['a folder and a part of a name', ['tests/core', 'flush-queue'], ['tests/core', 'flush-queue']],
    ['a file by its whole path', [path.join(REPO, 'tests/core/a.test.ts')], [path.join(REPO, 'tests/core/a.test.ts')]],
    ['a path before a name filter', ['tests/core', '-t', 'reorder'], ['tests/core']],
    ['a path after a name filter', ['-t', 'reorder', 'tests/core'], ['tests/core']],
    ['a path after options that take no value', ['--no-coverage', '--coverage', 'flush-queue'], ['flush-queue']],
    ['a path after an option with its value inside', ['--reporter=verbose', 'flush-queue'], ['flush-queue']],
    ['a path after an option and its value', ['--reporter', 'verbose', 'flush-queue'], ['flush-queue']],
    ['paths after the double dash', ['--', 'tests/core', '-t', 'reorder'], ['tests/core']],
  ])('%s', (_what, args, paths) => {
    expect(pathsNamed(args, REPO)).toEqual(paths)
  })

  it.each<[string, string[]]>([
    ['nothing at all', []],
    ['an empty word, as a quoted empty shell variable gives', ['']],
    ['a name filter alone', ['-t', 'reorder']],
    ['a name filter that looks like a path', ['--testNamePattern', 'tests/core/a.test.ts']],
    ['a name filter after the double dash', ['--', '-t', 'reorder']],
    ['only options', ['--reporter', 'verbose', '--no-coverage', '--maxWorkers=2']],
    // The value of an option is never a path, whatever it looks like: with an empty file list
    // after it, each of these lines would otherwise run every file.
    ['a config file', ['-c', 'vitest.focus.config.ts']],
    ['a report file', ['--reporter=junit', '--outputFile', 'out/report.xml']],
    ['a shard', ['--shard', '1/4']],
    ['what to leave out', ['--exclude', 'tests/e2e/**']],
    ['since when files changed', ['--changed', 'main']],
    ['an option that may take a value', ['--silent', 'flush-queue']],
    ['a word after an option nobody listed: taken for its value', ['--someNewFlag', 'tests/core/a.test.ts']],
  ])('none: %s', (_what, args) => {
    expect(pathsNamed(args, REPO)).toEqual([])
  })

  // vitest keeps a file whose path holds the word: each of these holds for every test file.
  it.each<[string]>([
    ['.'], ['./'], ['/'], ['tests'], ['tests/'], ['./tests'], ['test'], ['.test.ts'], ['ts'],
    [REPO], [`${REPO}/`], [path.join(REPO, 'tests')], [path.dirname(REPO)],
  ])('none: a word that names every test file: %s', (word) => {
    expect(namesEveryFile(word, REPO)).toBe(true)
    expect(pathsNamed([word], REPO)).toEqual([])
  })

  it('a folder of tests, a file and a part of a name do not name every file', () => {
    for (const word of ['tests/core', './tests/core', 'tests/core/a.test.ts', 'flush-queue', path.join(REPO, 'tests/core'), 'a.test.ts']) {
      expect(namesEveryFile(word, REPO), word).toBe(false)
    }
  })
})

describe('what a focus run does', () => {
  it('runs vitest on the focus config with the arguments as given, when a path is named', () => {
    expect(focusPlan(['tests/core', '-t', 'reorder'], {}, REPO)).toEqual({ run: ['run', '--config', 'vitest.focus.config.ts', 'tests/core', '-t', 'reorder'] })
  })

  it('leaves a double dash out of what vitest gets, so the paths after it are its file filters', () => {
    expect(focusPlan(['--', 'tests/core', '-t', 'reorder'], {}, REPO)).toEqual({ run: ['run', '--config', 'vitest.focus.config.ts', 'tests/core', '-t', 'reorder'] })
  })

  it('refuses a run with no path, and says how to name one', () => {
    expect(focusPlan([], {}, REPO)).toEqual({ refuse: NO_PATH })
    expect(focusPlan(['-t', 'reorder'], {}, REPO)).toEqual({ refuse: NO_PATH })
    expect(focusPlan(['--reporter=junit', '--outputFile', 'out/report.xml'], {}, REPO)).toEqual({ refuse: NO_PATH })
    expect(focusPlan([`${REPO}/`], {}, REPO)).toEqual({ refuse: NO_PATH })
    expect(NO_PATH).toContain('bun run test:focus tests/')
    expect(NO_PATH).toContain('WALNUT_FOCUS_ALL=1')
  })

  it('runs every file only for the one who asks by name', () => {
    expect(focusPlan([], { WALNUT_FOCUS_ALL: '1' }, REPO)).toEqual({ run: ['run', '--config', 'vitest.focus.config.ts'] })
    expect(focusPlan([], { WALNUT_FOCUS_ALL: 'true' }, REPO)).toEqual({ refuse: NO_PATH })
  })
})

describe('the script itself', () => {
  const dirs: string[] = []
  afterAll(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })

  /**
   * The script with these arguments, WALNUT_FOCUS_ALL unset, started in an empty folder: should it
   * ever let such a run through, the vitest it starts finds no config and no test there and ends
   * at once, instead of running every test of the repo behind a test that has already timed out.
   */
  const run = (args: string[]) => {
    const env = { ...process.env }
    delete env.WALNUT_FOCUS_ALL
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'test-focus-'))
    dirs.push(cwd)
    return spawnSync(bunExecutable(), [path.join(REPO, 'scripts/test-focus.mjs'), ...args], { cwd, env, encoding: 'utf8', timeout: 30_000 })
  }

  it.each<[string, string[]]>([
    ['no argument', []],
    ['an empty word', ['']],
    ['a name filter alone', ['-t', 'reorder']],
    ['a word that names every file', ['.']],
    ['a report file and no test file', ['--outputFile', 'out/report.xml']],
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

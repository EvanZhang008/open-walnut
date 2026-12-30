/**
 * A script outside the checkout that imports Walnut's source and names no home Walnut takes is
 * refused before it reads or writes anything, whatever it got wrong. Walnut's own programs still
 * run on the default home.
 *
 * Each case is a real child process with its own HOME in a temp dir, so the "real" data folder is
 * one the test made.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unnamedHomeRefusal, type HomeAsk } from '../../src/lib/unnamed-home.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

describe('a script outside the checkout', () => {
  let dir: string
  let home: string
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unnamed-home-')))
    home = path.join(dir, 'user')
    fs.mkdirSync(home)
  })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  /** Runs a script that saves a setting through Walnut's own code, the way a trial script does. */
  function run(env: Record<string, string>) {
    const script = path.join(dir, 'trial.ts')
    fs.writeFileSync(script, `
      const { WALNUT_HOME } = await import(process.argv[2] + '/src/constants.ts');
      const { mkdirSync, writeFileSync } = await import('node:fs');
      mkdirSync(WALNUT_HOME, { recursive: true });
      writeFileSync(WALNUT_HOME + '/config.yaml', 'made_up: true\\n');
      process.stdout.write('HOME=' + WALNUT_HOME);
    `)
    return spawnSync(process.execPath, [script, ROOT], {
      env: { PATH: process.env.PATH ?? '', HOME: home, ...env }, encoding: 'utf8', timeout: 60_000,
    })
  }

  it.each([
    ['a name Walnut does not read', (d: string) => ({ WALNUT_HOME: path.join(d, 'trial-home') })],
    ['another wrong name', (d: string) => ({ OPEN_WALNUT_DIR: path.join(d, 'trial-home') })],
    ['a wrong name beside an inherited right one that holds the real folder', (d: string) => ({ WALNUT_HOME: path.join(d, 'trial-home'), OPEN_WALNUT_HOME: path.join(d, 'user', '.open-walnut') })],
    ['no name at all', () => ({})],
    ['an empty value', () => ({ OPEN_WALNUT_HOME: '' })],
    ['a folder Walnut reads as a leftover of another run', () => ({ OPEN_WALNUT_HOME: path.join(os.tmpdir(), 'open-walnut-trial-home') })],
  ])('is refused with %s, and the real folder stays as it was', (_what, env) => {
    const r = run(env(dir) as Record<string, string>)

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('Walnut did not start')
    expect(r.stderr).toContain('OPEN_WALNUT_HOME')
    expect(fs.existsSync(path.join(home, '.open-walnut'))).toBe(false)
  })

  it.each([
    ['its own folder', (d: string) => path.join(d, 'trial-home')],
    ['the real folder, on purpose', (d: string) => path.join(d, 'user', '.open-walnut')],
  ])('runs when it names %s', (_what, homeOf) => {
    const named = homeOf(dir)
    const r = run({ OPEN_WALNUT_HOME: named })

    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain(`HOME=${named}`)
    expect(fs.existsSync(path.join(named, 'config.yaml'))).toBe(true)
  })
})

describe('who may use the default home without naming it', () => {
  const ask = (over: Partial<HomeAsk>): HomeAsk => ({
    module: path.join(ROOT, 'src/constants.ts'), entry: path.join(ROOT, 'src/cli.ts'), runtime: '/opt/bin/bun', env: {}, home: '/home/someone/.open-walnut', ...over,
  })

  it.each([
    ['the CLI from source', { entry: path.join(ROOT, 'src/cli.ts') }],
    ['the built server', { module: path.join(ROOT, 'dist/web/server.js'), entry: path.join(ROOT, 'dist/cli.js') }],
    ['the installed command', { entry: path.join(ROOT, 'bin/open-walnut.js') }],
    ['a script of the repository', { entry: path.join(ROOT, 'scripts/search-eval.mjs') }],
    ['a tool in node_modules', { entry: '/shared/deps/node_modules/vite/bin/vite.js' }],
    ['a script that names the real folder', { entry: '/home/someone/own.ts', env: { OPEN_WALNUT_HOME: '/home/someone/.open-walnut' } }],
    ['the compiled app', { entry: '/anywhere/at-all.ts', runtime: '/home/someone/walnut' }],
    ['an install with no checkout', { module: '/usr/lib/node_modules/open-walnut/dist/cli.js', entry: '/home/someone/own.ts' }],
  ])('%s', (_who, over) => { expect(unnamedHomeRefusal(ask(over))).toBeNull() })

  it.each([
    ['a script beside the built files', { module: path.join(ROOT, 'dist/web/server.js'), entry: '/home/someone/own.ts' }],
    ['code given on the command line', { entry: undefined }],
    ['a test file run by hand', { entry: path.join(ROOT, 'tests/core/some-trial.ts') }],
    ['the CLI with a name Walnut does not read', { env: { WALNUT_HOME: '/tmp/trial' } }],
  ])('not %s', (_who, over) => { expect(unnamedHomeRefusal(ask(over))).toContain('Walnut did not start') })
})

describe('an inline script of the repository', () => {
  // Code given with -e has no program of its own, so it is refused like any other: on 2026-12-30 the step of
  // build-daemon.sh that records what it built stopped that way, and the tests that read the record failed.
  it('that loads Walnut modules names a data folder', () => {
    const scripts = spawnSync('git', ['ls-files', '--', 'scripts', '.github', 'package.json'], { cwd: ROOT, encoding: 'utf8' }).stdout
      .split('\n').filter((f) => /\.(sh|ya?ml|json)$/.test(f))
    const inline = scripts.flatMap((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').map((line, i) => ({ at: `${f}:${i + 1}`, line })))
      .filter(({ line }) => /\s(-e|--eval)\s/.test(line) && /(import|require)\(\\?['"]\.\/(src|tests|scripts)\//.test(line))
    expect(inline.length).toBeGreaterThan(1)
    // SBX (scripts/leader-switch/real/mac/prepare.sh) starts it in an environment that names one.
    expect(inline.filter(({ line }) => !/OPEN_WALNUT_HOME=|\bSBX /.test(line)).map(({ at }) => at)).toEqual([])
  })
})

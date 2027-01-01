/**
 * scripts/pain-guards.mjs: the guard tests a pain registry names are checked and run, and each one's
 * result is what really happened: passed, gone (no_file), renamed (no_test), a browser spec CI runs.
 * The passing case runs tests/fixtures/pain-guards/sample.test.ts, which the quick tier runs too.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = path.resolve(import.meta.dirname, '..', '..')

describe('pain-guards', () => {
  it('reads each named test or describe block as passed, no_file, no_test or ci_only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pain-guards-test-'))
    const registry = path.join(dir, 'pains.json')
    const out = path.join(dir, 'out.json')
    const entry = (id: string, file: string, name: string) => ({ id, title: id, test: { file, name } })
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 1, entries: [
      entry('pn-pass', 'tests/fixtures/pain-guards/sample.test.ts', 'passes for the guard runner'),
      // A describe block's title names its tests (2026-11-23 audit: pn-23 read as no_test).
      entry('pn-block', 'tests/fixtures/pain-guards/sample.test.ts', 'pain guards fixture'),
      entry('pn-gone', 'tests/fixtures/pain-guards/missing.test.ts', 'anything'),
      entry('pn-renamed', 'tests/fixtures/pain-guards/sample.test.ts', 'a title nobody wrote'),
      // A table test (it.each) named by its template, by a title it fills in, or by a string vitest cuts
      // short in the report (2026-12-20: three guards named so read no_test every day).
      entry('pn-each-template', 'tests/fixtures/pain-guards/sample.test.ts', '%s rows, %s oars'),
      entry('pn-each-filled', 'tests/fixtures/pain-guards/sample.test.ts', 'skiff rows, 3 oars'),
      entry('pn-each-cut', 'tests/fixtures/pain-guards/sample.test.ts', 'a moored boat with a long name that runs past the cut'),
      entry('pn-each-other', 'tests/fixtures/pain-guards/sample.test.ts', 'a moored boat with a long name, another one'),
      entry('pn-each-short', 'tests/fixtures/pain-guards/sample.test.ts', 'short'),
      entry('pn-each-quote', 'tests/fixtures/pain-guards/sample.test.ts', "don't stop the boat when the river runs high"),
      // Review r1: a template whose table is gone is not stood in for by another test of the file,
      // sister rows that vitest cuts to one title are not told apart by guessing, and a title that
      // holds an ellipsis of its own is not read as cut short.
      entry('pn-each-gone', 'tests/fixtures/pain-guards/sample.test.ts', '%s'),
      entry('pn-each-sister', 'tests/fixtures/pain-guards/sample.test.ts', 'two sister rows that share a long opening, the first'),
      entry('pn-ellipsis', 'tests/fixtures/pain-guards/sample.test.ts', 'the dock shows Sending and then Sent'),
      // Review r2: a row that is gone, whose sister row vitest cuts to the same title, reads no_test;
      // a value with a tab in it is read as JS reads its escapes.
      entry('pn-each-row-gone', 'tests/fixtures/pain-guards/sample.test.ts', 'two sister rows that share a long opening, the third'),
      entry('pn-each-tab', 'tests/fixtures/pain-guards/sample.test.ts', 'a row with a\ttab in its value'),
      entry('pn-helper', 'tests/helpers/mock-constants.ts', 'not a test'),
      { id: 'pn-none', title: 'no test named' },
    ] }))
    const run = spawnSync('bun', ['scripts/pain-guards.mjs', '--registry', registry, '--out', out], { cwd: root, encoding: 'utf-8', timeout: 180_000 })
    expect(run.status, run.stderr).toBe(0)
    const results = JSON.parse(fs.readFileSync(out, 'utf-8')).results
    expect(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, (v as { result: string }).result]))).toEqual({
      'pn-pass': 'passed', 'pn-block': 'passed', 'pn-gone': 'no_file', 'pn-renamed': 'no_test', 'pn-helper': 'no_test',
      'pn-each-template': 'passed', 'pn-each-filled': 'passed', 'pn-each-cut': 'passed', 'pn-each-other': 'no_test',
      'pn-each-short': 'passed', 'pn-each-quote': 'passed', 'pn-each-gone': 'no_test', 'pn-each-sister': 'not_run', 'pn-ellipsis': 'no_test',
      'pn-each-row-gone': 'no_test', 'pn-each-tab': 'passed',
    })
    fs.rmSync(dir, { recursive: true, force: true })
  }, 200_000)

  it('leaves a browser spec to CI, and reads one with no such title as no_test (--root: another checkout)', () => {
    // The spec lives in a scratch checkout, so no test tier ever runs it as a test of this repo.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pain-guards-spec-'))
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'tests', 'pier.spec.ts'), "import { test } from '@playwright/test'\ntest('opens the pier page', async () => {})\n")
    const registry = path.join(dir, 'pains.json')
    const out = path.join(dir, 'out.json')
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 1, entries: [
      { id: 'pn-spec', title: 'x', test: { file: 'tests/pier.spec.ts', name: 'opens the pier page' } },
      { id: 'pn-spec-gone', title: 'x', test: { file: 'tests/pier.spec.ts', name: 'a title nobody wrote' } },
    ] }))
    const run = spawnSync('bun', ['scripts/pain-guards.mjs', '--registry', registry, '--out', out, '--root', dir], { cwd: root, encoding: 'utf-8', timeout: 60_000 })
    expect(run.status, run.stderr).toBe(0)
    const results = JSON.parse(fs.readFileSync(out, 'utf-8')).results
    expect(results['pn-spec'].result).toBe('ci_only')
    expect(results['pn-spec-gone'].result).toBe('no_test')
    fs.rmSync(dir, { recursive: true, force: true })
  }, 90_000)

  it('checks a guard outside this repo where it lives (2026-11-28: a skill\'s Python test, a Swift test, a private plugin)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pain-guards-ext-'))
    fs.writeFileSync(path.join(dir, 'test_close.py'), 'def test_alarm_ok_only_fails():\n    assert True\n\nclass TestFold:\n    def test_one_level(self):\n        assert True\n\ndef test_one_level_too():\n    assert False\n')
    fs.writeFileSync(path.join(dir, 'FoldTests.swift'), 'final class FoldTests { func testFoldListsOneLevel() {} }\n')
    fs.mkdirSync(path.join(dir, 'plugin', 'tests'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'plugin', 'tests', 'theme.test.ts'), "it('keeps the composer inside the host theme', () => {})\n")
    const registry = path.join(dir, 'pains.json')
    const out = path.join(dir, 'out.json')
    const ext = (id: string, file: string, name: string, guard: Record<string, string> = {}) => ({ id, title: id, test: { file, name }, guard: { kind: 'external', ...guard } })
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 1, entries: [
      ext('pn-py', path.join(dir, 'test_close.py'), 'test_alarm_ok_only_fails'),
      // A method runs by its own id (file::Class::name): a substring match would run the failing one beside it.
      ext('pn-method', path.join(dir, 'test_close.py'), 'test_one_level', { repo: dir }),
      ext('pn-swift', path.join(dir, 'FoldTests.swift'), 'testFoldListsOneLevel'),
      ext('pn-plugin', 'plugin/tests/theme.test.ts', 'keeps the composer inside the host theme', { repo: dir, how: 'bun x vitest run plugin/tests' }),
      ext('pn-gone', path.join(dir, 'missing.py'), 'test_x'),
      ext('pn-renamed', path.join(dir, 'FoldTests.swift'), 'testNobodyWrote'),
      ext('pn-there', '/elsewhere/Tests.swift', 'testX', { host: 'another-machine' }),
      // An absolute path is outside this repo with no guard field too (an older entry).
      { id: 'pn-abs', title: 'x', test: { file: path.join(dir, 'FoldTests.swift'), name: 'testFoldListsOneLevel' } },
      { id: 'pn-audit', title: 'x', rule: { where: 'a skill', text: 'r' }, guard: { kind: 'audit' } },
    ] }))
    const runOf = (...extra: string[]) => {
      const run = spawnSync('bun', ['scripts/pain-guards.mjs', '--registry', registry, '--out', out, '--root', dir, '--host', 'this-machine', ...extra], { cwd: root, encoding: 'utf-8', timeout: 60_000 })
      expect(run.status, run.stderr).toBe(0)
      return JSON.parse(fs.readFileSync(out, 'utf-8')).results as Record<string, { result: string; detail?: string }>
    }
    const checked = runOf('--no-run')
    expect(Object.fromEntries(Object.entries(checked).map(([k, v]) => [k, v.result]))).toEqual({
      'pn-py': 'external', 'pn-method': 'external', 'pn-swift': 'external', 'pn-plugin': 'external', 'pn-gone': 'no_file', 'pn-renamed': 'no_test', 'pn-there': 'not_run', 'pn-abs': 'external',
    })
    expect(checked['pn-there'].detail).toContain('another-machine')
    // Run: a Python test runs where pytest is installed, and says so where it is not.
    const ran = runOf()
    expect(['passed', 'external']).toContain(ran['pn-py'].result)
    expect(ran['pn-py'].detail).toMatch(/ran on this-machine|pytest is not installed/)
    expect(ran['pn-method'].result).toBe(ran['pn-py'].result)
    // --python names the interpreter: one that is not there is a runner missing, never a failing test.
    const noPython = runOf('--python', path.join(dir, 'no-such-python'))['pn-py']
    expect(noPython.result).toBe('external')
    expect(noPython.detail).toContain('no python at')
    // A run in a container that sees only the checkout leaves them out; --external-only runs only them.
    expect(Object.keys(runOf('--skip-external', '--no-run'))).toEqual([])
    expect(Object.keys(runOf('--external-only', '--no-run')).sort()).toEqual(['pn-abs', 'pn-gone', 'pn-method', 'pn-plugin', 'pn-py', 'pn-renamed', 'pn-swift', 'pn-there'])
    // --merge: a guard that names a host takes that host's pass, any other the first pass that has it.
    const pass = (name: string, host: string | undefined, results: Record<string, string>) => {
      const f = path.join(dir, `${name}.json`)
      fs.writeFileSync(f, JSON.stringify({ schemaVersion: 1, at: '2026-11-29T10:00:00Z', ...(host ? { host } : {}), results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { result: v }])) }))
      return f
    }
    const base = pass('base', undefined, { 'pn-in-repo': 'passed' })
    const hereRun = pass('here', 'clouddev', { 'pn-py': 'passed', 'pn-there': 'not_run' })
    const there = pass('there', undefined, { 'pn-py': 'no_file', 'pn-there': 'external', 'pn-in-repo': 'not_run' })
    const merge = spawnSync('bun', ['scripts/pain-guards.mjs', '--merge', base, hereRun, `${there}@another-machine`, '--registry', registry, '--out', out], { cwd: root, encoding: 'utf-8', timeout: 60_000 })
    expect(merge.status, merge.stderr).toBe(0)
    const merged = JSON.parse(fs.readFileSync(out, 'utf-8')).results as Record<string, { result: string }>
    expect(Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, v.result]))).toEqual({ 'pn-in-repo': 'passed', 'pn-py': 'passed', 'pn-there': 'external' })
    // Its host gave no pass (the Mac asleep): the guard still reads, as not run there, never drops out.
    const noHost = spawnSync('bun', ['scripts/pain-guards.mjs', '--merge', base, hereRun, '--registry', registry, '--out', out], { cwd: root, encoding: 'utf-8', timeout: 60_000 })
    expect(noHost.status, noHost.stderr).toBe(0)
    const left = JSON.parse(fs.readFileSync(out, 'utf-8')).results as Record<string, { result: string; detail?: string }>
    expect(left['pn-there']).toMatchObject({ result: 'not_run', detail: expect.stringContaining('no pass came from another-machine') })
    fs.rmSync(dir, { recursive: true, force: true })
  }, 120_000)

  it('a file that never ends costs only itself: the rest of its run is read, and why it has no result is said (2026-12-24: 84 of 89 guards read not_run)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pain-guards-batch-'))
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    // Stands in for vitest: a run holding stuck.test.ts never ends, one holding gone.test.ts is stopped, one whose setup fails (nosetup.test.ts always, crowded.test.ts beside others) skips its tests, any other reports a pass per file.
    fs.writeFileSync(path.join(bin, 'bun'), `#!${process.execPath}
const fs = require('node:fs')
const files = process.argv.filter((a) => a.endsWith('.test.ts'))
if (files.some((f) => f.endsWith('stuck.test.ts'))) setTimeout(() => {}, 60_000)
else if (files.some((f) => f.endsWith('gone.test.ts'))) process.exit(143)
else fs.writeFileSync(process.argv.find((a) => a.startsWith('--outputFile=')).slice(13), JSON.stringify({ testResults: files.map((f) => {
  const noSetup = f.endsWith('nosetup.test.ts') || (f.endsWith('crowded.test.ts') && files.length > 1)
  return { name: require('node:path').resolve(f), status: noSetup ? 'failed' : 'passed', message: noSetup ? 'Hook timed out' : '', assertionResults: [{ title: 'works', ancestorTitles: [], fullName: 'works', status: noSetup ? 'skipped' : 'passed', location: { line: 1, column: 1 } }] }
}) }))
`, { mode: 0o755 })
    const names = ['crowded', 'nosetup', ...Array.from({ length: 10 }, (_, i) => `ok${i}`), 'stuck', 'gone']
    for (const n of names) fs.writeFileSync(path.join(dir, `${n}.test.ts`), "it('works', () => {})\n")
    const registry = path.join(dir, 'pains.json')
    const out = path.join(dir, 'out.json')
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 1, entries: names.map((n) => ({ id: `pn-${n}`, title: n, test: { file: `${n}.test.ts`, name: 'works' } })) }))
    const real = spawnSync('bash', ['-c', 'command -v bun'], { encoding: 'utf-8' }).stdout.trim()
    const run = spawnSync(real, ['scripts/pain-guards.mjs', '--registry', registry, '--out', out, '--root', dir, '--limit-seconds', '3'],
      { cwd: root, encoding: 'utf-8', timeout: 60_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
    expect(run.status, run.stderr).toBe(0)
    const r = JSON.parse(fs.readFileSync(out, 'utf-8')).results
    for (let i = 0; i < 10; i++) expect(r[`pn-ok${i}`]).toEqual({ result: 'passed' })
    expect(r['pn-crowded']).toEqual({ result: 'passed' })
    expect(r['pn-nosetup']).toEqual({ result: 'not_run', detail: "the file's setup failed: Hook timed out" })
    expect(r['pn-stuck']).toEqual({ result: 'not_run', detail: "cut off at this runner's own limit of 3 s" })
    expect(r['pn-gone'].result).toBe('not_run')
    expect(r['pn-gone'].detail).toContain('vitest gave no report (exit 143')
  }, 60_000)

  it('runs a Python guard with unittest where pytest is not installed (2026-12-19: three guards read only external)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pain-guards-unittest-'))
    // A python with no pytest, whatever this machine has: pytest is refused, all else goes to python3.
    const py = path.join(dir, 'python-no-pytest')
    fs.writeFileSync(py, '#!/bin/sh\nif [ "$1" = "-m" ] && [ "$2" = "pytest" ]; then echo "python3: No module named pytest" >&2; exit 1; fi\nexec python3 "$@"\n', { mode: 0o755 })
    fs.mkdirSync(path.join(dir, 'skill', 'tests'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'skill', 'tests', 'test_check.py'), [
      'import unittest',
      'class Check(unittest.TestCase):',
      '    def test_lists_each_part(self):',
      '        self.assertTrue(True)',
      '    def test_lists_each_part_twice(self):',
      '        self.assertTrue(False)',
      '    def test_catches_the_gap(self):',
      '        self.assertEqual(1, 2)',
      'def test_bare_function():',
      '    assert True',
      '',
    ].join('\n'))
    const registry = path.join(dir, 'pains.json')
    const out = path.join(dir, 'out.json')
    const ext = (id: string, name: string) => ({ id, title: id, test: { file: 'skill/tests/test_check.py', name }, guard: { kind: 'external', host: 'this-machine', repo: dir } })
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 1, entries: [
      // Its name is matched whole: the failing test whose name starts with it never runs with it.
      ext('pn-pass', 'test_lists_each_part'), ext('pn-fail', 'test_catches_the_gap'), ext('pn-bare', 'test_bare_function'),
    ] }))
    const run = spawnSync('bun', ['scripts/pain-guards.mjs', '--registry', registry, '--out', out, '--external-only', '--host', 'this-machine', '--python', py], { cwd: root, encoding: 'utf-8', timeout: 60_000 })
    expect(run.status, run.stderr).toBe(0)
    const got = JSON.parse(fs.readFileSync(out, 'utf-8')).results as Record<string, { result: string; detail?: string }>
    expect(got['pn-pass']).toEqual({ result: 'passed', detail: 'ran on this-machine with unittest (no pytest here)' })
    expect(got['pn-fail'].result).toBe('failed')
    expect(got['pn-fail'].detail).toContain('with unittest')
    // A bare pytest function unittest cannot run is no failure and no missing test: external, with why.
    expect(got['pn-bare']).toMatchObject({ result: 'external', detail: expect.stringContaining('unittest runs only unittest.TestCase methods') })
    fs.rmSync(dir, { recursive: true, force: true })
  }, 60_000)

  it('runs a guard that is a whole Python script, no test functions in it (2026-12-19: one read no_test every day)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pain-guards-script-'))
    fs.writeFileSync(path.join(dir, 'check_ok.py'), 'assert 1 + 1 == 2\nprint("ok")\n')
    fs.writeFileSync(path.join(dir, 'check_bad.py'), 'assert 1 + 1 == 3, "the guard caught it"\n')
    const registry = path.join(dir, 'pains.json')
    const out = path.join(dir, 'out.json')
    const ext = (id: string, file: string) => ({ id, title: id, test: { file: path.join(dir, file), name: '(whole file)' }, guard: { kind: 'external', host: 'this-machine' } })
    fs.writeFileSync(registry, JSON.stringify({ schemaVersion: 1, entries: [ext('pn-ok', 'check_ok.py'), ext('pn-bad', 'check_bad.py')] }))
    const run = spawnSync('bun', ['scripts/pain-guards.mjs', '--registry', registry, '--out', out, '--external-only', '--host', 'this-machine', '--python', 'python3'], { cwd: root, encoding: 'utf-8', timeout: 60_000 })
    expect(run.status, run.stderr).toBe(0)
    const got = JSON.parse(fs.readFileSync(out, 'utf-8')).results as Record<string, { result: string; detail?: string }>
    expect(got['pn-ok']).toEqual({ result: 'passed', detail: 'ran on this-machine (the whole script)' })
    expect(got['pn-bad']).toMatchObject({ result: 'failed', detail: expect.stringContaining('the guard caught it') })
    fs.rmSync(dir, { recursive: true, force: true })
  }, 60_000)
})

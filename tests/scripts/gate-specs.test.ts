/**
 * The browser specs a deep test of main runs (scripts/gate-specs.mjs). 2026-12-29: the gate took every spec
 * touched since the last green main and none past 30, so the 11 deep tests of that day ran no browser spec.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error: a plain .mjs script, no types
import { changedTogether, WIDE_COMMIT } from '../../scripts/lib/changed-together.mjs'

const SCRIPT = path.resolve(import.meta.dirname, '../../scripts/gate-specs.mjs')
const B = 'tests/e2e/browser'
const isSpec = (f: string) => f.endsWith('.spec.ts')

describe('changedTogether', () => {
  it('names the tests that changed most often with a file, and reads nothing from a commit of many files', () => {
    const wide = Array.from({ length: WIDE_COMMIT }, (_, i) => `src/w${i}.ts`)
    const history = ['@', 'src/a.ts', 'x.spec.ts', '@', 'src/a.ts', 'x.spec.ts', 'y.spec.ts', '@', 'src/b.ts', 'z.spec.ts', '@', 'src/a.ts', 'w.spec.ts', ...wide, ''].join('\n')
    expect(changedTogether(history, ['src/a.ts'], isSpec)).toEqual(['x.spec.ts', 'y.spec.ts'])
    expect(changedTogether(history, ['src/none.ts'], isSpec)).toEqual([])
  })
  it('a file every commit changes counts less than one that changes with its test', () => {
    const history = ['@', 'log.ts', 'src/a.ts', 'a.spec.ts', ...Array.from({ length: 8 }, () => ['@', 'log.ts', 'other.spec.ts', '@', 'log.ts']).flat(), ''].join('\n')
    expect(changedTogether(history.replace(/other\.spec\.ts\n/, ''), ['src/a.ts'], isSpec)).toEqual(['a.spec.ts'])
  })
})

describe('gate-specs', () => {
  let dir = ''
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: dir, encoding: 'utf8' }).trim()
  const commit = (files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
    git('add', '-A'); git('commit', '-qm', 'c'); return git('rev-parse', 'HEAD')
  }
  const specs = (since: string, target: string, max?: number, skip = '', first = '') => execFileSync('bun', [SCRIPT, since, target, ...(max ? [String(max)] : [])], { cwd: dir, encoding: 'utf8', env: { ...process.env, WALNUT_GATE_SKIP_SPECS: skip, WALNUT_GATE_FIRST_SPECS: first } })
    .split('\n').filter(Boolean).map((l) => l.split('\t'))
  let base = '', many = '', code = ''
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-specs-')); git('init', '-q', '-b', 'main')
    base = commit({ 'src/bed.ts': '1', [`${B}/bed.spec.ts`]: '1', [`${B}/side.spec.ts`]: '1', [`${B}/side.config.ts`]: "export default {\n  testMatch: 'side.spec.ts',\n}\n" })
    many = commit(Object.fromEntries(Array.from({ length: 34 }, (_, i) => [`${B}/s${i}.spec.ts`, '1'])))
    code = commit({ 'src/bed.ts': '2', [`${B}/side.spec.ts`]: '2' })
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('more specs than fit: the newest commits come first, never none', () => {
    const got = specs(base, code, 10)
    expect(got).toHaveLength(10)
    expect(got[0]).toEqual([`${B}/bed.spec.ts`, code])
    expect(got[1]![1]).toBe(many)
  })
  it('no more than one job\'s time is planned, and a small spec further on still goes along', () => {
    const slow = Array.from({ length: 90 }, () => "test('x', () => {})").join('\n')
    const big = commit({ [`${B}/big1.spec.ts`]: slow, [`${B}/big2.spec.ts`]: slow, [`${B}/big3.spec.ts`]: slow, [`${B}/tiny.spec.ts`]: "test('x', () => {})" })
    expect(specs(code, big).map(([f]) => path.basename(f!))).toEqual(['big1.spec.ts', 'big2.spec.ts', 'tiny.spec.ts'])
  })
  it('a change to code alone names the spec that changed with it before; a side config\'s spec and one known to fail stay out', () => {
    expect(specs(many, code)).toEqual([[`${B}/bed.spec.ts`, code]])
    expect(specs(many, code, 10, 'bed.spec.ts other.spec.ts')).toEqual([])
    // One a land was named for runs until it passes, known to fail or not.
    expect(specs(many, code, 10, 'bed.spec.ts s3.spec.ts', 's3.spec.ts gone.spec.ts')).toEqual([[`${B}/s3.spec.ts`, '']])
  })
})

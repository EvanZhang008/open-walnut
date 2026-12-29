/**
 * Every file the baseline gate names as failed outside its tests says what failed, checked against
 * the REAL vitest: the JSON report's `message` is only the first error vitest put on the file, so a
 * describe's beforeAll or afterAll, a hook timeout, an error with no message and an uncaught
 * rejection all used to reach CI's log as a bare `<file failed outside its tests>` (2026-12-18, two
 * e2e files, nothing else to read). scripts/lib/file-errors-reporter.mjs keeps them.
 *
 * A fixture tier holds one file per way a file fails outside its tests, each with its own marker;
 * the real script runs it with the real vitest. Each file's key is followed by a reason holding its
 * marker, and no file-level key anywhere in the output stands without a reason (a new way to fail
 * that the reporter misses fails here as a bare key).
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const REPO = path.resolve(__dirname, '../..')
const SCRIPT = path.join(REPO, 'scripts/test-baseline.mjs')

/** file -> [source, the text its reason must hold]. */
const FIXTURES: Record<string, [string, string]> = {
  'tests/describe-before-all.test.mjs': [
    "describe('d', () => { beforeAll(() => { throw new Error('MARK_DESCRIBE_BEFORE_ALL') }); it('t', () => {}) })",
    'MARK_DESCRIBE_BEFORE_ALL',
  ],
  'tests/describe-after-all.test.mjs': [
    "describe('d', () => { afterAll(() => { throw new Error('MARK_DESCRIBE_AFTER_ALL') }); it('t', () => {}) })",
    'MARK_DESCRIBE_AFTER_ALL',
  ],
  'tests/nested-after-all.test.mjs': [
    "describe('outer', () => { describe('inner', () => { afterAll(() => { throw new Error('MARK_NESTED_AFTER_ALL') }); it('t', () => {}) }) })",
    'MARK_NESTED_AFTER_ALL',
  ],
  'tests/top-after-all.test.mjs': [
    "afterAll(() => { throw new Error('MARK_TOP_AFTER_ALL') }); it('t', () => {})",
    'MARK_TOP_AFTER_ALL',
  ],
  'tests/hook-timeout.test.mjs': [
    "describe('d', () => { beforeAll(() => new Promise(() => {}), 300); it('t', () => {}) })",
    'Hook timed out',
  ],
  'tests/no-message.test.mjs': [
    "class MarkNoMessageError extends Error { name = 'MARK_NO_MESSAGE' }\ndescribe('d', () => { afterAll(() => { throw new MarkNoMessageError() }); it('t', () => {}) })",
    'MARK_NO_MESSAGE',
  ],
  'tests/uncaught-then-hook.test.mjs': [
    "describe('d', () => { it('t', async () => { Promise.reject(new Error('MARK_UNCAUGHT')); await new Promise((r) => setTimeout(r, 50)) }); afterAll(() => { throw new Error('MARK_AFTER_UNCAUGHT') }) })",
    'MARK_AFTER_UNCAUGHT',
  ],
}
/** Fails its first try, then waits: what a leg cut at its job limit must have said by then. */
const LONG = 'tests/held-try.test.mjs'
const PASSING = 'tests/passes.test.mjs'
/** A test of its own that fails on one field of an object: the matcher's message names no field. */
const COMPARED = 'tests/compared.test.mjs'

let tmp: string
let out = ''
let code = 0

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-file-errors-')))
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(tmp, 'node_modules'))
  fs.mkdirSync(path.join(tmp, 'tests'))
  for (const [f, [src]] of Object.entries(FIXTURES)) {
    fs.writeFileSync(path.join(tmp, f), `import { afterAll, beforeAll, describe, it } from 'vitest'\n${src}\n`)
  }
  fs.writeFileSync(path.join(tmp, PASSING), "import { it } from 'vitest'\nit('ok', () => {})\n")
  fs.writeFileSync(path.join(tmp, COMPARED), "import { describe, expect, it } from 'vitest'\ndescribe('d', () => { it('one field', () => { expect({ ok: true, home: '/a/long/enough/place', field: 'MARK_RECEIVED', more: 1 }).toMatchObject({ ok: true, home: '/a/long/enough/place', field: 'MARK_EXPECTED' }) }) })\n")
  fs.writeFileSync(path.join(tmp, LONG), "import { it } from 'vitest'\nlet tries = 0\nit('held', { retry: 1 }, async () => { if (!tries++) throw new Error('MARK_FIRST_TRY'); await new Promise((r) => setTimeout(r, 2_500)) })\n")
  // Keep vitest's results cache out of the shared node_modules.
  fs.writeFileSync(path.join(tmp, 'vitest.fixture.config.mjs'), "export default { cacheDir: '.vite-cache', test: { include: ['tests/**/*.test.mjs'] } }\n")
  fs.writeFileSync(path.join(tmp, 'baseline.json'), JSON.stringify({ count: 0, failures: [] }))
  // A nested vitest must not believe it is a worker of this one.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST') && k !== 'NODE_OPTIONS'))
  ;({ code, out } = await new Promise<{ code: number; out: string }>((resolve) => {
    execFile(process.execPath, [SCRIPT, 'check'], {
      cwd: tmp,
      encoding: 'utf8',
      env: {
        ...env,
        TMPDIR: tmp,
        GITHUB_ACTIONS: '',
        WALNUT_BASELINE_CONFIG: 'vitest.fixture.config.mjs',
        WALNUT_BASELINE_FILE: 'baseline.json',
        WALNUT_BASELINE_MIN_FILES: '1',
        // Each fixture fails the same way alone; the second run would only double the time.
        WALNUT_BASELINE_RERUN: '0',
        // A file is long after a second here, so the one that waits is.
        WALNUT_LONG_FILE_MS: '1000',
        WALNUT_FLAKY_LOG: path.join(tmp, 'flaky.jsonl'),
      },
    }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, out: `${stdout}${stderr}` })
    })
  }))
}, 120_000)

afterAll(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
})

/** The lines the gate printed under its NEW failures list for `key`: the key's line, then its reasons. */
function reasonsOf(key: string): string[] {
  const lines = out.split('\n')
  const list = lines.findIndex((l) => l.includes('NEW failure(s)'))
  const at = lines.findIndex((l, i) => i > list && l.trim() === key)
  if (list < 0 || at < 0) return []
  const why: string[] = []
  for (let i = at + 1; i < lines.length && lines[i].trim().startsWith('↳'); i++) why.push(lines[i])
  return why
}

describe('a file that failed outside its tests says what failed', () => {
  it('each way to fail is named with its own error', () => {
    expect(code, out).toBe(1)
    for (const [f, [, marker]] of Object.entries(FIXTURES)) {
      const why = reasonsOf(`${f} :: <file failed outside its tests>`)
      expect(why.join('\n'), `${f}\n${out}`).toContain(marker)
    }
    expect(out).not.toContain(PASSING)
  })

  it('no file-level failure is ever printed without its reason', () => {
    const keys = out.split('\n').map((l) => l.trim()).filter((l) => /^tests\/\S+ :: <file failed (outside its tests|to load or collect)>$/.test(l))
    expect(keys.length, out).toBeGreaterThanOrEqual(Object.keys(FIXTURES).length)
    for (const key of new Set(keys)) {
      const why = reasonsOf(key)
      expect(why.length, `${key} has no reason\n${out}`).toBeGreaterThan(0)
      expect(why.join('\n'), key).not.toContain('vitest recorded no error')
    }
  })

  it('an uncaught rejection is named too, with its file', () => {
    expect(out).toMatch(/uncaught error\(s\) outside the tests:[\s\S]*tests\/uncaught-then-hook\.test\.mjs: .*MARK_UNCAUGHT/)
  })
})

describe('a test that compared two values', () => {
  it('says in its full message which field differed', () => {
    const at = out.indexOf(`Full message: ${COMPARED} :: d one field`)
    expect(at, out).toBeGreaterThan(-1)
    const full = out.slice(at).split('Full message: ')[1]!
    expect(full).toMatch(/^-.*MARK_EXPECTED/m)
    expect(full).toMatch(/^\+.*MARK_RECEIVED/m)
  })
})

describe('a file that runs long', () => {
  it('is named while it runs, with its test and what its failed try said', () => {
    expect(out).toMatch(/\[long file\] \S*held-try\.test\.mjs has run \d+ s, now in "held"; last failed try "held": MARK_FIRST_TRY/)
  })
})

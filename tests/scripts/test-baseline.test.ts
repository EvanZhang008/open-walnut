/**
 * scripts/test-baseline.mjs, the gate CI's quick and e2e tiers pass through.
 *
 * Run for real against a fake `vitest` bin that writes a canned JSON report, so
 * every verdict is the script's own: a known failure passes, a new one fails
 * with its reason, a crashed or truncated run never passes, a file that fails
 * to load counts, a file whose hook failed while none of its tests did counts, and a --shard run neither calls the rest of the baseline
 * "fixed" nor loses its own failures (WALNUT_BASELINE_RUN_OUT keeps them).
 * The fake also answers `vitest list`: every listed file this run covers must
 * report. test-baseline-shard-cut.test.ts checks the --shard cut against the
 * real vitest.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve(__dirname, '../../scripts/test-baseline.mjs')

let tmp: string

// \`vitest run\` writes $FAKE_REPORT to the --outputFile it was given; no file when it is
// empty (a crashed run). \`vitest list\` writes $FAKE_LIST (repo-relative names) to its
// --json file, or nothing when it is unset. Each records its argv so the test can
// check what reached vitest, led by the runtime it ran on (\`vitest@bun\`): the script
// starts \`bun --bun vitest\`, which runs this node-shebang bin on bun.
const FAKE_VITEST = `#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const argv = [process.versions.bun ? 'vitest@bun' : 'vitest@node', ...process.argv.slice(2)]
if (argv[1] === 'list') {
  fs.writeFileSync(process.env.FAKE_LIST_ARGV, JSON.stringify(argv))
  const out = argv.find((a) => a.startsWith('--json='))
  if (process.env.FAKE_LIST && out) {
    const files = JSON.parse(process.env.FAKE_LIST).map((f) => ({ file: path.join(process.cwd(), f) }))
    fs.writeFileSync(out.slice('--json='.length), JSON.stringify(files))
  }
  process.exit(process.env.FAKE_LIST ? 0 : 1)
}
// The second run is the gate's rerun of new failures alone: it reads $FAKE_REPORT_AGAIN when set.
const again = fs.existsSync(process.env.FAKE_ARGV)
fs.writeFileSync(again ? process.env.FAKE_ARGV + '.again' : process.env.FAKE_ARGV, JSON.stringify(argv))
const out = argv.find((a) => a.startsWith('--outputFile='))
const src = again && process.env.FAKE_REPORT_AGAIN !== undefined ? process.env.FAKE_REPORT_AGAIN : process.env.FAKE_REPORT
if (src && out) fs.writeFileSync(out.slice('--outputFile='.length), fs.readFileSync(src))
process.exit(Number(process.env.FAKE_EXIT || 0))
`

interface FileResult { name: string; status: 'passed' | 'failed'; message?: string; assertionResults: Array<{ fullName: string; status: string; failureMessages?: string[] }> }

/** A report of `files` (repo-relative names), each passing unless listed in `failed`. */
function report(files: string[], failed: Record<string, string[]> = {}, broken: string[] = [], root = '/runner/work/repo'): object {
  const testResults: FileResult[] = files.map((f) => ({
    name: `${root}/${f}`,
    status: broken.includes(f) || failed[f] ? 'failed' : 'passed',
    ...(broken.includes(f) ? { message: 'Error: Cannot find module x\n    at y' } : {}),
    assertionResults: broken.includes(f) ? [] : [
      { fullName: 'suite ok', status: 'passed' },
      ...(failed[f] ?? []).map((name) => ({ fullName: name, status: 'failed', failureMessages: [`AssertionError: ${name} broke\n    at z`] })),
    ],
  }))
  return { numTotalTests: testResults.length, testResults }
}

/** The repo-relative files in a canned report. */
const reported = (r: object | null | undefined) =>
  ((r as { testResults?: FileResult[] } | null)?.testResults ?? []).map((t) => t.name.replace('/runner/work/repo/', ''))

/** `list` defaults to exactly the report's files; null = `vitest list` fails. */
function run(mode: 'check' | 'record', opts: {
  report?: object | null; again?: object | null; list?: string[] | null; baseline?: object; minFiles?: number; runOut?: string; args?: string[]; env?: Record<string, string>; cwd?: string
}): Promise<{ code: number; out: string }> {
  const list = opts.list === undefined ? reported(opts.report) : opts.list
  const reportFile = path.join(tmp, 'report.json')
  if (opts.report) fs.writeFileSync(reportFile, JSON.stringify(opts.report))
  const againFile = path.join(tmp, 'report-again.json')
  if (opts.again) fs.writeFileSync(againFile, JSON.stringify(opts.again))
  const baselineFile = path.join(tmp, 'baseline.json')
  if (opts.baseline) fs.writeFileSync(baselineFile, JSON.stringify(opts.baseline))
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, mode, ...(opts.args ?? [])], {
      cwd: opts.cwd ?? tmp,
      encoding: 'utf8',
      env: {
        ...process.env,
        TMPDIR: tmp,
        FAKE_ARGV: path.join(tmp, 'argv.json'),
        WALNUT_FLAKY_LOG: path.join(tmp, 'flaky.jsonl'),
        FAKE_LIST_ARGV: path.join(tmp, 'list-argv.json'),
        FAKE_REPORT: opts.report ? reportFile : '',
        ...(opts.again !== undefined ? { FAKE_REPORT_AGAIN: opts.again ? againFile : '' } : {}),
        FAKE_LIST: list ? JSON.stringify(list) : '',
        WALNUT_BASELINE_CONFIG: 'vitest.e2e.config.ts',
        WALNUT_BASELINE_FILE: baselineFile,
        WALNUT_BASELINE_MIN_FILES: String(opts.minFiles ?? 2),
        ...(opts.runOut ? { WALNUT_BASELINE_RUN_OUT: opts.runOut } : {}),
        GITHUB_ACTIONS: '',
        ...opts.env,
      },
    }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
      resolve({ code, out: `${stdout}${stderr}` })
    })
  })
}

/** A rerun's report: `names` of `file` passed this time. */
const passedAgain = (file: string, names: string[]) => ({
  numTotalTests: names.length,
  testResults: [{ name: `/runner/work/repo/${file}`, status: 'passed', assertionResults: names.map((fullName) => ({ fullName, status: 'passed' })) }],
})

const A = 'tests/e2e/a.test.ts'
const B = 'tests/e2e/b.test.ts'
const C = 'tests/e2e/c.test.ts'
const baseline = (failures: string[]) => ({ config: 'vitest.e2e.config.ts', count: failures.length, failures })

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-baseline-gate-'))
  // Where `bun --bun vitest`, run in tmp, finds vitest.
  const bin = path.join(tmp, 'node_modules', '.bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'vitest'), FAKE_VITEST, { mode: 0o755 })
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('test-baseline.mjs check', () => {
  it('passes a known failure and runs vitest with the caller\'s options and its own report', async () => {
    const r = await run('check', {
      report: report([A, B], { [A]: ['known one'] }),
      baseline: baseline([`${A} :: known one`]),
      args: ['--maxWorkers=1', '--shard=1/1'],
    })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('No new failures')
    const argv = JSON.parse(fs.readFileSync(path.join(tmp, 'argv.json'), 'utf8')) as string[]
    expect(argv.slice(0, 4)).toEqual(['vitest@bun', 'run', '--config', 'vitest.e2e.config.ts'])
    expect(argv).toEqual(expect.arrayContaining(['--maxWorkers=1', '--shard=1/1', '--reporter=json']))
    // The files it must report are listed with the same config and filters.
    const listArgv = JSON.parse(fs.readFileSync(path.join(tmp, 'list-argv.json'), 'utf8')) as string[]
    expect(listArgv.slice(0, 4)).toEqual(['vitest@bun', 'list', '--config', 'vitest.e2e.config.ts'])
    expect(listArgv).toEqual(expect.arrayContaining(['--filesOnly', '--maxWorkers=1', '--shard=1/1']))
  })

  it('keys a file by its path from the repo root, even when the checkout\'s own path has a tests/ in it', async () => {
    // A clone in `.../bun-only-tests/tree` once keyed every file `tests/tree/tests/...`.
    const repo = path.join(tmp, 'bun-only-tests', 'tree')
    fs.mkdirSync(path.join(repo, 'node_modules', '.bin'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'node_modules', '.bin', 'vitest'), FAKE_VITEST, { mode: 0o755 })
    const runOut = path.join(tmp, 'run.json')
    const r = await run('check', {
      report: report([A, B], { [A]: ['known one'] }, [], fs.realpathSync(repo)),
      list: [A, B],
      baseline: baseline([`${A} :: known one`]),
      runOut,
      cwd: repo,
    })
    expect(r.code, r.out).toBe(0)
    expect(JSON.parse(fs.readFileSync(runOut, 'utf8')).failures).toEqual([`${A} :: known one`])
  })

  it('fails a new failure and prints why it failed', async () => {
    const r = await run('check', { report: report([A, B], { [B]: ['new one'] }), baseline: baseline([]) })
    expect(r.code).toBe(1)
    expect(r.out).toContain(`${B} :: new one`)
    expect(r.out).toContain('AssertionError: new one broke')
  })

  it('a new failure that passes when its file runs again alone is a warning, named, not a failure', async () => {
    const r = await run('check', {
      report: report([A, B], { [B]: ['timing one'] }),
      again: passedAgain(B, ['timing one']),
      baseline: baseline([]),
      args: ['--maxWorkers=1', '--retry', '2', '--shard=2/3'],
      env: { GITHUB_ACTIONS: 'true' },
    })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('passed when their file ran again alone')
    expect(r.out).toContain(`::warning title=Flaky test::${B} :: timing one`)
    // What it failed with, whole: it passes alone, so nobody can look at it again later.
    expect(r.out).toMatch(/::group::What it failed with: \S+ :: timing one\n[^]*timing one broke[^]*::endgroup::/)
    // The rerun names only that file, with the caller's options but not its shard.
    const again = JSON.parse(fs.readFileSync(path.join(tmp, 'argv.json.again'), 'utf8')) as string[]
    expect(again).toEqual(expect.arrayContaining(['--maxWorkers=1', '--retry', '2', B]))
    expect(again.some((a) => a.startsWith('--shard'))).toBe(false)
    expect(again).not.toContain(A)
  })

  it('a new failure that fails alone too fails the gate; so does a rerun that wrote no report', async () => {
    const still = await run('check', { report: report([A, B], { [B]: ['real one'] }), again: report([B], { [B]: ['real one'] }), baseline: baseline([]) })
    expect(still.code).toBe(1)
    expect(still.out).toContain(`${B} :: real one`)
    const crashed = await run('check', { report: report([A, B], { [B]: ['real one'] }), again: null, baseline: baseline([]) })
    expect(crashed.code).toBe(1)
  })

  it('records a forgiven test, and fails the gate once its file was flaky twice in a week', async () => {
    fs.mkdirSync(path.dirname(path.join(tmp, B)), { recursive: true })
    fs.writeFileSync(path.join(tmp, B), '')
    const opts = { report: report([A, B], { [B]: ['timing one'] }), again: passedAgain(B, ['timing one']), baseline: baseline([]) }
    const first = await run('check', opts)
    expect(first.code, first.out).toBe(0)
    expect(fs.readFileSync(path.join(tmp, 'flaky.jsonl'), 'utf8')).toContain(`"key":"${B} :: timing one"`)
    // A fresh run: the fake vitest takes a leftover argv file for the rerun of this one.
    for (const f of ['argv.json', 'argv.json.again']) fs.rmSync(path.join(tmp, f), { force: true })
    const second = await run('check', opts)
    expect(second.code).toBe(1)
    expect(second.out).toMatch(/failed and then passed alone 2 or more times in 7 days[\s\S]*tests\/e2e\/b\.test\.ts/)
  })

  it('only the tests that passed alone are forgiven; WALNUT_BASELINE_RERUN=0 forgives none', async () => {
    const mixed = await run('check', { report: report([A, B], { [A]: ['steady break'], [B]: ['timing one'] }), again: { testResults: [...(report([A], { [A]: ['steady break'] }) as { testResults: object[] }).testResults, ...passedAgain(B, ['timing one']).testResults] }, baseline: baseline([]) })
    expect(mixed.code).toBe(1)
    expect(mixed.out).toMatch(/1 NEW failure/)
    const off = await run('check', { report: report([A, B], { [B]: ['timing one'] }), again: passedAgain(B, ['timing one']), baseline: baseline([]), env: { WALNUT_BASELINE_RERUN: '0' } })
    expect(off.code).toBe(1)
  })

  it('names the failing line in the repo, past the matcher frames', async () => {
    const root = fs.realpathSync(tmp)
    const rep = report([A, B]) as { testResults: FileResult[] }
    rep.testResults[1].status = 'failed'
    rep.testResults[1].assertionResults.push({
      fullName: 'one card', status: 'failed', failureMessages: [[
        'AssertionError: expected [] to have a length of 1 but got +0',
        `    at Proxy.<anonymous> (file://${root}/node_modules/@vitest/expect/dist/index.js:1257:20)`,
        `    at Proxy.<anonymous> (file://${root}/node_modules/@vitest/expect/dist/index.js:1029:14)`,
        `    at ${root}/${B}:568:21`,
        `    at file://${root}/node_modules/@vitest/runner/dist/chunk-hooks.js:155:11`,
      ].join('\n')],
    })
    const r = await run('check', { report: rep, baseline: baseline([]) })
    expect(r.code).toBe(1)
    expect(r.out).toContain(`↳ AssertionError: expected [] to have a length of 1 but got +0 | at ${B}:568:21`)
    expect(r.out).not.toContain('@vitest/expect')
  })

  it('prints a new failure\'s whole message, the server logs a live e2e put in it included, folded on GitHub', async () => {
    // 2026-10-11: a takeover e2e failed three times on CI, and its log said only
    // "timed out waiting for B's prompt in the detail | --- companion ---".
    const root = fs.realpathSync(tmp)
    const rep = report([A, B]) as { testResults: FileResult[] }
    rep.testResults[1].status = 'failed'
    rep.testResults[1].assertionResults.push({
      fullName: 'the prompt', status: 'failed', failureMessages: [[
        "Error: timed out waiting for B's prompt in the detail",
        '--- companion ---',
        'WRN [bridge] oldbox link closed {"code":1006}',
        '--- primary ---',
        'INF [leader] frozen',
        `    at waitFor (${root}/${B}:106:9)`,
        `    at file://${root}/node_modules/@vitest/runner/dist/chunk-hooks.js:155:11`,
      ].join('\n')],
    })
    const r = await run('check', { report: rep, baseline: baseline([]), env: { GITHUB_ACTIONS: 'true' } })
    expect(r.code).toBe(1)
    expect(r.out).toContain(`::group::Full message: ${B} :: the prompt`)
    expect(r.out).toContain('WRN [bridge] oldbox link closed {"code":1006}')
    expect(r.out).toContain('INF [leader] frozen')
    expect(r.out).toContain(`at waitFor (${root}/${B}:106:9)`)
    expect(r.out).not.toContain('@vitest/runner')
    expect(r.out.indexOf('::endgroup::')).toBeGreaterThan(r.out.indexOf('INF [leader] frozen'))

    // A huge one keeps its head and its tail; off GitHub there is no group.
    rep.testResults[1].assertionResults.at(-1)!.failureMessages = [`Error: head\n${'x'.repeat(50_000)}\ntail of the log`]
    const big = await run('check', { report: rep, baseline: baseline([]) })
    expect(big.out).toContain(`── Full message: ${B} :: the prompt`)
    expect(big.out).not.toContain('::group::')
    expect(big.out).toContain('Error: head')
    expect(big.out).toContain('tail of the log')
    expect(big.out).toMatch(/characters cut/)
    expect(big.out.length).toBeLessThan(20_000)
  })

  it('counts a file that failed to load', async () => {
    const r = await run('check', { report: report([A, B], {}, [B]), baseline: baseline([]) })
    expect(r.code).toBe(1)
    expect(r.out).toContain(`${B} :: <file failed to load or collect>`)
    expect(r.out).toContain('Cannot find module x')
  })

  it('counts a file whose hook failed while none of its tests did', async () => {
    // A beforeAll that throws: every test reads skipped, the file failed.
    const hooked = report([A, B]) as { testResults: FileResult[] }
    hooked.testResults[1] = { name: `/runner/work/repo/${B}`, status: 'failed', message: 'Error: no manifest: build first\n    at y',
      assertionResults: [{ fullName: 'suite one', status: 'skipped' }, { fullName: 'suite two', status: 'skipped' }] }
    // An afterAll that throws after every test passed.
    const after = report([A, C]) as { testResults: FileResult[] }
    after.testResults[1] = { name: `/runner/work/repo/${C}`, status: 'failed', message: 'AggregateError: cleanup was not confirmed',
      assertionResults: [{ fullName: 'suite ok', status: 'passed' }] }
    for (const [r, file, why] of [[hooked, B, 'no manifest'], [after, C, 'cleanup was not confirmed']] as const) {
      const out = await run('check', { report: r, baseline: baseline([]) })
      expect(out.code).toBe(1)
      expect(out.out).toContain(`${file} :: <file failed outside its tests>`)
      expect(out.out).toContain(why)
      // Baselined, it passes like any known failure.
      expect((await run('check', { report: r, baseline: baseline([`${file} :: <file failed outside its tests>`]) })).code).toBe(0)
    }
    // A failed file with no error anywhere still gets a reason, never a bare key.
    const silent = report([A, C]) as { testResults: FileResult[] }
    silent.testResults[1] = { name: `/runner/work/repo/${C}`, status: 'failed', message: '', assertionResults: [{ fullName: 'suite ok', status: 'passed' }] }
    const bare = await run('check', { report: silent, baseline: baseline([]) })
    expect(bare.out).toMatch(new RegExp(`${C} :: <file failed outside its tests>\\n\\s+↳ vitest recorded no error for this file`))
    // A file with a failed test gets that test's key, never a second one.
    const both = report([A, B], { [B]: ['suite broke'] }) as { testResults: FileResult[] }
    const out = await run('check', { report: both, baseline: baseline([]) })
    expect(out.out).toContain(`${B} :: suite broke`)
    expect(out.out).not.toContain('<file failed outside its tests>')
  })

  it('never passes a run that wrote no report (a crashed worker pool)', async () => {
    const r = await run('check', { report: null, list: [A, B], baseline: baseline([]) })
    expect(r.code).toBe(1)
    expect(r.out).toContain('No JSON report produced')
  })

  it('never passes a run that is missing a file it covers, and names it', async () => {
    const r = await run('check', { report: report([A]), list: [A, B, C], baseline: baseline([]) })
    expect(r.code).toBe(1)
    expect(r.out).toContain('2 of the 3 test file(s) this run covers never reported')
    expect(r.out).toContain(B)
    expect(r.out).toContain(C)
  })

  it('never passes a tier that lists fewer files than its floor', async () => {
    const r = await run('check', { report: report([A]), baseline: baseline([]), minFiles: 25 })
    expect(r.code).toBe(1)
    expect(r.out).toContain('lists only 1 test file(s), expected at least 25')
    // The verdict comes before the run: nothing was spent on it.
    expect(fs.existsSync(path.join(tmp, 'argv.json'))).toBe(false)
  })

  it('never passes a tier vitest cannot list', async () => {
    const r = await run('check', { report: report([A, B]), list: null, baseline: baseline([]) })
    expect(r.code).toBe(1)
    expect(r.out).toContain('vitest could not list vitest.e2e.config.ts')
  })

  // Six files in two slices of three. A leg's slice is read off the gate itself:
  // given an empty report, it names every file it expected.
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `tests/e2e/${n}.test.ts`)
  async function sliceOf(shard: string): Promise<string[]> {
    const r = await run('check', { report: report([]), list: six, baseline: baseline([]), args: [`--shard=${shard}`] })
    expect(r.code).toBe(1)
    expect(r.out).toContain('3 of the 3 test file(s) this run covers never reported')
    return six.filter((f) => r.out.includes(`    ${f}`))
  }

  it('a shard is held to its own slice, not the whole tier', async () => {
    const [one, two] = [await sliceOf('1/2'), await sliceOf('2/2')]
    expect([...one, ...two].sort()).toEqual(six)
    const r = await run('check', { report: report(two), list: six, baseline: baseline([]), args: ['--shard=2/2'] })
    expect(r.code, r.out).toBe(0)
    expect(r.out).not.toContain('outside the computed --shard slice')
    const short = await run('check', { report: report(two.slice(1)), list: six, baseline: baseline([]), args: ['--shard=2/2'] })
    expect(short.code).toBe(1)
    expect(short.out).toContain(`1 of the 3 test file(s) this run covers never reported`)
    expect(short.out).toContain(`    ${two[0]}`)
  })

  it('when its shard cut disagrees with vitest, checks the count and says so', async () => {
    // A report of the OTHER slice is what a changed cut looks like.
    const one = await sliceOf('1/2')
    const full = await run('check', { report: report(one), list: six, baseline: baseline([]), args: ['--shard=2/2'] })
    expect(full.code, full.out).toBe(0)
    expect(full.out).toContain('3 reported file(s) are outside the computed --shard slice')
    const short = await run('check', { report: report(one.slice(1)), list: six, baseline: baseline([]), args: ['--shard=2/2'] })
    expect(short.code).toBe(1)
    expect(short.out).toContain('1 of the 3 test file(s) this run covers never reported')
  })
})

describe('test-baseline.mjs record', () => {
  it('writes every failure with its reason', async () => {
    const r = await run('record', { report: report([A, B], { [B]: ['new one'] }) })
    expect(r.code, r.out).toBe(0)
    const written = JSON.parse(fs.readFileSync(path.join(tmp, 'baseline.json'), 'utf8')) as { config: string; failures: string[] }
    expect(written.config).toBe('vitest.e2e.config.ts')
    expect(written.failures).toEqual([`${B} :: new one`])
  })
})

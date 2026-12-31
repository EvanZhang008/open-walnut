/**
 * A cleanup's time budget is time this machine was awake, never time it slept.
 *
 * 2026-12-31, a laptop on battery with its lid closed: the low-disk alarm's round began in a dark
 * wake. A step with a budget of 240 s was "at its deadline" at the first look after the next dark
 * wake, 30 minutes later, with about a minute of work done; so was the step after it, and the round
 * of 54 minutes freed nothing. Pinned, on clocks a test moves:
 *  - a sweep's budget, a borrow walk's share and a size walk's end stand still through a sleep, and
 *    still end on awake time;
 *  - the server's wait for a cleanup command has no wall clock ceiling;
 *  - no cleanup file times itself by the wall clock or by a timer that counts sleep.
 *
 * MACHINE SAFETY: fake clocks and one temp directory of its own; no git, no host.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { armAwake, awakeLeftMs, execFileAwake, AFTER_WAKE_GRACE_MS } from '../../src/lib/awake-deadline.js'
import { SWEEP_COMMANDS, sweepStop } from '../../src/providers/task-dir-sweep-gate.js'
import { waitsOutSleep } from '../../src/providers/daemon-repeatable-commands.js'
import { taskDirSizes } from '../../src/providers/task-dir-sizes.js'
import { createBorrowIndex } from '../../src/providers/task-dir-borrow-index.js'
import { TASK_DIR_MARKER } from '../../src/lib/task-dir.js'

const REPO = path.resolve(__dirname, '../..')
const MIN = 60_000

let wall = 0
let mono = 0
const awake = (ms: number) => { wall += ms; mono += ms }
const asleep = (ms: number) => { wall += ms }

beforeEach(() => {
  wall = Date.parse('2026-12-31T01:32:55Z')
  mono = 5_000
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
})
afterEach(() => __resetSleepLedgerForTest())

describe('a sleep takes nothing from a cleanup', () => {
  it('a sweep goes on where it was after half an hour asleep, and ends once its budget passed awake', () => {
    const stop = sweepStop(undefined, 4 * MIN)
    awake(20_000)
    asleep(30 * MIN)
    expect(stop()).toBeNull()
    expect(stop.remainingMs!()).toBe(4 * MIN - 20_000)
    awake(4 * MIN - 20_000)
    expect(stop()).toBe('deadline')
  })

  it("the server waits for this machine's cleanup command through dark wakes of any number, and for other commands up to a ceiling", () => {
    const mark = armAwake()
    for (let i = 0; i < 6; i++) { awake(10_000); asleep(15 * MIN); awakeLeftMs(mark, 5 * MIN) }
    expect(awakeLeftMs(mark, 5 * MIN)).toBe(0)
    expect(awakeLeftMs(mark, 5 * MIN, AFTER_WAKE_GRACE_MS, false)).toBe(4 * MIN)
    for (const cmd of [...SWEEP_COMMANDS, 'workspace.pruneBuilds', 'taskdir.sizes']) expect(waitsOutSleep(cmd), cmd).toBe(true)
    expect(waitsOutSleep('start')).toBe(false)
    const link = fs.readFileSync(path.join(REPO, 'src/providers/daemon-connection.ts'), 'utf8')
    expect(link).toContain('awakeLeftMs(windowAt, timeoutMs, AFTER_WAKE_GRACE_MS, !(this.hostKey === \'__local__\' && waitsOutSleep(cmd)))')
  })
})

describe('a git call given up on ends then', () => {
  const holdsPipes = "import { spawn } from 'node:child_process'; spawn('sleep', ['30'], { stdio: 'inherit' })"

  it.skipIf(process.platform === 'win32')('at its time or at an abort, though what it started still holds its pipes', async () => {
    __resetSleepLedgerForTest()
    const call = (limits: { ms: number; signal?: AbortSignal }) => execFileAwake(execFile, process.execPath, ['--input-type=module', '-e', holdsPipes], {}, limits)
    await expect(call({ ms: 300 })).rejects.toThrow('no answer in 300 ms')
    const ac = new AbortController()
    const stopped = call({ ms: 600_000, signal: ac.signal })
    ac.abort()
    await expect(stopped).rejects.toThrow('stopped')
  }, 20_000)

  it('a child with no pipes here (the spawn pool gives none) is given up on too, and its late answer changes nothing', async () => {
    __resetSleepLedgerForTest()
    let late: ((err: Error | null, stdout: string) => void) | undefined
    const kills: unknown[] = []
    const run = ((_f: string, _a: string[], _o: unknown, cb: typeof late) => { late = cb; return { stdout: null, stderr: null, stdin: null, kill: (s: unknown) => { kills.push(s); return true } } }) as unknown as typeof execFile
    const ac = new AbortController()
    const call = execFileAwake(run, 'git', ['status'], {}, { ms: 600_000, signal: ac.signal })
    ac.abort()
    await expect(call).rejects.toThrow('git status: stopped')
    late!(null, 'clean')
    expect(kills).toEqual(['SIGTERM'])
  })
})

describe('walks that slept in the middle', () => {
  let root: string
  const task = (id: string) => {
    const dir = path.join(root, id)
    fs.mkdirSync(path.join(dir, 'notes'), { recursive: true })
    fs.writeFileSync(path.join(dir, TASK_DIR_MARKER), JSON.stringify({ taskId: id, createdAt: new Date(wall).toISOString() }))
    fs.writeFileSync(path.join(dir, 'notes', 'a.txt'), 'x'.repeat(5_000))
  }
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-awake-')); task('one'); task('two') })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it('every directory asked for is measured whole though the machine slept past the whole budget', async () => {
    // The machine sleeps 10 minutes at each look at the clock's wall side.
    __resetSleepLedgerForTest({ now: () => (wall += 10 * MIN), monoNow: () => mono })
    expect((await taskDirSizes(root, ['one', 'two'])).map((s) => [s.taskId, s.partial])).toEqual([['one', false], ['two', false]])
    // Awake time still ends it.
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => (mono += MIN) })
    expect((await taskDirSizes(root, ['one', 'two'])).length).toBeLessThan(2)
  })

  it('a borrow walk keeps its share through a sleep, and has none left once it passed awake', async () => {
    __resetSleepLedgerForTest({ now: () => (wall += 10 * MIN), monoNow: () => mono })
    expect((await createBorrowIndex(root).lenders({ walkMs: 30_000 }))?.unknown).toEqual([])
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => (mono += MIN) })
    expect((await createBorrowIndex(root).lenders({ walkMs: 30_000 }))?.unknown.sort()).toEqual(['one', 'two'])
  })
})

describe('no cleanup file times itself by the wall clock', () => {
  /**
   * The files a cleanup on a host runs through: found by name, so a new one joins by itself.
   * Not a budget, so the wall clock is right: how old a file or a record is, and how long an
   * answer about open files may be reused (a sleep makes it older).
   */
  const AGES: Record<string, string[]> = {
    'src/providers/task-dir-builds.ts': ['if (!open || Date.now() - open.at > 60_000)'],
  }
  const files = fs.readdirSync(path.join(REPO, 'src/providers'))
    .filter((f) => /^(task-dir-|host-cache-prune).*\.ts$/.test(f)).map((f) => `src/providers/${f}`).concat('src/core/data-copy-compact.ts')

  /** A comparison with `Date.now()`, an end built from it, or a timer (a child's own `timeout` too) that counts sleep. */
  const WALL_BUDGET = [
    /Date\.now\(\)\s*(?:-\s*[\w.]+\s*)?[<>]=?/,
    /[<>]=?\s*Date\.now\(\)/,
    /\b\w*(?:end|until|deadline|budget|by)\w*\s*[:=]\s*[^;\n]*Date\.now\(\)\s*\+/i,
    /(?<![\w.$])set(?:Timeout|Interval)\(/,
    /AbortSignal\.timeout\(/,
    /\b(?:execFile|spawn)\b[^\n]*\btimeout\b/,
  ]
  const wallBudgets = (src: string, ages: string[] = []) => src.split('\n').map((l) => l.trim())
    .filter((l) => !/^(\*|\/\/|\/\*)/.test(l) && WALL_BUDGET.some((re) => re.test(l)) && !ages.some((a) => l.startsWith(a)))

  it('the scanner finds each form, and leaves an age and an awake wait alone', () => {
    for (const bad of [
      'if (Date.now() > end) break', 'while (end >= Date.now()) {', 'if (Date.now() - began > MAX_MS) return', 'const end = Date.now() + 5',
      'const t = setTimeout(stop, 5)', 'signal: AbortSignal.timeout(5)', "execFile('git', args, { cwd, timeout }, cb)",
    ]) expect(wallBudgets(bad), bad).toHaveLength(1)
    for (const fine of ['const cutoff = Date.now() - olderThanMs', 'timer = setAwakeTimeout(end, timeout)', 'if (sleepLedgerMonoNow() > end) break', '// Date.now() > end']) expect(wallBudgets(fine), fine).toEqual([])
  })

  it('every cleanup file, and the process lists a cleanup reads', () => {
    expect(files.length).toBeGreaterThan(6)
    const found = files.flatMap((f) => wallBudgets(fs.readFileSync(path.join(REPO, f), 'utf8'), AGES[f]).map((l) => `${f}: ${l}`))
    expect(found, 'count the budget awake: sweepStop, sleepLedgerMonoNow (lib/sleep-ledger.ts) or setAwakeTimeout (lib/awake-deadline.ts)').toEqual([])
    const daemon = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
    const from = daemon.indexOf('const psColumn = ')
    const to = daemon.indexOf('async function cmdTaskDirPruneCaches(')
    expect(from).toBeGreaterThan(-1)
    expect(to).toBeGreaterThan(-1)
    expect(wallBudgets(daemon.slice(from, to))).toEqual([])
  })
})

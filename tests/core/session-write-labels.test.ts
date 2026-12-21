/**
 * Every session write section names itself: each call of session-db's transactionWhenFree, of
 * session-tracker's runLockedSessionRowJob and of session-db's own whenFree passes a short label
 * as a string literal, unique across src/. The blocking-call ledger keeps that label on every call
 * the section makes (src/core/blocking-calls.ts), so a stall line names the writer even where the
 * stack cannot: bun drops the frame of a call in tail position, and these sections are reached
 * through `return transactionWhenFree(...)` and `return runLocked(...)`, so a slow session
 * transaction read `runLocked < (anonymous)` and named no caller.
 *
 * The ratchet reads every file under src/ that names one of these functions, tracked or not, with
 * its comments and the insides of its strings blanked. It fails on:
 *  - a call whose label is not a literal followed by its comma (a label built by `+` or a template);
 *  - a call with type arguments, read as any other call;
 *  - enterCallLabel called anywhere but session-db's own labelled section;
 *  - an import or export under another name (`as`), and the name used as a value (a variable, .call,
 *    .bind, a callback): the scan reads calls by name only;
 *  - a label not in the form, too long, or used twice.
 * The only calls that pass a label on are the functions that take one themselves (PASS_ON, counted
 * per file): a new wrapper that takes a label goes in PASS_ON and in NAMES (tests/helpers/session-write-labels-scan.ts,
 * which the two-pass guard reads too), or its callers go unscanned.
 * A call through a namespace (`sessionDb.transactionWhenFree(...)`) reads as a call by name and is
 * judged as one. What the scan cannot read: a name built at run time (`ns[name]`), and code outside src/.
 * The type checker still wants a string label there, and the section runs labelled 'unlabelled' if
 * a caller built before the label passes none (session-db UNLABELLED_SECTION).
 *
 * The section's calls carrying the label, on the free path and after a wait for the lock, its
 * caller sites, and the label cleared after a section that throws and during a wait, run against
 * a real store in a temp home.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { createMockConstants } from '../helpers/mock-constants.js'
import { holdWriteLock } from '../helpers/session-write-lock-holder.js'
import { SESSION_DB, judgeCalls, scanSource, scanTree } from '../helpers/session-write-labels-scan.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-write-labels'))

import { WALNUT_HOME } from '../../src/constants.js'
import Database, { type Database as DatabaseType } from '../../src/lib/sqlite.js'
import { blockingCallsWithin, installBlockingCallTiming, _resetBlockingCallsForTesting, _setBlockingThresholdsForTesting } from '../../src/core/blocking-calls.js'
import { _setLoopSqliteBudgetForTesting, takeLoopSqliteOverBudget } from '../../src/core/sqlite-loop-budget.js'
import { createSessionRecord, getSessionByClaudeId, runLockedSessionRowJob, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import * as sessionDb from '../../src/core/session-db.js'
import { log } from '../../src/logging/index.js'

const SID = '33333333-3333-4333-8333-333333333333'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** The calls whose first argument is the label the enclosing function was given, per file. */
const PASS_ON: Record<string, number> = {
  // transactionWhenFree -> whenFree (the own-row path and the plain one), inLabelledSection -> enterCallLabel.
  [SESSION_DB]: 3,
  // runLockedSessionRowJob -> transactionWhenFree.
  'src/core/session-tracker.ts': 1,
}

describe('session write labels', () => {
  const tree = scanTree(repoRoot)

  it('finds the write sections (the scan reads the calls it should)', () => {
    expect(tree.calls.filter((c) => c.fn === 'transactionWhenFree').length).toBeGreaterThanOrEqual(15)
    expect(tree.calls.filter((c) => c.fn === 'runLockedSessionRowJob').length).toBeGreaterThanOrEqual(4)
    expect(tree.calls.filter((c) => c.fn === 'enterCallLabel')).toEqual([expect.objectContaining({ file: SESSION_DB, arg: 'label' })])
  })

  it('every call passes a literal label, short, in the label form, unique across src/', () => {
    expect(tree.problems).toEqual([])
    expect(judgeCalls(tree.calls, PASS_ON)).toEqual([])
  })
})

describe('the label ratchet reads what it must', () => {
  const F = 'src/core/some-writer.ts'
  const of = (text: string): string[] => { const s = scanSource(F, text); return [...s.problems, ...judgeCalls(s.calls, {})] }

  it('a label built by + or a template is refused, a literal with its comma passes', () => {
    expect(of(`transactionWhenFree('writer.save', fn)`)).toEqual([])
    expect(of(`transactionWhenFree('writer.save' + suffix, fn)`)).toEqual([`${F}:1 transactionWhenFree('writer.save' + suffix, ...) builds its label: pass a literal, transactionWhenFree('area.what', ...)`])
    expect(of('transactionWhenFree(`writer.${id}`, fn)')).toHaveLength(1)
  })

  it('a call with type arguments is read as any other call', () => {
    expect(of(`const rows = transactionWhenFree<Row[]>(name, (db) => db.prepare('SELECT 1').all())`)).toEqual([
      `${F}:1 transactionWhenFree(name, ...) needs a literal label first: transactionWhenFree('area.what', ...)`,
    ])
    expect(of(`runLockedSessionRowJob<{ ids: string[] }>('writer.job', fn)`)).toEqual([])
  })

  it('enterCallLabel is refused anywhere but session-db', () => {
    expect(of(`const outer = enterCallLabel('writer.direct')`)).toEqual([`${F}:1 enterCallLabel('writer.direct') outside session-db's labelled section: give the section a label through transactionWhenFree`])
  })

  it('an import under another name, and the name used as a value, are refused', () => {
    expect(of(`import { transactionWhenFree as tx } from './session-db.js'\ntx(label, fn)`)).toEqual([
      `${F}:1 transactionWhenFree taken as tx: the scan reads calls by name, use the name`,
    ])
    expect(of(`const tx = transactionWhenFree\ntx(made, fn)`)).toEqual([`${F}:1 transactionWhenFree used as a value (a variable, .call, .bind or a callback): call it by name with a literal label`])
    expect(of(`transactionWhenFree.call(null, made, fn)`)).toHaveLength(1)
    expect(of(`const bound = runLockedSessionRowJob.bind(null, made)`)).toHaveLength(1)
    expect(of(`const { runLockedSessionRowJob: job } = await import('./session-tracker.js')`)).toEqual([
      `${F}:1 runLockedSessionRowJob taken as job: the scan reads calls by name, use the name`,
    ])
    expect(of(`import { transactionWhenFree } from './session-db.js'\nexport { runLockedSessionRowJob } from './session-tracker.js'`)).toEqual([])
    expect(of(`const { runLockedSessionRowJob } = await import('./session-tracker.js')\nawait runLockedSessionRowJob('writer.job', fn)`)).toEqual([])
  })

  it('a wrapper that passes its label on must be in NAMES, or its callers would go unread', () => {
    const wrapper = 'export function writeWhenFree(label: string, fn: () => void) {\n  return transactionWhenFree(label, fn)\n}'
    // Counted in PASS_ON alone (what the count's own message asks for) is not enough.
    expect(judgeCalls(scanSource(F, wrapper).calls, { [F]: 1 })).toEqual([
      `${F}:2 transactionWhenFree(label, ...) passes on the label writeWhenFree takes: add writeWhenFree to NAMES, so its callers are read`,
    ])
    // A pass-on in no named function is refused too; one in a function of NAMES passes.
    expect(judgeCalls(scanSource(F, 'export const jobs = { run: (label: string) => transactionWhenFree(label, fn) }').calls, { [F]: 1 })).toHaveLength(1)
    expect(judgeCalls(scanSource(F, 'export async function runLockedSessionRowJob(label: string, fn: () => void) {\n  return withWriteLock(async () => transactionWhenFree(label, fn))\n}').calls, { [F]: 1 })).toEqual([])
  })

  it('a call through a namespace is read as a call', () => {
    expect(of(`await sessionDb.transactionWhenFree(made, fn)`)).toEqual([`${F}:1 transactionWhenFree(made, ...) needs a literal label first: transactionWhenFree('area.what', ...)`])
  })

  it('a name in a comment or a string is no call', () => {
    expect(of(`// transactionWhenFree(fn)\nthrow new Error('session-db: transactionWhenFree() called before the store opened')\nconst re = /transactionWhenFree\\(/`)).toEqual([])
  })

  it('a file not yet added to git is read', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'label-ratchet-'))
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo })
      fs.mkdirSync(path.join(repo, 'src'))
      fs.writeFileSync(path.join(repo, 'src', 'new-writer.ts'), 'export const go = () => transactionWhenFree(made, fn)\n')
      expect(scanTree(repo).calls).toEqual([{ file: 'src/new-writer.ts', line: 1, fn: 'transactionWhenFree', arg: 'made' }])
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe('a session write section in the blocking-call ledger', () => {
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    sessionDb.closeDb()
    _resetSessionTrackerForTesting()
    sessionDb._setSessionLockBudgetForTesting(null)
    _resetBlockingCallsForTesting()
  })
  afterEach(() => {
    _resetBlockingCallsForTesting()
    _setLoopSqliteBudgetForTesting(null)
    sessionDb.closeDb()
    sessionDb._setSessionLockBudgetForTesting(null)
    vi.restoreAllMocks()
  })

  const write = (title: string) => (h: DatabaseType) => {
    h.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run(title, SID)
  }

  it('a session write names the label its caller gave and the sessions store, on the free path and after a wait for the lock', async () => {
    await createSessionRecord(SID, '', 'proj', undefined, { title: 'before' })
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    const from = performance.now()
    const free = sessionDb.transactionWhenFree('test.free-write', write('free'))
    expect(free).not.toBeInstanceOf(Promise)
    const holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
    const waited = sessionDb.transactionWhenFree('test.waited-write', write('waited'))
    expect(waited).toBeInstanceOf(Promise)
    await holder.release()
    await waited
    const calls = blockingCallsWithin(from, performance.now(), 100)!.calls
    const of = (label: string) => calls.filter((c) => c.label === label).map((c) => c.what)
    // The transaction, its statement and its COMMIT: every call of the section carries its label.
    for (const label of ['test.free-write', 'test.waited-write']) {
      expect(of(label)).toEqual(expect.arrayContaining(['transaction', 'COMMIT']))
      expect(of(label).some((w) => w.startsWith('UPDATE sessions SET title'))).toBe(true)
    }
    expect(new Set(calls.filter((c) => c.label?.startsWith('test.')).map((c) => c.store))).toEqual(new Set([path.basename(sessionDb.SESSION_DB_PATH)]))
  }, 30_000)

  // The labelled section is a frame of its own (its `return run()` is inside a try): left out, the
  // sites read the caller as they did before the label, and the 10 minute tally keys on it.
  function writeFromANamedCaller(): void {
    const done = sessionDb.transactionWhenFree('test.named-caller', write('named'))
    expect(done).not.toBeInstanceOf(Promise)
  }

  it('the caller sites and the loop budget\'s keys leave the labelled section out, and the tally row carries the label', async () => {
    await createSessionRecord(SID, '', 'proj', undefined, { title: 'before' })
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    _setLoopSqliteBudgetForTesting({ ms: 0 })
    takeLoopSqliteOverBudget()
    const from = performance.now()
    writeFromANamedCaller()
    const calls = blockingCallsWithin(from, performance.now(), 100)!.calls.filter((c) => c.label === 'test.named-caller')
    const site = (what: string) => calls.find((c) => c.what === what)?.site ?? ''
    expect(calls.map((c) => c.site ?? '').filter((s) => /inLabelledSection|labelled /.test(s))).toEqual([])
    expect(site('BEGIN IMMEDIATE')).toMatch(/^writeFromANamedCaller session-write-labels\.test\.ts:\d+/)
    expect(site('transaction')).toMatch(/^runLocked session-db\.ts:\d+ < writeFromANamedCaller session-write-labels\.test\.ts:\d+/)
    const rows = takeLoopSqliteOverBudget()
    expect(rows.filter((r) => /inLabelledSection|labelled /.test(r.site))).toEqual([])
    expect(rows.find((r) => r.site === 'runLocked session-db.ts')).toMatchObject({ label: 'test.named-caller' })
  }, 30_000)

  it('the label is cleared after a section that throws, and is not set while a section waits for the lock', async () => {
    await createSessionRecord(SID, '', 'proj', undefined, { title: 'before' })
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    const other = Database(':memory:')
    const read = (n: number) => other.prepare(`SELECT ${n}`).get()
    const labelOf = (from: number, what: string) => blockingCallsWithin(from, performance.now(), 100)?.calls.find((c) => c.what === what)?.label ?? null
    try {
      let from = performance.now()
      expect(() => sessionDb.transactionWhenFree('test.throwing-section', () => { throw new Error('the section failed') })).toThrow('the section failed')
      read(1)
      expect(labelOf(from, 'SELECT 1')).toBeNull()

      const holder = await holdWriteLock(sessionDb.SESSION_DB_PATH)
      const waited = sessionDb.transactionWhenFree('test.waiting-section', write('waited'))
      expect(waited).toBeInstanceOf(Promise)
      // Other code runs while the section waits: none of it is the section's.
      from = performance.now()
      await new Promise<void>((resolve) => setImmediate(resolve))
      read(2)
      expect(labelOf(from, 'SELECT 2')).toBeNull()
      await holder.release()
      await waited
      read(3)
      expect(labelOf(from, 'SELECT 3')).toBeNull()
      expect(blockingCallsWithin(from, performance.now(), 100)!.calls.some((c) => c.label === 'test.waiting-section' && c.what === 'COMMIT')).toBe(true)
    } finally {
      other.close()
    }
  }, 30_000)

  it('a caller built before the label (no type check) still writes, under the label unlabelled, said once', async () => {
    await createSessionRecord(SID, '', 'proj', undefined, { title: 'before' })
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    const warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
    const oldShape = sessionDb.transactionWhenFree as unknown as <T>(fn: (db: DatabaseType) => T) => T | Promise<T>
    const oldJob = runLockedSessionRowJob as unknown as <T extends { ids: readonly string[] }>(fn: (db: DatabaseType) => T) => Promise<T>
    const from = performance.now()
    expect(oldShape((h) => { write('old shape')(h); return 7 })).toBe(7)
    expect((await getSessionByClaudeId(SID))?.title).toBe('old shape')
    await expect(oldJob((h) => { write('old job')(h); return { ids: [SID] } })).resolves.toEqual({ ids: [SID] })
    expect((await getSessionByClaudeId(SID))?.title).toBe('old job')
    const commits = blockingCallsWithin(from, performance.now(), 100)!.calls.filter((c) => c.what === 'COMMIT')
    expect(new Set(commits.map((c) => c.label))).toEqual(new Set([sessionDb.UNLABELLED_SECTION]))
    expect(commits.reduce((n, c) => n + c.n, 0)).toBe(2)
    expect(warn.mock.calls.filter((c) => c[0] === 'session-db: a write section was called without its label')).toHaveLength(1)
  }, 30_000)
})

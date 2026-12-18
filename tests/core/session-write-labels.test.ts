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
 * per file): a new wrapper that takes a label goes in PASS_ON and in NAMES, or its callers go unscanned.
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

/** A label: lowercase words joined by dots and dashes, short enough for a log field. */
const LABEL = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/
const LABEL_MAX = 48

/** The functions whose first argument is a section's label. session-db's whenFree is its own (other files have functions of that name). */
const NAMES = ['transactionWhenFree', 'runLockedSessionRowJob', 'enterCallLabel']
const SESSION_DB = 'src/core/session-db.ts'
/** The one place enterCallLabel is called: session-db's labelled section, with the label it was given. */
const ENTER_ALLOWED = new Set([SESSION_DB])

/** The calls whose first argument is the label the enclosing function was given, per file. */
const PASS_ON: Record<string, number> = {
  // transactionWhenFree -> whenFree (the own-row path and the plain one), inLabelledSection -> enterCallLabel.
  [SESSION_DB]: 3,
  // runLockedSessionRowJob -> transactionWhenFree.
  'src/core/session-tracker.ts': 1,
}

interface Call { file: string; line: number; fn: string; arg: string }
interface Scan { calls: Call[]; problems: string[] }

/**
 * The text with its comments and the insides of its strings, templates and regex literals turned
 * to spaces, line breaks kept: the same length, so an offset reads the same in both.
 */
function blankCode(text: string): string {
  const out = text.split('')
  let i = 0
  const blankTo = (end: number): void => { for (let k = i; k < end && k < out.length; k++) if (out[k] !== '\n') out[k] = ' '; i = end }
  // Whether a `/` here starts a regex literal: after an operator, an opening bracket, a keyword or the start.
  const regexCanStart = (): boolean => {
    let k = i - 1
    while (k >= 0 && /\s/.test(text[k]!)) k--
    if (k < 0) return true
    if (/[(,=:[!&|?{};+\-*%<>~^]/.test(text[k]!)) return true
    const word = /\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/.exec(text.slice(Math.max(0, k - 10), k + 1))
    return word !== null
  }
  while (i < text.length) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '/' && next === '/') { const end = text.indexOf('\n', i); blankTo(end < 0 ? text.length : end); continue }
    if (c === '/' && next === '*') { const end = text.indexOf('*/', i + 2); blankTo(end < 0 ? text.length : end + 2); continue }
    if (c === "'" || c === '"' || c === '`') {
      let k = i + 1
      while (k < text.length && text[k] !== c) { if (text[k] === '\\') k++; if (c !== '`' && text[k] === '\n') break; k++ }
      // The quotes stay: a literal reads as one, its inside blanked.
      i += 1
      blankTo(k)
      i = k + 1
      continue
    }
    if (c === '/' && regexCanStart()) {
      let k = i + 1
      let inClass = false
      while (k < text.length && text[k] !== '\n') {
        if (text[k] === '\\') { k += 2; continue }
        if (text[k] === '[') inClass = true
        else if (text[k] === ']') inClass = false
        else if (text[k] === '/' && !inClass) break
        k++
      }
      if (text[k] === '/') { i += 1; blankTo(k); i = k + 1; continue }
    }
    i++
  }
  return out.join('')
}

/** One file's label calls and what is wrong with them (see the file's header). */
function scanSource(file: string, text: string): Scan {
  const code = blankCode(text)
  const calls: Call[] = []
  const problems: string[] = []
  const lineOf = (at: number): number => code.slice(0, at).split('\n').length
  const names = file === SESSION_DB ? [...NAMES, 'whenFree'] : NAMES
  // Import and export lists, and a dynamic import's destructuring (`const { name } = await import(...)`),
  // bind the names; a name taken under another one is a use the scan cannot follow.
  const lists: Array<[number, number]> = []
  for (const m of code.matchAll(/\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*(?:from\b)?|\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    lists.push([m.index!, m.index! + m[0].length])
    for (const alias of (m[1] ?? m[2]!).matchAll(new RegExp(`\\b(${names.join('|')})\\s*(?:\\bas\\s+|:\\s*)(\\w+)`, 'g'))) {
      problems.push(`${file}:${lineOf(m.index!)} ${alias[1]} taken as ${alias[2]}: the scan reads calls by name, use the name`)
    }
  }
  for (const hit of code.matchAll(new RegExp(`(?<![\\w$])(${names.join('|')})\\b`, 'g'))) {
    const at = hit.index!
    if (lists.some(([a, b]) => at >= a && at < b)) continue
    const fn = hit[1]!
    // The definitions.
    if (/\bfunction\s*$/.test(code.slice(Math.max(0, at - 30), at))) continue
    const call = /^\s*(?:<[^>()]*(?:<[^>()]*>[^>()]*)*>)?\s*\(/.exec(code.slice(at + fn.length))
    const line = lineOf(at)
    if (!call) {
      problems.push(`${file}:${line} ${fn} used as a value (a variable, .call, .bind or a callback): call it by name with a literal label`)
      continue
    }
    const argAt = at + fn.length + call[0].length
    const literal = /^\s*('[^'\n]*')\s*,/.exec(text.slice(argAt))
    const name = /^\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(text.slice(argAt))
    const arg = literal?.[1] ?? name?.[1] ?? text.slice(argAt).split(/[,)\n]/)[0]!.trim()
    if (fn === 'enterCallLabel' && !ENTER_ALLOWED.has(file)) {
      problems.push(`${file}:${line} enterCallLabel(${arg}) outside session-db's labelled section: give the section a label through transactionWhenFree`)
      continue
    }
    if (!literal && !name) {
      problems.push(`${file}:${line} ${fn}(${arg}, ...) builds its label: pass a literal, ${fn}('area.what', ...)`)
      continue
    }
    calls.push({ file, line, fn, arg })
  }
  return { calls, problems }
}

/** The labels of all the calls: form, length, unique, and the pass-ons per file. */
function judgeCalls(calls: Call[], passOn: Record<string, number>): string[] {
  const problems: string[] = []
  const literal = calls.filter((c) => c.arg.startsWith("'"))
  const passed = calls.filter((c) => !c.arg.startsWith("'"))
  for (const c of literal) {
    const label = c.arg.slice(1, -1)
    if (!LABEL.test(label) || label.length > LABEL_MAX) problems.push(`${c.file}:${c.line} ${c.arg} is not a label ('area.what', at most ${LABEL_MAX})`)
  }
  for (const c of passed) if (c.arg !== 'label') problems.push(`${c.file}:${c.line} ${c.fn}(${c.arg}, ...) needs a literal label first: ${c.fn}('area.what', ...)`)
  const counts: Record<string, number> = {}
  for (const c of passed) if (c.arg === 'label') counts[c.file] = (counts[c.file] ?? 0) + 1
  for (const file of new Set([...Object.keys(counts), ...Object.keys(passOn)])) {
    if ((counts[file] ?? 0) !== (passOn[file] ?? 0)) problems.push(`${file}: ${counts[file] ?? 0} calls pass a label on, PASS_ON says ${passOn[file] ?? 0}`)
  }
  const seen = new Map<string, string>()
  for (const c of literal) {
    const at = `${c.file}:${c.line}`
    if (seen.has(c.arg)) problems.push(`${c.arg} at ${seen.get(c.arg)} and ${at}`)
    else seen.set(c.arg, at)
  }
  return problems
}

/** Every file under `root`/src that names one of the functions, tracked or not, scanned. */
function scanTree(root: string): Scan {
  let out = ''
  try {
    out = execFileSync('git', ['grep', '-l', '--untracked', '-E', `\\b(${NAMES.join('|')})\\b`, '--', 'src'], { cwd: root, encoding: 'utf8' })
  } catch (err) {
    // git grep exits 1 when nothing matches.
    if ((err as { status?: number }).status !== 1) throw err
  }
  const all: Scan = { calls: [], problems: [] }
  for (const file of out.split('\n').filter(Boolean)) {
    const s = scanSource(file, fs.readFileSync(path.join(root, file), 'utf8'))
    all.calls.push(...s.calls)
    all.problems.push(...s.problems)
  }
  return all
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

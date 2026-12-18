/**
 * Every session write section names itself: each call of session-db's transactionWhenFree, of
 * session-tracker's runLockedSessionRowJob and of session-db's own whenFree passes a short label
 * as a string literal, unique across src/. The blocking-call ledger keeps that label on every call
 * the section makes (src/core/blocking-calls.ts), so a stall line names the writer even where the
 * stack cannot: bun drops the frame of a call in tail position, and these sections are reached
 * through `return transactionWhenFree(...)` and `return runLocked(...)`, so a slow session
 * transaction read `runLocked < (anonymous)` and named no caller.
 *
 * A new call without a literal label fails the ratchet here. The only calls that pass a label on
 * are the two functions that take one themselves (PASS_ON). The section's calls carrying the label,
 * on the free path and after a wait for the lock, run against a real store in a temp home.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-write-labels'))

import { WALNUT_HOME } from '../../src/constants.js'
import type { Database as DatabaseType } from '../../src/lib/sqlite.js'
import { blockingCallsWithin, installBlockingCallTiming, _resetBlockingCallsForTesting, _setBlockingThresholdsForTesting } from '../../src/core/blocking-calls.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import * as sessionDb from '../../src/core/session-db.js'

const SID = '33333333-3333-4333-8333-333333333333'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

/** A label: lowercase words joined by dots and dashes, short enough for a log field. */
const LABEL = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/
const LABEL_MAX = 48

/** The calls whose first argument is the label the enclosing function was given, per file. */
const PASS_ON: Record<string, number> = {
  // transactionWhenFree -> whenFree (twice), whenFree -> waitForLockThenRun's runLocked is not a scanned call.
  'src/core/session-db.ts': 2,
  // runLockedSessionRowJob -> transactionWhenFree.
  'src/core/session-tracker.ts': 1,
}

interface Call { file: string; line: number; fn: string; arg: string }

function calls(): Call[] {
  const out = execFileSync('git', ['grep', '-n', '-E', '\\b(transactionWhenFree|runLockedSessionRowJob|whenFree)\\(', '--', 'src'], { cwd: repoRoot, encoding: 'utf8' })
  const found: Call[] = []
  for (const row of out.split('\n')) {
    const m = /^([^:]+):(\d+):(.*)$/.exec(row)
    if (!m) continue
    const [, file, line, text] = m
    // session-db's whenFree is its own; other files have functions of that name (the search writer's).
    const re = file === 'src/core/session-db.ts' ? /\b(transactionWhenFree|runLockedSessionRowJob|whenFree)\(/g : /\b(transactionWhenFree|runLockedSessionRowJob)\(/g
    for (const hit of text.matchAll(re)) {
      const before = text.slice(0, hit.index)
      // The definitions, and the words in comments.
      if (/\bfunction\s*$/.test(before) || /^\s*(?:\*|\/\/)/.test(text) || /\/\/.*$/.test(before)) continue
      // A name in a message (`transactionWhenFree() called before ...`) is no call.
      if (text.slice((hit.index ?? 0) + hit[0].length).startsWith(')')) continue
      // The rest of the call's text, its first argument up to the first comma or close.
      const src = fs.readFileSync(path.join(repoRoot, file), 'utf8').split('\n').slice(Number(line) - 1).join('\n')
      const at = src.indexOf(hit[0], before.length) + hit[0].length
      const arg = /^\s*('[^']*'|[^,)]*)/.exec(src.slice(at))?.[1]?.trim() ?? ''
      found.push({ file, line: Number(line), fn: hit[1], arg })
    }
  }
  return found
}

describe('session write labels', () => {
  const all = calls()

  it('finds the write sections (the scan reads the calls it should)', () => {
    expect(all.filter((c) => c.fn === 'transactionWhenFree').length).toBeGreaterThanOrEqual(15)
    expect(all.filter((c) => c.fn === 'runLockedSessionRowJob').length).toBeGreaterThanOrEqual(4)
  })

  it('every call passes a literal label, short, in the label form, unique across src/', () => {
    const literal = all.filter((c) => c.arg.startsWith("'"))
    const passed = all.filter((c) => !c.arg.startsWith("'"))
    const bad = literal.map((c) => ({ ...c, label: c.arg.slice(1, -1) })).filter((c) => !LABEL.test(c.label) || c.label.length > LABEL_MAX)
    expect(bad.map((c) => `${c.file}:${c.line} ${c.arg}`)).toEqual([])
    const unlabelled = passed.filter((c) => c.arg !== 'label')
    expect(unlabelled.map((c) => `${c.file}:${c.line} ${c.fn}(${c.arg}, ...) needs a literal label first: ${c.fn}('area.what', ...)`)).toEqual([])
    const passOn: Record<string, number> = {}
    for (const c of passed) passOn[c.file] = (passOn[c.file] ?? 0) + 1
    expect(passOn).toEqual(PASS_ON)
    const seen = new Map<string, string>()
    const twice: string[] = []
    for (const c of literal) {
      const at = `${c.file}:${c.line}`
      if (seen.has(c.arg)) twice.push(`${c.arg} at ${seen.get(c.arg)} and ${at}`)
      else seen.set(c.arg, at)
    }
    expect(twice).toEqual([])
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
    sessionDb.closeDb()
    sessionDb._setSessionLockBudgetForTesting(null)
  })

  /** Another process takes the session store's write lock and keeps it until `release()`. */
  async function holdWriteLock(): Promise<{ release: () => Promise<void> }> {
    const holder = spawn(process.execPath, ['-e', `
      const { Database } = require('bun:sqlite')
      const db = new Database(${JSON.stringify(sessionDb.SESSION_DB_PATH)})
      db.exec('PRAGMA busy_timeout = 5000')
      db.exec('BEGIN IMMEDIATE'); db.exec("UPDATE sessions SET title = title WHERE claude_session_id = 'none'")
      console.log('locked')
      process.stdin.once('data', () => { db.exec('COMMIT'); db.close(); process.exit(0) })
    `], { stdio: ['pipe', 'pipe', 'inherit'] })
    await new Promise<void>((resolve, reject) => {
      holder.stdout!.on('data', (d) => { if (String(d).includes('locked')) resolve() })
      holder.once('exit', (code) => reject(new Error(`the lock holder exited with code ${code} before it held the lock`)))
    })
    const exited = new Promise<void>((resolve) => holder.once('exit', () => resolve()))
    return { release: async () => { holder.stdin!.end('go\n'); await exited } }
  }

  it('a session write names the label its caller gave and the sessions store, on the free path and after a wait for the lock', async () => {
    await createSessionRecord(SID, '', 'proj', undefined, { title: 'before' })
    installBlockingCallTiming()
    _setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })
    const write = (title: string) => (h: DatabaseType) => {
      h.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run(title, SID)
    }
    const from = performance.now()
    const free = sessionDb.transactionWhenFree('test.free-write', write('free'))
    expect(free).not.toBeInstanceOf(Promise)
    const holder = await holdWriteLock()
    const waited = sessionDb.transactionWhenFree('test.waited-write', write('waited'))
    expect(waited).toBeInstanceOf(Promise)
    await new Promise((r) => setTimeout(r, 50))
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
})

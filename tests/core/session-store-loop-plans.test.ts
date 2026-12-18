/**
 * No statement the session store's own connection runs on the loop thread, as the store opens and
 * its maintenance passes run, reads every row of the sessions table, but the ones ALLOWED names with
 * their reason. Every statement that names the table is judged: a read (FROM, JOIN), a change
 * (UPDATE, DELETE FROM) and an INSERT that selects.
 *
 * tests/core/session-store-loop-scans.test.ts judges the SQL literals of the store's readers, but
 * leaves session-db.ts out: it builds its statements from parts. This one judges what that connection
 * really runs: every prepare() and every exec() on a connection to sessions.sqlite on this thread is
 * recorded (an exec of several statements split into each), and each statement's plan is asked of
 * SQLite on the store's schema, every late index built, with the same rule
 * (tests/helpers/sessions-plan.ts). A schema statement (CREATE, ALTER, DROP, a PRAGMA) has no plan
 * and is not judged: the late indexes that read a table with rows are built on a worker
 * (src/lib/sqlite-late-index.ts). The member that made it: the prompt strip's batch,
 * `rowid > ? AND instr(payload, ...) LIMIT 25`, a SEARCH by its plan that read every payload of a
 * stripped store looking for 25 rows to move, under the session write lock, at each leader's store
 * open; its rows are read off the loop now (promptPassRowidsOffLoop) and taken by rowid.
 *
 * Driven: the store's first open (no late index yet) and a later one (every late index built), each
 * write of the tracker under the session write lock (a create, an update, a conditional one, a batch,
 * a rename, a delete), its reads by key and by task, the refs fill over rows a build before the split
 * wrote (their column unset), the prompt job with its gate open (the strip, the sweep of a deleted
 * session's prompt rows), the strip again on the stripped store, and the down migration. The first
 * test asserts each of those paths ran its statements. A new statement on any of these paths that
 * reads every row fails here. ALLOWED may only shrink: an entry whose statement is no longer run
 * fails too, and its count is pinned. Not driven: the store cache's load, the copy paths, a host
 * replica's store (tests/core/loop-sqlite-budget.test.ts holds them to the clock).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-store-loop-plans'))

import { WALNUT_HOME } from '../../src/constants.js'
import Database from '../../src/lib/sqlite.js'
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js'
import { closeDb, getDb, keepPromptTextsInPayload, PROMPT_TEXT_REFS_COLUMN } from '../../src/core/session-db.js'
import { runPromptJob, runPromptPass } from '../../src/core/session-prompt-jobs.js'
import {
  _resetSessionTrackerForTesting, batchUpdateSessionRecords, createSessionRecord, deleteSessionRecords, getSessionByClaudeId, getSessionsForTask,
  renameSessionId, updateSessionRecord, updateSessionRecordConditionally,
} from '../../src/core/session-tracker.js'
import { NAMES_SESSIONS, partialIndexesOf, planOf, readsWholeTable } from '../helpers/sessions-plan.js'

/**
 * Whole-table statements on sessions the store's connection may run on the loop, by the start of
 * their SQL (spaces collapsed): why each may stay. Do not add one, but for the commit that first
 * drives a path, which names what it finds there, each with its reason.
 */
const ALLOWED: Record<string, string> = {
  // session-db.ts ensureSessionStatusColumns: with the backfill's partial index (a late index) built,
  // statusBackfillNeeded reads the index and neither UPDATE runs; without it (a fresh store, or the
  // first open after the columns came) both read every row in the open's transaction.
  'UPDATE sessions SET status_revision = 1 WHERE status_revision IS NULL OR status_revision < 1':
    'the status backfill of an open before its late index is built: once per store',
  'UPDATE sessions SET status_updated_at = COALESCE(':
    'the status backfill of an open before its late index is built: once per store',
}
/** ALLOWED's size: lower it with an entry that goes, never raise it. */
const ALLOWED_MAX = 2

/** The SQL as the list keys it: spaces collapsed, a list of placeholders as one. */
const shape = (sql: string) => sql.replace(/\s+/g, ' ').trim().replace(/\?(?:, \?)+/g, '?, ...')

/** The statements of an exec's source, split at each `;` outside a string, a comment and a trigger's body. */
function statementsOf(source: string): string[] {
  const out: string[] = []
  let start = 0
  let inTrigger = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (c === '\'' || c === '"' || c === '`') { const e = source.indexOf(c, i + 1); i = e < 0 ? source.length : e; continue }
    if (source.startsWith('--', i)) { const e = source.indexOf('\n', i); i = e < 0 ? source.length : e; continue }
    if (source.startsWith('/*', i)) { const e = source.indexOf('*/', i + 2); i = e < 0 ? source.length : e + 1; continue }
    if (c !== ';') continue
    const text = source.slice(start, i)
    if (!inTrigger && /^\s*CREATE\s+(?:TEMP\w*\s+)?TRIGGER\b/i.test(text)) inTrigger = true
    if (inTrigger && !/\bEND\s*$/i.test(text)) continue
    out.push(text.trim())
    start = i + 1
    inTrigger = false
  }
  const rest = source.slice(start).trim()
  if (rest) out.push(rest)
  // Each statement without the comments in front of it, so its first word says what it is.
  return out.map((s) => s.replace(/^(?:\s*(?:--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/))+\s*/, '')).filter((s) => s !== '')
}

/** A statement with a plan that names the sessions table (a schema statement has none). */
const judged = (sql: string) => /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) && NAMES_SESSIONS.test(sql)

/** Where the recorder writes: every statement run on a connection to sessions.sqlite on this thread, by its shape (once each), as run. */
let into: Map<string, string> | null = null
const recorded = new Map<string, string>()
const record = (self: { name?: string }, sql: string) => {
  if (into && String(self.name ?? '').endsWith('sessions.sqlite') && !/^\s*EXPLAIN\b/i.test(sql)) for (const s of statementsOf(sql)) into.set(shape(s), s)
}
/** Runs `fn` with the recorder off: the test's own setup of rows is no statement of the store's. */
async function unrecorded<T>(fn: () => T | Promise<T>): Promise<T> {
  const was = into
  into = null
  try { return await fn() } finally { into = was }
}

const PROMPT = 'spawn prompt line\n'.repeat(400)
const PERSONA = 'persona line\n'.repeat(300)
let probe: ReturnType<typeof Database> | null = null

beforeAll(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  // Every connection of this thread is one class: its prepare and exec record what they are asked for.
  probe = Database(':memory:')
  const proto = Object.getPrototypeOf(probe) as { prepare: (sql: string) => unknown; exec: (sql: string) => unknown }
  const prepare = proto.prepare
  const exec = proto.exec
  vi.spyOn(proto, 'prepare').mockImplementation(function (this: { name?: string }, sql: string) {
    record(this, sql)
    return prepare.call(this, sql)
  })
  vi.spyOn(proto, 'exec').mockImplementation(function (this: { name?: string }, sql: string) {
    record(this, sql)
    return exec.call(this, sql)
  })
  into = recorded
  // Rows a build before the split wrote: their texts in the payload, for the strip to move.
  keepPromptTextsInPayload()
  for (let i = 0; i < 40; i++) {
    await createSessionRecord(`plans-${i}`, `task-${i}`, 'proj', `/w/${i}`, {
      ...(i % 2 === 0 ? { appliedAppendSystemPrompt: `${PROMPT}${i}` } : {}),
      ...(i % 3 === 0 ? { profile: { systemPrompt: `${PERSONA}${i}` } } : {}),
    })
  }
  await unrecorded(() => buildLateIndexesNow())
  // The tracker's writes, each in its locked section, and its reads by key and by task.
  await updateSessionRecord('plans-1', { process_status: 'running', activity: 'working' })
  await updateSessionRecordConditionally('plans-2', { process_status: 'idle' }, (r) => r.process_status !== 'idle')
  await batchUpdateSessionRecords(['plans-3', 'plans-4', 'plans-5'], { activity: 'Checking the health of the session' })
  await renameSessionId('plans-6', 'plans-6-renamed', { title: 'renamed' })
  await deleteSessionRecords(new Set(['plans-7', 'plans-8']), 'test: plans')
  await getSessionByClaudeId('plans-9')
  await getSessionsForTask('task-10')
  await unrecorded(() => {
    const db = getDb()!
    // Rows a build before the split wrote since: their column unset, for the refs fill.
    db.prepare(`UPDATE sessions SET ${PROMPT_TEXT_REFS_COLUMN} = NULL WHERE claude_session_id IN ('plans-10', 'plans-11', 'plans-12')`).run()
    // The prompt row of a session another process deleted: the sweep's.
    db.prepare("INSERT INTO session_prompts (claude_session_id, field, body, sha256, updated_at) VALUES ('plans-gone', 'appliedAppendSystemPrompt', 'gone', 'x', '2026-12-18T00:00:00.000Z')").run()
  })
  const fill = await runPromptPass('refs')
  expect(fill.rows, 'the refs fill moved the unset rows').toBe(3)
  const job = await runPromptJob({ gate: async () => ({ open: true, reason: 'test: open' }), version: '9.9.9' })
  expect(job.strip?.rows, 'the strip moved rows').toBeGreaterThan(0)
  expect(job.strip?.swept, 'the sweep removed the deleted session\'s prompt row').toBe(1)
  // The leader's next open of the stripped store: the Mac's case, no row to move.
  await runPromptPass('strip')
  await runPromptPass('unsplit')
  // A later open: every late index there, as at each start of a store in use.
  closeDb()
  await getSessionByClaudeId('plans-9')
  await updateSessionRecord('plans-1', { activity: 'working again' })
  into = null
}, 60_000)

afterAll(() => {
  vi.restoreAllMocks()
  probe?.close()
  closeDb()
  _resetSessionTrackerForTesting()
})

/** The shapes of the recorded statements on sessions that read the whole table, by their plan. */
function wholeTableReads(list: ReadonlyMap<string, string>): string[] {
  const db = getDb()!
  const partial = partialIndexesOf(db)
  return [...list].filter(([, sql]) => judged(sql) && readsWholeTable(sql, planOf(db, sql), partial)).map(([key]) => key)
}

describe('the session store\'s own statements on the loop thread', () => {
  it('records what the open, the writes and the prompt passes run', () => {
    const list = [...recorded.keys()]
    console.info(['Statements run on sessions.sqlite:', ...list.map((s) => `  ${s.slice(0, 160)}`)].join('\n'))
    const ran = (re: RegExp) => list.some((s) => re.test(s))
    // The strip moved rows by their rowids, and the unsplit gave them back.
    expect(ran(/^SELECT rowid AS rid, \* FROM sessions WHERE rowid IN \(/), 'the strip and unsplit batch').toBe(true)
    expect(ran(/^UPDATE sessions SET payload = \?/), 'their row write').toBe(true)
    // The refs fill's batch and its write.
    expect(ran(/^SELECT rid, claude_session_id, has_profile, .* FROM sessions WHERE rowid IN \(/), 'the refs fill batch').toBe(true)
    expect(ran(/^UPDATE sessions SET prompt_text_refs = \? WHERE claude_session_id = \?/), 'the refs fill write').toBe(true)
    // The sweep of a deleted session's prompt rows.
    expect(ran(/^DELETE FROM session_prompts WHERE claude_session_id = \? AND NOT EXISTS \(SELECT 1 FROM sessions/), 'the sweep').toBe(true)
    // Both opens: the backfill without its late index, and its index read with it.
    expect(ran(/^UPDATE sessions SET status_revision = 1/), 'the first open\'s backfill').toBe(true)
    expect(ran(/^SELECT 1 FROM sessions INDEXED BY sessions_status_backfill_rows/), 'the later open\'s backfill check').toBe(true)
    // exec() is recorded too.
    expect(ran(/^CREATE TABLE IF NOT EXISTS sessions\b/), 'the schema, run through exec').toBe(true)
  })

  it('none reads the whole sessions table but ALLOWED\'s', () => {
    const db = getDb()!
    const whole = wholeTableReads(recorded)
    const unnamed = whole.filter((sql) => !Object.keys(ALLOWED).some((k) => sql.startsWith(k)))
    expect(unnamed.map((key) => `${key}\n  plan: ${planOf(db, recorded.get(key)!)}`), 'whole-table statements on sessions on the loop thread').toEqual([])
    const left = Object.keys(ALLOWED).filter((k) => !whole.some((sql) => sql.startsWith(k)))
    expect(left, 'ALLOWED names a statement that is no longer a whole-table read run here: remove it').toEqual([])
    expect(Object.keys(ALLOWED).length).toBeLessThanOrEqual(ALLOWED_MAX)
  })

  it('catches each kind of whole-table statement run on the store\'s connection', () => {
    const injected = new Map<string, string>()
    const db = getDb()!
    into = injected
    try {
      // Not the cached statements of the passes: new text, so the connection prepares it here.
      db.prepare("SELECT rowid AS rid, * FROM sessions WHERE rowid > ? AND (instr(payload, 'ystemPrompt\":\"') > 0) ORDER BY rowid LIMIT ? /* injected 1 */")
      db.prepare("SELECT * FROM sessions WHERE cwd LIKE ? ESCAPE '\\' /* injected 2 */")
      db.prepare('SELECT rowid FROM sessions WHERE rowid > ? ORDER BY rowid /* injected 3 */')
      db.prepare("SELECT * FROM sessions WHERE last_active_at > ? AND instr(payload, 'x') > 0 ORDER BY last_active_at LIMIT 25 /* injected 4 */")
      db.prepare('UPDATE sessions SET title = ? WHERE cwd = ? /* injected 5 */')
      db.exec("CREATE TEMP TABLE IF NOT EXISTS plans_probe (k TEXT); DELETE FROM sessions WHERE cwd = '/nowhere' /* injected 6 */;")
      db.exec("-- a statement with a comment in front of it\nUPDATE sessions SET title = title WHERE cwd = '/nowhere' /* injected 7 */")
      // Not whole: a key lookup, a bounded cursor, a range bounded at both ends, a list of rowids.
      db.prepare('SELECT * FROM sessions WHERE claude_session_id = ? /* injected ok */')
      db.prepare('SELECT rowid FROM sessions WHERE rowid > ? ORDER BY rowid LIMIT 25 /* injected ok */')
      db.prepare('SELECT rowid FROM sessions WHERE rowid > ? AND rowid <= ? ORDER BY rowid /* injected ok */')
      db.prepare('SELECT * FROM sessions WHERE rowid IN (?, ?, ?) AND instr(payload, \'x\') > 0 /* injected ok */')
      db.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ? /* injected ok */')
    } finally { into = null }
    const whole = wholeTableReads(injected).map((s) => /injected (\w+)/.exec(s)?.[1])
    expect(whole).toEqual(['1', '2', '3', '4', '5', '6', '7'])
  })
})

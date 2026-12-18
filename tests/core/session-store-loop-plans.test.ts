/**
 * No statement the session store's own connection prepares on the loop thread, as the store opens
 * and its maintenance passes run, reads every row of the sessions table, but the ones ALLOWED names
 * with their reason.
 *
 * tests/core/session-store-loop-scans.test.ts judges the SQL literals of the store's readers, but
 * leaves session-db.ts out: it builds its statements from parts. This one judges what that connection
 * really prepares (every prepare on a connection to sessions.sqlite on this thread is recorded, and
 * each statement's plan is asked of SQLite on the store's schema, every late index built), with the
 * same rule (tests/helpers/sessions-plan.ts). The member that made it: the prompt strip's batch,
 * `rowid > ? AND instr(payload, ...) LIMIT 25`, a SEARCH by its plan that read every payload of a
 * stripped store looking for 25 rows to move, under the session write lock, at each leader's store
 * open; its rows are read off the loop now (promptPassRowidsOffLoop) and taken by rowid.
 *
 * Driven: the store's open, each write of the tracker under the session write lock (a create, an
 * update, a conditional one, a batch, a rename, a delete), its reads by key and by task, the prompt
 * job with its gate open (the refs fill, the strip, the orphan sweep), the strip again on the
 * stripped store, and the down migration. A new statement on any of these paths that reads every row
 * fails here. ALLOWED may only shrink: an entry whose statement is no longer prepared fails too, and
 * its count is pinned.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-store-loop-plans'))

import { WALNUT_HOME } from '../../src/constants.js'
import Database from '../../src/lib/sqlite.js'
import { buildLateIndexesNow } from '../../src/lib/sqlite-late-index.js'
import { closeDb, getDb, keepPromptTextsInPayload } from '../../src/core/session-db.js'
import { runPromptJob, runPromptPass } from '../../src/core/session-prompt-jobs.js'
import {
  _resetSessionTrackerForTesting, batchUpdateSessionRecords, createSessionRecord, deleteSessionRecords, getSessionByClaudeId, getSessionsForTask,
  renameSessionId, updateSessionRecord, updateSessionRecordConditionally,
} from '../../src/core/session-tracker.js'
import { planOf, readsWholeTable } from '../helpers/sessions-plan.js'

/**
 * Whole-table reads of sessions the store's connection may prepare on the loop, by the start of their
 * SQL (spaces collapsed): why each may stay. DO NOT add one.
 */
const ALLOWED: Record<string, string> = {}
/** ALLOWED's size: lower it with an entry that goes, never raise it. */
const ALLOWED_MAX = 0

/** Every statement prepared on a connection to sessions.sqlite on this thread, by its shape (once each), as prepared. */
const prepared = new Map<string, string>()
let recording = false

/** The SQL as the list keys it: spaces collapsed, a list of placeholders as one. */
const shape = (sql: string) => sql.replace(/\s+/g, ' ').trim().replace(/\?(?:, \?)+/g, '?, ...')

const PROMPT = 'spawn prompt line\n'.repeat(400)
const PERSONA = 'persona line\n'.repeat(300)

beforeAll(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true })
  // Every connection of this thread is one class: its prepare records what it is asked for.
  const proto = Object.getPrototypeOf(Database(':memory:')) as { prepare: (sql: string) => unknown }
  const prepare = proto.prepare
  vi.spyOn(proto, 'prepare').mockImplementation(function (this: { name?: string }, sql: string) {
    if (recording && String(this.name ?? '').endsWith('sessions.sqlite') && !/^\s*EXPLAIN\b/i.test(sql)) prepared.set(shape(sql), sql)
    return prepare.call(this, sql)
  })
  recording = true
  // Rows a build before the split wrote: their texts in the payload, for the strip to move.
  keepPromptTextsInPayload()
  for (let i = 0; i < 40; i++) {
    await createSessionRecord(`plans-${i}`, `task-${i}`, 'proj', `/w/${i}`, {
      ...(i % 2 === 0 ? { appliedAppendSystemPrompt: `${PROMPT}${i}` } : {}),
      ...(i % 3 === 0 ? { profile: { systemPrompt: `${PERSONA}${i}` } } : {}),
    })
  }
  await buildLateIndexesNow()
  // The tracker's writes, each in its locked section, and its reads by key and by task.
  await updateSessionRecord('plans-1', { process_status: 'running', activity: 'working' })
  await updateSessionRecordConditionally('plans-2', { process_status: 'idle' }, (r) => r.process_status !== 'idle')
  await batchUpdateSessionRecords(['plans-3', 'plans-4', 'plans-5'], { activity: 'Checking the health of the session' })
  await renameSessionId('plans-6', 'plans-6-renamed', { title: 'renamed' })
  await deleteSessionRecords(new Set(['plans-7', 'plans-8']), 'test: plans')
  await getSessionByClaudeId('plans-9')
  await getSessionsForTask('task-10')
  await runPromptJob({ gate: async () => ({ open: true, reason: 'test: open' }), version: '9.9.9' })
  // The leader's next open of the stripped store: the Mac's case, no row to move.
  await runPromptPass('strip')
  await runPromptPass('unsplit')
  recording = false
}, 60_000)

afterAll(() => {
  vi.restoreAllMocks()
  closeDb()
  _resetSessionTrackerForTesting()
})

/** The shapes of the recorded statements that read the whole sessions table, by their plan. */
function wholeTableReads(recorded: ReadonlyMap<string, string>): string[] {
  const db = getDb()!
  return [...recorded].filter(([, sql]) => /\b(?:FROM|JOIN)\s+sessions\b/.test(sql) && readsWholeTable(sql, planOf(db, sql))).map(([key]) => key)
}

describe('the session store\'s own statements on the loop thread', () => {
  it('records what the open and the prompt passes prepare', () => {
    const list = [...prepared.keys()]
    console.info(['Statements prepared on sessions.sqlite:', ...list.map((s) => `  ${s.slice(0, 160)}`)].join('\n'))
    // The passes ran: the strip moved rows by their rowids, and the unsplit gave them back.
    expect(list.some((s) => /^SELECT rowid AS rid, \* FROM sessions WHERE rowid IN \(/.test(s))).toBe(true)
    expect(list.some((s) => /^UPDATE sessions SET payload = \?/.test(s))).toBe(true)
  })

  it('none reads the whole sessions table but ALLOWED\'s', () => {
    const db = getDb()!
    const whole = wholeTableReads(prepared)
    const unnamed = whole.filter((sql) => !Object.keys(ALLOWED).some((k) => sql.startsWith(k)))
    expect(unnamed.map((key) => `${key}\n  plan: ${planOf(db, prepared.get(key)!)}`), 'whole-table reads of sessions on the loop thread').toEqual([])
    const left = Object.keys(ALLOWED).filter((k) => !whole.some((sql) => sql.startsWith(k)))
    expect(left, 'ALLOWED names a statement that is no longer a whole-table read prepared here: remove it').toEqual([])
    expect(Object.keys(ALLOWED).length).toBeLessThanOrEqual(ALLOWED_MAX)
  })

  it('catches a whole-table read prepared on the store\'s connection: the strip batch as it was, the folder read', async () => {
    prepared.clear()
    recording = true
    const db = getDb()!
    // Not the cached statements of the passes: new text, so the connection prepares it here.
    db.prepare("SELECT rowid AS rid, * FROM sessions WHERE rowid > ? AND (instr(payload, 'ystemPrompt\":\"') > 0) ORDER BY rowid LIMIT ? /* injected */")
    db.prepare("SELECT * FROM sessions WHERE cwd LIKE ? ESCAPE '\\' /* injected */")
    db.prepare('SELECT * FROM sessions WHERE claude_session_id = ? /* injected */')
    recording = false
    const whole = wholeTableReads(prepared)
    expect(whole).toHaveLength(2)
    expect(whole[0]).toContain('rowid > ?')
    expect(whole[1]).toContain('cwd LIKE')
  })
})

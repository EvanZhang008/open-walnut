/**
 * Every session write section gives the same result when it runs again. The session writer (stage 2
 * of the plan that moves session commits off the server's loop) runs a section's fn again after a
 * conflict with another process, or after its writer thread died before COMMIT: so no flag, list or
 * event of a first pass may outlive it, and nothing a first pass decided may be judged again by the
 * second pass in a reduced form.
 *
 * With session-db's _setSectionRerunForTesting on, every write section runs its fn twice in one
 * transaction, the first pass rolled back through a savepoint. Each section is driven twice from the
 * same store: once with one pass, once with two. The store's tables, the drive's answer, the bus
 * events and the notification expiries must be the same. Every label a section passes in src/ is
 * driven here, or listed in NOT_DRIVEN with its reason.
 *
 * Then the direct cases: a second pass that finds the row changed in between (another process's
 * write, given by the setter's `between`) and refuses, or finds nothing left to write, emits nothing.
 *
 * Real: the tracker and its SQLite store, session-db's sections, the prompt jobs, the handed rows and
 * the held lines. Stood in: the notification store (its two calls a section's death edge makes are
 * counted) and the clock (one fixed time for both runs, so their rows read alike).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-section-rerun'))

const notifications = vi.hoisted(() => ({ expired: [] as string[][], resolved: [] as string[] }))
vi.mock('../../src/core/notifications/store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  expireErrorNotifications: async (keys: string[]) => { notifications.expired.push(keys); return { expired: [] } },
  resolvePermissionNotification: async (requestId: string) => { notifications.resolved.push(requestId) },
}))

import { WALNUT_HOME } from '../../src/constants.js'
// Loaded before any drive: a section's death edge reaches it by a dynamic import, which then finds it
// loaded and calls it within the turns settle() waits.
import '../../src/core/notifications/store.js'
import * as sdb from '../../src/core/session-db.js'
import * as st from '../../src/core/session-tracker.js'
import * as jobs from '../../src/core/session-prompt-jobs.js'
import * as handed from '../../src/core/session-channel/handed-sessions.js'
import * as held from '../../src/core/org/host-held-lines.js'
import { composeHinted, renderHintBlock } from '../../src/core/hints/hint-format.js'
import { bus } from '../../src/core/event-bus.js'
import type { Database as DatabaseType } from '../../src/lib/sqlite.js'
import { MEASURES_WORK } from '../setup/section-rerun.js'

const ROOT = path.resolve(__dirname, '../..')
const SID = (n: number) => `71000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const HOST = 'devbox'
const NOW = new Date('2026-11-20T09:30:00.000Z')
const iso = () => new Date().toISOString()

/** Labels in src/ no drive here reaches, with the reason. Only shrinks. */
const NOT_DRIVEN: Record<string, string> = {
  'session-db.copy-write': 'a host replica\'s copy of the leader\'s rows: only on a replica, with its own role and connection (stage 5)',
  'unlabelled': 'the label of a section whose caller passed none (an old plugin bundle): no caller in src/',
}

/** Every label a section passes in src/: transactionWhenFree, runLockedSessionRowJob and session-db's whenFree. */
function labelsInSrc(): string[] {
  const out = new Set<string>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (p.endsWith('.ts')) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/\b(?:transactionWhenFree|runLockedSessionRowJob|whenFree)\(\s*'([a-z][a-z0-9.-]*)'/g)) out.add(m[1])
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  out.add(sdb.UNLABELLED_SECTION)
  return [...out].sort()
}

let stopHeld: (() => void) | null = null

/** An empty store, and the rows the drives need, written with one pass. */
async function seed(): Promise<void> {
  stopHeld?.()
  sdb._setSectionRerunForTesting(null)
  sdb.closeDb()
  st._resetSessionTrackerForTesting()
  held.resetHostHeldForTesting()
  handed._resetLinesPruneForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (let i = 0; i < 14; i++) {
    await st.createSessionRecord(SID(i), `task-${i}`, 'proj', '/tmp', { appliedAppendSystemPrompt: `spawn ${i}` })
    await st.updateSessionRecord(SID(i), { summary: `summary ${i}`, process_status: 'running' })
  }
  await st.updateSessionRecord(SID(9), {
    pendingPermission: { requestId: 'perm-9', toolName: 'Bash', toolUseId: 'tu-9', input: {}, requestedAt: iso() },
  } as never)
  await st.createSessionRecord(SID(100), 'task-pid', 'proj', '/tmp', { pid: 999_999_999 } as never)
  await st.createSessionRecord(SID(101), '', 'proj', '/tmp', { engine: 'opencode' as never, acpRuntimeId: 'rt-1' } as never)
  stopHeld = held.startHostHeldLines()
  jobs.disarmPromptJob()
}

interface Seen { answer: unknown; tables: Record<string, string[]>; events: string[]; expired: string[][]; resolved: string[]; labels: string[] }

/** The store's tables, row by row. */
function tables(): Record<string, string[]> {
  const db = sdb.getDb()!
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name)
  return Object.fromEntries(names.map((n) => [n, (db.prepare(`SELECT * FROM "${n}"`).all() as unknown[]).map((r) => JSON.stringify(r)).sort()]))
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r))
  await import('../../src/core/notifications/store.js')
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r))
}

/** The drive from a seeded store, with one pass or two: what it answered, left and sent. */
async function observe(drive: () => unknown, twice: boolean): Promise<Seen> {
  vi.setSystemTime(NOW)
  await seed()
  const events: string[] = []
  bus.subscribe('section-rerun-watch', (e) => { events.push(`${e.name} ${JSON.stringify(e.data)}`) }, { global: true })
  notifications.expired.length = 0
  notifications.resolved.length = 0
  const labels = new Set<string>()
  if (twice) sdb._setSectionRerunForTesting({ between: (label) => { labels.add(label) } })
  try {
    const answer = JSON.parse(JSON.stringify((await drive()) ?? null))
    await settle()
    return { answer, tables: tables(), events, expired: [...notifications.expired], resolved: [...notifications.resolved], labels: [...labels].sort() }
  } finally {
    sdb._setSectionRerunForTesting(null)
    bus.unsubscribe('section-rerun-watch')
  }
}

/** A prompt pass's answer without its timings, which no two runs share. */
const timeless = (r: { ms: number; longestBatchMs: number }) => ({ ...r, ms: undefined, longestBatchMs: undefined })

/** What two runs compare by: a random id the drive answers (a hand's) read as one name in both. */
function comparable(seen: Seen): unknown {
  let text = JSON.stringify({ ...seen, labels: undefined })
  if (typeof seen.answer === 'string' && /^[0-9a-f]{16,}$/.test(seen.answer)) text = text.split(seen.answer).join('<answered id>')
  return JSON.parse(text)
}

const hinted = () => composeHinted('How many loaves?', { before: [renderHintBlock('threads', 'filed under thread th-0000000000c3 "Oven plan"')], after: [] })

/** One drive per section: its label, and the public write that reaches it. */
const DRIVES: Array<{ name: string; label: string; run: () => unknown }> = [
  { name: 'create a session', label: 'tracker.create-record', run: () => st.createSessionRecord(SID(200), 'task-new', 'proj', '/tmp', { appliedAppendSystemPrompt: 'a new spawn prompt' }) },
  { name: 'a session\'s new process', label: 'tracker.create-record', run: () => st.createSessionRecord(SID(1), 'task-1', 'proj', '/tmp/other', { pid: 4242 } as never) },
  { name: 'a status write', label: 'tracker.update-record', run: () => st.updateSessionRecord(SID(1), { activity: 'Reading files', title: 'Bread plan' }) },
  { name: 'a stop (its death edge)', label: 'tracker.update-record', run: () => st.updateSessionRecord(SID(9), { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' }) },
  { name: 'a status batch', label: 'tracker.batch-update', run: () => st.batchUpdateSessionRecords([SID(2), SID(4), SID(5)], { activity: 'Checking the health of the session' }) },
  { name: 'a batch of stops', label: 'tracker.batch-update', run: () => st.batchUpdateSessionRecords([SID(2), SID(9)], { process_status: 'stopped', status_reason: 'reconciled_authoritative' }) },
  { name: 'a conditional write', label: 'tracker.update-conditionally', run: () => st.updateSessionRecordConditionally(SID(6), { activity: 'judged', title: 'Rye plan' }, () => true) },
  { name: 'a conditional stop', label: 'tracker.update-conditionally', run: () => st.updateSessionRecordConditionally(SID(9), (row) => ({ process_status: 'stopped', summary: `${row.summary} (stopped)` }), () => true) },
  { name: 'an import', label: 'tracker.import-record', run: () => st.importSessionRecord({ claudeSessionId: SID(201), taskId: 'task-import', project: 'proj', cwd: '/tmp', title: 'imported', startedAt: iso(), lastActiveAt: iso(), messageCount: 4 }) },
  { name: 'an ACP prompt accepted', label: 'tracker.accept-acp-prompt', run: () => st.acceptAcpPrompt(SID(7), 'acp-prompt:qm-1') },
  { name: 'a rename', label: 'tracker.rename-session-id', run: () => st.renameSessionId(SID(8), SID(208), { activity: 'renamed', pid: 5151 } as never) },
  { name: 'an ACP id staged', label: 'tracker.stage-acp-id-migration', run: () => st.stageAcpSessionIdMigration(SID(101), SID(301)) },
  { name: 'an ACP id rolled back', label: 'tracker.rollback-acp-id-migration', run: async () => { await st.stageAcpSessionIdMigration(SID(101), SID(301)); return st.rollbackAcpSessionIdMigration(SID(101), SID(301)) } },
  { name: 'sessions re-pointed to a merged task', label: 'tracker.retask-rows', run: () => st.relinkSessionsToTask('task-1', 'task-merged') },
  { name: 'a task completed', label: 'tracker.complete-task-sessions', run: () => st.completeTaskSessions([SID(10)]) },
  { name: 'sessions deleted', label: 'tracker.delete-records', run: () => st.deleteSessionRecords(new Set([SID(11)]), 'test') },
  { name: 'inherited pids scrubbed', label: 'tracker.scrub-inherited-pids', run: () => st.scrubInheritedSessionPids(() => false, { home: WALNUT_HOME, productionHomes: [] }) },
  { name: 'a start handed to a host', label: 'handed-sessions.in-store', run: () => handed.handStart(HOST, SID(400), { taskId: 'task-host' }) },
  {
    name: 'a host channel batch', label: 'tracker.apply-host-channel-batch', run: async () => {
      await handed.handStart(HOST, SID(400), { taskId: 'task-host' })
      return st.applyHostChannelBatch({
        hostId: HOST, renames: [], cursor: { logId: 'L-1', seq: 1 },
        rows: [{ sid: SID(400), born: true, seq: 1, patch: { claudeSessionId: SID(400), taskId: 'task-host', project: 'proj', host: HOST, judge: 'host', process_status: 'running', startedAt: iso(), lastActiveAt: iso(), messageCount: 1 } }],
      } as never)
    },
  },
  {
    name: 'handed lines pruned', label: 'handed-sessions.prune', run: async () => {
      await handed.noteLinesHanded(SID(4), ['line-1', 'line-2'], Date.now() - 400 * 24 * 3600_000)
      return handed.pruneLinesHanded()
    },
  },
  { name: 'rows held on a host', label: 'held-lines.write', run: () => held.noteHeldOnHost(SID(5), [{ id: 'qm-held-1', message: hinted(), enqueuedAt: iso() }]) },
  {
    name: 'a held row gone', label: 'held-lines.write-now', run: async () => {
      await held.noteHeldOnHost(SID(5), [{ id: 'qm-held-1', message: hinted(), enqueuedAt: iso() }])
      held.onHostFact({ name: 'session:queued-cancelled', source: 'host-channel', data: { sessionId: SID(5), messageIds: ['qm-held-1'] } } as never)
      await settle()
    },
  },
  { name: 'the served release noted', label: 'prompt-jobs.served-version', run: () => jobs.runPromptJob({ gate: async () => ({ open: false, reason: 'test' }), version: '9.9.9' }) },
  {
    name: 'orphan prompt rows swept', label: 'prompt-jobs.sweep-orphans', run: () => {
      const db = sdb.getDb()!
      for (let i = 0; i < 3; i++) db.prepare("INSERT INTO session_prompts (claude_session_id, field, body, sha256, updated_at) VALUES (?, 'appliedAppendSystemPrompt', 'x', 'y', 'z')").run(`ghost-${i}`)
      return jobs.sweepSessionPrompts()
    },
  },
  {
    name: 'a strip batch', label: 'prompt-jobs.pass-batch', run: async () => {
      sdb.keepPromptTextsInPayload()
      for (let i = 2; i < 5; i++) await st.updateSessionRecord(SID(i), { appliedAppendSystemPrompt: `older build ${i}` })
      sdb.letPromptTextsLeavePayload()
      return timeless(await jobs.runPromptPass('strip'))
    },
  },
  {
    name: 'the strip marker', label: 'prompt-jobs.pass-marker', run: async () => {
      sdb.getDb()!.prepare('DELETE FROM session_migrations WHERE id = ?').run(sdb.PROMPT_SPLIT_MARKER)
      return timeless(await jobs.runPromptPass('strip'))
    },
  },
]

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(async () => {
  sdb._setSectionRerunForTesting(null)
  vi.useRealTimers()
  stopHeld?.()
  stopHeld = null
  sdb.closeDb()
  st._resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('every session write section gives the same result run again', () => {
  it('every label a section passes in src/ is driven here, or listed with its reason', () => {
    const driven = new Set(DRIVES.map((d) => d.label))
    expect(labelsInSrc().filter((l) => !driven.has(l) && !(l in NOT_DRIVEN))).toEqual([])
    expect(Object.keys(NOT_DRIVEN).filter((l) => driven.has(l))).toEqual([])
  })

  it('the files a two-pass run leaves at one pass (tests/setup/section-rerun.ts MEASURES_WORK) exist, each with its reason', () => {
    for (const [file, reason] of Object.entries(MEASURES_WORK)) {
      expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true)
      expect(reason.trim(), file).not.toBe('')
    }
    // One more exemption changes this number too.
    expect(Object.keys(MEASURES_WORK).length).toBe(7)
  })

  for (const d of DRIVES) {
    it(`${d.name} (${d.label}): two passes leave and send what one does`, async () => {
      const once = await observe(d.run, false)
      const twice = await observe(d.run, true)
      // The drive reached its section, with the second pass on.
      expect(twice.labels).toContain(d.label)
      expect(comparable(twice)).toEqual(comparable(once))
    })
  }
})

describe('a second pass that finds the row changed in between', () => {
  /** The setter's `between` for one label: `change` runs on the section's connection after the first pass's rollback. */
  const onSecondPass = (label: string, change: (db: DatabaseType) => void) => {
    sdb._setSectionRerunForTesting({ between: (l, db) => { if (l === label) change(db) } })
  }
  const watch = () => {
    const events: string[] = []
    bus.subscribe('section-rerun-watch', (e) => { events.push(e.name) }, { global: true })
    return events
  }

  it('a conditional write whose second pass refuses writes nothing and sends nothing', async () => {
    await seed()
    let calls = 0
    onSecondPass('tracker.update-conditionally', () => {})
    const events = watch()
    const answer = await st.updateSessionRecordConditionally(SID(9), { title: 'Sourdough plan', pendingPermission: undefined } as never, () => ++calls === 1)
    await settle()
    bus.unsubscribe('section-rerun-watch')
    expect(calls).toBe(2)
    expect(answer).toBeNull()
    expect(events).toEqual([])
    expect((await st.getSessionByClaudeId(SID(9)))?.title).not.toBe('Sourdough plan')
  })

  it('a status write whose second pass finds it written already (another process wrote the same) sends nothing', async () => {
    await seed()
    onSecondPass('tracker.update-record', (db) => {
      db.prepare("UPDATE sessions SET title = ?, payload = json_set(payload, '$.title', ?) WHERE claude_session_id = ?").run('Bread plan', 'Bread plan', SID(1))
    })
    const events = watch()
    const answer = await st.updateSessionRecord(SID(1), { title: 'Bread plan' })
    await settle()
    bus.unsubscribe('section-rerun-watch')
    expect(answer.title).toBe('Bread plan')
    expect(events).toEqual([])
  })

  it('a stop whose second pass finds the session stopped already expires its notices once, by the stop that wrote it', async () => {
    await seed()
    onSecondPass('tracker.update-record', (db) => {
      db.prepare("UPDATE sessions SET process_status = 'stopped', payload = json_set(payload, '$.process_status', 'stopped') WHERE claude_session_id = ?").run(SID(2))
    })
    notifications.expired.length = 0
    await st.updateSessionRecord(SID(2), { process_status: 'stopped' })
    await settle()
    // The second pass found no death edge: this write made none, so it expires nothing.
    expect(notifications.expired).toEqual([])
  })
})

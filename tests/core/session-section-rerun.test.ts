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
 * Compared: every main table of the store row by row, the drive's answer, the bus events, the two
 * notification expiries a death edge sets off, and the snapshot gate's count of suppressed writes.
 * Not compared: TEMP tables (rolled back with the savepoint), other module memos, timers a section
 * arms, log lines, files outside the store.
 *
 * What this model cannot see (a real rerun differs from these two passes back to back):
 * a. Time between the passes: the real writer runs the section again after the loop was free, so
 *    what fn reads from memory may differ (snapshot mode and coverage, the quiet-turn and cut-prompt
 *    memos, the host batch's staleness map, the completion pass's lookups made before the section,
 *    what a caller's predicate reads), and so may an object a caller passed and changed since.
 * b. The async context: a rerun from another async context would not be inside isWritingAsHost
 *    (sessions/session-row-owner.ts) when the caller entered it around the call, and the host fields
 *    would be dropped on that pass. Here both passes run in one context.
 * c. `between` writes on the section's own connection, so PRAGMA data_version does not move: the
 *    checks keyed on it (the completion pass's trust in the snapshot, the cache patch) see a weaker
 *    "other process" than a real conflict, which is another connection's commit.
 * d. total_changes() is not rolled back by a savepoint: after a rerun whose second pass wrote
 *    nothing, the store still reports a change and calls its write listeners (they find nothing).
 * e. The wrapper puts the row-write counters back itself (session-db.ts writeStats); the real writer
 *    must do the same, or every counter of a write doubles on a rerun. Tests under the wrapper cannot
 *    tell.
 *
 * Real: the tracker and its SQLite store, session-db's sections, the prompt jobs, the handed rows and
 * the held lines. Stood in: the notification store (its two calls a section's death edge makes are
 * counted), the prompt gate's forget (counted, then run) and the clock (one fixed time for both runs,
 * so their rows read alike).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
/** The prompt gate's forget of the served releases (the refs fill's one SQLite step beyond its rows), counted. */
const promptGate = vi.hoisted(() => ({ forgot: 0 }))
vi.mock('../../src/core/session-prompt-gate.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-prompt-gate.js')>()
  return { ...real, forgetServedVersions: (h: Parameters<typeof real.forgetServedVersions>[0]) => { promptGate.forgot++; real.forgetServedVersions(h) } }
})

import { WALNUT_HOME } from '../../src/constants.js'
// Loaded before any drive: a section's death edge reaches it by a dynamic import, which then finds it
// loaded and calls it within the turns settle() waits.
import '../../src/core/notifications/store.js'
import * as sdb from '../../src/core/session-db.js'
import * as st from '../../src/core/session-tracker.js'
import * as jobs from '../../src/core/session-prompt-jobs.js'
import * as handed from '../../src/core/session-channel/handed-sessions.js'
import * as held from '../../src/core/org/host-held-lines.js'
import * as gate from '../../src/core/session-snapshot-gate.js'
import { noteServedVersion, servedVersions } from '../../src/core/session-prompt-gate.js'
import { FACT_INLINE_CAP } from '../../src/core/session-channel/fact-log.js'
import { composeHinted, renderHintBlock } from '../../src/core/hints/hint-format.js'
import { bus } from '../../src/core/event-bus.js'
import type { Database as DatabaseType } from '../../src/lib/sqlite.js'
import { MEASURES_WORK, SECTION_RERUN_KEY } from '../setup/section-rerun.js'
import { literalLabels, NAMES, scanSource, scanTree } from '../helpers/session-write-labels-scan.js'

const ROOT = path.resolve(__dirname, '../..')
const SID = (n: number) => `71000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const HOST = 'devbox'
const NOW = new Date('2026-11-20T09:30:00.000Z')
const iso = () => new Date().toISOString()

/** Labels in src/ no drive here reaches, with the reason. Only shrinks (its keys are pinned below). */
const NOT_DRIVEN: Record<string, string> = {
  'session-db.copy-write': 'a follower\'s copy of the leader\'s rows. Its callers (session-db.ts applySessionCopyInSlices) are the '
    + 'sessions copy kind\'s follower apply and purge (src/core/replication/kinds/sessions.ts: the kind refuses on the leader) and '
    + 'applyLeaderSessionRows (it returns 0 at once without WALNUT_HOST_KEY, a host replica\'s); no leader path reaches it. '
    + 'A follower\'s store has its own role and connection (stage 5)',
  'unlabelled': 'the label of a section whose caller passed none (an old plugin bundle): no caller in src/',
}

/**
 * Every label a section passes in src/: the literal labels of the label ratchet's own scan
 * (tests/helpers/session-write-labels-scan.ts: its NAMES, session-db's whenFree, calls with type
 * arguments), so a new section opener the ratchet reads is read here too.
 */
function labelsInSrc(): string[] {
  return [...new Set([...literalLabels(scanTree(ROOT)), sdb.UNLABELLED_SECTION])].sort()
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
  gate.setSnapshotModeForTests('enforce')
  gate._clearSnapshotRegistryForTests()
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

interface Seen {
  answer: unknown; tables: Record<string, string[]>; events: string[]; expired: string[][]; resolved: string[]
  /** The snapshot gate's count of suppressed status writes, per seeded session that has one. */
  suppressed: Record<string, number>
  labels: string[]
}

/** Every session id a drive may name. */
const ALL_SIDS = [...Array.from({ length: 14 }, (_, i) => SID(i)), SID(100), SID(101), SID(200), SID(201), SID(208), SID(400)]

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
    // A drive that throws answers its error's words, compared as any answer (only a drive marked
    // `throws` may: any other that throws is red, in the loop below).
    const answer = await Promise.resolve().then(drive).then(
      (a) => JSON.parse(JSON.stringify(a ?? null)) as unknown,
      (err: unknown) => ({ threw: err instanceof Error ? err.message : String(err) }),
    )
    await settle()
    const suppressed = Object.fromEntries(ALL_SIDS.map((sid) => [sid, gate.getSuppressedStatusWriteCount(sid)]).filter(([, n]) => n !== 0))
    return { answer, tables: tables(), events, expired: [...notifications.expired], resolved: [...notifications.resolved], suppressed, labels: [...labels].sort() }
  } finally {
    sdb._setSectionRerunForTesting(null)
    bus.unsubscribe('section-rerun-watch')
  }
}

/** Did observe() catch a throw of the drive (its answer is the error's words)? */
const threw = (answer: unknown): boolean => !!answer && typeof answer === 'object' && 'threw' in answer

/** A prompt pass's answer without its timings, which no two runs share. */
const timeless = (r: { ms: number; longestBatchMs: number }) => ({ ...r, ms: undefined, longestBatchMs: undefined })

/** What two runs compare by: a random id the drive answers (a hand's) read as one name in both. */
function comparable(seen: Seen): unknown {
  let text = JSON.stringify({ ...seen, labels: undefined })
  if (typeof seen.answer === 'string' && /^[0-9a-f]{16,}$/.test(seen.answer)) text = text.split(seen.answer).join('<answered id>')
  return JSON.parse(text)
}

const hinted = () => composeHinted('How many loaves?', { before: [renderHintBlock('threads', 'filed under thread th-0000000000c3 "Oven plan"')], after: [] })

/** A row as another writer leaves it: its column and its payload's field (process_status only). */
function setStatus(db: DatabaseType, sid: string, status: string): void {
  db.prepare("UPDATE sessions SET process_status = ?, payload = json_set(payload, '$.process_status', ?) WHERE claude_session_id = ?").run(status, status, sid)
}

/** A host's whole new row (a born change of its channel batch), with `extra` fields. */
const bornHostRow = (extra: Record<string, unknown> = {}) => ({
  hostId: HOST, renames: [], cursor: { logId: 'L-1', seq: 1 },
  rows: [{ sid: SID(400), born: true, seq: 1, patch: { claudeSessionId: SID(400), taskId: 'task-host', project: 'proj', host: HOST, judge: 'host', process_status: 'running', startedAt: iso(), lastActiveAt: iso(), messageCount: 1, ...extra } }],
}) as never

/**
 * One drive per section, and one per risky branch of a section: its label, the public write that
 * reaches it, and `expect`, what the one-pass run must show (a positive control: the branch was
 * reached, so a compare of empty against empty proves nothing). `throws`: the drive's write throws,
 * on both runs; every other drive must not.
 */
const DRIVES: Array<{ name: string; label: string; run: () => unknown; expect?: (once: Seen) => void; throws?: true }> = [
  { name: 'create a session', label: 'tracker.create-record', run: () => st.createSessionRecord(SID(200), 'task-new', 'proj', '/tmp', { appliedAppendSystemPrompt: 'a new spawn prompt' }) },
  { name: 'a session\'s new process', label: 'tracker.create-record', run: () => st.createSessionRecord(SID(1), 'task-1', 'proj', '/tmp/other', { pid: 4242 } as never) },
  { name: 'a status write', label: 'tracker.update-record', run: () => st.updateSessionRecord(SID(1), { activity: 'Reading files', title: 'Bread plan' }) },
  { name: 'a stop (its death edge)', label: 'tracker.update-record', run: () => st.updateSessionRecord(SID(9), { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' }) },
  { name: 'a status batch', label: 'tracker.batch-update', run: () => st.batchUpdateSessionRecords([SID(2), SID(4), SID(5)], { activity: 'Checking the health of the session' }) },
  { name: 'a batch of stops', label: 'tracker.batch-update', run: () => st.batchUpdateSessionRecords([SID(2), SID(9)], { process_status: 'stopped', status_reason: 'reconciled_authoritative' }) },
  {
    name: 'a death by error (its error notices expired)', label: 'tracker.update-record',
    run: () => st.updateSessionRecord(SID(3), { process_status: 'error', errorMessage: 'The model refused.' }),
    expect: (once) => expect(once.expired.length).toBeGreaterThan(0),
  },
  {
    name: 'a status write the snapshot gate drops (counted once)', label: 'tracker.update-record',
    run: () => { gate.markSnapshotCovered(SID(3)); return st.updateSessionRecord(SID(3), { process_status: 'error', status_changed_by: 'health-monitor', status_reason: 'orphan_no_pid' }) },
    expect: (once) => expect(once.suppressed).toEqual({ [SID(3)]: 1 }),
  },
  {
    name: 'a batch with a row the snapshot gate drops (counted once)', label: 'tracker.batch-update',
    run: () => { gate.markSnapshotCovered(SID(3)); return st.batchUpdateSessionRecords([SID(2), SID(3)], { process_status: 'stopped', status_changed_by: 'health-monitor', status_reason: 'orphan_no_pid' }) },
    expect: (once) => { expect(once.answer).toEqual([SID(2)]); expect(once.suppressed).toEqual({ [SID(3)]: 1 }) },
  },
  {
    // The store refuses SID(2)'s write (a TEMP trigger on this connection), after its death edge was judged.
    name: 'a batch with a row whose write throws after it was judged', label: 'tracker.batch-update',
    run: () => {
      const db = sdb.getDb()!
      for (const op of ['INSERT', 'UPDATE']) {
        db.exec(`CREATE TEMP TRIGGER refuse_row_${op.toLowerCase()} BEFORE ${op} ON main.sessions WHEN NEW.claude_session_id = '${SID(2)}' BEGIN SELECT RAISE(ABORT, 'the store refuses this row'); END`)
      }
      return st.batchUpdateSessionRecords([SID(0), SID(2)], { process_status: 'error' })
    },
    expect: (once) => { expect(once.answer).toEqual([SID(0)]); expect(once.expired).toEqual([[`session:${SID(0)}`]]) },
  },
  { name: 'a conditional write', label: 'tracker.update-conditionally', run: () => st.updateSessionRecordConditionally(SID(6), { activity: 'judged', title: 'Rye plan' }, () => true) },
  { name: 'a conditional stop', label: 'tracker.update-conditionally', run: () => st.updateSessionRecordConditionally(SID(9), (row) => ({ process_status: 'stopped', summary: `${row.summary} (stopped)` }), () => true) },
  {
    // The leader may not clear a host's field (ownedPartOf drops it): the row answers unchanged, the card goes once.
    name: 'a stopped prompt settled on a row its host judges (its card goes, the row keeps the field)', label: 'tracker.update-conditionally',
    run: async () => {
      setStatus(sdb.getDb()!, SID(9), 'stopped')
      await st.updateSessionRecord(SID(9), { judge: 'host', host: HOST } as never)
      return st.settleStoppedPrompt(SID(9), 'perm-9')
    },
    expect: (once) => { expect(once.answer).toBe(false); expect(once.resolved).toEqual(['perm-9']) },
  },
  { name: 'an import', label: 'tracker.import-record', run: () => st.importSessionRecord({ claudeSessionId: SID(201), taskId: 'task-import', project: 'proj', cwd: '/tmp', title: 'imported', startedAt: iso(), lastActiveAt: iso(), messageCount: 4 }) },
  {
    // Coverage, not proof: green on the base sections too (no earlier version of this branch had a
    // rerun bug to go back to). So are the two ACP drives after the next one.
    name: 'an import over a row there (refused)', label: 'tracker.import-record', throws: true,
    run: () => st.importSessionRecord({ claudeSessionId: SID(3), taskId: 'task-3', project: 'proj', cwd: '/tmp', title: 'imported again', startedAt: iso(), lastActiveAt: iso(), messageCount: 9 }),
    expect: (once) => expect(once.answer).toEqual({ threw: expect.stringContaining('is already tracked') }),
  },
  { name: 'an ACP prompt accepted', label: 'tracker.accept-acp-prompt', run: () => st.acceptAcpPrompt(SID(7), 'acp-prompt:qm-1') },
  {
    // Coverage, not proof (see the import over a row): its red on the base is its positive control only.
    name: 'an ACP prompt accepted over a person\'s Stop (their end kept)', label: 'tracker.accept-acp-prompt',
    run: async () => {
      await st.updateSessionRecord(SID(7), { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' })
      return st.acceptAcpPrompt(SID(7), 'acp-prompt:qm-1')
    },
    expect: (once) => expect(once.answer).toMatchObject({ accepted: true, keptPersonEnd: true }),
  },
  {
    // Coverage, not proof (see the import over a row).
    name: 'an ACP prompt accepted twice (the second a duplicate)', label: 'tracker.accept-acp-prompt',
    run: async () => { await st.acceptAcpPrompt(SID(7), 'acp-prompt:qm-1'); return st.acceptAcpPrompt(SID(7), 'acp-prompt:qm-1') },
    expect: (once) => expect(once.answer).toMatchObject({ accepted: false }),
  },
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
      return st.applyHostChannelBatch(bornHostRow())
    },
  },
  {
    // A spawn prompt an older host's log cut: its whole row is asked for once (cutPromptResynced).
    name: 'a host channel batch with a cut spawn prompt', label: 'tracker.apply-host-channel-batch', run: async () => {
      await handed.handStart(HOST, SID(400), { taskId: 'task-host' })
      return st.applyHostChannelBatch(bornHostRow({ appliedAppendSystemPrompt: 'p'.repeat(FACT_INLINE_CAP) }))
    },
    expect: (once) => expect((once.answer as { resync: string[] }).resync).toEqual([SID(400)]),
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
    // Rows a build before the split wrote since (no text refs): the fill forgets the served releases.
    name: 'the refs fill over rows an older build wrote (the served list forgotten)', label: 'prompt-jobs.pass-batch', run: () => {
      const db = sdb.getDb()!
      noteServedVersion(db, '1.2.3')
      db.prepare(`UPDATE sessions SET ${sdb.PROMPT_TEXT_REFS_COLUMN} = NULL`).run()
      return jobs.runPromptJob({ gate: async () => ({ open: false, reason: 'test' }), version: '9.9.9' })
    },
    expect: (once) => expect(once.tables.session_store_versions.map((r) => JSON.parse(r).version)).toEqual(['9.9.9']),
  },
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

// A task's completion loads the session runner (claude-code-session.ts) and the owner stop on its first
// stop: loaded here, before any drive, so no drive waits on a first module load (about 9 s alone).
beforeAll(async () => {
  await import('../../src/providers/claude-code-session.js')
  await import('../../src/core/sessions/owner-stop.js')
  await import('../../src/web/terminal/dtach-lifecycle.js')
}, 120_000)
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })
afterEach(async () => {
  sdb._setSectionRerunForTesting(null)
  bus.unsubscribe('section-rerun-watch')
  gate.setSnapshotModeForTests(null)
  gate._clearSnapshotRegistryForTests()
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
    // One more label left undriven changes this list too.
    expect(Object.keys(NOT_DRIVEN).sort()).toEqual(['session-db.copy-write', 'unlabelled'])
  })

  it('the label scan reads a section call with type arguments, and the calls of every name the label ratchet reads', () => {
    const F = 'src/core/some-writer.ts'
    expect(literalLabels(scanSource(F, `await runLockedSessionRowJob<{ ids: string[] }>('writer.job', fn)`))).toEqual(['writer.job'])
    expect(literalLabels(scanSource(F, `const rows = transactionWhenFree<Row[]>(\n  'writer.rows', (db) => db.prepare('SELECT 1').all())`))).toEqual(['writer.rows'])
    // A wrapper that takes a label is added to NAMES (the ratchet says so): each name there is read here.
    const openers = NAMES.filter((n) => n !== 'enterCallLabel')
    expect(openers.length).toBeGreaterThanOrEqual(2)
    expect(literalLabels(scanSource(F, openers.map((n, i) => `${n}('writer.n${i}', fn)`).join('\n')))).toEqual(openers.map((_, i) => `writer.n${i}`).sort())
    // session-db's own whenFree is read in session-db only (other files have functions of that name).
    expect(literalLabels(scanSource('src/core/session-db.ts', `whenFree('session-db.own', handleNow, run)`))).toEqual(['session-db.own'])
    expect(literalLabels(scanSource(F, `whenFree('index.own', run)`))).toEqual([])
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
      expect(threw(once.answer), 'the one-pass run threw').toBe(d.throws === true)
      d.expect?.(once)
      const twice = await observe(d.run, true)
      expect(threw(twice.answer), 'the two-pass run threw').toBe(d.throws === true)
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
    expect(answer.title).toBe('Bread plan')
    expect(events).toEqual([])
  })

  it('an error write whose second pass finds the session in error already expires nothing: that write made no death edge', async () => {
    await seed()
    onSecondPass('tracker.update-record', (db) => setStatus(db, SID(2), 'error'))
    notifications.expired.length = 0
    await st.updateSessionRecord(SID(2), { process_status: 'error' })
    await settle()
    expect(notifications.expired).toEqual([])
  })

  it('a stopped session\'s prompt settled while a rescue moves the row off stopped: the second pass refuses, nothing expires, nothing is sent', async () => {
    await seed()
    // SID(9) stopped, still holding its prompt (kept for a rescue).
    setStatus(sdb.getDb()!, SID(9), 'stopped')
    onSecondPass('tracker.update-conditionally', (db) => setStatus(db, SID(9), 'running'))
    const events = watch()
    notifications.resolved.length = 0
    const settled = await st.settleStoppedPrompt(SID(9), 'perm-9')
    await settle()
    expect(settled).toBe(false)
    expect(notifications.resolved).toEqual([])
    expect(events).toEqual([])
    expect(sdb.getDb()!.prepare("SELECT json_extract(payload, '$.pendingPermission.requestId') FROM sessions WHERE claude_session_id = ?").pluck().get(SID(9))).toBe('perm-9')
  })

  it('a rename whose pid the first pass dropped (an ended row) keeps it when the second pass finds the row live again', async () => {
    await seed()
    setStatus(sdb.getDb()!, SID(8), 'stopped')
    onSecondPass('tracker.rename-session-id', (db) => setStatus(db, SID(8), 'running'))
    // Decided on a row that was not ended: an end since then drops the pid (sessions/ended-since.ts endedSince).
    const renamed = await st.renameSessionId(SID(8), SID(208), { pid: 5151 } as never, { decidedOn: { endedThen: false } })
    expect(renamed?.process_status).toBe('running')
    expect(renamed?.pid).toBe(5151)
  })
})

describe('the refs fill forgets the served releases in one batch, with no SQLite step in the others', () => {
  /** `n` more rows, then every row without its text refs (a build before the split wrote them). */
  async function olderBuildWrote(n: number): Promise<void> {
    for (let i = 0; i < n; i++) await st.createSessionRecord(SID(500 + i), `task-fill-${i}`, 'proj', '/tmp', { appliedAppendSystemPrompt: `spawn fill ${i}` })
    const db = sdb.getDb()!
    noteServedVersion(db, '1.2.3')
    db.prepare(`UPDATE sessions SET ${sdb.PROMPT_TEXT_REFS_COLUMN} = NULL`).run()
  }

  it('one pass: the forget runs in the first batch only, and the list holds this release alone', async () => {
    vi.setSystemTime(NOW)
    await seed()
    await olderBuildWrote(jobs.PROMPT_BATCH_ROWS + 10)
    promptGate.forgot = 0
    const batches: number[] = []
    const fill = await jobs.runPromptPass('refs', { onBatch: (b) => { batches.push(b.rows) } })
    expect(fill.rows).toBeGreaterThan(jobs.PROMPT_BATCH_ROWS)
    expect(batches.length).toBeGreaterThanOrEqual(2)
    // runPromptPass alone forgets nothing; the job's own fill does, once.
    expect(promptGate.forgot).toBe(0)
    await seed()
    await olderBuildWrote(jobs.PROMPT_BATCH_ROWS + 10)
    promptGate.forgot = 0
    await jobs.runPromptJob({ gate: async () => ({ open: false, reason: 'test' }), version: '9.9.9' })
    expect(promptGate.forgot).toBe(1)
    expect(servedVersions(sdb.getDb()!)).toEqual(['9.9.9'])
  })

  it('two passes: the first batch forgets in each of its passes (the first rolled back), no later batch does', async () => {
    vi.setSystemTime(NOW)
    await seed()
    await olderBuildWrote(jobs.PROMPT_BATCH_ROWS + 10)
    promptGate.forgot = 0
    sdb._setSectionRerunForTesting({})
    try {
      await jobs.runPromptJob({ gate: async () => ({ open: false, reason: 'test' }), version: '9.9.9' })
    } finally {
      sdb._setSectionRerunForTesting(null)
    }
    expect(promptGate.forgot).toBe(2)
    expect(servedVersions(sdb.getDb()!)).toEqual(['9.9.9'])
  })
})

describe('the two-pass switch', () => {
  it('is a global: the setup file\'s key set directly makes a section run twice', async () => {
    await seed()
    const seen: string[] = []
    const slot = globalThis as Record<symbol, unknown>
    slot[SECTION_RERUN_KEY] = { between: (label: string) => { seen.push(label) } }
    try {
      await st.updateSessionRecord(SID(1), { title: 'Rye plan' })
    } finally {
      slot[SECTION_RERUN_KEY] = null
    }
    expect(seen).toEqual(['tracker.update-record'])
  })

  it('nothing in src/ sets it but session-db\'s ForTesting setter, and nothing in src/ calls that', () => {
    const named: string[] = []
    const callers: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(ts|tsx|js|mjs)$/.test(p)) {
          const text = fs.readFileSync(p, 'utf8')
          const rel = path.relative(ROOT, p)
          if (text.includes('walnut.test.section-rerun')) named.push(rel)
          if (rel !== 'src/core/session-db.ts' && /\b_setSectionRerunForTesting\b/.test(text)) callers.push(rel)
        }
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(named).toEqual(['src/core/session-db.ts'])
    expect(callers).toEqual([])
    const db = fs.readFileSync(path.join(ROOT, 'src/core/session-db.ts'), 'utf8')
    // One write of the key: the setter's.
    expect(db.match(/\[SECTION_RERUN_KEY\]\s*=(?!=)/g)).toHaveLength(1)
    expect(db).toMatch(/export function _setSectionRerunForTesting\(opts: SectionRerun \| null\): void \{\n\s*\(globalThis as Record<symbol, unknown>\)\[SECTION_RERUN_KEY\] = opts;/)
  })

  // Last in the file: it loads new copies of the modules.
  it('a copy of the store loaded after vi.resetModules runs its sections twice too', async () => {
    vi.resetModules()
    const constants = await import('../../src/constants.js')
    const sdb2 = await import('../../src/core/session-db.js')
    const st2 = await import('../../src/core/session-tracker.js')
    expect(sdb2).not.toBe(sdb)
    await fsp.mkdir(constants.WALNUT_HOME, { recursive: true })
    const seen: string[] = []
    try {
      await st2.createSessionRecord(SID(600), 'task-copy', 'proj', '/tmp', {})
      sdb._setSectionRerunForTesting({ between: (label) => { seen.push(label) } })
      await st2.updateSessionRecord(SID(600), { title: 'Copy plan' })
    } finally {
      sdb._setSectionRerunForTesting(null)
      sdb2.closeDb()
      st2._resetSessionTrackerForTesting()
      await fsp.rm(constants.WALNUT_HOME, { recursive: true, force: true })
    }
    expect(seen).toEqual(['tracker.update-record'])
  })
})

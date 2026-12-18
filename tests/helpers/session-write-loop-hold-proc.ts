/**
 * Child process of tests/core/session-write-loop-hold.test.ts. Runs under the walslow preload
 * (tests/helpers/walslow.ts): while the switch file exists, every write to sessions.sqlite's WAL
 * sleeps, a slow disk under the store. The store runs as a server runs it (server mode, the WAL
 * checkpoints on their worker), and each session write is driven once with the slow disk on:
 * every labelled write section (transactionWhenFree, runLockedSessionRowJob, session-db's whenFree)
 * and every write of the store outside them (the hand-over and turn-end marks, a replica's copy
 * writes, the store's open).
 *
 * Per drive it prints what the loop went through: its longest turn (the longest gap of a 1 ms
 * interval), the WAL writes its own thread made (the shim's log),
 * and the drive's calls in the blocking-call ledger, so the parent knows each drive reached the
 * section it names. Prints one JSON line last: { drives: Drive[] }.
 *
 * The parent sets HOME and OPEN_WALNUT_HOME to an empty temp root before this process starts
 * (src/constants.ts reads them at import) and removes it after.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = process.env.HOME!
if (!home || os.homedir() !== home || !process.env.OPEN_WALNUT_HOME?.startsWith(home)) throw new Error('run me with HOME and OPEN_WALNUT_HOME set to a temp root')
const FLAG = process.env.WALSLOW_FLAG
const LOG = process.env.WALSLOW_LOG
if (!process.env.LD_PRELOAD || !FLAG || !LOG) throw new Error('run me under the walslow preload (tests/helpers/walslow.ts)')

const sdb = await import('../../src/core/session-db.ts')
const st = await import('../../src/core/session-tracker.ts')
const wal = await import('../../src/core/sqlite-wal-checkpoint.ts')
const bc = await import('../../src/core/blocking-calls.ts')
const jobs = await import('../../src/core/session-prompt-jobs.ts')
const handed = await import('../../src/core/session-channel/handed-sessions.ts')
const held = await import('../../src/core/org/host-held-lines.ts')
const marks = await import('../../src/core/session-channel/handover-marks.ts')
const turnEnds = await import('../../src/core/session-channel/turn-ends.ts')
const role = await import('../../src/core/server-role.ts')
const { composeHinted, renderHintBlock } = await import('../../src/core/hints/hint-format.ts')

if (path.dirname(sdb.SESSION_DB_PATH) !== process.env.OPEN_WALNUT_HOME) throw new Error(`the store is not in the temp home: ${sdb.SESSION_DB_PATH}`)
if (process.env.WALSLOW_FILE !== `${sdb.SESSION_DB_PATH}-wal`) throw new Error(`the shim slows ${process.env.WALSLOW_FILE}, the store's WAL is ${sdb.SESSION_DB_PATH}-wal`)

// As the server runs: checkpoints on a worker (web/server.ts), the store in server mode, the ledger on.
wal.startWalCheckpointer()
st.enterSessionStoreServerMode()
bc.installBlockingCallTiming()
bc._setBlockingThresholdsForTesting({ minMs: 0, siteMs: 0 })

// The longest stretch the loop went without a turn, from a 1 ms interval.
let lastTick = performance.now()
let longest = 0
setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - lastTick); lastTick = now }, 1)
const turn = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const mainWalWrites = (): number => { try { return fs.statSync(LOG).size } catch { return 0 } }

interface Drive {
  name: string
  /** The section's label, or null for a write outside every labelled section. */
  label: string | null
  /** The ledger saw the section's calls (a labelled drive), or a write to the store (an unlabelled one). */
  hit: boolean
  /** The loop's longest turn while the drive ran, ms. */
  loopMs: number
  /** WAL writes the loop's own thread made while the drive ran. */
  mainWalWrites: number
  /** The ledger's COMMIT time on the loop under this drive, ms. */
  commitMs: number
  wallMs: number
  error?: string
}
const drives: Drive[] = []

/** One write, with the slow disk on: what the loop went through while it ran. */
async function drive(name: string, label: string | null, fn: () => unknown): Promise<void> {
  await turn(5)
  fs.writeFileSync(FLAG!, 'on')
  const writes0 = mainWalWrites()
  lastTick = performance.now(); longest = 0
  const at = performance.now()
  let error: string | undefined
  try { await fn() } catch (err) { error = String((err as Error)?.stack ?? err).slice(0, 600) }
  const wallMs = performance.now() - at
  await turn(3)
  const loopMs = Math.max(longest, performance.now() - lastTick)
  fs.rmSync(FLAG!, { force: true })
  const to = performance.now()
  const calls = bc.blockingCallsWithin(at, to, 1000)?.calls ?? []
  const mine = calls.filter((c) => (label ? c.label === label : c.store === 'sessions.sqlite'))
  const hit = label ? mine.length > 0 : mine.some((c) => /^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(c.what))
  const commitMs = mine.filter((c) => c.what === 'COMMIT').reduce((a, c) => a + c.ms, 0)
  drives.push({ name, label, hit, loopMs: Math.round(loopMs * 10) / 10, mainWalWrites: mainWalWrites() - writes0, commitMs, wallMs: Math.round(wallMs), ...(error ? { error } : {}) })
}

const SID = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const HOST = 'devbox'
const now = () => new Date().toISOString()

// ── The store, as a server holds it: some rows with real-size text, written with the disk fast. ──
for (let i = 0; i < 40; i++) {
  await st.createSessionRecord(SID(i), `task-${i}`, 'proj', '/tmp', { appliedAppendSystemPrompt: `spawn ${i} ${'s'.repeat(4_000)}` })
  await st.updateSessionRecord(SID(i), { summary: `summary ${i} ${'x'.repeat(8_000)}`, process_status: 'running' })
}
// What later drives need: a row with a pid to scrub, an ACP row to migrate, a turn-end mark.
await st.createSessionRecord(SID(100), 'task-pid', 'proj', '/tmp', { pid: 999_999_999 } as never)
await st.createSessionRecord(SID(101), '', 'proj', '/tmp', { engine: 'opencode' as never, acpRuntimeId: 'rt-1' } as never)
const db = sdb.getDb()!
db.transaction(() => turnEnds.noteTurnEndIn(db, HOST, SID(3), 'session:result', Date.now()))()
const turnEndAt = turnEnds.turnEndMarkAt(SID(3))!
held.startHostHeldLines()
jobs.disarmPromptJob()

// ── The labelled sections, each once. ──
await drive('create a session', 'tracker.create-record', () => st.createSessionRecord(SID(200), 'task-new', 'proj', '/tmp', { appliedAppendSystemPrompt: 'a new spawn prompt' }))
await drive('a status write', 'tracker.update-record', () => st.updateSessionRecord(SID(1), { activity: 'Reading files', process_status: 'running' }))
await drive('a status batch', 'tracker.batch-update', () => st.batchUpdateSessionRecords([SID(2), SID(4), SID(5)], { activity: 'Checking the health of the session' }))
await drive('a conditional write', 'tracker.update-conditionally', () => st.updateSessionRecordConditionally(SID(6), { activity: 'judged' }, () => true))
await drive('an import', 'tracker.import-record', () => st.importSessionRecord({ claudeSessionId: SID(201), taskId: 'task-import', project: 'proj', cwd: '/tmp', title: 'imported', startedAt: now(), lastActiveAt: now(), messageCount: 4 }))
await drive('an ACP prompt accepted', 'tracker.accept-acp-prompt', () => st.acceptAcpPrompt(SID(7), 'acp-prompt:qm-1'))
await drive('a rename', 'tracker.rename-session-id', () => st.renameSessionId(SID(8), SID(208), { activity: 'renamed' }))
await drive('an ACP id staged', 'tracker.stage-acp-id-migration', () => st.stageAcpSessionIdMigration(SID(101), SID(301)))
await drive('an ACP id rolled back', 'tracker.rollback-acp-id-migration', () => st.rollbackAcpSessionIdMigration(SID(101), SID(301)))
await drive('sessions re-pointed to a merged task', 'tracker.retask-rows', () => st.relinkSessionsToTask('task-1', 'task-merged'))
await drive('a task completed', 'tracker.complete-task-sessions', () => st.completeTaskSessions([SID(10)]))
await drive('sessions deleted', 'tracker.delete-records', () => st.deleteSessionRecords(new Set([SID(11)]), 'test'))
await drive('inherited pids scrubbed', 'tracker.scrub-inherited-pids', () => st.scrubInheritedSessionPids(() => false, { home: process.env.OPEN_WALNUT_HOME, productionHomes: [] }))
await drive('a start handed to a host', 'handed-sessions.in-store', () => handed.handStart(HOST, SID(400), { taskId: 'task-host' }))
await drive('a host channel batch', 'tracker.apply-host-channel-batch', () => st.applyHostChannelBatch({
  hostId: HOST, renames: [], cursor: { logId: 'L-1', seq: 1 },
  rows: [{ sid: SID(400), born: true, seq: 1, patch: { claudeSessionId: SID(400), taskId: 'task-host', project: 'proj', host: HOST, judge: 'host', process_status: 'running', startedAt: now(), lastActiveAt: now(), messageCount: 1 } }],
}))
await handed.noteLinesHanded(SID(400), ['line-1', 'line-2'], Date.now() - 400 * 24 * 3600_000)
await drive('handed lines pruned', 'handed-sessions.prune', () => handed.pruneLinesHanded())
const hinted = composeHinted('How many loaves?', { before: [renderHintBlock('threads', 'filed under thread th-0000000000c3 "Oven plan"')], after: [] })
await drive('rows held on a host', 'held-lines.write', () => held.noteHeldOnHost(SID(400), [{ id: 'qm-held-1', message: hinted, enqueuedAt: now() }]))
await drive('a held row gone', 'held-lines.write-now', () => held.onHostFact({ name: 'session:queued-cancelled', source: 'host-channel', data: { sessionId: SID(400), messageIds: ['qm-held-1'] } } as never))
await drive('the served release noted', 'prompt-jobs.served-version', () => jobs.runPromptJob({ gate: async () => ({ open: false, reason: 'test' }), version: '9.9.9' }))
// Prompt rows of sessions gone (the job above swept any there were).
for (let i = 0; i < 3; i++) db.prepare("INSERT INTO session_prompts (claude_session_id, field, body, sha256, updated_at) VALUES (?, 'appliedAppendSystemPrompt', 'x', 'y', 'z')").run(`ghost-${i}`)
await drive('orphan prompt rows swept', 'prompt-jobs.sweep-orphans', () => jobs.sweepSessionPrompts())
sdb.keepPromptTextsInPayload()
for (let i = 20; i < 24; i++) await st.updateSessionRecord(SID(i), { appliedAppendSystemPrompt: `older build ${i} ${'o'.repeat(3_000)}` })
sdb.letPromptTextsLeavePayload()
await drive('a strip batch', 'prompt-jobs.pass-batch', () => jobs.runPromptPass('strip'))
// The marker the strip above set, taken away: the next pass, with no row to move, writes only it.
db.prepare('DELETE FROM session_migrations WHERE id = ?').run(sdb.PROMPT_SPLIT_MARKER)
await drive('the strip marker', 'prompt-jobs.pass-marker', () => jobs.runPromptPass('strip'))

// ── Writes of the store outside every labelled section. ──
await drive('handover-marks.write (autocommit)', null, () => marks.writeHandOverMark({ sid: SID(12), host: HOST, kind: 'start', since: Date.now() }))
await drive('handover-marks.clear (autocommit)', null, () => marks.clearHandOverMark(SID(12)))
await drive('turn-ends.clear (autocommit)', null, () => turnEnds.clearTurnEndMark(SID(3), turnEndAt))
// The store's open: its schema check, backfills and checkpoint, before the first read is served.
sdb.closeDb()
st._resetSessionTrackerForTesting()
st.enterSessionStoreServerMode()
await drive('the store\'s open', null, () => st.listSessions())

// ── A host replica: its copy of the leader's rows and its own rows (session-db's own-row writer). ──
const KEY = 'devbox-replica'
sdb.closeDb()
st._resetSessionTrackerForTesting()
Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1', WALNUT_HOST_KEY: KEY })
role._resetServerRoleForTesting()
sdb.allowOwnRowWrites(KEY)
st.enterSessionStoreServerMode()
await st.createSessionRecord(SID(500), '', 'proj', '/tmp', { host: KEY, judge: 'host' } as never)
const copied = (sid: string, activity: string) => ({ claudeSessionId: sid, taskId: `t-${sid}`, project: 'proj', process_status: 'stopped', mode: 'default', startedAt: now(), lastActiveAt: now(), messageCount: 0, activity }) as never
await drive('the leader\'s rows copied', 'session-db.copy-write', () => sdb.applySessionCopyInSlices({ rows: [copied(SID(501), 'v1'), copied(SID(502), 'v1')], ownHost: KEY }))
await drive('replica: its own row written', 'tracker.update-record', () => st.updateSessionRecord(SID(500), { activity: 'mine' }))
await drive('replica: a starting row claimed (copy writer)', null, () => sdb.claimStartingRow(SID(503), copied(SID(503), 'starting')))

console.log(JSON.stringify({ drives }))
process.exit(0)

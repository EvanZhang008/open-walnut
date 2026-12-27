/**
 * A Codex turn a restart cut goes on by itself although a session object reads the line that closed it:
 * its page was open, or only the service that runs it restarted (src/core/sessions/cut-acp-turns.ts).
 * 2026-12-27: that line's turn end was told first, the row read idle, its task was handed back, and restart
 * recovery refused it ("task phase changed"), so the turn never went on.
 * Real: SessionRunner, AcpSession, the stores, the phase, restart recovery. The journal's line is made up and
 * the resume is recorded, not sent.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('walnut-acp-cut-turn'))
import { SID, harness, probeSetup, probeTeardown } from '../helpers/runner-probe-harness.js'
import { AcpSession } from '../../src/providers/acp-session.js'
import { getSessionByClaudeId, listSessions, updateSessionRecord } from '../../src/core/session-tracker.js'
import { resolveAutoRecoverConfig, startSessionAutoRecover } from '../../src/core/session-auto-recover.js'
import { lookForCutAcpTurns } from '../../src/core/sessions/cut-acp-turns.js'
import { noteRestartDeath } from '../../src/core/sessions/restart-death.js'
import { applySessionPhase } from '../../src/core/phase.js'
import { getTask } from '../../src/core/task-manager.js'

const RUNTIME = 'acp-0011223344556677'
const line = (reason: string) => JSON.stringify({ kind: 'meta', ts: 1, event: { type: 'turn-interrupted', reason, commandId: 'c1' } })
let recovery: ReturnType<typeof startSessionAutoRecover>
let resumed: string[] = []
/** Where this test's line ends in the journal: past any an earlier test's late write left on the same session's row. */
let end = 0

beforeEach(async () => {
  await probeSetup()
  resumed = []
  end += 100
  recovery = startSessionAutoRecover(
    { ...resolveAutoRecoverConfig(), delayMs: 1_500, staggerMs: 10, maxLoadPerCpu: 1e9 },
    { send: async (sid: string) => { resumed.push(sid) }, fetchSnapshot: async () => null, recoveryOwner: async () => 'server' } as never,
  )
})
afterEach(async () => { recovery.stop(); await probeTeardown() })

/** A Codex session at work, and an object that attaches to it. `held`: the runner has it already (only the service restarted). */
async function codex(held: boolean) {
  const h = harness({ running: false })
  h.internals.sessions.clear()
  await updateSessionRecord(SID, {
    process_status: 'running', pid: undefined, engine: 'codex', acpRuntimeId: RUNTIME, consumedOffset: end - 90,
    acpJournalPath: '/none', lastActiveAt: new Date().toISOString(),
  } as never)
  h.runner.init()
  const session = new AcpSession({
    taskId: 'gate-task', project: 'testproject', cwd: '/tmp', engine: 'codex', mode: 'bypass', providerSessionId: SID, runtimeId: RUNTIME,
  } as never) as unknown as { seedReplayCursor(): Promise<void>; handleDaemonEvent(e: unknown): void; _cursorCommit: Promise<void> }
  await session.seedReplayCursor()
  const maps = h.runner as unknown as { acpSessions: Map<string, unknown>; acpAttachingSessions: Set<unknown> }
  if (held) maps.acpSessions.set('gate-task', session)
  else maps.acpAttachingSessions.add(session)
  /** The object reads the line; then the task's phase follows the turn's end as web/server.ts has it. */
  const reads = async (reason: string) => {
    session.handleDaemonEvent({ ev: 'jsonl', sid: RUNTIME, line: line(reason), v: end })
    await session._cursorCommit
    await vi.waitFor(() => expect(h.events.some((e) => e.name === 'session:result')).toBe(true))
    const ends = h.events.filter((e) => e.name === 'session:result')
    expect(ends).toHaveLength(1)
    await applySessionPhase('gate-task', 'session:result', 'server.ts:session-result', { sessionId: SID, ...(ends[0].data.processDied ? { processAlive: false } : {}) } as never)
  }
  return { reads }
}
const look = () => lookForCutAcpTurns({
  rows: listSessions, startedAt: Date.now() + 1_000, closed: async () => end, noteDeath: (row) => noteRestartDeath(row, 'journal', 'test', Date.now()),
})
async function goesOn() {
  await vi.waitFor(() => expect(resumed).toEqual([SID]), { timeout: 15_000 })
  expect((await getTask('gate-task')).phase).toBe('IN_PROGRESS')
}

it.each([[true], [false]])('the object reads the line first (held by the runner: %s)', async (held) => {
  const { reads } = await codex(held)
  await reads('daemon-restart')
  expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'server_restart', consumedOffset: end })
  await goesOn()
}, 30_000)

it.each([[true], [false]])('the look at the start finds it, then an object that attached before reads the line (held: %s)', async (held) => {
  const { reads } = await codex(held)
  expect(await look()).toEqual([SID])
  await reads('daemon-restart')
  expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'server_restart' })
  await goesOn()
}, 30_000)

it('a turn a person stopped stays stopped: its end is told as any other', async () => {
  const { reads } = await codex(true)
  await updateSessionRecord(SID, { personStop: { id: 'ps', at: new Date().toISOString(), by: 'person', how: 'turn' } })
  await reads('daemon-restart')
  expect(recovery.instance.hasPending(SID)).toBe(false)
  expect((await getSessionByClaudeId(SID))?.process_status).toBe('idle')
  expect((await getTask('gate-task')).phase).not.toBe('IN_PROGRESS')
}, 30_000)

it('a turn its user cancelled is no restart: nothing goes on', async () => {
  const { reads } = await codex(true)
  await reads('user-cancelled')
  expect(recovery.instance.hasPending(SID)).toBe(false)
  expect((await getSessionByClaudeId(SID))?.process_status).toBe('idle')
}, 30_000)

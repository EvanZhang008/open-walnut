/**
 * A fork whose CLI ended before its first line wrote no transcript (Claude Code writes a fork's file only with its first
 * stdin line). Its next start, carrying a message, forks again from its parent instead of starting an empty conversation
 * under its id (src/providers/untouched-fork.ts): a moved org node started idle, then ended by an idle timeout or a
 * restart, kept its whole history this way only.
 *
 * MACHINE SAFETY: nothing is spawned. The transport records its start and never resolves, the cwd check and the file
 * reader are stubs, and the data home is a temp dir (createMockConstants).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

const rec = vi.hoisted(() => ({
  starts: [] as string[][],
  /** Session ids whose transcript the host has. */
  written: new Set<string>(),
  /** What this server reads of a task's scope, for the tasks a test names (task id → the read). */
  scope: new Map<string, { sharing: 'shared' | 'scoped' }>(),
  /** Session ids whose row carries a router's profile (a real one needs its area and its task: router/history-write.ts). */
  routers: new Set<string>(),
}))

vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/providers/session-manager.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createSessionManager: () => ({
    isRemote: false, hasPipe: false, processName: 'claude', pid: null, outputFile: null, host: null,
    renameForSession: () => {},
    start: (opts: { args: string[] }) => { rec.starts.push([...opts.args]); return new Promise(() => {}) },
  }),
  registerSessionManager: () => {},
  unregisterSessionManager: () => {},
}))
vi.mock('../../src/providers/cwd-check.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  checkCwdExists: async () => ({ ok: true }),
}))
vi.mock('../../src/core/daemon-file-reader.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  DaemonFileReader: class {
    async probeSessionPath(sid: string) { return rec.written.has(sid) ? `/projects/-work/${sid}.jsonl` : null }
    async streamHeldConversation() { return false }
    async readCostState() { return null }
  },
}))

// A row a test names as a router's is read with a router's profile; every other read and write is the store's own.
vi.mock('../../src/core/session-tracker.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/session-tracker.js')>()
  return {
    ...real,
    getSessionByClaudeId: async (sid: string) => {
      const row = await real.getSessionByClaudeId(sid)
      return row && rec.routers.has(sid) ? { ...row, profile: { ...row.profile, areaId: 'area-1', areaRole: 'router' } } : row
    },
  }
})
// A task a test names answers the scope it gave; any other is read as it is (the test home holds no task).
vi.mock('../../src/core/router/context-sharing.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/router/context-sharing.js')>()
  return { ...real, taskContextSharing: async (from: string, to: string | undefined) => rec.scope.get(from) ?? real.taskContextSharing(from, to) }
})

import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { CopyRefusedError } from '../../src/providers/delivery-failure.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { forkAgainArgs, forkAgainFrom } from '../../src/providers/untouched-fork.js'

// Each test its own ids and tasks (the records stay in the test home, and a task has one active session).
let n = 0
let OWN = '', PARENT = '', ROOT = '', TASK = ''
const id = (k: number) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n * 10 + k).padStart(12, '0')}`
const OWN_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-0000000000f1'
const PARENT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-0000000000f0'
const ROOT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-0000000000e0'

async function startWithMessage(message = 'the first message after the move'): Promise<string[]> {
  const s = new ClaudeCodeSession(TASK, 'proj')
  s.send(message, '/work', OWN, undefined, 'claude-opus-4-8')
  for (let i = 0; i < 1000 && !rec.starts.length; i++) await new Promise((r) => setTimeout(r, 10))
  expect(rec.starts).toHaveLength(1)
  return rec.starts[0]!
}
const after = (args: string[], f: string) => args[args.indexOf(f) + 1]

describe('a fork that never wrote its conversation', () => {
  beforeEach(() => {
    rec.starts = []; rec.written = new Set(); rec.scope = new Map(); rec.routers = new Set()
    n++
    OWN = id(1); PARENT = id(2); ROOT = id(3); TASK = `t-fork-${n}`
  })

  it('forks again from its parent, under its own id, at the next start that carries a message', async () => {
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    rec.written.add(PARENT)
    const args = await startWithMessage()
    expect(after(args, '--resume')).toBe(PARENT)
    expect(args).toContain('--fork-session')
    expect(after(args, '--session-id')).toBe(OWN)
    expect(args.filter((a) => a === '--resume')).toHaveLength(1)
  })

  it('a restart with no message (Restart, a mode change) forks it again too, never "No conversation found"', async () => {
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    rec.written.add(PARENT)
    const args = await startWithMessage('')
    expect(after(args, '--resume')).toBe(PARENT)
    expect(args).toContain('--fork-session')
    expect(after(args, '--session-id')).toBe(OWN)
  })

  it('a restart with no message of a fork that wrote its conversation resumes it as it is', async () => {
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    rec.written.add(PARENT)
    rec.written.add(OWN)
    const args = await startWithMessage('')
    expect(after(args, '--resume')).toBe(OWN)
    expect(args).not.toContain('--fork-session')
  })

  it('walks past a parent that is itself an untouched fork', async () => {
    await createSessionRecord(PARENT, `${TASK}-parent`, 'proj', '/work', { forkedFromSessionId: ROOT })
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    rec.written.add(ROOT)
    const args = await startWithMessage()
    expect(after(args, '--resume')).toBe(ROOT)
    expect(after(args, '--session-id')).toBe(OWN)
  })

  it('past a parent that is a rewind\'s copy nobody used, it forks again at that rewind\'s point', async () => {
    // 2026-12-23: the point stayed behind on the parent's row, and the fork held the turns the rewind had taken back.
    await createSessionRecord(PARENT, `${TASK}-parent`, 'proj', '/work', { forkedFromSessionId: ROOT, rewoundAtMessageUuid: 'line-the-rewind-kept', rewoundAtRowId: 'row-the-rewind-kept' })
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    rec.written.add(ROOT)
    const args = await startWithMessage()
    expect(after(args, '--resume')).toBe(ROOT)
    expect(after(args, '--resume-session-at')).toBe('line-the-rewind-kept')
    expect(args).toContain('--fork-session')
    expect(after(args, '--session-id')).toBe(OWN)
  })

  it('a rewind point of its own names a line of its parent: with that parent\'s conversation gone it starts under its own id, as before', async () => {
    // A session further up may never have held that line, so it is not resumed at it.
    await createSessionRecord(PARENT, `${TASK}-parent`, 'proj', '/work', { forkedFromSessionId: ROOT })
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT, rewoundAtMessageUuid: 'line-of-the-parent' })
    rec.written.add(ROOT)
    const args = await startWithMessage()
    expect(args).not.toContain('--resume')
    expect(args).not.toContain('--fork-session')
    expect(after(args, '--session-id')).toBe(OWN)
  })

  it('a session that is not a fork still starts under its own id, as before', async () => {
    await createSessionRecord(OWN, TASK, 'proj', '/work', {})
    rec.written.add(PARENT)
    const args = await startWithMessage()
    expect(args).not.toContain('--resume')
    expect(args).not.toContain('--fork-session')
    expect(after(args, '--session-id')).toBe(OWN)
  })

  it('a fork whose ancestors have no transcript either starts under its own id', async () => {
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    const args = await startWithMessage()
    expect(args).not.toContain('--fork-session')
    expect(after(args, '--session-id')).toBe(OWN)
  })
})

/**
 * Forked again from its parent, an untouched fork copies that conversation: the copy a fork's
 * start makes, made later by a send or a Restart. 2026-12-23: a copy the start's check refused
 * (its row was kept) was made by the next message to it, which asked nothing.
 */
describe('an untouched fork forked again passes the check a fork\'s start passes', () => {
  const HOW: Array<[string, string]> = [['a message to it', 'the first message after the move'], ['a restart with no message', '']]

  beforeEach(() => {
    rec.starts = []; rec.written = new Set(); rec.scope = new Map(); rec.routers = new Set()
    n++
    OWN = id(1); PARENT = id(2); ROOT = id(3); TASK = `t-fork-${n}`
  })

  /** The untouched fork OWN of PARENT, whose transcript its host has. */
  async function untouchedForkOf(parent: Parameters<typeof createSessionRecord>[4]): Promise<void> {
    await createSessionRecord(PARENT, `${TASK}-parent`, 'proj', '/work', parent)
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    rec.written.add(PARENT)
  }
  /** What a start of OWN that the check refuses fails with. Nothing was spawned. */
  async function refusal(message: string): Promise<unknown> {
    const s = new ClaudeCodeSession(TASK, 'proj')
    s.send(message, '/work', OWN, undefined, 'claude-opus-4-8')
    const err = await s.sessionReady.then(() => undefined, (e: unknown) => e)
    expect(rec.starts).toEqual([])
    return err
  }

  it.each(HOW)('a router\'s conversation, told by its session\'s profile, is not copied by %s', async (_how, message) => {
    rec.routers.add(PARENT)
    // Its task would let it through: the session's own profile says it first.
    rec.scope.set(`${TASK}-parent`, { sharing: 'shared' })
    await untouchedForkOf({})
    const err = await refusal(message)
    expect(err).toBeInstanceOf(CopyRefusedError)
    expect(err).toMatchObject({ status: 409, code: 'area_scoped' })
  })

  it.each(HOW)('nor the conversation of a router\'s task, by %s', async (_how, message) => {
    rec.scope.set(`${TASK}-parent`, { sharing: 'scoped' })
    await untouchedForkOf({})
    expect(await refusal(message)).toMatchObject({ status: 409, code: 'area_scoped' })
  })

  it.each(HOW)('a parent whose task this server cannot read is not copied either, and the refusal says to try again, by %s', async (_how, message) => {
    // No such task in this store: the read answers that it could not tell.
    await untouchedForkOf({})
    const err = await refusal(message)
    expect(err).toBeInstanceOf(CopyRefusedError)
    expect(err).toMatchObject({ status: 409, code: 'scope_unreadable' })
    expect((err as Error).message).toMatch(/could not be read here\. Try again in a moment\.$/)
  })

  it.each(HOW)('an ordinary task\'s conversation is copied as before, by %s', async (_how, message) => {
    rec.scope.set(`${TASK}-parent`, { sharing: 'shared' })
    await untouchedForkOf({})
    const args = await startWithMessage(message)
    expect(after(args, '--resume')).toBe(PARENT)
    expect(args).toContain('--fork-session')
    expect(after(args, '--session-id')).toBe(OWN)
  })

  it('with a delivery behind it, the refusal is told to the delivery, and the session is left stopped with the cause', async () => {
    rec.scope.set(`${TASK}-parent`, { sharing: 'scoped' })
    await untouchedForkOf({})
    const s = new ClaudeCodeSession(TASK, 'proj')
    const settled = new Promise<{ ok: boolean; err?: Error }>((resolve) => {
      s.send('a message to it', '/work', OWN, undefined, 'claude-opus-4-8', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        (ok, err) => resolve({ ok, err }))
    })
    const { ok, err } = await settled
    expect(ok).toBe(false)
    expect(err).toBeInstanceOf(CopyRefusedError)
    expect(rec.starts).toEqual([])
    // Not the "running" its spawn claimed, and the row says why the message was not delivered.
    expect(s.processStatus).toBe('stopped')
    await vi.waitFor(async () => {
      expect(await getSessionByClaudeId(OWN)).toMatchObject({ process_status: 'stopped', status_reason: 'message_not_delivered' })
    })
  })

  it('the parent it walks to is the one checked: a router two forks up is not copied', async () => {
    rec.routers.add(ROOT)
    await createSessionRecord(ROOT, `${TASK}-root`, 'proj', '/work', {})
    await createSessionRecord(PARENT, `${TASK}-parent`, 'proj', '/work', { forkedFromSessionId: ROOT })
    await createSessionRecord(OWN, TASK, 'proj', '/work', { forkedFromSessionId: PARENT })
    rec.written.add(ROOT)
    expect(await refusal('a message to it')).toMatchObject({ status: 409, code: 'area_scoped' })
  })
})

describe('forkAgainFrom / forkAgainArgs', () => {
  const found = (have: string[]) => async (sid: string) => have.includes(sid)
  it('keeps a rewind\'s cut, and never walks past a rewind\'s own parent', async () => {
    const rw = { forkedFromSessionId: PARENT_ID, rewoundAtMessageUuid: 'u-cut' }
    const above = async () => ({ forkedFromSessionId: ROOT_ID })
    expect(await forkAgainFrom(rw, { found: found([PARENT_ID]), rowOf: above })).toEqual({ parent: PARENT_ID, rewoundAt: 'u-cut' })
    expect(await forkAgainFrom(rw, { found: found([ROOT_ID]), rowOf: above })).toBeNull()
    const args = ['-p', '--resume', OWN_ID, '--resume-session-at', 'old', '--verbose']
    forkAgainArgs(args, OWN_ID, { parent: PARENT_ID, rewoundAt: 'u-cut' })
    expect(args).toEqual(['-p', '--resume', PARENT_ID, '--fork-session', '--session-id', OWN_ID, '--resume-session-at', 'u-cut', '--verbose'])
  })

  it('past a parent with no transcript it takes that parent\'s cut, and never walks past the session the cut names', async () => {
    const plain = { forkedFromSessionId: PARENT_ID }
    const rowOf = async (s: string) => (s === PARENT_ID ? { forkedFromSessionId: ROOT_ID, rewoundAtMessageUuid: 'u-above' } : { forkedFromSessionId: 'further-up' })
    expect(await forkAgainFrom(plain, { found: found([ROOT_ID]), rowOf })).toEqual({ parent: ROOT_ID, rewoundAt: 'u-above' })
    expect(await forkAgainFrom(plain, { found: found(['further-up']), rowOf })).toBeNull()
    // No cut on the way: the nearest ancestor with a transcript, whole, as before.
    expect(await forkAgainFrom(plain, { found: found(['further-up']), rowOf: async (s) => ({ forkedFromSessionId: s === PARENT_ID ? ROOT_ID : 'further-up' }) })).toEqual({ parent: 'further-up' })
  })

  it('never forks a scoped session, and stops on a cycle or a row that is gone', async () => {
    expect(await forkAgainFrom({ forkedFromSessionId: PARENT_ID, profile: { areaId: 'a-1' } as never }, { found: found([PARENT_ID]), rowOf: async () => undefined })).toBeNull()
    expect(await forkAgainFrom({ forkedFromSessionId: PARENT_ID }, { found: found([]), rowOf: async (s) => ({ forkedFromSessionId: s === PARENT_ID ? ROOT_ID : PARENT_ID }) })).toBeNull()
    expect(await forkAgainFrom({ forkedFromSessionId: PARENT_ID }, { found: found([ROOT_ID]), rowOf: async () => null })).toBeNull()
  })
})

describe('a move\'s fork on the session-server path', () => {
  it('is refused (the session server starts a fresh session, which would lose the conversation), not started fresh', async () => {
    const s = new SessionRunner() as unknown as { sdkClient: unknown; assertStartRouting(d: Record<string, unknown>): Promise<unknown> }
    s.sdkClient = { connected: true }
    await expect(s.assertStartRouting({ forkedFromSessionId: PARENT_ID, attributionSource: 'engine-switch' })).rejects.toThrow(/cannot fork/)
    // Without the session server the move's fork goes through the CLI (no row of the parent here: nothing was read of it).
    s.sdkClient = null
    await expect(s.assertStartRouting({ forkedFromSessionId: PARENT_ID, attributionSource: 'engine-switch' })).resolves.toEqual({})
  })
})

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

import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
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
    rec.starts = []; rec.written = new Set()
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

describe('forkAgainFrom / forkAgainArgs', () => {
  const found = (have: string[]) => async (sid: string) => have.includes(sid)
  it('keeps a rewind\'s cut, and never walks past a rewind\'s own parent', async () => {
    const rw = { forkedFromSessionId: PARENT_ID, rewoundAtMessageUuid: 'u-cut' }
    expect(await forkAgainFrom(rw, { found: found([PARENT_ID]), parentOf: async () => ROOT_ID })).toEqual({ parent: PARENT_ID, rewoundAt: 'u-cut' })
    expect(await forkAgainFrom(rw, { found: found([ROOT_ID]), parentOf: async () => ROOT_ID })).toBeNull()
    const args = ['-p', '--resume', OWN_ID, '--resume-session-at', 'old', '--verbose']
    forkAgainArgs(args, OWN_ID, { parent: PARENT_ID, rewoundAt: 'u-cut' })
    expect(args).toEqual(['-p', '--resume', PARENT_ID, '--fork-session', '--session-id', OWN_ID, '--resume-session-at', 'u-cut', '--verbose'])
  })

  it('never forks a scoped session, and stops on a cycle', async () => {
    expect(await forkAgainFrom({ forkedFromSessionId: PARENT_ID, profile: { areaId: 'a-1' } as never }, { found: found([PARENT_ID]), parentOf: async () => undefined })).toBeNull()
    expect(await forkAgainFrom({ forkedFromSessionId: PARENT_ID }, { found: found([]), parentOf: async (s) => (s === PARENT_ID ? ROOT_ID : PARENT_ID) })).toBeNull()
  })
})

describe('a move\'s fork on the session-server path', () => {
  it('is refused (the session server starts a fresh session, which would lose the conversation), not started fresh', async () => {
    const s = new SessionRunner() as unknown as { sdkClient: unknown; assertStartRouting(d: Record<string, unknown>): Promise<void> }
    s.sdkClient = { connected: true }
    await expect(s.assertStartRouting({ forkedFromSessionId: PARENT_ID, attributionSource: 'engine-switch' })).rejects.toThrow(/cannot fork/)
    // Without the session server the move's fork goes through the CLI.
    s.sdkClient = null
    await expect(s.assertStartRouting({ forkedFromSessionId: PARENT_ID, attributionSource: 'engine-switch' })).resolves.toBeUndefined()
  })
})

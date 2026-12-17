/**
 * A fresh start whose record does not exist yet (a host replica writes its own row only once its
 * spawn is confirmed, claude-code-session.ts persistSessionRecord) commits no status before the
 * row: the start's status is said by the persist's own write, once the row is there.
 *
 * 2026-12-17 on a host replica: every own start logged "failed to commit session status event ...
 * Session not found", the status of the send path written before the spawn's persist made the row.
 * Nothing was lost (the persist said the status again), but every start warned.
 *
 * MACHINE SAFETY: nothing is spawned. The transport is a stub, the cwd check and the file reader are
 * stubs, the liveness monitor is off, and the data home is a temp dir.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

const rec = vi.hoisted(() => ({
  startError: null as Error | null,
  starts: [] as Array<{ args: string[]; resume: boolean }>,
  logs: [] as unknown[][],
  probe: undefined as string | null | undefined,
  /** Transcripts the probe finds by id (a fork's parent); any other id answers `probe`. */
  found: new Map<string, string>(),
  streamHeld: undefined as boolean | undefined,
  confirmStart: false,
  /** The spawn is neither confirmed nor refused yet. */
  hold: false,
  output: null as ((event: { line: string; v: number }) => void) | null,
}))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-start-status-before-row'))
vi.mock('../../src/logging/index.js', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  const recorder: Record<string, unknown> = new Proxy(function recordLog() {}, {
    get: (_t, k) => (k === 'then' ? undefined : recorder),
    apply: (_t, _this, args: unknown[]) => { rec.logs.push(args) },
  }) as never
  return { ...real, log: recorder }
})
vi.mock('../../src/providers/session-manager.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createSessionManager: () => ({
    isRemote: true, hasPipe: false, processName: 'claude', pid: null, outputFile: null, host: 'devbox', fileSize: 0,
    renameForSession: () => {},
    isAlive: async () => false,
    stop: async () => {}, stopTail: () => {}, detach: () => {},
    start: (opts: { args: string[]; resume: boolean; onOutput: (event: { line: string; v: number }) => void }) => {
      rec.starts.push({ args: [...opts.args], resume: opts.resume })
      rec.output = opts.onOutput
      if (rec.hold) return new Promise(() => {})
      return rec.confirmStart ? Promise.resolve({ pid: 4242, outputFile: '/tmp/start-status-before-row.jsonl', fileSize: 0 }) : Promise.reject(rec.startError)
    },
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
    async probeSessionPath(sid: string) { return rec.found.get(sid) ?? rec.probe }
    async streamHeldConversation() { return rec.streamHeld }
    async readCostState() { return null }
  },
}))

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'

const SIDS = Array.from({ length: 4 }, (_, i) => `aaaaaaaa-bbbb-4ccc-8ddd-0000000000c${i}`)
let nth = 0
type Internals = { startLivenessMonitor(): void }

beforeEach(() => {
  rec.startError = null
  rec.starts.length = 0
  rec.logs.length = 0
  rec.confirmStart = true
  rec.hold = false
  rec.output = null
  vi.spyOn(ClaudeCodeSession.prototype as unknown as Internals, 'startLivenessMonitor').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

const said = (text: string) => rec.logs.filter((args) => JSON.stringify(args).includes(text))

function start(sid: string): ClaudeCodeSession {
  const s = new ClaudeCodeSession('', 'proj')
  s.send('hello', '/tmp', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { preassignedSessionId: sid })
  return s
}

describe('a fresh start whose record is written after its spawn', () => {
  it('logs no failed status commit and no "Session not found"; the row lands running', async () => {
    const sid = SIDS[nth++]!
    const s = start(sid)
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).toBe('running'), { timeout: 10_000 })
    // The status commits chained behind the persist have run.
    await new Promise((r) => setTimeout(r, 100))
    expect(said('failed to commit session status event')).toEqual([])
    expect(said('Session not found')).toEqual([])
    s.detach()
  })

  it('control: a start whose record exists already commits its status before the spawn is confirmed, as before', async () => {
    const sid = SIDS[nth++]!
    await createSessionRecord(sid, '', 'proj', '/tmp', { initialProcessStatus: 'stopped' })
    rec.hold = true
    const s = start(sid)
    await vi.waitFor(() => expect(rec.starts).toHaveLength(1), { timeout: 10_000 })
    // The spawn is still unconfirmed: only the send path's own status write can have made it running.
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).toBe('running'), { timeout: 10_000 })
    expect(said('failed to commit session status event')).toEqual([])
    s.detach()
  })
})

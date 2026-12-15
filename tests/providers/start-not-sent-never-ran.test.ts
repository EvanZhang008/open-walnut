/**
 * A fresh start that never reached its host ran no CLI, so no conversation exists under its
 * id. Its record says so (SessionRecord.startRefused, kind START_NOT_SENT), and the next
 * delivery starts it under the same id (`--session-id`) instead of a `--resume` that dies on
 * "No conversation found", also where the transcript probe cannot answer (a host that resumes
 * a session its leader handed it).
 *
 * 2026-12-14: a task started while clouddev was off the host network; restart recovery sent
 * its line again once clouddev answered, the resume went to clouddev's own Walnut server, its
 * probe could not tell whether the transcript existed, and the CLI died twice on
 * "No conversation found" (Walnut Health: Background errors keep happening).
 *
 * MACHINE SAFETY: nothing is spawned. The transport is a stub, the cwd check and the file
 * reader are stubs, the liveness monitor is off, and the data home is a temp dir.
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
  output: null as ((event: { line: string; v: number }) => void) | null,
}))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-start-not-sent-never-ran'))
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
      return rec.confirmStart ? Promise.resolve({ pid: 4242, outputFile: '/tmp/start-not-sent.jsonl', fileSize: 0 }) : Promise.reject(rec.startError)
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

import { ClaudeCodeSession, freshStartRanNoCli } from '../../src/providers/claude-code-session.js'
import { markLinkFailure } from '../../src/providers/link-failure.js'
import { ClaudeRuntimeMissingError, SessionHeldElsewhereError } from '../../src/providers/delivery-failure.js'
import { CwdMissingError } from '../../src/providers/cwd-check.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { START_NOT_SENT } from '../../src/core/types.js'

const SIDS = Array.from({ length: 8 }, (_, i) => `aaaaaaaa-bbbb-4ccc-8ddd-0000000000b${i}`)
let SID = SIDS[0]!
let nth = 0
const UNREACHABLE = () => markLinkFailure(new Error('devbox is not online on the host network: this machine could not reach it'), 'no-link')

type Internals = { startLivenessMonitor(): void }

/** A fresh start under a preassigned id whose record exists already (as a task's start writes it). */
async function freshStart(): Promise<ClaudeCodeSession> {
  await createSessionRecord(SID, '', 'proj', '/tmp', { initialProcessStatus: 'stopped' })
  const s = new ClaudeCodeSession('', 'proj')
  s.send('hello', '/tmp', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { preassignedSessionId: SID })
  return s
}

function resumeWithMessage(): ClaudeCodeSession {
  const s = new ClaudeCodeSession('', 'proj')
  s.send('hello again', '/tmp', SID, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => {})
  return s
}

const failedStarts = () => rec.logs.filter((args) => args[0] === 'transport start failed').length

beforeEach(() => {
  rec.startError = null
  rec.starts.length = 0
  rec.logs.length = 0
  rec.probe = undefined
  rec.found.clear()
  rec.streamHeld = undefined
  rec.confirmStart = false
  rec.output = null
  // Each case its own session: the data home is shared by the file.
  SID = SIDS[nth++]!
  vi.spyOn(ClaudeCodeSession.prototype as unknown as Internals, 'startLivenessMonitor').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('a fresh start that never reached its host', () => {
  it('is marked as having run no CLI, and its next delivery starts it under the same id even when the probe cannot tell', async () => {
    rec.startError = UNREACHABLE()
    const first = await freshStart()
    await vi.waitFor(async () => {
      expect((await getSessionByClaudeId(SID))?.startRefused).toMatchObject({ kind: START_NOT_SENT })
    }, { timeout: 10_000 })
    first.detach()

    // The resume restart recovery makes once the host answers; the probe cannot answer (undefined).
    rec.startError = new Error('stop here')
    const second = resumeWithMessage()
    await vi.waitFor(() => expect(rec.starts).toHaveLength(2), { timeout: 10_000 })
    const args = rec.starts[1]!.args
    expect(args).not.toContain('--resume')
    expect(args[args.indexOf('--session-id') + 1]).toBe(SID)
    expect(rec.starts[1]!.resume).toBe(false)
    second.detach()
  })

  it('control: a resume of a session whose CLI ran keeps --resume when the probe cannot tell', async () => {
    rec.startError = UNREACHABLE()
    const first = await freshStart()
    await vi.waitFor(async () => expect((await getSessionByClaudeId(SID))?.startRefused).toBeTruthy(), { timeout: 10_000 })
    first.detach()
    // Its CLI ran since (its init clears the mark).
    await updateSessionRecord(SID, { startRefused: undefined })

    rec.startError = new Error('stop here')
    const second = resumeWithMessage()
    await vi.waitFor(() => expect(rec.starts).toHaveLength(2), { timeout: 10_000 })
    expect(rec.starts[1]!.args[rec.starts[1]!.args.indexOf('--resume') + 1]).toBe(SID)
    expect(rec.logs.some((args) => args[0] === 'resume: whether the conversation was written could not be told; keeping --resume')).toBe(true)
    second.detach()
  })

  it('a CLI that starts clears a mark left on its session, whatever start ran it', async () => {
    await createSessionRecord(SID, '', 'proj', '/tmp', { initialProcessStatus: 'stopped' })
    await updateSessionRecord(SID, { startRefused: { at: new Date().toISOString(), kind: START_NOT_SENT } })
    // A plain resume the switch does not touch (the transcript was found), whose CLI starts.
    rec.probe = '/projects/-tmp/session.jsonl'
    rec.confirmStart = true
    const s = resumeWithMessage()
    await vi.waitFor(() => expect(rec.output).not.toBeNull(), { timeout: 10_000 })
    expect(rec.starts[0]!.args[rec.starts[0]!.args.indexOf('--resume') + 1]).toBe(SID)
    rec.output!({ line: JSON.stringify({ type: 'system', subtype: 'init', session_id: SID, model: 'test', tools: [], cwd: '/tmp' }), v: 1 })
    await vi.waitFor(async () => expect((await getSessionByClaudeId(SID))?.startRefused).toBeUndefined(), { timeout: 10_000 })
    s.detach()
  })
})

/**
 * Every later start of a session marked never run, with or without a message: a restart or a
 * mode change carries none, and must not die on "No conversation found" either. Proof the
 * conversation ran (a turn on its record, an answer in its stream) keeps the resume.
 */
describe('a later start of a session marked never run', () => {
  let n = 0
  const sid = () => `aaaaaaaa-bbbb-4ccc-8ddd-1000000${String(++n).padStart(5, '0')}`

  async function marked(id: string, extra: Record<string, unknown> = {}): Promise<void> {
    await createSessionRecord(id, '', 'proj', '/tmp', { initialProcessStatus: 'stopped' })
    await updateSessionRecord(id, { startRefused: { at: new Date().toISOString(), kind: START_NOT_SENT }, ...extra })
  }

  /** The args of the next start of `id`: a delivery carries `message`, a restart carries none. */
  async function laterStart(id: string, message: string): Promise<{ args: string[]; resume: boolean }> {
    rec.startError = new Error('stop here')
    const before = rec.starts.length
    const s = new ClaudeCodeSession('', 'proj')
    s.send(message, '/tmp', id, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, () => {})
    await vi.waitFor(() => expect(rec.starts.length).toBe(before + 1), { timeout: 10_000 })
    s.detach()
    return rec.starts[before]!
  }

  it('a restart with no message starts it under the same id when the probe cannot tell', async () => {
    const id = sid()
    await marked(id)
    const next = await laterStart(id, '')
    expect(next.resume).toBe(false)
    expect(next.args).not.toContain('--resume')
    expect(next.args[next.args.indexOf('--session-id') + 1]).toBe(id)
  })

  it('a fork restarted with no message forks again from its parent, never an empty start', async () => {
    const id = sid()
    const parent = sid()
    rec.found.set(parent, `/projects/-tmp/${parent}.jsonl`)
    await marked(id, { forkedFromSessionId: parent })
    const next = await laterStart(id, '')
    expect(next.args[next.args.indexOf('--resume') + 1]).toBe(parent)
    expect(next.args).toContain('--fork-session')
    expect(next.resume).toBe(false)
    expect(next.args[next.args.indexOf('--session-id') + 1]).toBe(id)
  })

  it('a marked fork whose parent cannot be found starts fresh on a restart, as its delivery does (its resume can only die)', async () => {
    for (const message of ['go on', '']) {
      const id = sid()
      await marked(id, { forkedFromSessionId: sid() })
      const next = await laterStart(id, message)
      expect(next.args).not.toContain('--resume')
      expect(next.args[next.args.indexOf('--session-id') + 1]).toBe(id)
    }
  })

  it('control: an unmarked untouched fork keeps --resume on a restart when the probe cannot tell', async () => {
    const id = sid()
    const parent = sid()
    rec.found.set(parent, `/projects/-tmp/${parent}.jsonl`)
    await createSessionRecord(id, '', 'proj', '/tmp', { initialProcessStatus: 'stopped' })
    await updateSessionRecord(id, { forkedFromSessionId: parent })
    const next = await laterStart(id, '')
    expect(next.args[next.args.indexOf('--resume') + 1]).toBe(id)
    expect(next.args).not.toContain('--fork-session')
  })

  // Every answer the two checks can give, on both paths: a marked session switches exactly when
  // no transcript was found and its stream did not show an answer.
  const transcript = (id: string) => `/projects/-tmp/${id}.jsonl`
  const cases: Array<[string, string, (id: string) => string | null | undefined, boolean | undefined, boolean]> = []
  for (const [path, message] of [['a delivery', 'go on'], ['a restart', '']] as const) {
    for (const [probeName, probe] of [['found', transcript], ['absent', () => null], ['unknown', () => undefined]] as const) {
      for (const held of [true, false, undefined]) {
        cases.push([`${path}, transcript ${probeName}, stream answered ${String(held)}`, message, probe, held, probeName !== 'found' && held !== true])
      }
    }
  }
  it.each(cases)('%s', async (_name, message, probe, held, switches) => {
    const id = sid()
    await marked(id)
    rec.probe = probe(id)
    rec.streamHeld = held
    const next = await laterStart(id, message)
    if (switches) {
      expect(next.args).not.toContain('--resume')
      expect(next.args[next.args.indexOf('--session-id') + 1]).toBe(id)
    } else {
      expect(next.args[next.args.indexOf('--resume') + 1]).toBe(id)
      expect(next.args).not.toContain('--session-id')
    }
  })

  it.each([['a delivery', 'go on'], ['a restart', '']])('%s keeps --resume once its record shows a turn ran, whatever a stale mark says', async (_name, message) => {
    const id = sid()
    await marked(id, { firstTurnAt: new Date().toISOString() })
    const next = await laterStart(id, message)
    expect(next.args[next.args.indexOf('--resume') + 1]).toBe(id)
    expect(next.args).not.toContain('--session-id')
  })
})

/**
 * Every failure kind of a fresh start, sorted: only proof that nothing ran marks the session.
 * A new failure kind lands on the safe side (not marked) unless it proves no CLI started.
 */
describe('which failures of a fresh start prove no CLI ran', () => {
  const sent = { spawnResolved: false, startSent: true }
  it.each<[string, () => unknown, { spawnResolved: boolean; startSent: boolean }, boolean]>([
    ['a link that never carried the start', UNREACHABLE, sent, true],
    ['a failure before the start went out', () => new Error('anything'), { spawnResolved: false, startSent: false }, true],
    ['its folder is gone on the host', () => new CwdMissingError('Working directory does not exist'), sent, true],
    ['a lost answer after the start went out', () => markLinkFailure(new Error('connection closed'), 'lost'), sent, false],
    ['no answer after the start went out', () => markLinkFailure(new Error('connection closed'), 'no-answer'), sent, false],
    ['an unknown outcome', () => new Error('daemon command timeout: start (30000ms)'), sent, false],
    ['the start ran and its message was not delivered', () => new Error('Session started, but the queued message was not delivered'), sent, false],
    ['an untagged refusal after the start went out', () => new Error('devbox already has a running CLI for this session (started by this daemon)'), sent, false],
    ['another process holds the session', () => new SessionHeldElsewhereError('devbox', 'session_live', 4242), sent, false],
    ['Claude Code is missing (marked with its own kind)', () => new ClaudeRuntimeMissingError('Runtime executable missing', 'claude_missing'), sent, false],
    ['a failure after the spawn was confirmed', UNREACHABLE, { spawnResolved: true, startSent: true }, false],
  ])('%s', (_name, error, o, ranNone) => {
    expect(freshStartRanNoCli(error(), o)).toBe(ranNone)
  })
})

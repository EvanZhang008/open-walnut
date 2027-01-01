/**
 * Session row writes a runner makes off a stream, each racing a write of the same field queued just
 * before it, or judged on a copy of the row read before such a write (src/providers/claude-code-session.ts):
 *
 * - cancelPendingPermission clears the prompt the row keeps. It read the row outside the write lock,
 *   so a persist of that prompt still queued behind the lock read as absent, the clear was skipped,
 *   then the persist landed: a prompt left in Needs Action for good.
 * - A live Walnut MCP mount marks the row's verdict 'pending', merged into the other servers'
 *   verdicts. It read the row outside the lock too, so an init's verdict still queued was merged
 *   over with the older row: the init's verdicts for the other servers were lost.
 * - An attach drops a stale prompt its record held; the clear wiped whatever prompt the row held by
 *   then, a new one persisted since included.
 * - A process's first init clears the refused-start mark: one still queued read as absent and stayed.
 * - A start that failed before its spawn is written failed: a spawn that did start and whose pid is
 *   still queued read as not spawned, and its row was written failed over it.
 * - A turn's end clears the in-place rewind anchor: a new rewind's anchor queued meanwhile was cleared.
 * - An attach heals a stale stream watermark judged on the record it was given: a row already reset
 *   to the new file meanwhile lost the follow-up said in it.
 * - An attach persists the prompt its daemon vouches for (no race on its record; a withdrawal after
 *   it is cleared in queue order), and a send clears a stale error unless a new error came.
 * - An init line writes the turn's status only after its record persist (or rename) and model write:
 *   a stop someone else wrote meanwhile (the stop coordinator's confirm) was written over with whatever
 *   the runner held by then, 'idle' after a short turn or 'running' mid-turn, on a CLI that was gone,
 *   and its persist or rename wrote back the pid the stop had cleared. A stop that was there before
 *   the line is not this race: the init still writes its turn running over it.
 *
 * Each race test holds the tracker's write lock, queues the first write behind it, runs the second
 * until it has made its decision, and only then lets the lock go. The init tests hold the init's
 * model write instead (holdTrackerCall), and run the turn's end and the stop while it waits; one
 * holds the write lock with the stop queued behind it and feeds the init line then. Real: the tracker and its SQLite
 * store, the runner's own code paths, a mock daemon for the attach. Faked: the session port's
 * tracker is the real one, wrapped to see each call; the mount's control request and server list.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-row-write-races'))
// The attach's reads of this machine's files: from the test's home, with no in-process daemon.
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { installSessionPort, type SessionPort, type SessionTrackerPort } from '../../src/core/sessions/session-port.js'
import { leaderSessionPort } from '../../src/core/sessions/session-port-leader.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { endKeptWork } from '../helpers/end-kept-work.js'
import type { SessionRecord } from '../../src/core/types.js'

const SID = '7a000000-0000-4000-8000-0000000000a1'
const REQ = 'permission-race-1'
const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')

interface Internals {
  claudeSessionId: string
  _active: boolean
  _clearStartRefusedAtInit: boolean
  _awaitUserDecision(requestId: string, request: Record<string, unknown>): void
  cancelPendingPermission(requestId: string): void
  _clearAllPermissionReEmitTimers(): void
  noteInitCapabilities(capabilities: unknown, replayed: boolean): void
  walnutMountInput(...args: unknown[]): Promise<unknown>
  readControlPayloadWithRequest(...args: unknown[]): Promise<Record<string, unknown> | null>
  tryLiveWalnutMount(state: { pid: number; tries: number; done: boolean }): Promise<void>
}
const runner = sessionRunner as unknown as {
  failUnspawnedStart(data: { preassignedSessionId?: string }, err: unknown): Promise<void>
  clearPendingResumeSessionAt(sessionId: string): void
  syncPhaseAfterSend(sessionId: string, source?: string, endsWait?: boolean): Promise<void>
}

interface Call { name: string; args: unknown[]; result: Promise<unknown> }
let calls: Call[] = []
let waiters: Array<() => void> = []
let events: Array<{ name: string; data: Record<string, unknown> }> = []

/** The first tracker call from index `from` on that `match` takes, once it is made. */
function callAfter(from: number, match: (c: Call) => boolean): Promise<Call> {
  return new Promise((resolve) => {
    const check = (): boolean => {
      const c = calls.slice(from).find(match)
      if (!c) return false
      resolve(c)
      waiters = waiters.filter((w) => w !== check)
      return true
    }
    if (!check()) waiters.push(check)
  })
}

/** A tracker call held before it runs: the first call `match` takes waits until `release()`. */
let held: { match: (name: string, args: unknown[]) => boolean; gate: Promise<void> } | null = null
function holdTrackerCall(match: (name: string, args: unknown[]) => boolean): { release: () => void } {
  let open!: () => void
  held = { match, gate: new Promise<void>((r) => { open = r }) }
  return { release: () => { held = null; open() } }
}

/** The real tracker, each call recorded as it is made. */
const seenTracker = new Proxy(tracker, {
  get(target, key) {
    const value = (target as Record<string | symbol, unknown>)[key]
    if (typeof value !== 'function') return value
    return (...args: unknown[]) => {
      const hold = held && held.match(String(key), args) ? held : null
      if (hold) held = null
      const out = hold
        ? hold.gate.then(() => (value as (...a: unknown[]) => unknown)(...args))
        : (value as (...a: unknown[]) => unknown)(...args)
      calls.push({ name: String(key), args, result: Promise.resolve(out) })
      for (const w of [...waiters]) w()
      return out
    }
  },
}) as unknown as SessionTrackerPort

/** The tracker's in-process write lock, held until `release()`: every write queued meanwhile waits. */
function holdTrackerLock(): { release: () => Promise<void> } {
  let open!: () => void
  const gate = new Promise<void>((r) => { open = r })
  const held = tracker._withSessionWriteLockForTesting(() => gate)
  return { release: async () => { open(); await held } }
}

/** Every recorded call settled, including any a settled one made. */
async function allSettled(): Promise<void> {
  for (let n = -1; n !== calls.length;) {
    n = calls.length
    await Promise.allSettled(calls.map((c) => c.result))
  }
}

/** The first write is issued: a call to updateSessionRecord on SID whose patch `match` takes. */
const firstWrite = (match: (patch: Record<string, unknown>) => boolean) =>
  callAfter(0, (c) => c.name === 'updateSessionRecord' && c.args[0] === SID && match(c.args[1] as Record<string, unknown>))

/**
 * The second write has made its decision: it read the row outside the lock (getSessionByClaudeId,
 * and that read answered), or it went to the conditional write that judges the row inside the lock.
 * With the fix this resolves when updateSessionRecordConditionally is called, maybe before it has
 * queued on the lock; the order that matters still holds, since the first write was called first
 * and both pass the same awaits before they queue (the held lock is what makes the old code fail).
 */
function secondWriteDecided(from: number): Promise<unknown> {
  return Promise.race([
    callAfter(from, (c) => c.name === 'getSessionByClaudeId' && c.args[0] === SID).then((c) => c.result),
    callAfter(from, (c) => c.name === 'updateSessionRecordConditionally' && c.args[0] === SID),
  ])
}

const prompt = (requestId: string) => ({ requestId, subtype: 'can_use_tool', toolName: 'Bash', input: { command: 'ls' }, receivedAt: new Date().toISOString() })

let session: ClaudeCodeSession
let inner: Internals

beforeEach(async () => {
  await endKeptWork()
  calls = []
  waiters = []
  held = null
  events = []
  bus.clear()
  bus.subscribe('write-races-observer', (e) => { events.push({ name: e.name, data: e.data as Record<string, unknown> }) }, { global: true })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
  const sessionDb = await import('../../src/core/session-db.js')
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  installSessionPort({
    ...leaderSessionPort,
    records: { tracker: seenTracker, loadTracker: async () => seenTracker },
    launch: {
      ...leaderSessionPort.launch,
      loadWalnutMcpMount: async () => ({ liveWalnutMcpServers: () => ({ walnut: { type: 'http', url: 'http://127.0.0.1:1/mcp' } }) }) as never,
    },
  } as SessionPort)
  session = new ClaudeCodeSession('task-write-races', 'proj', 'unused-cli')
  inner = session as unknown as Internals
  inner.claudeSessionId = SID
  inner._active = true
})

afterEach(async () => {
  await endKeptWork()
  inner._clearAllPermissionReEmitTimers()
  await allSettled()
  installSessionPort(null)
  bus.clear()
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/** A person's stop of SID, as the stop coordinator confirms it and terminateSession lets `runner` go. */
async function stopConfirmed(runner: ClaudeCodeSession): Promise<void> {
  type StopRequest = NonNullable<SessionRecord['stopRequest']>
  const request: StopRequest = { id: 'stop-init-race', requestedAt: new Date().toISOString(), by: 'human', why: 'asked', state: 'pending' }
  await tracker.updateSessionRecord(SID, { stopRequest: request })
  const { sessionStops } = await import('../../src/core/sessions/session-stop.js')
  const deps = (sessionStops as unknown as { deps: { confirm(sid: string, r: StopRequest): Promise<SessionRecord | null> } }).deps
  expect((await deps.confirm(SID, { ...request, state: 'confirmed' }))?.process_status).toBe('stopped')
  runner.detach()
}

const createRow = (extra: Parameters<typeof tracker.createSessionRecord>[4] = {}) =>
  tracker.createSessionRecord(SID, 'task-write-races', 'proj', '/repo/walnut', { initialProcessStatus: 'running', ...extra })

describe('a prompt cancel racing a write of the prompt queued before it', () => {
  beforeEach(async () => { await createRow() })

  it('a prompt cancelled while its persist still waits for the write lock leaves no prompt on the row', async () => {
    const lock = holdTrackerLock()
    try {
      inner._awaitUserDecision(REQ, { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } })
      // The persist is issued and waits behind the held lock.
      await firstWrite((p) => (p.pendingPermission as { requestId?: string } | undefined)?.requestId === REQ)
      const from = calls.length
      inner.cancelPendingPermission(REQ)
      await secondWriteDecided(from)
    } finally {
      await lock.release()
    }
    await allSettled()
    expect((await tracker.getSessionByClaudeId(SID))?.pendingPermission).toBeUndefined()
  })

  it('a cancel of one prompt while another prompt\'s persist waits ahead of it keeps the other prompt', async () => {
    const lock = holdTrackerLock()
    try {
      inner._awaitUserDecision('permission-other', { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'pwd' } })
      await firstWrite((p) => (p.pendingPermission as { requestId?: string } | undefined)?.requestId === 'permission-other')
      const from = calls.length
      inner.cancelPendingPermission(REQ)
      await secondWriteDecided(from)
    } finally {
      await lock.release()
    }
    await allSettled()
    expect((await tracker.getSessionByClaudeId(SID))?.pendingPermission?.requestId).toBe('permission-other')
  })
})

describe('a cancel of a session whose row is gone', () => {
  it('throws nothing, writes nothing and says no status change', async () => {
    await createRow()
    await tracker.updateSessionRecord(SID, { pendingPermission: prompt(REQ) })
    await tracker.deleteSessionRecords(new Set([SID]), 'test')
    events = []
    const from = calls.length
    expect(() => inner.cancelPendingPermission(REQ)).not.toThrow()
    await secondWriteDecided(from)
    await allSettled()
    for (const w of calls.slice(from).filter((c) => c.name.startsWith('updateSessionRecord'))) await expect(w.result).resolves.toBeNull()
    expect(await tracker.getSessionByClaudeId(SID)).toBeNull()
    expect(events.filter((e) => e.name === EventNames.SESSION_STATUS_CHANGED)).toEqual([])
  })
})

describe('a live mount mark racing an init verdict queued before it', () => {
  beforeEach(async () => {
    await createRow()
    vi.spyOn(inner, 'walnutMountInput').mockResolvedValue({ hostServesMcp: true })
    vi.spyOn(inner, 'readControlPayloadWithRequest').mockResolvedValue({ added: ['walnut'] })
  })

  /** The init's verdict write, as the runner makes it off an init: issued and waiting behind the held lock. */
  async function markBehindVerdict(verdict: Record<string, string>): Promise<Record<string, string> | undefined> {
    const lock = holdTrackerLock()
    try {
      void seenTracker.updateSessionRecord(SID, { mcpMountStatus: verdict }).catch(() => {})
      const from = calls.length
      await inner.tryLiveWalnutMount({ pid: 4242, tries: 0, done: false })
      await secondWriteDecided(from)
    } finally {
      await lock.release()
    }
    await allSettled()
    return (await tracker.getSessionByClaudeId(SID))?.mcpMountStatus
  }

  it('a live mount marked while an init verdict still waits for the write lock keeps both verdicts', async () => {
    // An init that listed `other` and not walnut.
    expect(await markBehindVerdict({ walnut: 'blocked', other: 'connected' })).toEqual({ other: 'connected', walnut: 'pending' })
  })

  it('a live mount marked while an init verdict that walnut is connected waits keeps connected, never pending', async () => {
    expect(await markBehindVerdict({ walnut: 'connected', other: 'connected' })).toEqual({ walnut: 'connected', other: 'connected' })
  })
})

describe('an attach that drops a stale prompt its record held', () => {
  let daemon: MockDaemon
  beforeAll(async () => { daemon = await createMockDaemon() })
  afterAll(async () => { await daemon.stop().catch(() => {}) })

  it('keeps a new prompt persisted after the record was read', async () => {
    await createRow({ pid: 99999, outputFile: '/tmp/nonexistent-write-races.jsonl', messageCount: 1 })
    await tracker.updateSessionRecord(SID, { pendingPermission: prompt('permission-stale') })
    // The record the attach goes from: read before the new prompt came.
    const record = (await tracker.getSessionByClaudeId(SID)) as SessionRecord
    await tracker.updateSessionRecord(SID, { pendingPermission: prompt('permission-new') })
    daemon.seedSession(SID, { alive: true, pid: 99999 })
    // The daemon has no pending request: the record's prompt is stale and is dropped.
    const attached = await ClaudeCodeSession.attachToExisting(record, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
    try {
      // The drop's clear of the record's prompt (either kind of write) is issued.
      await callAfter(0, (c) => c.name.startsWith('updateSessionRecord') && c.args[0] === SID
        && typeof c.args[1] === 'object' && 'pendingPermission' in (c.args[1] as object)
        && (c.args[1] as { pendingPermission?: unknown }).pendingPermission === undefined)
      await allSettled()
      expect((await tracker.getSessionByClaudeId(SID))?.pendingPermission?.requestId).toBe('permission-new')
    } finally {
      attached.detach()
      ;(attached as unknown as Internals)._clearAllPermissionReEmitTimers()
    }
  })
})

describe('an attach that persists the prompt its daemon vouches for', () => {
  // Its judgement on the record read before the attach is always true where it runs: the record's
  // own prompt is adopted first (Layer 2), so the persist runs only for a record with no prompt or a
  // stale one. What it races is a withdrawal of the prompt, cleared after it in queue order.
  let daemon: MockDaemon
  beforeAll(async () => { daemon = await createMockDaemon() })
  afterAll(async () => { await daemon.stop().catch(() => {}) })

  const DAEMON_REQ = 'permission-daemon'
  async function attachWithDaemonPrompt(): Promise<ClaudeCodeSession> {
    await createRow({ pid: 99999, outputFile: '/tmp/nonexistent-write-races.jsonl', messageCount: 1 })
    const record = (await tracker.getSessionByClaudeId(SID)) as SessionRecord
    daemon.seedSession(SID, {
      alive: true, pid: 99999,
      pendingCtrl: { reqId: DAEMON_REQ, toolName: 'Bash', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } }, receivedAt: Date.now() },
    })
    const attached = await ClaudeCodeSession.attachToExisting(record, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`)
    // The persist of the daemon's prompt is issued.
    await callAfter(0, (c) => c.name.startsWith('updateSessionRecord') && c.args[0] === SID
      && (c.args[1] as { pendingPermission?: { requestId?: string } }).pendingPermission?.requestId === DAEMON_REQ)
    return attached
  }

  it('persists the prompt to the row', async () => {
    const attached = await attachWithDaemonPrompt()
    try {
      await allSettled()
      expect((await tracker.getSessionByClaudeId(SID))?.pendingPermission?.requestId).toBe(DAEMON_REQ)
    } finally {
      attached.detach()
      ;(attached as unknown as Internals)._clearAllPermissionReEmitTimers()
    }
  })

  it('a withdrawal of the prompt made once its persist is issued leaves no prompt on the row', async () => {
    const attached = await attachWithDaemonPrompt()
    try {
      ;(attached as unknown as Internals).cancelPendingPermission(DAEMON_REQ)
      await allSettled()
      expect((await tracker.getSessionByClaudeId(SID))?.pendingPermission).toBeUndefined()
    } finally {
      attached.detach()
      ;(attached as unknown as Internals)._clearAllPermissionReEmitTimers()
    }
  })
})

describe('a stale stream watermark healed on attach', () => {
  // healStaleWatermark judges the record read before the attach: its watermark is from a dead stream
  // file (an offset past the new file's end, or another epoch), so the row is reset to the new file.
  const OLD_EPOCH = '1:100:1000'
  const NEW_EPOCH = '1:200:2000'
  const evidence = { fold: {}, fileSize: 100, streamEpoch: NEW_EPOCH }
  const heal = (record: SessionRecord) => (ClaudeCodeSession as unknown as {
    healStaleWatermark(s: ClaudeCodeSession, r: SessionRecord, e: typeof evidence): Promise<boolean | void>
  }).healStaleWatermark(session, record, evidence)
  const watermarks = () => inner as unknown as { _consumedOffset: number; _followupSaidV: number }

  /** The heal runs while the snapshot channel's reset to the new file and `meanwhile` wait for the lock. */
  async function healBehind(meanwhile: Array<Record<string, unknown>>): Promise<{ healed: boolean | void; record: SessionRecord }> {
    const record = (await tracker.getSessionByClaudeId(SID)) as SessionRecord
    const lock = holdTrackerLock()
    let healing: Promise<boolean | void> | undefined
    try {
      for (const patch of meanwhile) void tracker.updateSessionRecord(SID, patch as never).catch(() => {})
      const from = calls.length
      healing = heal(record)
      await callAfter(from, (c) => c.name.startsWith('updateSessionRecord') && c.args[0] === SID)
    } finally {
      await lock.release()
    }
    const healed = await healing
    await allSettled()
    return { healed, record }
  }

  beforeEach(async () => {
    await createRow()
    await tracker.updateSessionRecord(SID, { consumedOffset: 500, followupSaidV: 450, streamEpoch: OLD_EPOCH } as never)
    ;(inner as unknown as { _consumedOffset: number })._consumedOffset = 500
  })

  it('resets the row to the new file', async () => {
    expect(await heal((await tracker.getSessionByClaudeId(SID)) as SessionRecord)).toBe(true)
    expect(watermarks()).toMatchObject({ _consumedOffset: -1, _followupSaidV: -1 })
    await allSettled()
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row).toMatchObject({ consumedOffset: 0, streamEpoch: NEW_EPOCH })
    expect(row?.followupSaidV).toBeUndefined()
  })

  it('an attach whose heal lost to a row moved to the new file goes from that row, not healed', async () => {
    const { healed, record } = await healBehind([{ consumedOffset: 80, streamEpoch: NEW_EPOCH }, { followupSaidV: 90 }])
    // Not healed: the attach reads on from the row's watermark, so a result past it is still handled.
    expect(healed).toBe(false)
    expect(watermarks()).toMatchObject({ _consumedOffset: 80, _followupSaidV: 90 })
    expect(record).toMatchObject({ consumedOffset: 80, followupSaidV: 90, streamEpoch: NEW_EPOCH })
  })

  it('a row on the new file that read past the size the attach saw is not stale: it keeps its follow-up', async () => {
    // The evidence's size (100) is an earlier stat; the live stream read on to 150 and said a follow-up at 160.
    const { healed } = await healBehind([{ consumedOffset: 150, streamEpoch: NEW_EPOCH }, { followupSaidV: 160 }])
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ consumedOffset: 150, followupSaidV: 160, streamEpoch: NEW_EPOCH })
    expect(healed).toBe(false)
  })

  it('keeps what was written for the new file while its write waited for the lock', async () => {
    const record = (await tracker.getSessionByClaudeId(SID)) as SessionRecord
    const lock = holdTrackerLock()
    let healing: Promise<void> | undefined
    try {
      // The snapshot channel resets the row to the new file, and a follow-up end is said in it.
      void tracker.updateSessionRecord(SID, { consumedOffset: 80, streamEpoch: NEW_EPOCH } as never).catch(() => {})
      void tracker.updateSessionRecord(SID, { followupSaidV: 90 } as never).catch(() => {})
      const from = calls.length
      healing = heal(record)
      await callAfter(from, (c) => c.name.startsWith('updateSessionRecord') && c.args[0] === SID)
    } finally {
      await lock.release()
    }
    await healing
    await allSettled()
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ consumedOffset: 80, followupSaidV: 90, streamEpoch: NEW_EPOCH })
  })
})

describe('a first init clearing the refused-start mark', () => {
  it('clears a mark still waiting for the write lock', async () => {
    await createRow()
    inner._clearStartRefusedAtInit = false
    const lock = holdTrackerLock()
    try {
      void seenTracker.updateSessionRecord(SID, { startRefused: { at: new Date().toISOString(), kind: 'start_not_sent' } } as never).catch(() => {})
      const from = calls.length
      inner.noteInitCapabilities([], false)
      await secondWriteDecided(from)
    } finally {
      await lock.release()
    }
    await allSettled()
    expect((await tracker.getSessionByClaudeId(SID))?.startRefused).toBeUndefined()
  })
})

describe('a start that failed before its spawn', () => {
  it('is not written failed over a spawn whose pid still waits for the write lock', async () => {
    await createRow({ initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    const lock = holdTrackerLock()
    let failing: Promise<void> | undefined
    try {
      void seenTracker.updateSessionRecord(SID, { pid: 4242, process_status: 'running' }).catch(() => {})
      const from = calls.length
      failing = runner.failUnspawnedStart({ preassignedSessionId: SID }, new Error('host unknown'))
      await secondWriteDecided(from)
    } finally {
      await lock.release()
    }
    await failing
    await allSettled()
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ pid: 4242, process_status: 'running' })
  })
})

describe('a turn end closing the in-place rewind window', () => {
  it('keeps a new rewind anchor written while the clear waits behind it', async () => {
    await createRow()
    await tracker.updateSessionRecord(SID, { pendingResumeSessionAt: 'anchor-proved' })
    const lock = holdTrackerLock()
    try {
      void seenTracker.updateSessionRecord(SID, { pendingResumeSessionAt: 'anchor-new' }).catch(() => {})
      const from = calls.length
      runner.clearPendingResumeSessionAt(SID)
      // Its write (either kind) is issued, behind the new anchor's.
      await callAfter(from, (c) => (c.name === 'updateSessionRecord' || c.name === 'updateSessionRecordConditionally') && c.args[0] === SID)
    } finally {
      await lock.release()
    }
    await allSettled()
    expect((await tracker.getSessionByClaudeId(SID))?.pendingResumeSessionAt).toBe('anchor-new')
  })
})

describe('a send clearing the stale error of the session it resumes', () => {
  /** The send's phase step, during which `meanwhile` runs (after the send read the row, before it writes). */
  function sendPort(meanwhile: () => Promise<void>): void {
    installSessionPort({
      ...leaderSessionPort,
      records: { tracker: seenTracker, loadTracker: async () => seenTracker },
      tasks: {
        ...leaderSessionPort.tasks,
        loadPhase: async () => ({
          applySessionPhase: async () => { await meanwhile() },
          sendSourceReopensTerminal: () => false, isPersonSendSource: () => false, isChatSendSource: () => false,
        }) as never,
        loadTaskManager: async () => ({ touchLastSessionUpdate: async () => {} }) as never,
      },
    } as SessionPort)
  }

  beforeEach(async () => {
    await createRow()
    await tracker.updateSessionRecord(SID, { process_status: 'error', status_reason: 'api_error', errorMessage: 'API Error: overloaded' } as never)
  })

  it('keeps an error the send\'s own turn met meanwhile, even with the same words', async () => {
    sendPort(async () => {
      await tracker.updateSessionRecord(SID, { process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner' } as never)
      await tracker.updateSessionRecord(SID, { process_status: 'error', status_reason: 'api_error', errorMessage: 'API Error: overloaded' } as never)
    })
    await runner.syncPhaseAfterSend(SID, 'ui', false)
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row).toMatchObject({ process_status: 'error', errorMessage: 'API Error: overloaded' })
    expect(row?.activity).not.toBe('Processing follow-up...')
  })

  it('keeps an error written over the error with the same words meanwhile, the row never leaving error', async () => {
    // The send's resume fails again before the row leaves 'error' (a start the daemon refuses).
    const at = new Date(Date.now() + 1_000).toISOString()
    sendPort(async () => {
      await tracker.updateSessionRecord(SID, {
        process_status: 'error', status_reason: 'api_error', errorMessage: 'API Error: overloaded', last_status_change: at,
      } as never)
    })
    await runner.syncPhaseAfterSend(SID, 'ui', false)
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row).toMatchObject({ process_status: 'error', errorMessage: 'API Error: overloaded', last_status_change: at })
    expect(row?.activity).not.toBe('Processing follow-up...')
  })

  it('still clears the stale error when the session runs again with its own status time', async () => {
    sendPort(async () => {
      await tracker.updateSessionRecord(SID, {
        process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner',
        last_status_change: new Date(Date.now() + 1_000).toISOString(),
      } as never)
    })
    await runner.syncPhaseAfterSend(SID, 'ui', false)
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row?.errorMessage).toBeUndefined()
    expect(row).toMatchObject({ process_status: 'running', activity: 'Processing follow-up...' })
  })

  it('still clears the stale error when only a status field changed meanwhile, the row still in error', async () => {
    const before = (await tracker.getSessionByClaudeId(SID))?.statusRevision
    let meanwhile: number | undefined
    sendPort(async () => {
      meanwhile = (await tracker.updateSessionRecord(SID, { mode: 'plan' } as never)).statusRevision
    })
    await runner.syncPhaseAfterSend(SID, 'ui', false)
    // A status-only change: the revision moved, no new error came.
    expect(meanwhile).toBeDefined()
    expect(meanwhile).not.toBe(before)
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row?.errorMessage).toBeUndefined()
    expect(row).toMatchObject({ mode: 'plan', activity: 'Processing follow-up...' })
  })

  it('still clears the stale error once the session runs again', async () => {
    sendPort(async () => {
      await tracker.updateSessionRecord(SID, { process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner' } as never)
    })
    await runner.syncPhaseAfterSend(SID, 'ui', false)
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row?.errorMessage).toBeUndefined()
    expect(row).toMatchObject({ process_status: 'running', activity: 'Processing follow-up...' })
  })
})

describe('an init whose status write lands after a stop someone else wrote', () => {
  interface InitInternals {
    _processStatus: string
    _statusCommit: Promise<void>
    _transport: unknown
    _initEffortRead: boolean
    _modelCatalog: unknown
    handleStreamLine(line: string): void
  }
  let live: InitInternals
  const feed = (obj: Record<string, unknown>) => live.handleStreamLine(JSON.stringify(obj))
  const initLine = { type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-4-1' }

  beforeEach(async () => {
    await createRow()
    live = session as unknown as InitInternals
    // The turn a send started.
    live._processStatus = 'running'
    // The init's deferred settings and catalog reads: not part of this race.
    live._initEffortRead = true
    live._modelCatalog = { models: [], fetchedAt: Date.now() }
  })

  const personStops = () => stopConfirmed(session)

  /** The init line, its model write held behind a gate until `whileHeld` is done. */
  async function initWhile(whileHeld: () => Promise<void>): Promise<void> {
    const model = holdTrackerCall((name, args) => name === 'updateSessionRecord' && args[0] === SID
      && typeof args[1] === 'object' && args[1] !== null && 'model' in (args[1] as object))
    try {
      feed(initLine)
      await callAfter(0, (c) => c.name === 'updateSessionRecord' && 'model' in (c.args[1] as object))
      await whileHeld()
    } finally {
      model.release()
    }
    await session.sessionReady
    await live._statusCommit
  }

  it('a turn that ended and was stopped before the init wrote its status stays stopped', async () => {
    await initWhile(async () => {
      // The CLI stays up after its turn: a pipe the daemon reports alive, which the result handler
      // reads to say 'idle' (set after the init line, whose own handling renames a real transport).
      live._transport = {
        isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null,
        fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0, detach() {}, stopTail() {},
        processInbound: (text: string) => text,
      }
      feed({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: SID, num_turns: 1, duration_ms: 5 })
      expect(live._processStatus).toBe('idle')
      await live._statusCommit
      expect((await tracker.getSessionByClaudeId(SID))?.process_status).toBe('idle')
      await personStops()
    })
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
  })

  it('a turn stopped while it still ran, before the init wrote its status, stays stopped', async () => {
    await initWhile(async () => {
      await personStops()
    })
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
  })

  it('a stop that lands while the init\'s record persist waits keeps the row stopped and its pid cleared', async () => {
    // The process the stop ends: the row and the runner both name its pid.
    await tracker.updateSessionRecord(SID, { pid: 4242 })
    ;(session as unknown as { pid: number | null }).pid = 4242
    const persist = holdTrackerCall((name, args) => name === 'createSessionRecord' && args[0] === SID)
    try {
      feed(initLine)
      await callAfter(0, (c) => c.name === 'createSessionRecord' && c.args[0] === SID)
      await personStops()
    } finally {
      persist.release()
    }
    await session.sessionReady
    await live._statusCommit
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
    expect(row?.pid).toBeUndefined()
  })

  it('a row a stop ended before the init line is written running, its init\'s persist changing the row\'s mode', async () => {
    // Yesterday's stop; a person's send resumed the session, and the row still says the stop.
    await tracker.updateSessionRecord(SID, { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' } as never)
    // The persist writes the runner's mode: an edit of the stopped row after the line, not a new end.
    ;(session as unknown as { _mode: string })._mode = 'accept'
    await initWhile(async () => {})
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', mode: 'accept' })
  })

  it('a resume that got a new id, stopped while the init\'s rename waits, keeps the row stopped and its pid cleared', async () => {
    const NEW = '7a000000-0000-4000-8000-0000000000b2'
    await tracker.updateSessionRecord(SID, { pid: 4242 })
    // A resume of SID: the runner expected SID, the CLI came back under NEW.
    Object.assign(session as unknown as { pid: number | null; _expectedSessionId: string | null }, { pid: 4242, _expectedSessionId: SID })
    const rename = holdTrackerCall((name, args) => name === 'renameSessionId' && args[0] === SID && args[1] === NEW)
    try {
      feed({ ...initLine, session_id: NEW })
      await callAfter(0, (c) => c.name === 'renameSessionId' && c.args[0] === SID)
      await personStops()
    } finally {
      rename.release()
    }
    await session.sessionReady
    await live._statusCommit
    expect(await tracker.getSessionByClaudeId(SID)).toBeNull()
    const row = await tracker.getSessionByClaudeId(NEW)
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
    expect(row?.pid).toBeUndefined()
  })

  it('a resume that got a new id whose rename moves nothing writes the new id\'s ended row running with its pid', async () => {
    const NEW = '7a000000-0000-4000-8000-0000000000b3'
    // No row under the id the runner expected; an ended row already under the id the CLI came back with.
    await tracker.deleteSessionRecords(new Set([SID]), 'test')
    await tracker.createSessionRecord(NEW, 'task-write-races', 'proj', '/repo/walnut', { initialProcessStatus: 'running' })
    await tracker.updateSessionRecord(NEW, { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' } as never)
    Object.assign(session as unknown as { pid: number | null; _expectedSessionId: string | null }, { pid: 4242, _expectedSessionId: SID })
    const from = calls.length
    feed({ ...initLine, session_id: NEW })
    const rename = await callAfter(from, (c) => c.name === 'renameSessionId' && c.args[0] === SID && c.args[1] === NEW)
    expect(await rename.result).toBeNull()
    await session.sessionReady
    await live._statusCommit
    expect(await tracker.getSessionByClaudeId(NEW)).toMatchObject({ process_status: 'running', pid: 4242 })
  })

  it('a stop already waiting for the write lock when the init line comes keeps the row stopped and its pid cleared', async () => {
    await tracker.updateSessionRecord(SID, { pid: 4242 })
    ;(session as unknown as { pid: number | null }).pid = 4242
    type StopRequest = NonNullable<SessionRecord['stopRequest']>
    const request: StopRequest = { id: 'stop-queued-before-init', requestedAt: new Date().toISOString(), by: 'human', why: 'asked', state: 'pending' }
    await tracker.updateSessionRecord(SID, { stopRequest: request })
    const { sessionStops } = await import('../../src/core/sessions/session-stop.js')
    const deps = (sessionStops as unknown as { deps: { confirm(sid: string, r: StopRequest): Promise<SessionRecord | null> } }).deps
    const lock = holdTrackerLock()
    let confirmed: Promise<SessionRecord | null>
    const from = calls.length
    try {
      // The person's stop, confirmed and queued for the lock, not yet written.
      confirmed = deps.confirm(SID, { ...request, state: 'confirmed' })
      await new Promise<void>((resolve) => { setImmediate(resolve) })
      expect(tracker.readStatusSync(SID)?.process_status).toBe('running')
      // The init line comes while the stop waits: its row still reads running.
      feed(initLine)
    } finally {
      await lock.release()
    }
    expect((await confirmed)?.process_status).toBe('stopped')
    // The init's persist queued behind the stop: it found the row stopped, and left it so.
    const persisted = await callAfter(from, (c) => c.name === 'createSessionRecord' && c.args[0] === SID)
    expect(await persisted.result).toMatchObject({ process_status: 'stopped' })
    session.detach()
    await session.sessionReady
    await live._statusCommit
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
    expect(row?.pid).toBeUndefined()
  })

  it('reads the row\'s status at the init line narrowly, and judges the late write on the row\'s own fields', async () => {
    await initWhile(async () => {})
    expect(calls.filter((c) => c.name === 'readStatusSync').map((c) => c.args[0])).toEqual([SID])
    const judged = calls.filter((c) => c.name === 'updateSessionRecordConditionally' && typeof c.args[1] === 'function')
    expect(judged.map((c) => c.args[3])).toEqual([{ judgeStub: true }])
  })

  it('a row ended after the init line by a raw writer that leaves no status stamps keeps its end and its pid cleared', async () => {
    await tracker.updateSessionRecord(SID, { pid: 4242 })
    ;(session as unknown as { pid: number | null }).pid = 4242
    const persist = holdTrackerCall((name, args) => name === 'createSessionRecord' && args[0] === SID)
    try {
      feed(initLine)
      await callAfter(0, (c) => c.name === 'createSessionRecord' && c.args[0] === SID)
      // An old writer straight to the table: stopped, no pid, and no status time of its own.
      const { getDb } = await import('../../src/core/session-db.js')
      getDb()!.prepare("UPDATE sessions SET process_status = 'stopped', pid = NULL, status_updated_at = '', last_status_change = NULL WHERE claude_session_id = ?").run(SID)
      tracker._dropSessionStoreCacheForTesting()
      session.detach()
    } finally {
      persist.release()
    }
    await session.sessionReady
    await live._statusCommit
    tracker._dropSessionStoreCacheForTesting()
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row?.process_status).toBe('stopped')
    expect(row?.pid).toBeUndefined()
  })

  it('an init with no other writer in between still writes the turn running and says so as the runner', async () => {
    await tracker.updateSessionRecord(SID, { process_status: 'idle' })
    events = []
    await initWhile(async () => {})
    expect((await tracker.getSessionByClaudeId(SID))?.process_status).toBe('running')
    const said = events.filter((e) => e.name === EventNames.SESSION_STATUS_CHANGED && e.data.sessionId === SID)
    expect(said.at(-1)?.data).toMatchObject({ phase: 'IN_PROGRESS', process_status: 'running' })
  })

  it('the first init of a session whose row does not exist yet makes the row and writes it running', async () => {
    await tracker.deleteSessionRecords(new Set([SID]), 'test')
    events = []
    await initWhile(async () => {})
    expect((await tracker.getSessionByClaudeId(SID))?.process_status).toBe('running')
    const said = events.filter((e) => e.name === EventNames.SESSION_STATUS_CHANGED && e.data.sessionId === SID)
    expect(said.at(-1)?.data).toMatchObject({ phase: 'IN_PROGRESS', process_status: 'running' })
  })
})

describe('a turn end the runner reads after an outside end cleared the row\'s pid', () => {
  interface TurnInternals {
    _processStatus: string
    _statusCommit: Promise<void>
    _transport: unknown
    _initEffortRead: boolean
    _modelCatalog: unknown
    pid: number | null
    handleStreamLine(line: string): void
  }

  /** A reconcile that found the CLI gone: a machine's verdict. */
  const reconcilerEnd = { status_reason: 'reconciled_authoritative', status_changed_by: 'reconciler' }
  /** A person's Stop the host confirmed (session-stop.ts confirm): the CLI has the signal, has not exited. */
  const personStopEnd = {
    status_reason: 'user_terminated', status_changed_by: 'user',
    stopRequest: { id: 'stop-person-1', requestedAt: new Date().toISOString(), state: 'confirmed' },
  }

  /**
   * An outside end (`end`: a reconcile's verdict by default) ends the row and clears its pid; the
   * runner stays attached and still holds that pid, its turn's result line still in the stream it
   * reads. `hasPipe`: what the daemon says of the CLI's pipe when the runner reads that line (its own
   * liveness check). Answers the pid the turn end's record persist named, the row it left, and the
   * row once every write settled.
   */
  async function turnEndAfterOutsideEnd(hasPipe: boolean, end: Record<string, unknown> = reconcilerEnd, resumed?: { pid: number }): Promise<{ named: number | undefined; persisted: SessionRecord; row: SessionRecord | null }> {
    // `resumed`: the row already holds that process's pid (the test wrote its history).
    const pid = resumed?.pid ?? 4242
    if (!resumed) await createRow({ pid })
    const live = session as unknown as TurnInternals
    const feed = (obj: Record<string, unknown>) => live.handleStreamLine(JSON.stringify(obj))
    live._processStatus = 'running'
    live._initEffortRead = true
    live._modelCatalog = { models: [], fetchedAt: Date.now() }
    live.pid = pid
    feed({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-4-1' })
    await session.sessionReady
    await live._statusCommit
    const ended = await tracker.updateSessionRecordConditionally(SID, {
      process_status: 'stopped', activity: undefined, pid: undefined, ...end,
    } as never, () => true)
    expect(ended).toMatchObject({ process_status: 'stopped' })
    live._transport = {
      isRemote: true, hasPipe, processName: 'claude', pid: null, outputFile: null, host: null,
      fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0, detach() {}, stopTail() {},
      processInbound: (text: string) => text,
    }
    const from = calls.length
    feed({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: SID, num_turns: 1, duration_ms: 5 })
    const call = await callAfter(from, (c) => c.name === 'createSessionRecord' && c.args[0] === SID)
    const persisted = await call.result as SessionRecord
    await allSettled()
    await live._statusCommit
    return { named: (call.args[4] as { pid?: number }).pid, persisted, row: await tracker.getSessionByClaudeId(SID) }
  }

  it('a CLI the runner finds alive at the turn end keeps its pid on the row, which ends idle with it', async () => {
    // The outside verdict was wrong, or its stop had not ended the CLI yet: a row idle with no pid
    // is the orphan drain's after 2 minutes, with that CLI still running.
    const { named, row } = await turnEndAfterOutsideEnd(true)
    expect(named).toBe(4242)
    expect(row).toMatchObject({ process_status: 'idle', pid: 4242 })
  })

  it('a CLI the runner finds gone at the turn end leaves the row stopped with no pid', async () => {
    const { persisted, row } = await turnEndAfterOutsideEnd(false)
    // The turn end's persist leaves the row ended with no pid.
    expect(persisted.process_status).toBe('stopped')
    expect(persisted.pid).toBeUndefined()
    expect(row?.process_status).toBe('stopped')
    expect(row?.pid).toBeUndefined()
  })

  it('a person\'s Stop confirmed while the CLI still lives: the turn end\'s persist keeps the row stopped and writes no pid back', async () => {
    // The host confirmed the Stop and the row ended; the CLI has the signal but has not exited, so
    // the runner's own check still finds it alive when the stopped turn's result arrives. A person's
    // end is no wrong verdict: the live CLI is the one they stopped, and it is about to exit. The
    // turn end's record persist neither writes that pid back nor turns the row running.
    const { named, persisted, row } = await turnEndAfterOutsideEnd(true, personStopEnd)
    expect(named).toBe(4242)
    expect(persisted.process_status).toBe('stopped')
    expect(persisted.pid).toBeUndefined()
    expect(row?.pid).toBeUndefined()
    // Not pinned here: the turn end's own status write ('idle' for a CLI found alive) is not judged
    // on the row's end, before or after this change (f4-design.txt, round 4).
  })

  it('a person\'s Stop of an earlier process does not count against a later CLI the runner finds alive', async () => {
    // A person stopped the session's first process; a resume started another, and its running write
    // left the row's status_changed_by 'user' from that Stop. An end that stamps no author (here a
    // write of the status alone) then cleared the new pid while its CLI still runs.
    await createRow({ pid: 4242 })
    await tracker.updateSessionRecordConditionally(SID, {
      process_status: 'stopped', activity: undefined, pid: undefined, ...personStopEnd,
    } as never, () => true)
    await tracker.createSessionRecord(SID, 'task-write-races', 'proj', '/repo/walnut', { pid: 5151 })
    expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid: 5151, status_changed_by: 'user' })
    const { named, row } = await turnEndAfterOutsideEnd(true, {}, { pid: 5151 })
    expect(named).toBe(5151)
    expect(row).toMatchObject({ process_status: 'idle', pid: 5151 })
  })
})

describe('a preassigned start whose record persist waits while a person stops it', () => {
  let daemon: MockDaemon
  beforeAll(async () => { daemon = await createMockDaemon() })
  afterAll(async () => { await daemon.stop().catch(() => {}) })

  it('keeps the row stopped with no pid: neither the spawn\'s persist nor its status write brings it back', async () => {
    // The start's seed, as task-start writes it before the CLI exists.
    await createRow({ initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    const dir = await fsp.mkdtemp(path.join(WALNUT_HOME, 'start-'))
    const starting = new ClaudeCodeSession('task-write-races', 'proj', MOCK_CLI)
    ;(starting as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
    // The persist the daemon's confirmed pid sets off (the spawn's, before any init line).
    const persist = holdTrackerCall((name, args) => name === 'createSessionRecord' && args[0] === SID)
    try {
      try {
        starting.send('hello', dir, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          undefined, undefined, undefined, undefined, undefined, { preassignedSessionId: SID })
        await callAfter(0, (c) => c.name === 'createSessionRecord' && c.args[0] === SID)
        await stopConfirmed(starting)
      } finally {
        persist.release()
      }
      await starting.sessionReady
      await (starting as unknown as { _statusCommit: Promise<void> })._statusCommit
      const row = await tracker.getSessionByClaudeId(SID)
      expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
      expect(row?.pid).toBeUndefined()
    } finally {
      starting.kill()
    }
  })

  it('a stop that gets ahead of the start\'s first status write keeps its end', async () => {
    await createRow({ initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    const dir = await fsp.mkdtemp(path.join(WALNUT_HOME, 'start-'))
    const starting = new ClaudeCodeSession('task-write-races', 'proj', MOCK_CLI)
    const inner = starting as unknown as { _testDaemonUrl?: string; _statusCommit: Promise<void> }
    inner._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
    // A runner with a status commit still in flight when send() runs (a reused instance): the
    // start's first IN_PROGRESS write queues behind it.
    let inFlightDone!: () => void
    inner._statusCommit = new Promise<void>((resolve) => { inFlightDone = resolve })
    const persist = holdTrackerCall((name, args) => name === 'createSessionRecord' && args[0] === SID)
    try {
      try {
        starting.send('hello', dir, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          undefined, undefined, undefined, undefined, undefined, { preassignedSessionId: SID })
        await callAfter(0, (c) => c.name === 'createSessionRecord' && c.args[0] === SID)
        await stopConfirmed(starting)
        inFlightDone()
        await inner._statusCommit
        // The first IN_PROGRESS write has landed, after the stop.
        expect((await tracker.getSessionByClaudeId(SID))?.process_status).toBe('stopped')
      } finally {
        inFlightDone()
        persist.release()
      }
      await starting.sessionReady
      await inner._statusCommit
      const row = await tracker.getSessionByClaudeId(SID)
      expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
      expect(row?.pid).toBeUndefined()
    } finally {
      starting.kill()
    }
  })

  it('a person\'s stop confirmed after send() but before the spawn reads its stop fence: the start runs under it and the row says so', async () => {
    await createRow({ initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    // The spawn's preparation, held just before it reads its stop fence (the session port's stop module).
    let reached!: () => void
    const atFence = new Promise<void>((resolve) => { reached = resolve })
    let goOn!: () => void
    const fenceGate = new Promise<void>((resolve) => { goOn = resolve })
    let firstLoad = true
    installSessionPort({
      ...leaderSessionPort,
      records: { tracker: seenTracker, loadTracker: async () => seenTracker },
      launch: {
        ...leaderSessionPort.launch,
        loadWalnutMcpMount: async () => ({ liveWalnutMcpServers: () => ({ walnut: { type: 'http', url: 'http://127.0.0.1:1/mcp' } }) }) as never,
      },
      recovery: {
        ...leaderSessionPort.recovery,
        loadSessionStop: async () => {
          if (firstLoad) { firstLoad = false; reached(); await fenceGate }
          return leaderSessionPort.recovery.loadSessionStop()
        },
      },
    } as SessionPort)
    const dir = await fsp.mkdtemp(path.join(WALNUT_HOME, 'start-'))
    const starting = new ClaudeCodeSession('task-write-races', 'proj', MOCK_CLI)
    ;(starting as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
    try {
      try {
        starting.send('hello', dir, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          undefined, undefined, undefined, undefined, undefined, { preassignedSessionId: SID })
        await atFence
        await stopConfirmed(starting)
      } finally {
        goOn()
      }
      await starting.sessionReady
      await (starting as unknown as { _statusCommit: Promise<void> })._statusCommit
      // The stop became the start's fence, so its CLI was spawned: the row follows that CLI.
      const pid = (starting as unknown as { pid: number | null }).pid
      expect(pid).toEqual(expect.any(Number))
      expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid })
    } finally {
      starting.kill()
    }
  })

  it('a machine verdict of no process written while the spawn\'s persist waits does not beat the pid the daemon confirmed', async () => {
    await createRow({ initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    const dir = await fsp.mkdtemp(path.join(WALNUT_HOME, 'start-'))
    const starting = new ClaudeCodeSession('task-write-races', 'proj', MOCK_CLI)
    ;(starting as unknown as { _testDaemonUrl?: string })._testDaemonUrl = `ws://127.0.0.1:${daemon.port}`
    const persist = holdTrackerCall((name, args) => name === 'createSessionRecord' && args[0] === SID)
    try {
      try {
        starting.send('hello', dir, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          undefined, undefined, undefined, undefined, undefined, { preassignedSessionId: SID })
        await callAfter(0, (c) => c.name === 'createSessionRecord' && c.args[0] === SID)
        // The health monitor's orphan drain, as it writes a row with no pid and no host
        // (session-health-monitor.ts isOrphanNoPid): stopped, no stop request.
        expect(await tracker.batchUpdateSessionRecords([SID], {
          process_status: 'stopped', activity: undefined, last_status_change: new Date().toISOString(),
          status_reason: 'orphan_no_pid', status_changed_by: 'health-monitor',
        } as never)).toEqual([SID])
      } finally {
        persist.release()
      }
      await starting.sessionReady
      await (starting as unknown as { _statusCommit: Promise<void> })._statusCommit
      const pid = (starting as unknown as { pid: number | null }).pid
      expect(pid).toEqual(expect.any(Number))
      expect(await tracker.getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid })
    } finally {
      starting.kill()
    }
  })
})

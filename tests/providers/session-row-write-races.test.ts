/**
 * Two session row writes a runner makes off a stream, each racing a write of the same field queued
 * just before it (src/providers/claude-code-session.ts):
 *
 * - cancelPendingPermission clears the prompt the row keeps. It read the row outside the write lock,
 *   so a persist of that prompt still queued behind the lock read as absent, the clear was skipped,
 *   then the persist landed: a prompt left in Needs Action for good.
 * - A live Walnut MCP mount marks the row's verdict 'pending', merged into the other servers'
 *   verdicts. It read the row outside the lock too, so an init's verdict still queued was merged
 *   over with the older row: the init's verdicts for the other servers were lost.
 *
 * Each test holds the tracker's write lock, queues the first write behind it, runs the second, and
 * only then lets the lock go. Real: the tracker and its SQLite store, the runner's own code paths.
 * Faked: the session port's tracker is the real one, wrapped to see each call; the mount's control
 * request and its server list.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-row-write-races'))

import { WALNUT_HOME } from '../../src/constants.js'
import * as tracker from '../../src/core/session-tracker.js'
import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { installSessionPort, type SessionPort, type SessionTrackerPort } from '../../src/core/sessions/session-port.js'
import { leaderSessionPort } from '../../src/core/sessions/session-port-leader.js'
import { bus } from '../../src/core/event-bus.js'

const SID = '7a000000-0000-4000-8000-0000000000a1'
const REQ = 'permission-race-1'

interface Internals {
  claudeSessionId: string
  _active: boolean
  _awaitUserDecision(requestId: string, request: Record<string, unknown>): void
  cancelPendingPermission(requestId: string): void
  _clearAllPermissionReEmitTimers(): void
  walnutMountInput(...args: unknown[]): Promise<unknown>
  readControlPayloadWithRequest(...args: unknown[]): Promise<Record<string, unknown> | null>
  tryLiveWalnutMount(state: { pid: number; tries: number; done: boolean }): Promise<void>
}

interface Call { name: string; args: unknown[]; result: Promise<unknown> }
let calls: Call[] = []
let waiters: Array<() => void> = []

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

/** The real tracker, each call recorded as it is made. */
const seenTracker = new Proxy(tracker, {
  get(target, key) {
    const value = (target as Record<string | symbol, unknown>)[key]
    if (typeof value !== 'function') return value
    return (...args: unknown[]) => {
      const out = (value as (...a: unknown[]) => unknown)(...args)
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

let session: ClaudeCodeSession
let inner: Internals

beforeEach(async () => {
  calls = []
  waiters = []
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const sessionDb = await import('../../src/core/session-db.js')
  sessionDb.closeDb()
  tracker._resetSessionTrackerForTesting()
  await tracker.createSessionRecord(SID, 'task-write-races', 'proj', '/repo/walnut', { initialProcessStatus: 'running' })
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
  inner._clearAllPermissionReEmitTimers()
  await allSettled()
  installSessionPort(null)
  bus.clear()
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/**
 * The second write has made its decision: it read the row outside the lock (getSessionByClaudeId,
 * and that read answered), or it went to the conditional write that judges the row inside the lock.
 */
function secondWriteDecided(from: number): Promise<unknown> {
  return Promise.race([
    callAfter(from, (c) => c.name === 'getSessionByClaudeId' && c.args[0] === SID).then((c) => c.result),
    callAfter(from, (c) => c.name === 'updateSessionRecordConditionally' && c.args[0] === SID),
  ])
}

describe('a session row write racing a write of the same field queued before it', () => {
  it('a prompt cancelled while its persist still waits for the write lock leaves no prompt on the row', async () => {
    const lock = holdTrackerLock()
    try {
      inner._awaitUserDecision(REQ, { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } })
      // The persist is issued and waits behind the held lock.
      await callAfter(0, (c) => c.name === 'updateSessionRecord' && c.args[0] === SID
        && (c.args[1] as { pendingPermission?: { requestId?: string } }).pendingPermission?.requestId === REQ)
      const from = calls.length
      inner.cancelPendingPermission(REQ)
      await secondWriteDecided(from)
    } finally {
      await lock.release()
    }
    await allSettled()
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row?.pendingPermission).toBeUndefined()
  })

  it('a live mount marked while an init verdict still waits for the write lock keeps both verdicts', async () => {
    vi.spyOn(inner, 'walnutMountInput').mockResolvedValue({ hostServesMcp: true })
    vi.spyOn(inner, 'readControlPayloadWithRequest').mockResolvedValue({ added: ['walnut'] })
    const lock = holdTrackerLock()
    try {
      // The init's verdict write, as the runner makes it off an init that listed `other` and not
      // walnut: issued and waiting behind the held lock.
      void seenTracker.updateSessionRecord(SID, { mcpMountStatus: { walnut: 'blocked', other: 'connected' } }).catch(() => {})
      const from = calls.length
      await inner.tryLiveWalnutMount({ pid: 4242, tries: 0, done: false })
      await secondWriteDecided(from)
    } finally {
      await lock.release()
    }
    await allSettled()
    const row = await tracker.getSessionByClaudeId(SID)
    expect(row?.mcpMountStatus).toEqual({ other: 'connected', walnut: 'pending' })
  })
})

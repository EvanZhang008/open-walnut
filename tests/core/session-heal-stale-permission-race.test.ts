/**
 * The start's heal of stale permission prompts (session-tracker.ts healStalePendingPermissions) reads
 * its candidates off the loop thread, seconds before it writes on a cold file. A row that changed in
 * between is judged again as it stands: a session the rescue brought back meanwhile, with a new
 * prompt its CLI waits on, keeps that prompt; so do a stopped row that got a new request and a row
 * whose host became unreachable (its remote CLI may still wait); a prompt answered meanwhile is not
 * counted as healed.
 *
 * The read is the real one; a hook (vi.mock of session-db.ts readSessionRowsOffLoop) runs a step
 * after it answered and before the heal writes, which is when such a write lands.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-heal-permission-race'))
const hook = vi.hoisted(() => ({ afterRead: null as null | (() => Promise<void>) }))
vi.mock('../../src/core/session-db.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/session-db.js')>()
  return {
    ...real,
    readSessionRowsOffLoop: async (...a: Parameters<typeof real.readSessionRowsOffLoop>) => {
      const rows = await real.readSessionRowsOffLoop(...a)
      const step = hook.afterRead
      hook.afterRead = null
      if (step) await step()
      return rows
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { closeDb } from '../../src/core/session-db.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, healStalePendingPermissions, updateSessionRecord } from '../../src/core/session-tracker.js'

const PP = { requestId: 'req-old', toolName: 'Bash', subtype: 'can_use_tool', receivedAt: '2026-12-14T00:00:00.000Z' }

async function wipe(): Promise<void> {
  closeDb()
  _resetSessionTrackerForTesting()
  hook.afterRead = null
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}
beforeEach(wipe)
afterEach(wipe)

/** A session a person stopped, its prompt written after the stop (what the heal clears). */
async function staleRow(id: string): Promise<void> {
  await createSessionRecord(id, `task-${id}`, 'walnut')
  await updateSessionRecord(id, { process_status: 'stopped', status_reason: 'user_terminated', status_changed_by: 'user' } as never)
  await updateSessionRecord(id, { pendingPermission: PP })
}

describe('the start\'s heal of stale permission prompts, a write landing between its read and its write', () => {
  it('a session resumed meanwhile keeps its new prompt', async () => {
    await staleRow('s-resumed')
    hook.afterRead = async () => {
      await updateSessionRecord('s-resumed', { process_status: 'running', pid: process.pid } as never)
      await updateSessionRecord('s-resumed', { pendingPermission: { ...PP, requestId: 'req-new' } })
    }
    expect(await healStalePendingPermissions()).toBe(0)
    expect((await getSessionByClaudeId('s-resumed'))?.pendingPermission?.requestId).toBe('req-new')
  })

  it('a stopped row with a new request meanwhile keeps it; an untouched one is healed', async () => {
    await staleRow('s-new-request')
    await staleRow('s-untouched')
    hook.afterRead = async () => {
      await updateSessionRecord('s-new-request', { pendingPermission: { ...PP, requestId: 'req-new' } })
    }
    expect(await healStalePendingPermissions()).toBe(1)
    expect((await getSessionByClaudeId('s-new-request'))?.pendingPermission?.requestId).toBe('req-new')
    expect((await getSessionByClaudeId('s-untouched'))?.pendingPermission).toBeUndefined()
  })

  it('a row whose host became unreachable meanwhile keeps its prompt: its remote CLI may still wait on it', async () => {
    await staleRow('s-unreachable')
    hook.afterRead = async () => {
      await updateSessionRecord('s-unreachable', { process_status: 'error', status_reason: 'remote_unreachable', status_changed_by: 'health-monitor' } as never)
    }
    expect(await healStalePendingPermissions()).toBe(0)
    expect((await getSessionByClaudeId('s-unreachable'))?.pendingPermission?.requestId).toBe('req-old')
  })

  it('a row whose prompt was answered meanwhile is not counted as healed', async () => {
    await staleRow('s-answered')
    hook.afterRead = async () => {
      await updateSessionRecord('s-answered', { pendingPermission: undefined } as never)
    }
    expect(await healStalePendingPermissions()).toBe(0)
  })
})

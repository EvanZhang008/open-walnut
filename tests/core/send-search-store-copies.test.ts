/**
 * A send's target lookup and a search read the session store's own rows and copy only what they hand out.
 *
 * 2026-12-15 on the Mac (about 8.5k sessions): a memory burst took the server from 2.9 GB to 4.8 GB
 * in 30 s. Its sample named the readers that copied the whole session table: every task_send's
 * target lookup (sendCandidates, through listSessions) and every search (getSessions), about 590k
 * row copies in the burst, each to use a handful of rows.
 *
 * Real: the task and session stores in temp dirs, the send target ladder, search's metadata lanes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-send-search-copies'))

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, _resetForTesting, _storeStatsForTesting } from '../../src/core/task-manager.js'
import { closeDb } from '../../src/core/task-db.js'
import { closeDb as closeSessionDb } from '../../src/core/session-db.js'
import { createSessionRecord, sessionStoreView, _resetSessionTrackerForTesting, _sessionStoreStatsForTesting } from '../../src/core/session-tracker.js'
import { resolveSendTarget } from '../../src/core/sessions/session-send-core.js'
import { search } from '../../src/core/search.js'
import { teamSnapshot } from '../../src/core/boards/board-team.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'

/** Made-up store size: big enough that a whole copy stands out from the rows a reader keeps. */
const SESSIONS = 60

beforeEach(async () => {
  closeDb(); closeSessionDb(); _resetSessionTrackerForTesting(); _resetForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(async () => {
  closeDb(); closeSessionDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function seed(): Promise<{ taskId: string; sid: string }> {
  const { task } = await addTask({ title: 'Marina rollout', project: 'Marina' })
  const sid = 'beef0001-1111-2222-3333-444444444444'
  await createSessionRecord(sid, task.id, 'Marina', '/Users/test/marina', { title: 'Marina rollout', initialProcessStatus: 'idle' })
  for (let i = 0; i < SESSIONS - 1; i++) {
    const n = String(i).padStart(4, '0')
    await createSessionRecord(`c0ffee${n}-aaaa-bbbb-cccc-dddddddddddd`, '', '', '/Users/test/acme', { title: `Acme lane ${i}`, initialProcessStatus: 'idle' })
  }
  return { taskId: task.id, sid }
}

const copies = () => ({ tasks: _storeStatsForTesting().copiedRows, sessions: _sessionStoreStatsForTesting().clonedRows })

describe('a send target lookup', () => {
  it('copies the session it returns, never the whole store', async () => {
    const { sid } = await seed()
    await sessionStoreView()
    for (const to of [sid, sid.slice(0, 8), 'Marina rollout']) {
      const before = copies()
      const found = await resolveSendTarget(to)
      expect(found.session.claudeSessionId).toBe(sid)
      const made = copies().sessions - before.sessions
      expect(made, `resolveSendTarget(${to}) copied ${made} session rows`).toBeLessThanOrEqual(2)
      // What it hands out is the caller's own: an edit of it never reaches the store's row.
      found.session.title = 'edited'
      expect((await sessionStoreView()).find((s) => s.claudeSessionId === sid)?.title).toBe('Marina rollout')
    }
  })

  it('still refuses a name that matches several sessions', async () => {
    await seed()
    await expect(resolveSendTarget('Acme lane')).rejects.toMatchObject({ code: 'ambiguous_target' })
  })
})

describe('the turn end and card readers of the task store', () => {
  it('the same-ask question and the team snapshot copy no task rows', async () => {
    const { taskId } = await seed()
    for (let i = 0; i < 20; i++) await addTask({ title: `Marina step ${i}`, project: 'Marina', parent_task_id: taskId })
    await teamSnapshot(taskId)
    const before = copies().tasks
    const snap = await teamSnapshot(taskId)
    await sameAskQuestionFor(taskId)
    expect(copies().tasks - before, 'task rows copied').toBeLessThanOrEqual(1)
    expect(snap.members.size).toBe(20)
    expect(snap.children.length).toBeGreaterThan(0)
  })
})

describe('a search', () => {
  it('reads both stores without a whole copy, and finds the same rows', async () => {
    const { taskId, sid } = await seed()
    await search('warm up the stores', { types: ['task', 'session'] })
    const before = copies()
    const results = await search('Marina rollout', { types: ['task', 'session'] })
    const made = copies()
    expect(made.sessions - before.sessions, 'session rows copied by one search').toBeLessThan(SESSIONS / 2)
    expect(made.tasks - before.tasks, 'task rows copied by one search').toBe(0)
    expect(results.some((r) => r.taskId === taskId || r.sessionId === sid)).toBe(true)
    // A pasted session id resolves through the id lane, still without a copy of every row.
    const idBefore = copies()
    const byId = await search(sid, { types: ['task', 'session'] })
    expect(copies().sessions - idBefore.sessions).toBeLessThan(SESSIONS / 2)
    expect(byId[0]?.taskId).toBe(taskId)
  })
})

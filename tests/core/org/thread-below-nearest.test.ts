/**
 * His words on a task's thread are told to ONE leader, the nearest one above that is open and keeps
 * Threads (experiment threads_below, src/core/org/thread-below-notice.ts tellBelow and nearestLeader).
 * Telling every leader up to Main woke Main and the VPs about every reply anywhere, each turn only an
 * acknowledgement (2026-12-09). Pinned here: the parent task alone is told; a parent that is closed,
 * keeps no Threads or has no session passes it up to the next one; a stopped one passes it up to the
 * next one alive, and when none is alive the nearest holds it; nobody above: nobody told.
 * The org tree and its sessions are scripted; the held-notices store is real. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-below-nearest') }
})

type FakeTask = { id: string; title: string; phase: string; org_role?: string; threads_on?: boolean; parent_task_id?: string }
const org = vi.hoisted(() => ({ tasks: [] as FakeTask[], viewers: [] as string[], sessions: new Map<string, string>(), stopped: new Set<string>() }))

vi.mock('../../../src/core/org/org-store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/org/org-store.js')>()
  return {
    ...actual,
    orgTasks: async () => org.tasks,
    // A host's session: alive by the status its host reports.
    leadSession: async (id: string) => (org.sessions.has(id) ? { claudeSessionId: org.sessions.get(id)!, host: 'garden-host', process_status: org.stopped.has(id) ? 'stopped' : 'idle' } : null),
  }
})
vi.mock('../../../src/core/org/thread-popup.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/org/thread-popup.js')>()
  return { ...actual, viewerIdsOf: async () => org.viewers }
})

import { _clearHeldNotices } from '../../../src/core/sessions/held-notices.js'
import { _resetHeldStoreForTesting, held } from '../../../src/core/sessions/held-notices-store.js'
import { startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { BELOW_NOTICE_KEY, nearestLeader, tellBelow } from '../../../src/core/org/thread-below-notice.js'

const OWNER: FakeTask = { id: 'task-beds', title: 'Raised beds', phase: 'IN_PROGRESS', threads_on: true, parent_task_id: 'task-garden' }
const PARENT: FakeTask = { id: 'task-garden', title: 'Garden', phase: 'IN_PROGRESS', threads_on: true }
const VP: FakeTask = { id: 'node-vp', title: 'Garden lead', phase: 'IN_PROGRESS', org_role: 'lead' }
const MAIN: FakeTask = { id: 'node-main', title: 'Main', phase: 'IN_PROGRESS', org_role: 'main' }
const words = () => [{ messageId: `tm-${Math.random()}`, at: new Date().toISOString(), threadId: 'th-rhubarb', threadTitle: 'Rhubarb bed', words: 'Move the rhubarb crown?' }]
const told = () => [...held.entries()].filter(([, m]) => m.get(BELOW_NOTICE_KEY)).map(([sid]) => sid).sort()

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _clearHeldNotices()
  await startHeldNotices()
  org.tasks = [OWNER, PARENT, VP, MAIN]
  org.viewers = [PARENT.id, VP.id, MAIN.id]
  org.sessions = new Map([[PARENT.id, 'sid-garden'], [VP.id, 'sid-vp'], [MAIN.id, 'sid-main']])
  org.stopped = new Set()
})

afterEach(async () => {
  await stopHeldNotices()
  await _resetHeldStoreForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('one leader is told: the nearest open one that keeps Threads', () => {
  it('the parent task alone, never the VP nor Main above it', async () => {
    expect(await tellBelow(OWNER.id, words())).toBe(1)
    expect(told()).toEqual(['sid-garden'])
  })

  it('a parent that is closed, keeps no Threads or has no session passes it to the next one up', async () => {
    org.tasks = [OWNER, { ...PARENT, phase: 'COMPLETE' }, VP, MAIN]
    await tellBelow(OWNER.id, words())
    expect(told()).toEqual(['sid-vp'])
    await _resetHeldStoreForTesting(); _clearHeldNotices(); await startHeldNotices()
    org.tasks = [OWNER, { ...PARENT, threads_on: false }, VP, MAIN]
    await tellBelow(OWNER.id, words())
    expect(told()).toEqual(['sid-vp'])
    await _resetHeldStoreForTesting(); _clearHeldNotices(); await startHeldNotices()
    org.tasks = [OWNER, PARENT, VP, MAIN]
    org.sessions.delete(PARENT.id)
    org.sessions.delete(VP.id)
    await tellBelow(OWNER.id, words())
    expect(told()).toEqual(['sid-main'])
  })

  it('a stopped parent passes it to the nearest one alive; none alive: the nearest holds it for its next message', async () => {
    org.stopped = new Set([PARENT.id])
    await tellBelow(OWNER.id, words())
    expect(told()).toEqual(['sid-vp'])
    await _resetHeldStoreForTesting(); _clearHeldNotices(); await startHeldNotices()
    org.stopped = new Set([PARENT.id, VP.id, MAIN.id])
    await tellBelow(OWNER.id, words())
    expect(told()).toEqual(['sid-garden'])
  })

  it('nobody above with a session: nobody is told', async () => {
    org.sessions.clear()
    expect(await tellBelow(OWNER.id, words())).toBe(0)
    expect(told()).toEqual([])
  })

  it('nearestLeader keeps the given order and stops at the first live session', async () => {
    const asked: string[] = []
    const got = await nearestLeader(['a', 'b', 'c', 'd'], async (id) => { asked.push(id); return id === 'a' ? null : { sid: `sid-${id}`, live: id !== 'b' } })
    expect(got).toEqual({ id: 'c', sid: 'sid-c' })
    expect(asked).toEqual(['a', 'b', 'c'])
  })
})

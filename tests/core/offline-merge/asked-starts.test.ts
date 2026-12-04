/**
 * The Mac's run of a start asked while it was away (src/core/offline-merge/asked-starts.ts), with
 * the stores around it stubbed: what it passes to task_start, and every way it does not start.
 *
 * Pinned (each from a review of the first version, 2026-12-03):
 *   - an unproven caller's ask runs as an unproven caller (`callerUnproven`), so the start-mode
 *     ceiling reads it as online; a proven one does not;
 *   - a companion record's asking host comes from the record (`callerHost`), not a guess;
 *   - a newer ask of the same task kept while the older one ran is never dropped with it: it runs next;
 *   - a task its writer did not make, an ask older than MAX_ASK_AGE_MS, and a task that never came are
 *     each told to the asker, with what to do (a task that is not there is created again, never started);
 *   - a run while this server is not the leader (or stops for a leader switch) asks again later.
 */
import fs from 'node:fs'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-asked-starts-unit'))

const h = vi.hoisted(() => ({
  role: 'leader' as 'leader' | 'replica',
  tasks: new Map<string, Record<string, unknown>>(),
  drained: new Set<string>(),
  running: new Set<string>(),
  calls: [] as Array<{ name: string; args: Record<string, unknown>; opts: Record<string, unknown> }>,
  told: [] as Array<{ text: string; reason: string }>,
  during: null as null | (() => Promise<void>),
}))

vi.mock('../../../src/core/server-role.js', () => ({ role: () => h.role }))
vi.mock('../../../src/lib/leader-clocks.js', () => ({ homeWritesStopped: () => false }))
vi.mock('../../../src/core/offline-handover.js', () => ({ handoverRunningFor: (host: string) => h.running.has(host) }))
vi.mock('../../../src/core/offline-merge/apply-fields.js', () => ({
  exactTask: async (id: string) => h.tasks.get(id) ?? null,
  resolveTaskId: (_host: string, id: string) => id,
}))
vi.mock('../../../src/core/offline-merge/ledger.js', () => ({
  lookupDrained: (_home: string, opId: string, host: string) => (h.drained.has(`${host}|${opId}`) ? { outcome: 'applied' } : null),
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async () => [],
  getSessionByClaudeId: async () => ({ host: 'guessed-host' }),
}))
vi.mock('../../../src/core/sessions/caller-notice.js', () => ({
  tellCallers: async (items: Array<{ reason: string }>, build: (i: unknown[]) => string) => {
    const text = build(items)
    for (const i of items) h.told.push({ text, reason: i.reason })
  },
}))
vi.mock('../../../src/ops/index.js', () => ({
  executeOp: async (name: string, args: Record<string, unknown>, opts: Record<string, unknown>) => {
    h.calls.push({ name, args, opts })
    const during = h.during
    h.during = null
    if (during) await during()
    return { ok: true }
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  MAX_ASK_AGE_MS, TASK_WAIT_MS, _resetAskedStartsForTesting, askedStarts, keepAskedStart, runAskedStarts, type AskedStart,
} from '../../../src/core/offline-merge/asked-starts.js'

const SID = '3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d'
let n = 0

/** A task its host's journal made (the ledger has its create), not started. */
function madeTask(host: string): string {
  const id = `ask${(++n).toString(36).padStart(5, '0')}`
  h.tasks.set(id, { id, title: `Marina ${id}`, phase: 'TODO', status: 'todo', created_by_op: `op-create-${id}` })
  h.drained.add(`${host}|op-create-${id}`)
  return id
}

function ask(taskId: string, host: string, extra: Partial<AskedStart> = {}): Omit<AskedStart, 'keptAt'> {
  return { taskId, hostKey: host, opId: `op-ask-${++n}`, rev: 1, args: { message: 'Do the marina work' }, actor: { kind: 'session', sid: SID }, askedAt: Date.now(), ...extra }
}

beforeEach(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  _resetAskedStartsForTesting()
  h.role = 'leader'
  h.calls.length = 0
  h.told.length = 0
  h.running.clear()
  h.during = null
})

afterAll(() => {
  _resetAskedStartsForTesting()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('the Mac runs a start asked while away', () => {
  it('an unproven caller\'s ask starts as an unproven caller; a proven one does not', async () => {
    const a = madeTask('devbox')
    const b = madeTask('devbox')
    await keepAskedStart(ask(a, 'devbox', { unproven: true }))
    await keepAskedStart(ask(b, 'devbox'))
    await runAskedStarts('test')
    const of = (id: string) => h.calls.find((c) => c.args.id === id)!.opts
    expect(of(a)).toMatchObject({ callerSid: SID, callerUnproven: true })
    expect(of(b).callerUnproven).toBeUndefined()
    expect(askedStarts()).toEqual([])
  })

  it('a companion record names its asking host; the Mac uses it, not its own guess', async () => {
    const id = `ask${(++n).toString(36).padStart(5, '0')}`
    h.tasks.set(id, { id, title: 'Marina companion', phase: 'TODO', status: 'todo', created_by_op: 'op-c1', applied_ops: ['companion|op-c1|1'] })
    await keepAskedStart(ask(id, 'companion', { callerHost: 'devbox-7' }))
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.opts).toMatchObject({ callerSid: SID, callerHost: 'devbox-7' })
  })

  it('a newer ask kept while the older one ran is not dropped with it: it runs next', async () => {
    const id = madeTask('devbox')
    await keepAskedStart(ask(id, 'devbox', { args: { message: 'first ask' } }))
    // A drain keeps the newer ask while the first start is under way, and that start gives the task its session.
    h.during = async () => {
      await keepAskedStart(ask(id, 'devbox', { args: { message: 'second ask' } }))
      h.tasks.get(id)!.session_id = 'sess-1'
    }
    await runAskedStarts('test')
    expect(h.calls.map((c) => c.args.message)).toEqual(['first ask'])
    // The newer ask was looked at (not left kept for ever, nor dropped unseen): the task had started.
    expect(askedStarts()).toEqual([])
  })

  it('a newer ask kept while the older one ran runs when the older did not start the task', async () => {
    const id = madeTask('devbox')
    await keepAskedStart(ask(id, 'devbox', { args: { message: 'first ask' } }))
    h.during = async () => { await keepAskedStart(ask(id, 'devbox', { args: { message: 'second ask' } })) }
    await runAskedStarts('test')
    expect(h.calls.map((c) => c.args.message)).toEqual(['first ask', 'second ask'])
    expect(askedStarts()).toEqual([])
  })

  it('waits while a drain of its host runs (looked up by the host key the records name)', async () => {
    const id = madeTask('devbox')
    h.running.add('devbox')
    await keepAskedStart(ask(id, 'devbox'))
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    expect(askedStarts().map((s) => s.taskId)).toEqual([id])
    h.running.clear()
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
  })

  it('a task its writer did not make is not started, and its asker is told', async () => {
    const id = madeTask('devbox')
    await keepAskedStart(ask(id, 'other-host'))
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    expect(h.told).toHaveLength(1)
    expect(h.told[0]!.reason).toContain('other-host')
    expect(askedStarts()).toEqual([])
  })

  it('an ask older than its bound is not started days late; its asker is told', async () => {
    const id = madeTask('devbox')
    await keepAskedStart(ask(id, 'devbox', { askedAt: Date.now() - MAX_ASK_AGE_MS - 60_000 }))
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    expect(h.told).toHaveLength(1)
    expect(h.told[0]!.reason).toContain('72 hours')
    expect(h.told[0]!.text).toContain(`task_start '{"id":"${id}"}'`)
    expect(askedStarts()).toEqual([])
  })

  it('a task that never came: the asker is told to create it again, never to start an id that does not exist', async () => {
    const id = 'askgone01'
    await keepAskedStart(ask(id, 'devbox'))
    // Kept long ago (its wait for the task is over).
    const s = askedStarts()[0]!
    s.keptAt = Date.now() - TASK_WAIT_MS - 60_000
    await runAskedStarts('test')
    expect(h.told).toHaveLength(1)
    expect(h.told[0]!.text).toContain('create it again')
    expect(h.told[0]!.text).not.toContain('task_start')
    expect(h.told[0]!.text).not.toContain('Do not create another task')
  })

  it('a run while this server is not the leader asks again later, and runs once it leads', async () => {
    const id = madeTask('devbox')
    await keepAskedStart(ask(id, 'devbox'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      h.role = 'replica'
      await runAskedStarts('test')
      expect(h.calls).toEqual([])
      h.role = 'leader'
      vi.advanceTimersByTime(60_000)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(h.calls).toHaveLength(1), { timeout: 5_000 })
    await vi.waitFor(() => expect(askedStarts()).toEqual([]), { timeout: 5_000 })
  })
})

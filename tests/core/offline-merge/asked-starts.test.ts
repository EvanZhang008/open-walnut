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
import path from 'node:path'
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
  /** Where task_start would run a kept start, and the machine's link. */
  host: '',
  link: { cap: true, asked: [] as string[], fails: null as Error | null },
}))

vi.mock('../../../src/core/sessions/task-launch-plan.js', () => ({ resolveTaskLaunchReadOnly: async () => { if (h.host === 'unknown') throw new Error('the project names no machine now'); return { host: h.host } } }))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async (host: string) => {
    if (h.link.fails) throw h.link.fails
    return { hasCapability: () => h.link.cap, drainJournalSoon: () => { h.link.asked.push(host) } }
  },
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
  outsideCallerScope: (fn: () => unknown) => fn(),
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
  MAX_ASK_AGE_MS, TASK_WAIT_MS, _resetAskedStartsForTesting, askedStarts, keepAskedStart, noteDrainEnded, runAskedStarts, startAskedStarts, type AskedStart,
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
  h.host = ''
  h.link = { cap: true, asked: [], fails: null }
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
    // The host is the label; the origin stays the companion's.
    expect(h.calls[0]!.opts).toMatchObject({ callerSid: SID, callerHost: 'devbox-7', origin: 'host:companion' })
  })

  it('a companion record naming the Mac itself (__local__) never makes the start a local call', async () => {
    const id = `ask${(++n).toString(36).padStart(5, '0')}`
    h.tasks.set(id, { id, title: 'Marina local claim', phase: 'TODO', status: 'todo', created_by_op: 'op-c2', applied_ops: ['companion|op-c2|1'] })
    await keepAskedStart(ask(id, 'companion', { callerHost: '__local__' }))
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
    // Not the record's name: the session's own host as this Mac knows it, under the companion's origin.
    expect(h.calls[0]!.opts).toMatchObject({ callerHost: 'guessed-host', origin: 'host:companion' })
    expect(JSON.stringify(h.calls[0]!.opts)).not.toContain('__local__')
  })

  it('the file is read by each start\'s own task id, so a start it holds is dropped once it ran', async () => {
    const id = madeTask('devbox')
    const s = { ...ask(id, 'devbox'), keptAt: Date.now() }
    fs.mkdirSync(path.join(WALNUT_HOME, 'cache'), { recursive: true })
    fs.writeFileSync(path.join(WALNUT_HOME, 'cache', 'asked-starts.json'), JSON.stringify({ v: 1, starts: { 'not-its-id': s } }))
    _resetAskedStartsForTesting()
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
    expect(askedStarts()).toEqual([])
  })

  it('server boot: a start kept on disk before the restart (nothing in memory yet) runs after the boot delay', async () => {
    const id = madeTask('devbox')
    fs.mkdirSync(path.join(WALNUT_HOME, 'cache'), { recursive: true })
    fs.writeFileSync(path.join(WALNUT_HOME, 'cache', 'asked-starts.json'), JSON.stringify({ v: 1, starts: { [id]: { ...ask(id, 'devbox'), keptAt: Date.now() } } }))
    _resetAskedStartsForTesting()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      startAskedStarts()
      // The file is read off the event loop first, then the run waits out the boot delay.
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
      vi.runOnlyPendingTimers()
    } finally { vi.useRealTimers() }
    await vi.waitFor(() => expect(h.calls.map((c) => c.args.id)).toEqual([id]))
  })

  it('waits while any name of its host\'s journal left records on it', async () => {
    const id = madeTask('devbox')
    noteDrainEnded(['devbox-net', 'devbox', 'instance:devbox'], true)
    await keepAskedStart(ask(id, 'devbox'))
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    // A later drain under another name of the same journal took the rest.
    noteDrainEnded(['devbox-net', 'devbox', 'instance:devbox'], false)
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
  })

  // 2026-12-10 review: a held close that waits for what is not here yet can stay on its host for many
  // minutes, and every start asked of that host while away waited with it.
  it('a drain that left only held closes waiting for what is not here yet holds the starts of those tasks alone', async () => {
    const closing = madeTask('devbox')
    const other = madeTask('devbox')
    noteDrainEnded(['devbox-net', 'devbox', 'instance:devbox'], true, [closing])
    await keepAskedStart(ask(closing, 'devbox'))
    await keepAskedStart(ask(other, 'devbox'))
    await runAskedStarts('test')
    expect(h.calls.map((c) => c.args.id)).toEqual([other])
    // The close ran (or was given up): the drain left nothing, and its task's start runs.
    noteDrainEnded(['devbox-net', 'devbox', 'instance:devbox'], false)
    await runAskedStarts('test')
    expect(h.calls.map((c) => c.args.id)).toEqual([other, closing])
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
    expect(h.told[0]!.reason).toContain('7 days')
    expect(h.told[0]!.text).toContain(`task_start '{"id":"${id}"}'`)
    expect(askedStarts()).toEqual([])
  })

  it('an old ask whose task is not here yet still waits for it (its create may come through the queue after the journal)', async () => {
    const id = 'askslow01'
    await keepAskedStart(ask(id, 'companion', { askedAt: Date.now() - MAX_ASK_AGE_MS - 60_000 }))
    await runAskedStarts('test')
    expect(h.told).toEqual([])
    expect(askedStarts().map((s) => s.taskId)).toEqual([id])
  })

  it('a task that never came: the asker is told to look for it, then create it again, never to start an id that does not exist', async () => {
    const id = 'askgone01'
    await keepAskedStart(ask(id, 'devbox'))
    // Kept long ago (its wait for the task is over).
    const s = askedStarts()[0]!
    s.keptAt = Date.now() - TASK_WAIT_MS - 60_000
    await runAskedStarts('test')
    expect(h.told).toHaveLength(1)
    expect(h.told[0]!.text).toContain('create it again')
    expect(h.told[0]!.text).toContain(`task_get '{"id":"${id}"}'`)
    expect(h.told[0]!.text).toContain('task_list')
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

describe('a start the companion kept waits for the machine it would run on', () => {
  /** A task the companion made, its start kept by it. */
  async function keptByCompanion(extra: Partial<AskedStart> = {}): Promise<string> {
    const id = madeTask('companion')
    await keepAskedStart(ask(id, 'companion', extra))
    return id
  }

  it('its journal not read since the ask: read first, then the session it brought is found and nothing starts', async () => {
    h.host = 'newdev'
    const id = await keptByCompanion()
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    await vi.waitFor(() => expect(h.link.asked).toEqual(['newdev']))
    // The drain took the session that machine had started for the task.
    h.tasks.set(id, { ...h.tasks.get(id)!, session_id: SID, session_ids: [SID] })
    noteDrainEnded(['newdev'], false)
    await runAskedStarts('drain')
    expect(h.calls).toEqual([])
    expect(askedStarts()).toEqual([])
    expect(h.told).toEqual([])
  })

  it('that journal brought none: the start runs, once', async () => {
    h.host = 'newdev'
    const id = await keptByCompanion()
    await runAskedStarts('test')
    noteDrainEnded(['newdev'], false)
    await runAskedStarts('drain')
    expect(h.calls.map((c) => c.args.id)).toEqual([id])
  })

  it('it left the task\'s session waiting there: the start waits too; another task\'s does not hold it', async () => {
    h.host = 'newdev'
    const id = await keptByCompanion()
    noteDrainEnded(['newdev'], true, [id])
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    noteDrainEnded(['newdev'], true, ['another-task'])
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
  })

  it('the machine that ran it is named by its waiting record, wherever the task would start now', async () => {
    for (const now of ['', 'cloudbox']) {
      h.host = now
      h.link.cap = false
      const id = await keptByCompanion()
      noteDrainEnded(['newdev'], true, [id])
      await runAskedStarts('test')
      expect(h.calls).toEqual([])
      // Its record taken, and the session with it.
      h.tasks.set(id, { ...h.tasks.get(id)!, session_id: SID, session_ids: [SID] })
      noteDrainEnded(['newdev'], false)
      await runAskedStarts('drain')
      expect(h.calls).toEqual([])
      expect(askedStarts()).toEqual([])
    }
  })

  it('where it would start cannot be told now: it waits, for the task\'s own wait at most', async () => {
    h.host = 'unknown'
    const id = await keptByCompanion()
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    vi.setSystemTime(Date.now() + TASK_WAIT_MS + 1)
    try { await runAskedStarts('later') } finally { vi.useRealTimers() }
    expect(h.calls.map((c) => c.args.id)).toEqual([id])
  })

  it('a machine that never answers holds it for the task\'s own wait, not for ever', async () => {
    h.host = 'newdev'
    h.link.fails = new Error('no route')
    await keptByCompanion()
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    vi.useFakeTimers({ now: Date.now() + TASK_WAIT_MS + 1_000, toFake: ['Date'] })
    try { await runAskedStarts('later') } finally { vi.useRealTimers() }
    expect(h.calls).toHaveLength(1)
  })

  it('a machine that keeps no journal holds nothing', async () => {
    h.host = 'newdev'
    h.link.cap = false
    await keptByCompanion()
    await runAskedStarts('test')
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
  })

  it('a start another host kept waits for its own journal alone', async () => {
    h.host = 'newdev'
    const id = madeTask('devbox')
    await keepAskedStart(ask(id, 'devbox'))
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
    expect(h.link.asked).toEqual([])
  })
})

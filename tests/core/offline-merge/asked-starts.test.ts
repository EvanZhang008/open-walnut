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
  link: { cap: true, asked: [] as string[], dialled: [] as string[], fails: null as Error | null },
  letters: [] as Array<{ subject: string; markdown: string; taskRefs?: string[] }>,
  companion: true,
  away: false,
  unheard: false,
  /** What another call does while a start waits to be looked at. */
  meanwhile: null as null | (() => Promise<void>),
  reads: 0,
  started: [] as Array<string | undefined>,
  letGo: [] as string[],
  /** Sessions this Mac has a record of. */
  known: null as null | Set<string>,
  /** The tasks told that their start never happened, with its words. */
  never: [] as Array<[string, unknown]>,
  /** What the next task_start answers, and the words sent into a session. */
  answer: null as null | Record<string, unknown>,
  into: [] as Array<Record<string, unknown>>,
  /** The ones told that nobody knows. */
  may: [] as Array<[string, unknown]>,
}))

vi.mock('../../../src/core/leader/start-late.js', async (real) => ({ ...await real<object>(), sayOnTask: async (id: string, end: string, _why: string, words: unknown[]) => { (end === 'never started' ? h.never : h.may).push([id, words[0]]); return {} } }))

vi.mock('../../../src/core/sessions/task-session-claim.js', () => ({
  conversationToContinue: async (id: string) => { const sid = h.tasks.get(id)?.session_id; return sid ? { record: { claudeSessionId: sid } } : undefined },
  continueTaskConversation: async (record: { claudeSessionId: string }, o: Record<string, unknown>) => { h.into.push({ sid: record.claudeSessionId, ...o, asksFirst: offeredNow(String(o.messageId)) }) },
}))

/** `away`: the companion may have led since that machine was read; `unheard`: since its own journal was. `started`: the session id each start was made under. */
vi.mock('../../../src/core/offline-merge/companion-start-wait.js', async (real) => ({
  ...await real<object>(), mayHoldUnread: async () => h.away, companionUnread: async () => { await h.meanwhile?.(); return h.unheard },
  startingKept: async (_id: string, start: () => Promise<unknown>, sid?: string) => { h.started.push(sid); return start() },
}))
vi.mock('../../../src/core/companion-journal-drain.js', async (real) => ({ ...await real<object>(), drainCompanionJournalNow: async () => { h.reads++; return null } }))
vi.mock('../../../src/core/sessions/resume-pace.js', () => ({ personLetsGo: async (sid: string) => { h.letGo.push(sid) } }))

vi.mock('../../../src/core/sessions/task-launch-plan.js', () => ({ resolveTaskLaunchReadOnly: async () => { if (h.host === 'unknown') throw new Error('the project names no machine now'); return { host: h.host } } }))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async (host: string) => {
    h.link.dialled.push(host)
    if (h.link.fails) throw h.link.fails
    return { hasCapability: () => h.link.cap, drainJournalSoon: () => { h.link.asked.push(host) } }
  },
}))

vi.mock('../../../src/core/human-inbox/store.js', () => ({ sendLetter: async (l: { subject: string; markdown: string }) => { h.letters.push(l); return { id: 'letter-1' } } }))
vi.mock('../../../src/core/server-role.js', () => ({ role: () => h.role }))
vi.mock('../../../src/core/replication/host-private.js', () => ({ hostPrivacyNow: async () => ({ tasks: new Set(), sessions: new Set() }) }))
vi.mock('../../../src/lib/leader-clocks.js', () => ({ homeWritesStopped: () => false }))
vi.mock('../../../src/core/offline-handover.js', () => ({ handoverRunningFor: (host: string) => h.running.has(host) }))
vi.mock('../../../src/core/offline-merge/apply-fields.js', () => ({
  exactTask: async (id: string) => h.tasks.get(id) ?? null,
  resolveTaskId: (_host: string, id: string) => id,
}))
vi.mock('../../../src/core/offline-merge/ledger.js', () => ({
  LEDGER_TTL_MS: 86_400_000,
  lookupDrained: (_home: string, opId: string, host: string) => (h.drained.has(`${host}|${opId}`) ? { outcome: 'applied' } : null),
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async () => [],
  getSessionByClaudeId: async (sid: string) => (h.known && !h.known.has(sid) ? null : { host: 'guessed-host' }),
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
    return h.answer ?? { ok: true }
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  ASK_MACHINE_MS, MAX_ASK_AGE_MS, TASK_WAIT_MS, _resetAskedStartsForTesting, applyStartAsked, applyStartDropped, askedStarts, keepAskedStart, runAskedStarts, startAskedStarts, type AskedStart,
} from '../../../src/core/offline-merge/asked-starts.js'

import { startWordsId } from '../../../src/core/leader/start-late.js'
import { settledStarts } from '../../../src/core/offline-merge/asked-starts-store.js'
import { startSessionId } from '../../../src/replica/start-core.js'
import { offeredNow } from '../../../src/core/relay-fates.js'
import { noteDrainEnded } from '../../../src/core/offline-merge/journals-read.js'
import { _setCompanionForTesting } from '../../../src/core/offline-merge/companion-read.js'
import { resetCloudBoxStateForTest, setCloudBoxState } from '../../../src/core/hosts/cloud-box-host.js'

/** The companion's own machine, as a host of the Mac. */
const BOX = '__cloudbox__'
/** Its journal read to its end after the starts kept so far were asked. */
const boxRead = () => noteDrainEnded([BOX], false)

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
  h.answer = null
  h.into.length = 0
  h.running.clear()
  h.during = null
  h.host = ''
  h.link = { cap: true, asked: [], dialled: [], fails: null }
  h.letters.length = 0
  h.never.length = 0
  h.may.length = 0
  h.companion = true
  h.away = false
  h.unheard = false
  h.meanwhile = null
  h.reads = 0
  h.started.length = 0
  h.letGo.length = 0
  h.known = null
  _setCompanionForTesting({ configured: async () => h.companion, read: async () => undefined })
  setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'ready', checkedAt: null })
})

afterAll(() => {
  _resetAskedStartsForTesting()
  _setCompanionForTesting(null)
  resetCloudBoxStateForTest()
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
    boxRead()
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
    // The host is the label; the origin stays the companion's.
    expect(h.calls[0]!.opts).toMatchObject({ callerSid: SID, callerHost: 'devbox-7', origin: 'host:companion' })
  })

  it('a companion record naming the Mac itself (__local__) never makes the start a local call', async () => {
    const id = `ask${(++n).toString(36).padStart(5, '0')}`
    h.tasks.set(id, { id, title: 'Marina local claim', phase: 'TODO', status: 'todo', created_by_op: 'op-c2', applied_ops: ['companion|op-c2|1'] })
    await keepAskedStart(ask(id, 'companion', { callerHost: '__local__' }))
    boxRead()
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

describe('a start the companion owes (a press whose answer never came there)', () => {
  it('runs as the person who pressed it, also for a task of this Mac\'s own', async () => {
    const id = madeTask('companion')
    h.drained.clear() // not made by the companion
    await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined }))
    boxRead()
    await runAskedStarts('test')
    expect(h.calls).toMatchObject([{ name: 'task_start', args: { id, message: 'Do the marina work' } }])
    expect(h.calls[0]!.opts.callerSid).toBeUndefined()
    expect(h.calls[0]!.opts.callerHost).toBeUndefined()
    expect(h.letters).toEqual([])
  })

  it('one that cannot run any more is told to the person, in a letter and on the task', async () => {
    const id = madeTask('companion')
    await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined, askedAt: Date.now() - MAX_ASK_AGE_MS - 60_000 }))
    boxRead()
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    expect(h.told).toEqual([])
    expect(h.letters).toHaveLength(1)
    expect(h.letters[0]!.markdown).toContain('the start you pressed did not run')
    expect(h.never).toEqual([[id, 'Do the marina work']])
  })

  it('one that went out there waits for that machine\'s word, also past the time any other start waits', async () => {
    const id = madeTask('companion')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      // Read after it was asked, and before the companion handed it over: it may have gone out since.
      const askedAt = Date.now() - 60_000
      boxRead()
      vi.setSystemTime(Date.now() + 1_000)
      await keepAskedStart(ask(id, 'companion', { owed: true, sent: true, person: true, actor: undefined, askedAt }))
      vi.setSystemTime(Date.now() + TASK_WAIT_MS + 60_000)
      await runAskedStarts('test')
      expect(h.calls).toEqual([])
      expect(askedStarts()).toHaveLength(1)
      // A start is under way there: its drain says that more is to come.
      noteDrainEnded([BOX], true)
      await runAskedStarts('test')
      expect(h.calls).toEqual([])
      boxRead()
      await runAskedStarts('test')
      expect(h.calls).toMatchObject([{ name: 'task_start', args: { id } }])
    } finally { vi.useRealTimers() }
  })

  it('past two hours: the task says that it never started, and only where that is known', async () => {
    const at = Date.now() - 2 * 60 * 60_000 - 60_000
    const known = madeTask('companion'), unknown = madeTask('companion')
    await keepAskedStart(ask(known, 'companion', { owed: true, sent: true, person: true, actor: undefined, askedAt: at }))
    boxRead()
    await runAskedStarts('test')
    expect(h.never).toEqual([[known, 'Do the marina work']])
    expect(h.letters).toHaveLength(1)
    // The companion hears what became of it, and owes it no more.
    expect(await settledStarts()).toMatchObject([{ taskId: known, in: 'task' }])
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      noteDrainEnded([BOX], true)
      await keepAskedStart(ask(unknown, 'companion', { owed: true, sent: true, person: true, actor: undefined, askedAt: at }))
      // That machine is asked first, for a time of its own, though the two hours are over.
      await runAskedStarts('test')
      for (let m = 1; m < ASK_MACHINE_MS / 60_000; m++) { vi.setSystemTime(Date.now() + 60_000); await runAskedStarts('test') }
      expect(h.link.asked.length).toBeGreaterThan(0)
      expect([h.may, askedStarts().length]).toEqual([[], 1])
      vi.setSystemTime(Date.now() + 2 * 60_000)
      await runAskedStarts('test')
    } finally { vi.useRealTimers() }
    expect(h.never).toHaveLength(1)
    expect(h.may).toEqual([[unknown, 'Do the marina work']])
    expect(h.letters[1]!.markdown).toContain('the start you pressed may have run')
    expect(h.calls).toEqual([])
    expect(askedStarts()).toEqual([])
  })

  it('the task has a session that runs: a person\'s words go into it as their message, a session\'s stay on the task', async () => {
    const mine = madeTask('companion'), asked = madeTask('companion')
    for (const id of [mine, asked]) h.tasks.get(id)!.session_id = `s-${id}`
    await keepAskedStart(ask(mine, 'companion', { owed: true, person: true, actor: undefined, opId: 'op-mine' }))
    await keepAskedStart(ask(asked, 'companion', { owed: true }))
    boxRead()
    h.answer = { ok: false, code: 'session_exists', message: 'it runs' }
    await runAskedStarts('test')
    expect(h.into).toMatchObject([{ sid: `s-${mine}`, text: 'Do the marina work', messageId: startWordsId('op-mine', `s-${mine}`) }])
    expect(h.into[0]).not.toHaveProperty('callerSid')
    expect([h.never, h.may]).toEqual([[], [[asked, 'Do the marina work']]])
    expect(await settledStarts()).toMatchObject([{ taskId: mine, in: 'session' }, { taskId: asked, in: 'task' }])
  })

  it('is made under the session id the companion would make it under, and never under one a session had before', async () => {
    const one = madeTask('companion'), two = madeTask('companion'), other = madeTask('companion')
    const record = (taskId: string, opId: string) => applyStartAsked({ hostKey: 'companion', at: Date.now(), remap: new Map(), result: { replayed: 0, skipped: 0 } }, { seq: 1, opId, taskId, args: { message: 'Do the marina work' }, owed: true, person: true })
    h.known = new Set([startSessionId('op-two', two)])
    await record(one, 'op-one')
    await record(two, 'op-two')
    await keepAskedStart(ask(other, 'companion'))
    boxRead()
    await runAskedStarts('test')
    expect(h.calls.map((x) => x.args.id)).toEqual([one, two, other])
    expect(h.started).toEqual([startSessionId('op-one', one), undefined, undefined])
  })

  it('a person\'s words for a session that stopped: under the same id, asked of its machine before they are written, and never a start of it', async () => {
    const id = madeTask('companion')
    h.tasks.get(id)!.session_id = `s-${id}`
    await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined, opId: 'op-later' }))
    boxRead()
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    expect(h.into).toMatchObject([{ sid: `s-${id}`, text: 'Do the marina work', messageId: startWordsId('op-later', `s-${id}`), asksFirst: true }])
    expect(h.letGo).toEqual([`s-${id}`])
    expect(await settledStarts()).toMatchObject([{ taskId: id, opId: 'op-later', in: 'session' }])
  })

  it('words for a session, called off or the task closed a moment before they go: none goes', async () => {
    const off = madeTask('companion'), closed = madeTask('companion')
    h.tasks.get(off)!.session_id = `s-${off}`
    const kept = ask(off, 'companion', { owed: true, person: true, actor: undefined, opId: 'op-off' })
    await keepAskedStart(kept)
    await keepAskedStart(ask(closed, 'companion', { owed: true, person: true, actor: undefined }))
    boxRead()
    // Each is taken up as it was, and is another one by the time its words would go.
    h.meanwhile = async () => {
      await applyStartDropped({ hostKey: 'companion', remap: new Map(), result: { replayed: 0, skipped: 0 } }, { seq: 2, taskId: off, ops: ['op-off'] })
      h.tasks.set(closed, { ...h.tasks.get(closed)!, phase: 'COMPLETE' })
    }
    await runAskedStarts('test')
    expect([h.into, h.calls, askedStarts()]).toEqual([[], [], []])
    // Only the closed one is said on its task: where the words of the other are is known to who called it off.
    expect([h.never, h.may]).toEqual([[[closed, 'Do the marina work']], []])
  })

  it('the companion may have given them since this Mac was last away: its journal is read first', async () => {
    const id = madeTask('companion')
    h.tasks.get(id)!.session_id = `s-${id}`
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() })
    try {
      await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined }))
      boxRead()
      h.unheard = true
      await runAskedStarts('test')
      expect([h.into, askedStarts().length]).toEqual([[], 1])
      await vi.advanceTimersByTimeAsync(600)
      expect(h.reads, 'it is read now').toBe(1)
      h.unheard = false
      await runAskedStarts('test')
      expect(h.into).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('its task was closed: one that went out, and whose machine has not said what became of it, may have started', async () => {
    const out = madeTask('companion'), never = madeTask('companion')
    for (const id of [out, never]) h.tasks.get(id)!.phase = 'COMPLETE'
    await keepAskedStart(ask(out, 'companion', { owed: true, sent: true, person: true, actor: undefined }))
    await keepAskedStart(ask(never, 'companion', { owed: true, person: true, actor: undefined }))
    await runAskedStarts('test')
    expect([h.may, h.never]).toEqual([[[out, 'Do the marina work']], [[never, 'Do the marina work']]])
  })

  it('past two hours, and that machine made it: its session is the start, and nothing is said on the task', async () => {
    const id = madeTask('companion')
    await applyStartAsked({ hostKey: 'companion', at: Date.now() - 3 * 3_600_000, remap: new Map(), result: { replayed: 0, skipped: 0 } }, { seq: 1, opId: 'op-late', taskId: id, args: { message: 'Do the marina work' }, owed: true, person: true, sent: true })
    await runAskedStarts('test')
    expect(askedStarts()).toHaveLength(1)
    h.tasks.get(id)!.session_id = startSessionId('op-late', id)
    boxRead()
    await runAskedStarts('test')
    expect([h.calls, h.never, h.may, h.letters, askedStarts()]).toEqual([[], [], [], [], []])
    expect(await settledStarts()).toEqual([{ taskId: id, opId: 'op-late', in: 'session' }])
  })

  it('the companion may have led since that machine was read: read again before anything starts, however long it was kept', async () => {
    const id = madeTask('companion')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined }))
      boxRead()
      h.away = true
      vi.setSystemTime(Date.now() + TASK_WAIT_MS + 60_000)
      await runAskedStarts('test')
      expect(h.calls).toEqual([])
      h.away = false
      await runAskedStarts('test')
      expect(h.calls).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('two of one task, both with words: each goes in, in the order they were asked, and a kept start of a session beside them is not replaced', async () => {
    const id = madeTask('companion')
    await keepAskedStart(ask(id, 'companion', { args: { message: 'Coil the ropes' } }))
    await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined, args: { message: 'Tar the hull', host: BOX } }))
    await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined, args: { message: 'Oil the winch' } }))
    boxRead()
    h.during = async () => { h.tasks.get(id)!.session_id = 'sess-1' }
    await runAskedStarts('test')
    expect(h.calls.map((c) => c.args)).toEqual([{ id, message: 'Coil the ropes' }])
    expect(h.into.map((w) => [w.sid, w.text])).toEqual([['sess-1', 'Tar the hull'], ['sess-1', 'Oil the winch']])
    expect(askedStarts()).toEqual([])
  })

  it('a start the companion calls off by its op id alone leaves the others', async () => {
    const id = madeTask('companion')
    const made = ask(id, 'companion', { owed: true, person: true, actor: undefined }), other = ask(id, 'companion', { owed: true, person: true, actor: undefined, args: { message: 'Oil the winch' } })
    await keepAskedStart(made); await keepAskedStart(other)
    await applyStartDropped({ hostKey: 'companion', remap: new Map(), result: { replayed: 0, skipped: 0 } }, { seq: 2, taskId: id, ops: [made.opId] })
    expect(askedStarts().map((s) => s.opId)).toEqual([other.opId])
  })

  it('its file cannot be read for a moment: asked again, never taken for empty', async () => {
    const id = madeTask('companion')
    await keepAskedStart(ask(id, 'companion', { owed: true, person: true, actor: undefined }))
    const file = path.join(WALNUT_HOME, 'cache', 'asked-starts.json')
    fs.chmodSync(file, 0o000)
    _resetAskedStartsForTesting()
    try { await expect(keepAskedStart(ask(madeTask('companion'), 'companion'))).rejects.toThrow() } finally { fs.chmodSync(file, 0o600) }
    boxRead()
    await runAskedStarts('test')
    expect(h.calls.map((c) => c.args.id)).toEqual([id])
  })

  it('only the companion\'s journal says so: a host\'s record that claims it is as any other', async () => {
    const id = madeTask('devbox')
    await applyStartAsked({ hostKey: 'devbox', at: Date.now(), remap: new Map(), result: { replayed: 0, skipped: 0 } }, { seq: 1, opId: 'op-x', taskId: id, args: {}, owed: true, person: true })
    expect(askedStarts()).toHaveLength(1)
    expect(askedStarts()[0]!.owed).toBeUndefined()
    expect(askedStarts()[0]!.person).toBeUndefined()
  })
})

describe('a start the companion kept waits for the machine it would run on', () => {
  /** A task the companion made, its start kept by it. */
  async function keptByCompanion(extra: Partial<AskedStart> = {}): Promise<string> {
    const id = madeTask('companion')
    await keepAskedStart(ask(id, 'companion', extra))
    boxRead()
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

describe('a start the companion kept waits for the companion\'s own machine, whatever machine it is for', () => {
  /** Kept by the companion, its machine's journal not read since. */
  async function kept(): Promise<string> {
    const id = madeTask('companion')
    await keepAskedStart(ask(id, 'companion'))
    return id
  }
  const later = async () => {
    vi.useFakeTimers({ now: Date.now() + TASK_WAIT_MS + 1_000, toFake: ['Date'] })
    try { await runAskedStarts('later') } finally { vi.useRealTimers() }
  }

  it('for this Mac, for another machine: read first, and the session that machine started for the task is found', async () => {
    for (const host of ['', 'newdev']) {
      h.host = host
      h.link.asked = []
      const id = await kept()
      if (host) noteDrainEnded([host], false)
      await runAskedStarts('test')
      expect(h.calls).toEqual([])
      await vi.waitFor(() => expect(h.link.asked).toEqual([BOX]))
      h.tasks.set(id, { ...h.tasks.get(id)!, session_id: SID, session_ids: [SID] })
      boxRead()
      await runAskedStarts('drain')
      expect(h.calls).toEqual([])
      expect(askedStarts()).toEqual([])
    }
    expect([h.told, h.letters]).toEqual([[], []])
  })

  it('it brought none: the start runs, and no letter is sent', async () => {
    const id = await kept()
    await runAskedStarts('test')
    boxRead()
    await runAskedStarts('drain')
    expect(h.calls.map((c) => c.args.id)).toEqual([id])
    expect(h.letters).toEqual([])
  })

  it('it never answers: the start runs after the task\'s own wait, and one letter says which machine was not read', async () => {
    h.link.fails = new Error('no route')
    const id = await kept()
    await runAskedStarts('test')
    expect(h.calls).toEqual([])
    await later()
    expect(h.calls.map((c) => c.args.id)).toEqual([id])
    expect(h.letters).toEqual([expect.objectContaining({ taskRefs: [id], subject: 'A task started before every machine was read', markdown: expect.stringContaining('what ran on the cloud companion\'s machine could not be read') })])
  })

  it('it is no host here yet, right after a boot: not known is no "none", while a companion is set up', async () => {
    h.link.fails = Object.assign(new Error('no such host'), { name: 'UnknownHostError' })
    await kept()
    await runAskedStarts('test')
    await vi.waitFor(() => expect(h.link.dialled).toEqual([BOX]))
    await runAskedStarts('again')
    expect(h.calls).toEqual([])
    // The companion was taken away since: there is no such machine.
    h.companion = false
    await runAskedStarts('unpaired')
    expect(h.calls).toHaveLength(1)
  })

  it('a companion that hosts no session of this Mac holds nothing', async () => {
    setCloudBoxState({ domain: 'box.example.test', secure: true, capability: 'exec_off', checkedAt: null })
    await kept()
    await runAskedStarts('test')
    expect(h.calls).toHaveLength(1)
    expect(h.link.asked).toEqual([])
  })
})

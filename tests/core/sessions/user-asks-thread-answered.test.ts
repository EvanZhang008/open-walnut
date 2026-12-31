/**
 * An ask whose message the task's own Threads answered is owed to no one (src/core/sessions/
 * user-asks-threads.ts, user-asks-model.ts owedAsks).
 *
 * A turn-end verdict can name an ask owed after its thread already answered it. If no later verdict is
 * recorded and the session never runs again, the asks file alone keeps the ask owed, and the lead's
 * note would repeat it with no way to clear it. So readers also consult the task's threads.
 *
 * With the thread answered, the lead's note (staleOwedOf) lists nothing; the same ask with the thread
 * still waiting, or held only by "on it", is still listed. Then the matching rule, and the source:
 * every reader of owed asks outside the model passes the task's thread words.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-asks-thread-answered'))

const threadsByTask = new Map<string, unknown[]>()
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: async (taskId: string) => ({ version: 1, taskId, threads: threadsByTask.get(taskId) ?? [] }),
}))

// The wake's own world (user-asks.ts wakeIdleOwed): the tasks, their sessions, the org switch and the send.
const tasksById = new Map<string, unknown>()
const sends: Array<{ sid: string; text: string }> = []
let orgOn = true
vi.mock('../../../src/core/task-manager.js', () => ({
  listTasksByIds: async (ids: string[]) => ids.map((id) => tasksById.get(id)).filter(Boolean),
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async (taskId: string) => [{ claudeSessionId: `${taskId}-sid`, process_status: 'stopped' }],
}))
vi.mock('../../../src/providers/claude-code-session.js', () => ({ sessionRunner: { isTurnRunning: () => false } }))
vi.mock('../../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: async (sid: string, text: string) => { sends.push({ sid, text }) },
}))
vi.mock('../../../src/core/org/org-enabled.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/org/org-enabled.js')>()),
  orgEnabledCached: () => orgOn,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addAsk, applyOwed, emptyUserAsks, NO_THREAD_WORDS, owedAsks, type UserAsksFile } from '../../../src/core/sessions/user-asks-model.js'
import { sameSend, SAME_MESSAGE_MS, threadWordsOf, type ThreadOfAsks } from '../../../src/core/sessions/user-asks-threads.js'
import { readUserAsks, staleOwedOf, wakeIdleOwed } from '../../../src/core/sessions/user-asks.js'

const SID = 'sess-garden-0001'
const WHY = 'sample question: which shape is the lighthouse model lamp, and which shape is its base?'
const PING = 'sample text: a paper boat has a bow, a stern and a sail, and the sail is a folded paper triangle'

/** An asks file with two asks: the first judged owed, the second never judged. */
function askFile(taskId: string): UserAsksFile {
  let f = emptyUserAsks(taskId)
  f = addAsk(f, { id: 'ua-00000001', at: '2026-12-01T10:00:00.001Z', text: WHY, via: 'chat', sid: SID }).file
  f = applyOwed(f, ['ua-00000001'], new Set(['ua-00000001']), '2026-12-01T10:00:20.000Z').file
  return addAsk(f, { id: 'ua-00000002', at: '2026-12-01T10:01:32.000Z', text: PING, via: 'chat', sid: SID }).file
}

/** Its two threads, each answered under the user's message (the thread files the message when it is queued). */
function threads(answer: 'real' | 'none' | 'holding'): ThreadOfAsks[] {
  const a = (at: string, text: string) => (answer === 'none' ? {} : { answer: { at, text, ...(answer === 'holding' ? { interim: true, part: true } : {}) } })
  return [
    { state: answer === 'real' ? 'answered' : 'working', messages: [{ at: '2026-12-01T10:00:00.000Z', text: WHY, sid: SID, ...a('2026-12-01T10:00:15.000Z', 'Sample answer: the lamp is round and the base is square ...') }] },
    { state: answer === 'real' ? 'answered' : 'working', messages: [{ at: '2026-12-01T10:01:25.000Z', text: PING, sid: SID, ...a('2026-12-01T10:02:00.000Z', 'Sample answer: the sail has three corners ...') }] },
  ]
}

const base = { org_role: undefined, plugin_only: undefined, phase: 'NEED_ACTION' } as const
const status = { state: 'read', toRead: 'turn', at: '2026-12-01T10:02:10.000Z', source: 'session' } as never

describe('the lead\'s note reads the threads\' answer', () => {
  beforeAll(async () => {
    await fsp.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    for (const id of ['task-answered', 'task-unanswered', 'task-held', 'task-no-threads']) {
      await fsp.writeFile(path.join(WALNUT_HOME, 'user-asks', `${id}.json`), JSON.stringify(askFile(id)))
    }
    threadsByTask.set('task-answered', threads('real'))
    threadsByTask.set('task-unanswered', threads('none'))
    threadsByTask.set('task-held', threads('holding'))
  })
  afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('an ask whose thread answered the message is in no note, though its last verdict says owed', async () => {
    const now = Date.parse('2026-12-07T04:00:00Z')
    const owed = await staleOwedOf([
      { ...base, id: 'task-answered', user_status: status },
      { ...base, id: 'task-unanswered', user_status: status },
      { ...base, id: 'task-held', user_status: status },
      { ...base, id: 'task-no-threads', user_status: status },
    ], now)
    expect([...owed.keys()].sort()).toEqual(['task-held', 'task-no-threads', 'task-unanswered'])
    for (const id of ['task-held', 'task-no-threads', 'task-unanswered']) expect(owed.get(id)!.map((a) => a.id)).toEqual(['ua-00000001'])
  })

  it('past the week no note lists it, though no write closed it', async () => {
    const tasks = ['task-unanswered', 'task-held', 'task-no-threads'].map((id) => ({ ...base, id, user_status: status }))
    expect([...(await staleOwedOf(tasks, Date.parse('2026-12-08T10:00:00Z'))).keys()]).toHaveLength(3)
    expect([...(await staleOwedOf(tasks, Date.parse('2026-12-08T10:00:01Z'))).keys()]).toEqual([])
    expect(fs.readFileSync(path.join(WALNUT_HOME, 'user-asks', 'task-no-threads.json'), 'utf8')).not.toContain('expired')
  })
})

// A task that keeps Threads can owe an ask no thread holds (its one thread holds only the next message,
// answered). The thread re-check has no thread to wake it about, so the wake must not skip the task as
// one its threads wake, or nothing wakes the session.
describe('the wake of a task that keeps Threads, with the org on', () => {
  const NEXT = 'sample text: a seed list has one row for each seed'
  function owedOnNoThread(taskId: string): UserAsksFile {
    let f = emptyUserAsks(taskId)
    f = addAsk(f, { id: 'ua-c0ffee01', at: '2026-12-01T09:00:00.000Z', text: 'which tomato beds still need mulch?', via: 'chat', sid: SID }).file
    f = applyOwed(f, ['ua-c0ffee01'], new Set(['ua-c0ffee01']), '2026-12-01T09:00:22.000Z').file
    f = addAsk(f, { id: 'ua-c0ffee02', at: '2026-12-01T09:01:40.000Z', text: NEXT, via: 'chat', sid: SID }).file
    return applyOwed(f, ['ua-c0ffee02'], new Set(), '2026-12-01T09:02:30.000Z').file
  }
  const now = Date.parse('2026-12-01T11:00:00Z')

  beforeAll(async () => {
    await fsp.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    for (const id of ['task-garden-nothread', 'task-garden-waits']) {
      await fsp.writeFile(path.join(WALNUT_HOME, 'user-asks', `${id}.json`), JSON.stringify(owedOnNoThread(id)))
      tasksById.set(id, { ...base, phase: 'IN_PROGRESS', id, threads_on: true, user_status: status })
    }
    threadsByTask.set('task-garden-nothread', [
      { state: 'answered', messages: [{ at: '2026-12-01T09:01:39.000Z', text: NEXT, sid: SID, answer: { at: '2026-12-01T09:02:20.000Z', text: 'Sample answer: one row each.' } }] },
    ])
    threadsByTask.set('task-garden-waits', [
      { state: 'working', messages: [{ at: '2026-12-01T08:59:59.000Z', text: 'which tomato beds still need mulch?', sid: SID }] },
    ])
  })

  it('an owed ask on no thread is woken once and only once; one a waiting thread holds is left to the thread re-check', async () => {
    orgOn = true
    sends.length = 0
    expect(await wakeIdleOwed(now)).toEqual(['task-garden-nothread'])
    expect(sends.map((m) => m.sid)).toEqual(['task-garden-nothread-sid'])
    expect(sends[0].text).toContain('which tomato beds still need mulch?')
    expect(sends[0].text).not.toContain(NEXT)
    expect((await readUserAsks('task-garden-nothread')).asks.find((a) => a.id === 'ua-c0ffee01')?.wokenAt).toBeTruthy()
    expect((await readUserAsks('task-garden-waits')).asks.find((a) => a.id === 'ua-c0ffee01')?.wokenAt).toBeUndefined()
    expect(await wakeIdleOwed(now + 3_600_000)).toEqual([])
    expect(sends).toHaveLength(1)
  })
})

describe('the two records of one send', () => {
  const ask = { at: '2026-12-01T10:01:32.000Z', text: PING, sid: SID }
  const msg = { at: '2026-12-01T10:01:25.000Z', text: PING, sid: SID }

  it('match by the send id when both carry it, else by session, words and time', () => {
    expect(sameSend(ask, msg)).toBe(true)
    expect(sameSend({ ...ask, key: 'qm-1' }, { ...msg, key: 'qm-1', text: 'other words' })).toBe(true)
    expect(sameSend({ ...ask, key: 'qm-1' }, { ...msg, key: 'qm-2' })).toBe(false)
    expect(sameSend(ask, { ...msg, sid: 'another-session' })).toBe(false)
    expect(sameSend(ask, { ...msg, at: new Date(Date.parse(ask.at) - SAME_MESSAGE_MS - 1).toISOString() })).toBe(false)
    expect(sameSend(ask, { ...msg, text: 'a different question' })).toBe(false)
    // Each record caps the user's words at its own length; a short message must be the same words.
    expect(sameSend(ask, { ...msg, text: PING.slice(0, 40) })).toBe(true)
    expect(sameSend({ ...ask, text: 'ok' }, { ...msg, text: 'ok thanks' })).toBe(false)
    // A picture alone on both sides is the same send.
    expect(sameSend({ ...ask, text: '', images: ['a.jpg'] }, { ...msg, text: '', images: ['a.jpg'] })).toBe(true)
  })

  it('an ask is answered only when every thread message of its send has a real answer', () => {
    const f = askFile('t')
    const words = threadWordsOf(f.asks, threads('real'))
    expect(owedAsks(f, status, words, Date.parse('2026-12-02T00:00:00Z'))).toEqual([])
    expect(owedAsks(f, status, NO_THREAD_WORDS, Date.parse('2026-12-02T00:00:00Z')).map((a) => a.id)).toEqual(['ua-00000001'])
    expect(threadWordsOf(f.asks, threads('holding')).get('ua-00000001')).toBe('waits')
    // An answer under the user's message on a thread still at work is the turn's "on it": still owed.
    const atWork = threads('real').map((t) => ({ ...t, state: 'working' }))
    expect(threadWordsOf(f.asks, atWork).get('ua-00000001')).toBe('waits')
    // A holding answer that the node's result for the same request replaced is answered (holdReplaced).
    // (The result is read first, and the node's line says answered after that.)
    const replaced: ThreadOfAsks = { state: 'answered', lineState: '2026-12-01T10:01:50.000Z', messages: [
      { at: '2026-12-01T10:00:00.000Z', text: WHY, sid: SID, answer: { at: '2026-12-01T10:00:15.000Z', text: 'On it.', interim: true, part: true } },
      { at: '2026-12-01T10:00:30.000Z', text: 'sample question: which shape is the door?', sid: SID, readAt: '2026-12-01T10:01:30.000Z', answer: { at: '2026-12-01T10:01:20.000Z', text: 'Sample answer: the shapes of all three parts ...', part: true } },
    ] }
    expect(threadWordsOf(f.asks, [replaced]).get('ua-00000001')).toBe('answered')
    // The same message copied onto a second thread that still waits keeps it owed.
    const copy = { state: 'working', messages: [{ at: '2026-12-01T10:00:00.000Z', text: WHY, sid: SID }] }
    expect(threadWordsOf(f.asks, [...threads('real'), copy]).get('ua-00000001')).toBe('waits')
  })
})

describe('every reader of owed asks passes the task\'s thread words', () => {
  it('each call in the store reads them right there', () => {
    const SRC = path.resolve(__dirname, '../../../src')
    const store = fs.readFileSync(path.join(SRC, 'core/sessions/user-asks.ts'), 'utf8')
    const calls = store.split('\n').filter((l) => /\b(?:staleOwed|dueToWake|owedAsks)\(/.test(l))
    expect(calls.length).toBeGreaterThanOrEqual(3)
    for (const l of calls) expect(l, `reads owed asks without the task's threads: ${l.trim()}`).toMatch(/threadWordsFor\(/)
    // NO_THREAD_WORDS is for tests and the matcher's empty answer, never a reader in src.
    const users = fs.readdirSync(path.join(SRC, 'core/sessions')).filter((n) => n.endsWith('.ts'))
      .filter((n) => !['user-asks-model.ts', 'user-asks-threads.ts'].includes(n))
      .filter((n) => /\bNO_THREAD_WORDS\b/.test(fs.readFileSync(path.join(SRC, 'core/sessions', n), 'utf8')))
    expect(users).toEqual([])
  })
})

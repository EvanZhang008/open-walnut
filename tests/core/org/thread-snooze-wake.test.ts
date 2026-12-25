/**
 * A thread put aside until a time wakes a session at that time, so the work goes on
 * (src/core/org/thread-snooze-wake.ts, planned by thread-recheck.ts; 2026-12-24). Before, only the card
 * came back, and a pending one with nothing unread stayed under Waiting with nobody told.
 *
 * On the real store with a clock the test holds: who is woken (the task that set it, the holder when that
 * one is complete), once a snooze, one note for several; nobody after a close, an unsnooze, his message or
 * an answer; his own snooze wakes the session too; a card nobody can go on with is back in his sight; and the timer runs at the snooze's end, not at the next pass.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import type { SessionRecord, Task } from '../../../src/core/types.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

const tasks = new Map<string, Task>()
const sends: Array<{ sid: string; text: string; id?: string; afterTurn?: boolean }> = []
const stopped = new Set<string>()
const unreadable = new Set<string>()
/** Tasks whose session failed, and how. */
const failed = new Map<string, { errorKind: 'infra' | 'terminal' }>()
let sendFails = false
/** How often a step or a pass looked at the tasks. */
let looks = 0
/** The queue takes the note, and the server dies before it could write that down. */
let diesAfterSend = false
let orgOn = true

vi.mock('../../../src/constants.js', () => createMockConstants('thread-snooze-wake'))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({ ...await orig<object>(), listTasks: async () => { looks++; return [...tasks.values()] } }))
vi.mock('../../../src/core/org/org-enabled.js', async (orig) => ({ ...await orig<object>(), isOrgEnabled: async () => orgOn }))
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...await orig<object>(),
  getSessionsForTask: async (id: string) => (id === 'nosession' ? [] : [{ claudeSessionId: `s-${id}`, taskId: id, process_status: failed.has(id) ? 'error' : 'stopped', ...failed.get(id), ...(stopped.has(id) ? { stop: { by: 'user', at: '2026-12-24T00:00:00.000Z' }, status_reason: 'user_stopped' } : {}) } as unknown as SessionRecord]),
}))
vi.mock('../../../src/core/org/threads-store.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/org/threads-store.js')>()
  return { ...real, readThreads: async (node: string) => { if (unreadable.has(node)) throw new Error('the disk said no'); return real.readThreads(node) } }
})
vi.mock('../../../src/core/routines/session-target.js', () => ({ pickDeliverySession: (rows: SessionRecord[]) => rows.find((r) => r.process_status !== 'error') ?? null }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...await orig<object>(),
  sendMessageToSession: async (sid: string, text: string, o: { messageId?: string; afterTurn?: boolean }) => {
    if (sendFails) throw new Error('its host is asleep')
    if (!sends.some((s) => s.id && s.id === o.messageId)) sends.push({ sid, text, id: o.messageId, afterTurn: o.afterTurn })
    if (diesAfterSend) throw new Error('the server died here')
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { fileThreadMessage, mergeThread, openNodeThread, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { REPLY_DUE_MS, shownToHim, threadOverdue } from '../../../src/core/org/thread-view.js'
import { runThreadRecheck, startThreadRecheck, THREAD_RECHECK_SCAN_MS } from '../../../src/core/org/thread-recheck.js'
import { moveThreadIn, SNOOZE_MIN_MS } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setConversationStatus } from '../../../src/core/org/conversation-status-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _resetSnoozesForTesting, nextSnoozeEnd, SNOOZE_RETRY_MS, snoozeRaisedNote, unsettle, untimedNodes } from '../../../src/core/org/thread-snooze-times.js'
import { _resetWakesBeganForTesting, readAllSnoozes, runSnoozeWakes, SNOOZE_LATE_MS, WAKE_GAP_MS, WAKES_PER_STEP, wakesBeganPath } from '../../../src/core/org/thread-snooze-wake.js'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 24, 8, 0)
const now = (min: number): void => { vi.setSystemTime(T0 + min * MIN) }
const run = (min: number) => { now(min); return runSnoozeWakes([...tasks.values()], T0 + min * MIN) }
const thread = async (node: string, id: string) => (await readThreads(node)).threads.find((t) => t.id === id)!

/** A thread of `node` it works on: his ask, taken, with nothing for him to read. */
async function working(node: string, title: string): Promise<string> {
  const id = (await fileThreadMessage(node, { text: `please water ${title}`, via: 'chat', at: new Date().toISOString() })).thread.id
  await patchThread(node, id, { state: 'pending', title }, `task:${node}`)
  return id
}
const answered = async (node: string, title: string): Promise<string> => {
  const id = await working(node, title)
  await patchThread(node, id, { state: 'answered', reply: `The ${title} are watered.` }, `task:${node}`)
  return id
}
const snooze = (node: string, id: string, min: number, by: 'human' | `task:${string}` = `task:${node}`) =>
  patchThread(node, id, { snooze: new Date(T0 + min * MIN).toISOString() }, by)

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  now(0)
  for (const id of ['garden', 'beds', 'nosession']) tasks.set(id, { id, title: id, phase: 'IN_PROGRESS', status: 'in_progress', threads_on: true } as Task)
  sends.length = 0; stopped.clear(); failed.clear(); sendFails = false; diesAfterSend = false; orgOn = true
  _resetSnoozesForTesting(); _resetWakesBeganForTesting()
})
afterEach(async () => { vi.useRealTimers(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('a snooze that ends', () => {
  it('wakes the session that set it once, at its time and not before', async () => {
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 30)
    expect(nextSnoozeEnd()).toBe(T0 + 30 * MIN)
    expect(await run(29)).toEqual([])
    expect(await run(30)).toEqual(['garden'])
    expect(sends).toHaveLength(1)
    expect(sends[0]).toMatchObject({ sid: 's-garden', afterTurn: true })
    expect(sends[0].text).toContain(id)
    expect(sends[0].text).toContain('you put it aside 29 minutes ago, until now')
    expect((await thread('garden', id)).snoozed).toMatchObject({ at: new Date(T0 + 30 * MIN).toISOString(), byDefault: 1 })
    for (const min of [31, 60, 269]) expect(await run(min)).toEqual([])
    expect(nextSnoozeEnd()).toBe(T0 + 270 * MIN)
    expect(sends).toHaveLength(1)
  })

  it('the reply reminder counts from the wake, not from before the snooze', async () => {
    const { thread: { id } } = await fileThreadMessage('garden', { text: 'please water the roses', via: 'chat', at: new Date().toISOString() })
    await snooze('garden', id, 120)
    const overdue = async (min: number) => { const o = threadOverdue(await thread('garden', id), T0 + min * MIN); return o && Date.parse(o.dueAt) <= T0 + min * MIN ? o : null }
    expect(await overdue(119)).toBeNull()
    await run(120)
    expect(await overdue(121)).toBeNull()
    expect(await overdue(120 + REPLY_DUE_MS / MIN)).toMatchObject({ why: 'reply', unanswered: true })
  })

  it('a reply written with the snooze does not end it; one written after it does', async () => {
    const withIt = await working('garden', 'roses')
    const after = await working('garden', 'tulips')
    now(1)
    await patchThread('garden', withIt, { reply: 'I look again in half an hour.', snooze: '30m' }, 'task:garden')
    await snooze('garden', after, 31)
    now(5)
    await patchThread('garden', after, { state: 'answered', reply: 'The tulips are in.' }, 'task:garden')
    await run(31)
    expect(sends).toHaveLength(1)
    expect(sends[0].text).toContain(withIt)
    expect(sends[0].text).not.toContain(after)
  })

  it.each([
    ['closed', (id: string) => patchThread('garden', id, { close: 'dropped' }, 'human')],
    ['unsnoozed', (id: string) => patchThread('garden', id, { snooze: '' }, 'human')],
    ['written in by him', (id: string) => fileThreadMessage('garden', { text: 'and the tulips?', via: 'thread', threadId: id, at: new Date().toISOString() })],
  ])('wakes nobody when the thread was %s in between', async (_name, act) => {
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 30)
    now(10)
    await act(id)
    expect(await run(31)).toEqual([])
    expect(await run(32)).toEqual([])
    expect(sends).toEqual([])
    expect(nextSnoozeEnd()).toBeNull()
  })

  it('several due at once are one note', async () => {
    const ids = [await working('garden', 'roses'), await working('garden', 'tulips')]
    now(1)
    for (const [i, id] of ids.entries()) await snooze('garden', id, 30 + i)
    expect(await run(32)).toEqual(['garden'])
    expect(sends).toHaveLength(1)
    for (const id of ids) expect(sends[0].text).toContain(id)
  })

  it('a new snooze wakes again at its own time', async () => {
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 30)
    await run(30)
    now(31)
    await snooze('garden', id, 60)
    expect(await run(59)).toEqual([])
    expect(await run(60)).toEqual(['garden'])
    expect(new Set(sends.map((s) => s.id)).size).toBe(2)
  })

  it('wakes the task that set it, and the holder when that one is complete', async () => {
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 30, 'task:beds')
    expect(await run(30)).toEqual(['beds'])
    expect(sends[0].text).toContain('"task":"garden"')
    now(31)
    await snooze('garden', id, 40, 'task:beds')
    tasks.set('beds', { ...tasks.get('beds')!, phase: 'COMPLETE' } as Task)
    expect(await run(40)).toEqual(['garden'])
    expect(sends[1].text).toContain('another task put it aside')
  })

  it('his own snooze wakes the session too: it checks a card that is back in his sight, and goes on with one it works on', async () => {
    const his = await answered('garden', 'roses')
    const works = await working('garden', 'tulips')
    now(1)
    await snooze('garden', his, 30, 'human')
    await snooze('garden', works, 60, 'human')
    expect(await run(30)).toEqual(['garden'])
    expect(shownToHim(await thread('garden', his), undefined, T0 + 30 * MIN)).toBe(true)
    expect(sends[0].text).toContain('he put it aside')
    expect(sends[0].text).toContain('Check whether what it says still holds')
    expect(await run(60)).toEqual(['garden'])
    expect(sends).toHaveLength(2)
    expect(sends[1].text).toContain('Go on with it')
    expect(sends[1].text).not.toContain(his)
  })

  it.each([
    ['its task is complete', 'garden', () => { tasks.set('garden', { ...tasks.get('garden')!, phase: 'COMPLETE' } as Task) }, 'Its task is complete'],
    ['he stopped its session', 'garden', () => { stopped.add('garden') }, 'You stopped its session'],
    ['it has no session', 'nosession', () => {}, 'Its task has no session'],
    ['its threads are off', 'garden', () => { tasks.set('garden', { ...tasks.get('garden')!, threads_on: false } as Task) }, 'Threads are off for its task'],
  ])('when %s the card is back in his sight and says why, once', async (_name, node, before, words) => {
    const id = await working(node, 'roses')
    now(1)
    await snooze(node, id, 30)
    before()
    expect(shownToHim(await thread(node, id), undefined, T0 + 29 * MIN)).toBe(false)
    expect(await run(30)).toEqual([])
    expect(sends).toEqual([])
    const back = await thread(node, id)
    expect(shownToHim(back, undefined, T0 + 30 * MIN)).toBe(true)
    expect(JSON.stringify(back)).toContain(words)
    const count = back.messages.length
    await run(60)
    expect((await thread(node, id)).messages).toHaveLength(count)
  })

  it.each([['is in a turn', 1], ['could not be told', SNOOZE_RETRY_MS / MIN]] as const)('a card he read after his snooze ended stays read, when its session %s at the end and is told later', async (why, later) => {
    const rules = async (on: boolean) => { await fs.mkdir(WALNUT_HOME, { recursive: true }); await updateConfig({ experimental: { threads_requests: on, threads_conversation_status: on } }); setThreadsRequests(on); setConversationStatus(on) }
    await rules(true)
    try {
      const id = await working('garden', 'roses')
      await patchThread('garden', id, { state: 'pending', reply: 'The front bed is watered, the back bed waits for the pump.' }, 'task:garden')
      const m = (await thread('garden', id)).messages[0] as { req?: number; replies?: Array<{ id: string }> }
      const read = () => patchThread('garden', id, { ack_replies: [{ req: m.req!, name: 'A1' }] }, 'human')
      // Unread already when he puts it aside: its end has nothing to mark.
      now(0.4); await read()
      now(0.8); await patchThread('garden', id, { unack: { boxes: [m.replies![0]!.id] } }, 'human')
      now(1)
      await snooze('garden', id, 30, 'human')
      const sight = async (min: number) => shownToHim(await thread('garden', id), undefined, T0 + min * MIN)
      if (why === 'is in a turn') failed.set('garden', { process_status: 'running' }); else sendFails = true
      expect(await run(30)).toEqual([])
      expect(await sight(30)).toBe(true)
      now(30.5)
      await read()
      expect(await sight(30.5)).toBe(false)
      failed.clear(); sendFails = false
      expect(await run(30 + later)).toEqual(['garden'])
      expect(await sight(30 + later)).toBe(false)
    } finally { await rules(false) }
  })

  it('what he acknowledged while it was put aside stays acknowledged at its time', async () => {
    const rules = async (on: boolean) => { await fs.mkdir(WALNUT_HOME, { recursive: true }); await updateConfig({ experimental: { threads_requests: on, threads_conversation_status: on } }); setThreadsRequests(on); setConversationStatus(on) }
    await rules(true)
    try {
      const id = await working('garden', 'roses')
      await patchThread('garden', id, { state: 'answered', reply: 'The front bed is watered, the back bed waits for the pump.' }, 'task:garden')
      const m = (await thread('garden', id)).messages[0] as { req?: number }
      now(1); await snooze('garden', id, 30, 'human')
      now(5); await patchThread('garden', id, { ack_replies: [{ req: m.req!, name: 'A1' }] }, 'human')
      await run(30)
      const reply = ((await thread('garden', id)).messages[0] as unknown as { replies: Array<{ acted?: { how: string } }> }).replies[0]!
      expect(reply.acted).toMatchObject({ how: 'ack' })
    } finally { await rules(false) }
  })

  it('a note that could not be sent is sent again later, not on every pass', async () => {
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 30)
    sendFails = true
    expect(await run(30)).toEqual([])
    sendFails = false
    expect(await run(31)).toEqual([])
    expect(await run(30 + SNOOZE_RETRY_MS / MIN)).toEqual(['garden'])
    expect(sends).toHaveLength(1)
  })

  it.each([['each reply kept by itself', true], ['one reply on the card', false]])('what the card said before is still on it when nobody goes on (%s)', async (_name, requests) => {
    setThreadsRequests(requests)
    try {
      const id = (await openNodeThread('garden', { title: 'Roses', text: 'The roses of the front bed.', from: 'node', state: 'working', reply: 'The south bed needs lime first.' }, 'task:garden')).id
      now(1)
      await patchThread('garden', id, { state: 'pending' }, 'task:garden')
      await snooze('garden', id, 30)
      stopped.add('garden')
      await run(30)
      // News for him, not words that only tell how the work goes (those are read by themselves).
      expect(shownToHim(await thread('garden', id), undefined, T0 + 30 * MIN)).toBe(true)
      const said = JSON.stringify(await thread('garden', id))
      expect(said).toContain('You stopped its session')
      expect(said).toContain('The south bed needs lime first.')
    } finally { setThreadsRequests(false) }
  })

  it('ended days before this first ran on the store: nobody is woken; one that ends later wakes however long the server was off', async () => {
    const old = await working('garden', 'roses')
    now(1)
    await snooze('garden', old, 30)
    const before = (await thread('garden', old)).messages.length
    now(31 + SNOOZE_LATE_MS / MIN)
    await readAllSnoozes()
    expect(await run(31 + SNOOZE_LATE_MS / MIN)).toEqual([])
    expect(sends).toEqual([])
    expect((await thread('garden', old)).messages).toHaveLength(before)
    // It still waits: the first time nobody chose, not a wake now.
    for (const m of [32, 33]) expect(await run(m + SNOOZE_LATE_MS / MIN)).toEqual([])
    expect(nextSnoozeEnd()).toBe(T0 + (32 + 240) * MIN + SNOOZE_LATE_MS)
    const began = await fs.readFile(wakesBeganPath(), 'utf8')
    const start = 40 + SNOOZE_LATE_MS / MIN
    now(start)
    await snooze('garden', old, start + 30)
    // The server is off for twice that long, and starts again.
    _resetSnoozesForTesting(); _resetWakesBeganForTesting()
    now(start + 2 * SNOOZE_LATE_MS / MIN)
    await readAllSnoozes()
    expect(await run(start + 2 * SNOOZE_LATE_MS / MIN)).toEqual(['garden'])
    expect(await fs.readFile(wakesBeganPath(), 'utf8')).toBe(began)
  })

  it('many due at once are a few a step, the longest due first, and all in the end', async () => {
    const names = Array.from({ length: WAKES_PER_STEP + 2 }, (_, i) => `bed${i}`)
    for (const name of names) tasks.set(name, { id: name, title: name, phase: 'IN_PROGRESS', threads_on: true } as Task)
    now(1)
    // The last one is due first.
    for (const [i, name] of names.entries()) await snooze(name, await working(name, 'roses'), 60 - i)
    const oldest = [...names].reverse()
    expect(await run(60)).toEqual(oldest.slice(0, WAKES_PER_STEP))
    expect(await run(60)).toEqual([])
    expect(nextSnoozeEnd()).toBe(T0 + 60 * MIN + WAKE_GAP_MS)
    expect(await run(60 + WAKE_GAP_MS / MIN)).toEqual(oldest.slice(WAKES_PER_STEP))
    for (const name of names) tasks.delete(name)
  })

  it('the wait after a full step stands through a clock put right by seconds, and holds back nothing once it is set back by hours', async () => {
    const names = Array.from({ length: WAKES_PER_STEP + 1 }, (_, i) => `row${i}`)
    for (const name of names) tasks.set(name, { id: name, title: name, phase: 'IN_PROGRESS', threads_on: true } as Task)
    now(1)
    for (const name of names) await snooze(name, await working(name, 'roses'), 30)
    // The clock of the machine was hours ahead as a full step ran, and is right again.
    expect(await run(48 * 60)).toHaveLength(WAKES_PER_STEP)
    expect(await run(48 * 60 - 2 / 60)).toEqual([])
    now(60)
    expect(nextSnoozeEnd()).toBe(T0 + 30 * MIN)
    expect(await run(60)).toHaveLength(1)
    for (const name of names) tasks.delete(name)
  })

  it('one a session sets lasts five minutes at least and it is told so; his own lasts what he says', async () => {
    const id = await working('garden', 'roses')
    const set = await patchThread('garden', id, { snooze: '1m' }, 'task:garden')
    expect(Date.parse(set.snoozed!.until)).toBe(T0 + SNOOZE_MIN_MS)
    expect(snoozeRaisedNote(set, '1m', 'task:garden')).toContain('at least 5 minutes')
    expect(snoozeRaisedNote(await patchThread('garden', id, { snooze: '10m' }, 'task:garden'), '10m', 'task:garden')).toBeUndefined()
    const his = await patchThread('garden', id, { snooze: '1m' }, 'human')
    expect(Date.parse(his.snoozed!.until)).toBe(T0 + MIN)
    expect(snoozeRaisedNote(his, '1m', 'human')).toBeUndefined()
  })

  it('after a move the new holder is the one it wakes; another task that set it stays the one', async () => {
    const id = await working('garden', 'roses')
    const own = await patchThread('garden', id, { snooze: '30m' }, 'task:garden')
    const beds = await readThreads('beds')
    const moved = (t: typeof own) => moveThreadIn(beds, t, { task: 'garden', title: 'Garden' }, 'human', new Date().toISOString()).thread.snoozed
    expect(moved(own)).toEqual({ ...own.snoozed, by: 'task:beds' })
    const other = await patchThread('garden', id, { snooze: '30m' }, 'task:shed')
    expect(moved(other)).toEqual(other.snoozed)
  })

  it('goes with the thread a merge keeps, the nearer of two', async () => {
    const [roses, tulips] = [await working('garden', 'roses'), await working('garden', 'tulips')]
    now(1)
    await snooze('garden', roses, 30)
    await snooze('garden', tulips, 60)
    now(2)
    const kept = await mergeThread('garden', roses, tulips, 'human')
    expect(kept.snoozed?.until).toBe(new Date(T0 + 30 * MIN).toISOString())
    expect(await run(30)).toEqual(['garden'])
    expect(sends[0].text).toContain(tulips)
  })

  it('a time nobody chose goes on after its wake, longer each time, until the session or he writes', async () => {
    const id = (await fileThreadMessage('garden', { text: 'please water the roses', via: 'chat', at: new Date().toISOString() })).thread.id
    await patchThread('garden', id, { state: 'pending' }, 'task:garden', undefined, { author: true })
    const woken: number[] = []
    for (let h = 1; h <= 290; h++) if ((await run(h * 60)).length) woken.push(h)
    expect(woken).toEqual([4, 16, 40, 112, 280])
    expect(sends[0].text).toContain('Nothing new: leave it, and you are woken again in at most 12 h')
    await patchThread('garden', id, { state: 'answered', reply: 'The roses are watered.' }, 'task:garden', undefined, { author: true })
    for (let h = 291; h <= 300; h++) expect(await run(h * 60)).toEqual([])
  })

  it('a time it chose, whose wake brought no word: the thread waits on with the first time nobody chose; his snooze leaves none', async () => {
    const own = await working('garden', 'roses'), his = await working('beds', 'tulips')
    await snooze('garden', own, 120)
    await snooze('beds', his, 120, 'human')
    expect((await run(120)).sort()).toEqual(['beds', 'garden'])
    expect((await thread('garden', own)).snoozed).toEqual({ until: new Date(T0 + 360 * MIN).toISOString(), at: new Date(T0 + 120 * MIN).toISOString(), by: 'task:garden', byDefault: 1 })
    expect((await thread('beds', his)).snoozed).toMatchObject({ by: 'human', ended: { at: new Date(T0 + 120 * MIN).toISOString() } })
    expect(await run(359)).toEqual([])
    expect(await run(360)).toEqual(['garden'])
  })

  it('any thread that waits with no time gets the first one at the next step, once he has read what is on it; none where nobody can be woken', async () => {
    const waits = await working('garden', 'roses')
    const read = await answered('garden', 'tulips')
    const gone = await working('nosession', 'ferns')
    stopped.add('beds'); const halted = await working('beds', 'moss')
    await patchThread('garden', read, { state: 'pending' }, 'task:garden')
    now(10)
    expect(await run(10)).toEqual([])
    const first = { until: new Date(T0 + 250 * MIN).toISOString(), by: 'task:garden', byDefault: 1 }
    expect((await thread('garden', waits)).snoozed).toMatchObject(first)
    expect((await thread('garden', read)).snoozed).toBeUndefined()
    expect((await thread('nosession', gone)).snoozed).toBeUndefined()
    expect((await thread('beds', halted)).snoozed).toBeUndefined()
    now(20)
    await patchThread('garden', read, { known: 'all' }, 'human')
    await run(20)
    expect((await thread('garden', read)).snoozed).toMatchObject(first)
    expect(await run(250)).toEqual(['garden'])
    expect(sends).toHaveLength(1)
    // He starts it again: the pass has it looked at, and it gets its time then.
    expect(untimedNodes().sort()).toEqual(['beds', 'nosession'])
    stopped.delete('beds'); unsettle('beds', 0)
    await run(260)
    expect((await thread('beds', halted)).snoozed).toMatchObject({ byDefault: 1 })
  })

  it('a parked task whose clock passed and whose session is not back: its thread is written once, not at every step', async () => {
    const id = (await fileThreadMessage('garden', { text: 'please water the roses', via: 'chat', at: new Date().toISOString() })).thread.id
    Object.assign(tasks.get('garden')!, { phase: 'WAITING', wait_until: new Date(T0 + 60 * MIN).toISOString() })
    await patchThread('garden', id, { state: 'pending' }, 'task:garden', undefined, { author: true })
    await run(1)
    expect((await thread('garden', id)).snoozed).toMatchObject({ clock: true, until: new Date(T0 + 60 * MIN).toISOString() })
    const seen = new Set<string>()
    for (let i = 0; i < 10; i++) { expect(await run(60 + i / 60)).toEqual([]); seen.add(JSON.stringify((await thread('garden', id)).snoozed)) }
    expect(seen.size).toBe(1)
    expect(nextSnoozeEnd()).toBeGreaterThan(T0 + 61 * MIN)
    expect(sends).toHaveLength(0)
  })

  it.each([['nosession', () => {}, 'Its task has no session'], ['beds', () => { failed.set('beds', { errorKind: 'terminal' }) }, 'Its session failed']] as const)(
    'a time nobody chose on a thread of %s, whose session is gone: the card says so', async (task, setup, says) => {
      setup()
      const id = (await fileThreadMessage(task, { text: 'please water the roses', via: 'chat', at: new Date().toISOString() })).thread.id
      await patchThread(task, id, { state: 'pending' }, `task:${task}`, undefined, { author: true })
      expect((await thread(task, id)).snoozed?.byDefault).toBe(1)
      expect(await run(4 * 60)).toEqual([])
      expect(JSON.stringify(await thread(task, id))).toContain(says)
      expect(sends).toHaveLength(0)
    })

  it('a session that failed for good is not waited for: the holder is asked, and with none the card says so', async () => {
    failed.set('beds', { errorKind: 'terminal' })
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 30, 'task:beds')
    expect(await run(30)).toEqual(['garden'])
    now(31)
    await snooze('garden', id, 60)
    failed.set('garden', { errorKind: 'infra' })
    expect(await run(60)).toEqual([])
    expect(JSON.stringify(await thread('garden', id))).not.toContain('has passed')
    failed.set('garden', { errorKind: 'terminal' })
    expect(await run(60 + SNOOZE_RETRY_MS / MIN)).toEqual([])
    const back = await thread('garden', id)
    expect(JSON.stringify(back)).toContain('Its session failed')
    expect(shownToHim(back)).toBe(true)
    expect(sends).toHaveLength(1)
  })

  it('a note that went before the server died is not sent twice, whatever came due since', async () => {
    const first = await working('garden', 'roses')
    const second = await working('garden', 'tulips')
    now(1)
    await snooze('garden', first, 30)
    await snooze('garden', second, 35)
    diesAfterSend = true
    expect(await run(30)).toEqual([])
    diesAfterSend = false
    _resetSnoozesForTesting()
    await readAllSnoozes()
    await run(30 + SNOOZE_RETRY_MS / MIN)
    expect(sends.filter((s) => s.text.includes(first))).toHaveLength(1)
    expect(sends.filter((s) => s.text.includes(second))).toHaveLength(1)
    expect((await thread('garden', first)).snoozed).toMatchObject({ byDefault: 1 })
    expect((await thread('garden', first)).snoozed?.ended).toBeUndefined()
  })

  it('a node that cannot be read at the start is read again, never forgotten', async () => {
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 5)
    _resetSnoozesForTesting()
    unreadable.add('garden')
    await readAllSnoozes()
    unreadable.clear()
    expect(nextSnoozeEnd()).toBe(T0 + MIN + SNOOZE_RETRY_MS)
    expect(await run(1 + SNOOZE_RETRY_MS / MIN)).toEqual(['garden'])
  })

  it('is found again after a restart', async () => {
    const id = await working('garden', 'roses')
    now(1)
    await snooze('garden', id, 30)
    _resetSnoozesForTesting()
    expect(nextSnoozeEnd()).toBeNull()
    await readAllSnoozes()
    expect(nextSnoozeEnd()).toBe(T0 + 30 * MIN)
    expect(await run(45)).toEqual(['garden'])
  })
})

describe('the timer', () => {
  // The store's own file work runs on the real clock.
  const later = globalThis.setTimeout
  const real = (ms: number) => new Promise<void>((r) => { later(r, ms) })
  /** A write while the timers are held: a run of the timer may hold the store's lock, whose next try is a timer too. */
  const written = async <T>(write: Promise<T>): Promise<T> => {
    let done = false
    void write.finally(() => { done = true }).catch(() => {})
    for (let n = 0; n < 2_000 && !done; n++) { await real(10); if (!done) vi.advanceTimersByTime(1) }
    return write
  }
  const until = async (ok: () => boolean): Promise<void> => { for (let i = 0; i < 1000 && !ok(); i++) await real(10) }
  beforeEach(() => { vi.useRealTimers(); vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); now(0) })

  it('runs at the snooze\'s end, set after the start, and well before the next pass', async () => {
    const id = await working('garden', 'roses')
    const clock = startThreadRecheck()
    try {
      await written(patchThread('garden', id, { snooze: new Date(Date.now() + 90_000).toISOString() }, 'human'))
      expect(90_000).toBeLessThan(THREAD_RECHECK_SCAN_MS)
      vi.advanceTimersByTime(89_000)
      await real(50)
      expect(sends).toHaveLength(0)
      vi.advanceTimersByTime(1_000)
      await until(() => sends.length > 0 && nextSnoozeEnd() === null)
      expect(sends).toHaveLength(1)
      vi.advanceTimersByTime(60_000)
      await real(50)
      expect(sends).toHaveLength(1)
    } finally { clock.stop() }
  })

  it('a machine clock set back a day holds no pass for longer than one period', async () => {
    const clock = startThreadRecheck()
    try {
      vi.setSystemTime(Date.now() - 24 * 60 * MIN)
      // The timer planned before the change runs once, and plans the next one by the clock as it is now.
      vi.advanceTimersByTime(THREAD_RECHECK_SCAN_MS)
      await real(200)
      const id = await written(working('garden', 'roses'))
      await written(patchThread('garden', id, { snooze: new Date(Date.now() + 90_000).toISOString() }, 'human'))
      vi.advanceTimersByTime(90_000)
      await until(() => sends.length > 0)
      expect(sends).toHaveLength(1)
      // The next pass comes within a few periods (one may find the step above still at work), never at the day-old plan.
      const before = looks
      for (let n = 0; n < 3 && looks === before; n++) { await real(200); vi.advanceTimersByTime(THREAD_RECHECK_SCAN_MS); await real(200) }
      expect(looks).toBeGreaterThan(before)
    } finally { clock.stop() }
  })

  it('with the org off it asks nobody and does not spin', async () => {
    const id = await working('garden', 'roses')
    orgOn = false
    const clock = startThreadRecheck()
    try {
      await written(patchThread('garden', id, { snooze: new Date(Date.now() + 90_000).toISOString() }, 'human'))
      // The first read of every node, at 15 s, sets the same time again whenever it ends: each second is a new look.
      vi.advanceTimersByTime(90_000)
      const putOff = (): boolean => nextSnoozeEnd()! >= Date.now() + SNOOZE_RETRY_MS - 5_000
      for (let n = 0; n < 200 && !(putOff() && existsSync(wakesBeganPath())); n++) { await real(50); if (!putOff()) vi.advanceTimersByTime(1_000) }
      expect(putOff()).toBe(true)
      expect(sends).toHaveLength(0)
    } finally { clock.stop() }
  })

  it('a pass of the reminder does it too, and says nothing more to a session it woke', async () => {
    const id = await working('garden', 'roses')
    await written(patchThread('garden', id, { snooze: new Date(Date.now() + 90_000).toISOString() }, 'human'))
    vi.setSystemTime(Date.now() + 90_000)
    expect(await runThreadRecheck()).toEqual(['garden'])
    expect(sends).toHaveLength(1)
  })
})

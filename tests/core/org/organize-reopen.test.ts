/**
 * Organize, taking a close back (src/core/org/organize/reopen.ts, review round 2, O1): a thread is
 * reopened only while the close that stands on it is the one that Organize run made, checked and
 * reopened in one write under the node's lock. On a real threads file, no server.
 *
 * The sequence that must not happen: Organize closes a thread, he closes it himself a moment later
 * on another screen, and the page's Undo all (whose list does not hold his close yet) opens it again
 * against his own close.
 *
 *   - its own close: reopened, by the one reopen write, no read mark touched;
 *   - his later close, a later Organize run's close, Walnut's settled close, an agent's close: refused,
 *     nothing written, the answer says which;
 *   - reopened since (open), merged into another thread, moved away: refused the same way;
 *   - a thread the node does not hold: missing.
 * Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-reopen'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { organizeClosed } from '../../../src/core/org/organize/close.action.js'
import { NOT_ORGANIZE_NOW, notOrganizeCloseWords } from '../../../src/core/org/organize/closed-words.js'
import { organizeCloseNow, reopenOrganizeClose } from '../../../src/core/org/organize/reopen.js'

const NODE = 'node-organize-reopen'
const MOMENT = '2026-12-01T00:00:00.000Z'
const T0 = Date.now() - 3 * 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const POLES = 'th-0000000d0001', NETS = 'th-0000000d0002', CANES = 'th-0000000d0003'
/** When Organize closed the threads of a seed. */
const CLOSED_AT = at(100)

/** A thread with one question of his, answered and read. */
const seen = (id: string, title: string, extra: Record<string, unknown> = {}): OrgThread => ({
  id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(20), by: `task:${NODE}`,
  messages: [{ id: `tm-${id.slice(-4)}000001`, at: at(10), text: `Are the ${title.toLowerCase()} in?`, via: 'chat', readsNothing: true, answer: { text: `The ${title.toLowerCase()} are in.`, at: at(11), part: true }, readAt: at(12) }],
  ...extra,
}) as unknown as OrgThread
/** The same thread as Organize's close action leaves it (he pressed the key). */
const byOrganize = (t: OrgThread, when = CLOSED_AT): OrgThread => organizeClosed(t, 'human', when)

async function seed(...threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const file = () => store.readThreads(NODE)
const stored = async (id: string): Promise<OrgThread> => (await file()).threads.find((t) => t.id === id)!
const setClosed = (id: string, closed: unknown) => store.writeThreadsFor(NODE, (cur) => ({
  file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, closed } as OrgThread : t)) }, out: true,
}))

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
})
afterEach(() => {
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('what a thread is now instead of that Organize close (organizeCloseNow)', () => {
  const closed = byOrganize(seen(POLES, 'Bean poles'))

  it('the close Organize made at that time still stands: null, whoever pressed the key', () => {
    expect(organizeCloseNow(closed, CLOSED_AT)).toBeNull()
    expect(organizeCloseNow(organizeClosed(seen(POLES, 'Bean poles'), `task:${NODE}`, CLOSED_AT), CLOSED_AT)).toBeNull()
    // The same moment written another way is the same close.
    expect(organizeCloseNow(closed, CLOSED_AT.replace('Z', '+00:00'))).toBeNull()
  })

  it.each([
    ['open', { ...closed, closed: undefined }],
    ['organize', byOrganize(seen(POLES, 'Bean poles'), at(130))],
    ['him', { ...closed, closed: { how: 'acked', at: at(130), by: 'human' } }],
    // A close made for him by a reaction elsewhere is not his own close of it.
    ['session', { ...closed, closed: { how: 'acked', at: at(130), by: 'human', reacted: true } }],
    ['session', { ...closed, closed: { how: 'acked', at: at(130), by: `task:${NODE}`, why: 'Finished.' } }],
    // A node's close that rests on his word is his.
    ['him', { ...closed, closed: { how: 'acked', at: at(130), by: `task:${NODE}`, onHisWord: true } }],
    ['walnut', { ...closed, closed: { how: 'acked', at: at(130), by: 'agent', settled: 'chat' } }],
    ['merged', { ...closed, mergedInto: { id: NETS, title: 'Bird nets', at: at(130) } }],
    ['moved', { ...closed, movedTo: { task: 'task-other', title: 'Other' } }],
  ] as const)('%s', (now, t) => {
    expect(organizeCloseNow(t as unknown as OrgThread, CLOSED_AT)).toBe(now)
  })

  it('every answer has its sentence: it starts the same way and says what happened since', () => {
    for (const now of NOT_ORGANIZE_NOW) {
      const said = notOrganizeCloseWords(now)
      expect(said, now).toMatch(/^Not reopened\. \S/)
      expect(said, now).not.toMatch(/th-[0-9a-f]{4}|\bundefined\b/)
    }
    expect(new Set(NOT_ORGANIZE_NOW.map(notOrganizeCloseWords)).size).toBe(NOT_ORGANIZE_NOW.length)
    expect(notOrganizeCloseWords('him')).toBe('Not reopened. You closed it yourself since, so it stays closed.')
  })
})

describe('the reopen, in one write under the node\'s lock (reopenOrganizeClose)', () => {
  it('its own close: the thread is open again, nothing else of it changed but the time of the write', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')), byOrganize(seen(NETS, 'Bird nets')))
    const was = await stored(POLES)
    const out = await reopenOrganizeClose(NODE, POLES, CLOSED_AT, 'human')
    expect('thread' in out && out.thread.id).toBe(POLES)
    const now = await stored(POLES)
    expect(now.closed).toBeUndefined()
    expect(now.state).toBe('answered')
    expect(now.by).toBe('human')
    // No read mark moved: the messages with their marks, and the thread's own marks, are as they were.
    expect(now.messages).toEqual(was.messages)
    expect([now.known, now.entriesRead, now.ackedAt, now.reactedAt]).toEqual([was.known, was.entriesRead, was.ackedAt, was.reactedAt])
    // The other thread Organize closed is still closed.
    expect((await stored(NETS)).closed).toMatchObject({ settled: 'organize', at: CLOSED_AT })
  })

  it('a session may ask too: the reopened thread records who asked', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')))
    const out = await reopenOrganizeClose(NODE, POLES, CLOSED_AT, `task:${NODE}`)
    expect('thread' in out).toBe(true)
    expect(await stored(POLES)).toMatchObject({ by: `task:${NODE}` })
    expect((await stored(POLES)).closed).toBeUndefined()
  })

  it('he closed it himself since (the list a page holds does not show it yet): refused, his close stays', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')))
    // He reopens it on its card and closes it himself, on another screen.
    await setClosed(POLES, undefined)
    await setClosed(POLES, { how: 'acked', at: at(140), by: 'human' })
    const before = await file()
    expect(await reopenOrganizeClose(NODE, POLES, CLOSED_AT, 'human')).toEqual({ now: 'him', title: 'Bean poles' })
    expect(await file()).toEqual(before)
    expect((await stored(POLES)).closed).toEqual({ how: 'acked', at: at(140), by: 'human' })
  })

  it('reopened and closed again by a later Organize run: the old close\'s time is refused, the later one\'s reopens', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')))
    await setClosed(POLES, undefined)
    const again = byOrganize(seen(POLES, 'Bean poles'), at(150)).closed
    await setClosed(POLES, again)
    const before = await file()
    expect(await reopenOrganizeClose(NODE, POLES, CLOSED_AT, 'human')).toEqual({ now: 'organize', title: 'Bean poles' })
    expect(await file()).toEqual(before)
    const out = await reopenOrganizeClose(NODE, POLES, at(150), 'human')
    expect('thread' in out).toBe(true)
    expect((await stored(POLES)).closed).toBeUndefined()
  })

  it('reopened since: open already, nothing written; a second press of the same Reopen is that too', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')))
    expect('thread' in await reopenOrganizeClose(NODE, POLES, CLOSED_AT, 'human')).toBe(true)
    const before = await file()
    expect(await reopenOrganizeClose(NODE, POLES, CLOSED_AT, 'human')).toEqual({ now: 'open', title: 'Bean poles' })
    expect(await file()).toEqual(before)
  })

  it('reopened and merged into another thread since: refused as merged, and the thread it went into is not touched', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')), seen(NETS, 'Bird nets'))
    await setClosed(POLES, undefined)
    await store.mergeThread(NODE, POLES, NETS, 'human')
    const before = await file()
    const out = await reopenOrganizeClose(NODE, POLES, CLOSED_AT, 'human')
    expect(out).toMatchObject({ now: 'merged' })
    expect(await file()).toEqual(before)
    expect((await stored(NETS)).closed).toBeUndefined()
    // The id is not followed through the merge: the thread it went into is another thread.
    expect(before.threads.find((t) => t.id === NETS)!.messages.length).toBe(2)
  })

  it('closed again by Walnut as settled, or by its agent: refused, each said as what it is', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')), byOrganize(seen(CANES, 'Raspberry canes')))
    await setClosed(POLES, { how: 'acked', at: at(160), by: 'agent', settled: 'chat' })
    await setClosed(CANES, { how: 'acked', at: at(160), by: `task:${NODE}`, why: 'Finished.' })
    const before = await file()
    expect(await reopenOrganizeClose(NODE, POLES, CLOSED_AT, 'human')).toEqual({ now: 'walnut', title: 'Bean poles' })
    expect(await reopenOrganizeClose(NODE, CANES, CLOSED_AT, 'human')).toEqual({ now: 'session', title: 'Raspberry canes' })
    expect(await file()).toEqual(before)
  })

  it('a thread the node does not hold: missing', async () => {
    await seed(byOrganize(seen(POLES, 'Bean poles')))
    expect(await reopenOrganizeClose(NODE, 'th-0000000dffff', CLOSED_AT, 'human')).toEqual({ missing: true })
  })
})

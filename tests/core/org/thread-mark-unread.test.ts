/**
 * One reply marked unread by its id (PATCH `unack: { boxes: ["rp-..."] }`, src/core/org/thread-ack-undo.ts
 * unreadAgain), whatever read it: counted as progress when it was written (`told`), his Acknowledge, his words to it.
 * Only its mark changes, with when, by whom and what it was (`undo: true` gives exactly that back); the thread's status follows; again, nothing changes; and no later
 * write of the agent, by each of the store's three doors, counts it as progress again. Both backends, a temp home,
 * invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-mark-unread'))

const rides = vi.hoisted(() => [] as string[])
vi.mock('../../../src/core/org/thread-ack.js', async (real) => ({ ...(await real<object>()), rideToNode: async (_task: string, _thread: string, line: string) => { rides.push(line); return true } }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { type SaidLine } from '../../../src/core/org/reply-said.js'
import { setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { requestsOf, TOLD } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'

let NODE = 'garden', n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const by = () => `task:${NODE}` as const
const SAID = 'The pears are pruned.'

async function cards(on: boolean): Promise<void> {
  await updateConfig({ experimental: { threads_reply_is_card: on } })
  setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setThreadsRequests(on); setReplySaid(on)
}
afterAll(async () => {
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setThreadsRequests(false); setReplySaid(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `garden-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await cards(true)
  })
  type Asked = Awaited<ReturnType<typeof store.fileThreadMessage>>
  const ask = (text: string, at: string, thread?: string) => store.fileThreadMessage(NODE, { text, via: 'chat', at, ...(thread ? { thread } : {}) } as never)
  const now = async (id: string) => {
    const t = (await store.readThreads(NODE)).threads.find((x) => x.id === id)!
    return { status: status5Of(t, Date.now()).thread, says: requestsOf(t).flatMap((r) => r.replies.map((x) => [x.text, x.told ? 'told' : x.kind, x.acted?.how ?? 'unread'])) }
  }
  const line = (id: string, told: boolean): { said: SaidLine[] } => ({ said: [{ thread: id, ...(told ? TOLD : { kind: 'answer' as const }) }] })
  type Door = (q: Asked, told: boolean, min: number) => Promise<unknown>
  const DOORS: Record<string, Door> = {
    'the answer under his message': (q, told, min) => store.setThreadAnswers(NODE, new Map([[q.message.id, { text: SAID, at: ago(min), part: true, ...(told ? { interim: true } : {}) }]]), line(q.thread.id, told)),
    'the card line\'s summary': (q, told) => store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: told ? 'working' : 'answered', reply: SAID } }], opens: [] }), by(), undefined, undefined, undefined, line(q.thread.id, told).said),
    'thread_update': (q, told) => store.patchThread(NODE, q.thread.id, { state: told ? 'working' : 'answered', reply: SAID }, by()),
  }
  const read = async (id: string) => (await store.readThreads(NODE)).threads.find((x) => x.id === id)!
  const reply = async (id: string, text = SAID) => requestsOf(await read(id)).flatMap((r) => r.replies).find((r) => r.text === text)!
  const putBack = (id: string, box: string, writer: 'human' | `task:${string}` = by()) => store.patchThread(NODE, id, { unack: { boxes: [box], undo: true } }, writer)
  /** His own words to the reply, sent from its box. */
  const answers = async (q: Asked, name: string) => (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Which ones?', inChat: true, threadId: q.thread.id, key: `qm-${NODE}`, box: { re: q.message.id, replies: [name] } }))!.commit({ told: false })
  const unread = (id: string, box: string) => store.patchThread(NODE, id, { unack: { boxes: [box] } }, by())

  it.each(Object.keys(DOORS))('told by %s: unread once, only its mark, and no later write takes it back', async (door) => {
    const q = await ask('How are the pears?', ago(40)), id = q.thread.id
    await DOORS[door]!(q, true, 30)
    const before = await read(id), told = await reply(id)
    expect(told).toMatchObject({ told: true, acted: { how: 'told' } })
    expect((await now(id)).status).toBe('wip')

    await unread(id, told.id!)
    const after = await read(id), { told: _t, acted: _a, ...words } = told
    expect(await now(id)).toEqual({ status: 'read', says: [[SAID, 'update', 'unread']] })
    const mark = (await reply(id)).unread!
    expect(await reply(id)).toEqual({ ...words, unread: { at: mark.at, by: by(), was: { told: true, acted: told.acted } } })
    expect(Math.abs(Date.now() - Date.parse(mark.at))).toBeLessThan(60_000)
    // Nothing else on the thread moved.
    const but = (t: typeof after) => ({ ...t, messages: t.messages.map(({ replies: _r, ...m }: { replies?: unknown }) => m) })
    expect(but(after)).toEqual(but(before))

    await unread(id, told.id!)
    expect(await read(id)).toEqual(after)

    for (const again of Object.keys(DOORS)) await DOORS[again]!(q, true, 5)
    await store.patchThread(NODE, id, { state: 'working', reply: 'Now the plums.' }, by())
    expect(await reply(id)).toMatchObject({ kind: 'update', unread: mark })
    expect(await reply(id)).not.toHaveProperty('told')
    expect((await now(id)).status).toBe('read')

    // His Acknowledge reads it, as any other.
    const r = requestsOf(await read(id))[0]!
    await store.patchThread(NODE, id, { ack_replies: [{ req: r.no!, name: told.name }] }, 'human')
    expect((await reply(id)).acted?.how).toBe('ack')
  })

  it('one he answered in words is unread by its id too; an unknown id is refused', async () => {
    const q = await ask('How are the pears?', ago(40)), id = q.thread.id
    await DOORS['the answer under his message']!(q, false, 30)
    const r = await reply(id)
    await answers(q, r.name)
    expect((await reply(id)).acted?.how).toBe('reply')
    await unread(id, r.id!)
    expect((await reply(id)).acted).toBeUndefined()
    expect((await now(id)).status).toBe('read')
    await expect(unread(id, 'rp-000000000000')).rejects.toMatchObject({ code: 'undo_gone', status: 409 })

  })

  it('the node, told of an end that this takes back, hears who did it: a task by its id, never as his act', async () => {
    const q = await ask('How are the pears?', ago(40)), id = q.thread.id
    await DOORS['the answer under his message']!(q, false, 30)
    const r = await reply(id)
    for (const [writer, says, never] of [['task:orchard-2', 'Task orchard-2, not he himself, marked words of', 'He took back'], ['human', 'He took back his Acknowledge of', 'Task ']] as const) {
      rides.length = 0
      await store.patchThread(NODE, id, { close: 'acked' }, 'human')
      await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, closed: { ...t.closed!, told: true } } : t)) } }))
      await store.patchThread(NODE, id, { unack: { boxes: [r.id!] } }, writer)
      expect(rides).toEqual([expect.stringContaining(`${says} thread ${id}`)])
      expect(rides[0]).not.toContain(never)
      expect((await reply(id)).unread?.by).toBe(writer)
    }
  })

  const READS: Record<string, (q: Asked, r: { name: string }) => Promise<unknown>> = {
    'progress when it was written': async () => {},
    'his Acknowledge': async (q, r) => store.patchThread(NODE, q.thread.id, { ack_replies: [{ req: requestsOf(await read(q.thread.id))[0]!.no!, name: r.name }] }, 'human'),
    'his words to it': (q, r) => answers(q, r.name),
    'his close of the card': (q) => store.patchThread(NODE, q.thread.id, { close: 'acked' }, 'human'),
  }
  it.each(Object.keys(READS))('read by %s: the mark taken back gives exactly that back, by its writer or by him', async (how) => {
    const q = await ask('How are the pears?', ago(40)), id = q.thread.id
    await DOORS['the answer under his message']!(q, how.startsWith('progress'), 30)
    await READS[how]!(q, await reply(id))
    const before = await read(id), was = await reply(id)
    expect(was.acted).toBeTruthy()
    for (const writer of [by(), 'human'] as const) {
      await unread(id, was.id!)
      expect((await now(id)).status).toBe('read')
      await expect(putBack(id, was.id!, 'task:orchard-2')).rejects.toMatchObject({ code: 'undo_gone', status: 409 })
      await putBack(id, was.id!, writer)
      const after = await read(id)
      expect(await reply(id)).toEqual(was)
      // All of the thread but the short record of the press for its own Undo.
      expect({ ...after, ackUndo: undefined }).toEqual({ ...before, ackUndo: undefined })
      await putBack(id, was.id!, writer)
      expect(await read(id)).toEqual(after)
    }
  })

  it('a mark that keeps no word of what the reply was gives back his own reply to it, and nothing it is not sure of', async () => {
    const forget = (id: string) => store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id !== id ? t : { ...t, messages: t.messages.map((m) => ({ ...m, replies: (m as { replies?: Array<{ unread?: object }> }).replies?.map((r) => (r.unread ? { ...r, unread: { ...r.unread, was: undefined } } : r)) })) } as typeof t)) } }))
    for (const [how, sure] of [['his words to it', true], ['his Acknowledge', false]] as const) {
      const q = await ask(`How are the pears, ${how}?`, ago(40)), id = q.thread.id
      await DOORS['the answer under his message']!(q, false, 30)
      await READS[how]!(q, await reply(id))
      const { acted, id: box } = await reply(id)
      await unread(id, box!)
      await forget(id)
      if (sure) { await putBack(id, box!); expect((await reply(id)).acted).toEqual(acted) }
      else { await expect(putBack(id, box!)).rejects.toMatchObject({ code: 'undo_gone', message: expect.stringContaining('does not keep what the reply was') }); expect((await reply(id)).acted).toBeUndefined() }
    }
  })
})

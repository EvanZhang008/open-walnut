/**
 * No message of the node is stored without an id. The first post's copy among its replies has the post's own (src/core/org/
 * thread-message-fields.ts copyNamed), from its first write; the step `message_ids` (thread-message-ids.ts) gives it to threads stored
 * before, changes nothing he sees and goes back whole. So "Mark unread" by the message's id works on a first post too. On both stores.
 * Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-message-ids'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { seesOf } from '../../../src/core/org/thread-step-check.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, openNodeThread, patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-a', step = 'message_ids' as const
const at = (min: number) => new Date(Date.parse('2026-12-20T08:00:00.000Z') + min * 60_000).toISOString()
const th = (n: number) => `th-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const copy = (n: number, more: Raw = {}): Raw => ({ name: 'A1', at: at(n), filedAt: at(n), kind: 'update', text: `Bed ${n} is dug.`, from: 'opener', ...more })
const card = (n: number, more: Raw = {}, replies: Raw[] = [copy(n)]): Raw => ({
  id: th(n), title: `Bed ${n}`, state: 'working', by: 'agent', tno: n, nextN: 99, createdAt: at(0), updatedAt: at(60), messages: [],
  opener: { id: rp(n), n, at: at(n), text: `Bed ${n} is dug.`, from: 'node', by: `task:${N}`, req: n, round: 'A', replies }, ...more,
})
const ACK = { acted: { at: at(20), how: 'ack', by: 'human' } }
const cards = (): Raw[] => [
  card(1), card(2, {}, [copy(2, ACK)]), card(3, { state: 'answered', closed: { how: 'acked', at: at(30), by: 'human' } }, [copy(3, ACK)]),
  // A later message under the first post, and one that has its id already.
  card(4, {}, [copy(4), { ...copy(5, { name: 'A2', id: rp(50), n: 50, from: 'summary', text: 'Bed 4 is sown.' }) }]), card(6, {}, [copy(6, { id: rp(6) })]),
]
const stored = async (): Promise<Raw[]> => JSON.parse(JSON.stringify(withoutWhichMessage((await storedThreads(N)).stored))).threads
const seen = async () => Object.fromEntries((await readThreads(N)).threads.map((t) => [t.id, seesOf(t, Date.now())]))
/** Every message of the node, the copy of a first post by whether it has the post's id. */
const bare = (all: Raw[]) => all.flatMap((t) => [t.opener, ...t.messages].filter(Boolean).flatMap((h: Raw) => (h.replies ?? []).filter((r: Raw) => (r.from === 'opener' ? r.id !== h.id || !h.id : !r.id)).map((r: Raw) => [t.id, r.name])))

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  const fresh = async (threads: Raw[]) => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    expect(await useThreadsDb()).toBe(onDb)
  }
  beforeEach(() => fresh([]))

  it('a first post is stored with one id, and by it he marks it unread', async () => {
    const { id } = await openNodeThread(N, { from: 'node', title: 'Bed 9', text: 'Bed 9 is dug and sown.', state: 'working' } as never, 'agent')
    const post = (await stored())[0]!.opener
    expect(post.id).toMatch(/^rp-/)
    expect(post.replies.map((r: Raw) => [r.from, r.id])).toEqual([['opener', post.id]])
    await patchThread(N, id, { ack_answers: [{ id: 'opener', at: post.at }] } as never, 'human')
    const word = async () => status5Of((await readThreads(N)).threads[0] as never, Date.now()).messages[post.id]
    expect(await word()).toBe('acknowledged')
    await patchThread(N, id, { unack: { boxes: [post.id] } } as never, 'human')
    expect(await word()).toBe('read')
    expect(bare(await stored())).toEqual([])
  })

  it('his Reply on the first post names it, by its box alone or by its id with it', async () => {
    const names = async (reply?: string) => {
      await fresh([card(1, {}, [copy(1, { id: rp(1) })])])
      await fileThreadMessage(N, { text: 'How deep?', at: at(70), via: 'follow-up', threadId: th(1), re: 'opener', ...(reply ? { reReplies: ['A1'], reReply: { id: reply, at: at(1) } } : {}) } as never)
      const t = (await stored())[0]!
      return [t.messages[0].replyTo?.id, t.opener.replies[0].acted?.how]
    }
    expect(await names(rp(1))).toEqual([rp(1), 'reply'])
    expect(await names()).toEqual([rp(1), 'reply'])
  })

  it('the step gives those stored before their id, changes nothing he sees, finds nothing again, and goes back', async () => {
    await fresh(cards())
    const before = await stored(), saw = await seen()
    expect(bare(before)).toHaveLength(4)
    const dry = await runOneShape({ dryRun: true, step })
    expect(await stored(), 'a dry run writes nothing').toEqual(before)
    expect([dry.steps, dry.not_adding_up.count, dry.ids]).toEqual([[step], 0, { threads: 4, copies: 4, unnamed: 0, left: { count: 0, first: [], more: 0 } }])
    expect(dry.after).toEqual(dry.before)
    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect(wrote.ids).toEqual(dry.ids)
    expect(bare(await stored())).toEqual([])
    expect(await seen()).toEqual(saw)
    expect((await runOneShape({ dryRun: true, step })).ids).toMatchObject({ threads: 0, copies: 0 })
    const back = await takeOneShapeBack('all', { step, dryRun: true })
    await takeOneShapeBack('all', { step, dryRunAt: back.at })
    expect((await stored()).map((t) => t.opener)).toEqual(before.map((t) => t.opener))
  })

  it('another step written before it: with no write named nothing goes back, and the answer names each; named, the Requests stay', async () => {
    await fresh(cards())
    const write = async (step: 'in_request' | 'message_ids') => { const dry = await runOneShape({ dryRun: true, step }); return (await runOneShape({ dryRunAt: dry.at, step })).at }
    const requests = (ts: Raw[]) => ts.filter((t) => Array.isArray(t.reqs)).length
    const records = await write('in_request'), before = await stored()
    expect(requests(before)).toBe(cards().length)
    const ids = await write(step), now = await stored()
    expect(bare(now)).toEqual([])
    for (const o of [{ step, dryRun: true }, { step, dryRunAt: new Date().toISOString() }, { dryRun: true }, { step: 'told' as const, dryRun: true }]) {
      const no = await takeOneShapeBack('all', o).then(() => null, (e: { status: number; code: string; message: string }) => e)
      expect([no?.status, no?.code]).toEqual([409, 'name_the_write'])
      expect(no!.message).toContain(`in_request written "${records}"; message_ids written "${ids}"`)
    }
    expect(await stored(), 'nothing went back').toEqual(now)
    const back = await takeOneShapeBack('all', { step, written: ids, dryRun: true })
    await takeOneShapeBack('all', { step, written: ids, dryRunAt: back.at })
    expect((await stored()).map(({ nextN: _n, ...t }) => t)).toEqual(before.map(({ nextN: _n, ...t }) => t))
    // The one left did not make the step asked for: it is never taken in its place.
    for (const all of ['all', [N]] as const) await expect(takeOneShapeBack(all, { step, dryRun: true })).rejects.toMatchObject({ code: 'name_the_write', message: expect.stringContaining(`Nothing of message_ids stands here, but a later step does, so none was taken back. Name one, the last one first: step and written. They are: in_request written "${records}"`) })
    expect(requests(await stored())).toBe(cards().length)
    // One write is left: it needs no name but its own step's.
    const last = await takeOneShapeBack('all', { step: 'in_request', dryRun: true })
    await takeOneShapeBack('all', { step: 'in_request', dryRunAt: last.at })
    expect(requests(await stored())).toBe(0)
  })
})

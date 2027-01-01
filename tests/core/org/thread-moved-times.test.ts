/**
 * Step `moved_times` (src/core/org/thread-moved-times.ts): a reply a line with no words gave a later time goes back to the time the
 * card got it, by a dry run first, and back again by its way back. Made-up sample cards.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-moved-times'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const T0 = Date.parse('2026-12-28T09:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'sample-a', T = 'th-00000000000a', file = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
const reply = (id: number, more: Any = {}): Any => ({ id: `rp-00000000000${id}`, name: `A${id}`, n: 10 + id, at: at(5), filedAt: at(5), from: 'summary', kind: 'answer', text: `Sample ${id} loads.`, placed: true, ...more })
/** The marks a line with no words left: its own time on the reply, and the note that others waited, of when the reply was filed. */
const moved = (id: number, more: Any = {}): Any => reply(id, { at: at(600), othersWaited: at(5), byName: true, ...more })
const his = (k: number, min: number, replies: Any[] = []): Any => ({ id: `tm-00000000000${k}`, n: k, req: k, round: 'A', at: at(min), text: `Does sample ${k} load?`, via: 'chat', sid: 'sid-1', ownAnswer: true, ...(replies.length ? { replies } : {}) })
const card = (messages: Any[]): Any => ({ id: T, title: 'Samples', state: 'answered', by: `task:${NODE}`, createdAt: at(0), updatedAt: at(600), reply: 'Sample 1 loads.', replyAt: at(5), nextN: 20, messages })
const lay = async (messages: Any[]): Promise<void> => { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: NODE, threads: [card(messages)] })) }
const replies = async (): Promise<Any[]> => JSON.parse(await fsp.readFile(file, 'utf8')).threads[0].messages.flatMap((m: Any) => m.replies ?? [])
const dry = () => runOneShape({ dryRun: true, step: 'moved_times' })

beforeAll(async () => { await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs() })
beforeEach(() => { _resetThreadsBackendForTesting(false) })
afterEach(async () => { closeThreadsDb(); await fsp.rm(path.join(WALNUT_HOME, 'org'), { recursive: true, force: true }) })
afterAll(async () => { _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('the time a line with no words moved', () => {
  it('goes back to the one the reply was filed at, and nothing else changes; the way back gives the later one again', async () => {
    await lay([his(1, 1, [moved(1)]), his(2, 2)])
    const was = await replies(), plan = await dry()
    expect([plan.steps, plan.moved_times!.put.first, plan.moved_times!.left.count, plan.not_adding_up.count, await replies()]).toEqual([['moved_times'], [{ node: NODE, thread: T, reply: 'rp-000000000001' }], 0, 0, was])
    const wrote = await runOneShape({ dryRunAt: plan.at, step: 'moved_times' })
    expect([wrote.nodes.written, wrote.after]).toEqual([1, wrote.before])
    expect(await replies()).toEqual(was.map((r) => ({ ...r, at: at(5) })))
    expect((await dry()).moved_times!.put.count).toBe(0)
    const back = await takeOneShapeBack('all', { step: 'moved_times', dryRun: true })
    await takeOneShapeBack('all', { step: 'moved_times', dryRun: false, dryRunAt: back.at })
    expect(await replies()).toEqual(was)
  })

  it.each([
    ['the note of the others has the later time too', { othersWaited: at(600) }],
    ['the reply does not say that a line named it', { byName: undefined }],
    ['the note went when it was put back under its message, its words an update read since', { kind: 'update', said: true, for: [1], write: 'oc-00000000000a', othersWaited: undefined, byName: undefined, acted: { at: at(609), how: 'ack', by: 'human' } }],
  ])('goes back where %s', async (_what, more) => {
    await lay([his(1, 1, [moved(1, more)]), his(2, 2)])
    const plan = await dry()
    await runOneShape({ dryRunAt: plan.at, step: 'moved_times' })
    expect((await replies()).map((r) => r.at)).toEqual([at(5)])
  })

  it.each([
    ['one filed a moment before its time', () => [his(1, 1, [reply(1, { at: new Date(T0 + 5 * 60_000 + 40).toISOString() })])]],
    ['one with its first time', () => [his(1, 1, [reply(1, { othersWaited: at(5), byName: true })])]],
    ['words of a turn\'s own reply', () => [his(1, 1, [moved(1, { from: 'answer' })])]],
    ['a decision', () => [his(1, 1, [moved(1, { kind: 'ask', from: 'ask', ask: 'Which sample?', options: ['One', 'Two'], acted: { at: at(700), how: 'choice' } })])]],
  ])('leaves %s', async (_what, messages) => {
    await lay(messages())
    const plan = await dry()
    expect([plan.moved_times!.put.count, plan.moved_times!.left.count, plan.nodes.to_write]).toEqual([0, 0, 0])
  })

  it.each([
    ['it stands under', () => [his(1, 1), his(2, 60, [moved(1)])]],
    ['it names beside the one it stands under', () => [his(1, 1, [moved(1, { for: [2] })]), his(2, 60)]],
  ])('one whose message of his came after that first time stays, and is counted: %s', async (_what, messages) => {
    await lay(messages())
    const plan = await dry()
    expect([plan.moved_times!.put.count, plan.moved_times!.left.first, plan.nodes.to_write]).toEqual([0, [{ node: NODE, thread: T, reply: 'rp-000000000001', why: 'asked_after' }], 0])
  })

  it.each([['no note that others waited', undefined], ['a note of another time', at(300)]])('an answer with %s may have grown: it stays, and is counted', async (_what, othersWaited) => {
    await lay([his(1, 1, [moved(1, { othersWaited })])])
    const plan = await dry()
    expect([plan.moved_times!.put.count, plan.moved_times!.left.first, plan.nodes.to_write]).toEqual([0, [{ node: NODE, thread: T, reply: 'rp-000000000001', why: 'may_have_grown' }], 0])
  })
  it('words that answer none of his, with no such note, may be said again by a line: they stay, and are counted', async () => {
    await lay([his(1, 1, [moved(1, { kind: 'update', noAnswer: true, othersWaited: undefined, byName: undefined })])])
    const plan = await dry()
    expect([plan.moved_times!.put.count, plan.moved_times!.left.first]).toEqual([0, [{ node: NODE, thread: T, reply: 'rp-000000000001', why: 'may_be_said_again' }]])
  })
  it('a reply with no note of that write goes back, and is counted by itself', async () => {
    await lay([his(1, 1, [moved(1, { kind: 'update', othersWaited: undefined, byName: undefined })]), his(2, 2, [moved(2)])])
    const plan = await dry()
    expect([plan.moved_times!.put.count, plan.moved_times!.unmarked.first]).toEqual([2, [{ node: NODE, thread: T, reply: 'rp-000000000001' }]])
  })
})

/**
 * The steps of older cards every install makes by itself at a start (src/core/org/thread-shapes.ts): with the list as it lands
 * nothing is written anywhere; with a step in it, its dry run then its write go once, through the same copy and checks as by
 * hand, a second start does nothing, a node whose numbers do not add up keeps its copy and is tried again alone at the next
 * start, and a run under way is no failure. A temp home; made-up garden cards.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-shapes'))

/** The node whose cards count one more to read once made (a rule gone wrong). */
const wrong = vi.hoisted(() => ({ node: '' }))
/** The way back fails (a second fault beside a task counted otherwise). */
const backFails = vi.hoisted(() => ({ on: false }))
vi.mock('../../../src/core/org/thread-one-shape-run.js', async (original) => {
  const is = await original<typeof import('../../../src/core/org/thread-one-shape-run.js')>()
  return { ...is, takeOneShapeBack: (...a: Parameters<typeof is.takeOneShapeBack>) => (backFails.on ? Promise.reject(new Error('copy gone')) : is.takeOneShapeBack(...a)) }
})
vi.mock('../../../src/core/org/thread-one-shape.js', async (original) => {
  const is = await original<typeof import('../../../src/core/org/thread-one-shape.js')>()
  return { ...is, countThread: (kept: Record<string, any>, ...rest: [never, number]) => { const n = is.countThread(kept, ...rest); return wrong.node && String(kept.id).startsWith(wrong.node) && kept.reqs ? { ...n, unread: n.unread + 1 } : n } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _forgetThreadsSyncForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setThreadsOn } from '../../../src/core/org/keeps-threads.js'
import { AWAITING_NOD, SHAPES, _shapesForTesting, makeShapes } from '../../../src/core/org/thread-shapes.js'
import { SHAPE_STEPS } from '../../../src/core/org/thread-one-shape-steps.js'
import { _atNodeWriteForTesting } from '../../../src/core/org/thread-one-shape-run.js'
import { madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const T0 = Date.now() - 6 * 3600_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODES = ['bed-a', 'bed-b']
const file = (n: string) => path.join(WALNUT_HOME, 'org', 'threads', `${n}.json`)
const stateFile = () => path.join(WALNUT_HOME, 'org', 'threads-shapes.json')
const stored = async (n: string): Promise<Raw[]> => JSON.parse(JSON.stringify((await store.storedThreads(n)).stored)).threads
const recorded = async (n: string): Promise<number> => (await stored(n)).filter((t) => Array.isArray(t.reqs)).length

/** Older cards with no records, each id starting with its node's name so a test can pick one node's. */
async function lay(): Promise<void> {
  await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  const random = seeded(7)
  let i = 0
  for (const n of NODES) {
    const threads = Array.from({ length: 10 }, () => { const t = JSON.parse(JSON.stringify(madeUpThread(random, ++i))) as Raw; delete t.reqs; return { ...t, id: `${n}-${t.id}` } })
    await fsp.writeFile(file(n), JSON.stringify({ version: 1, taskId: n, threads }, null, 2) + '\n')
  }
}

afterAll(async () => {
  _shapesForTesting(null)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(async () => {
  wrong.node = ''
  backFails.on = false
  _atNodeWriteForTesting(null)
  _shapesForTesting(null)
  setThreadsOn(true)
  await flushThreadsExports().catch(() => {})
  _forgetThreadsSyncForTesting()
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(false)
  _forgetNumberMarks()
})

describe('the list', () => {
  it('empty, makes nothing on any install', async () => {
    await lay()
    _shapesForTesting([])
    const before = await Promise.all(NODES.map(stored))
    expect(await makeShapes()).toEqual([])
    expect(await Promise.all(NODES.map(stored))).toEqual(before)
    await expect(fsp.access(stateFile())).rejects.toThrow()
  })

  it('holds in_request, then ask_ids and question_words; each step it holds or waits with is a step, and none is in both', () => {
    expect(SHAPES).toEqual(['in_request', 'ask_ids', 'question_words'])
    for (const s of [...SHAPES, ...Object.keys(AWAITING_NOD)]) expect(SHAPE_STEPS as readonly string[]).toContain(s)
    for (const s of SHAPES) expect(Object.keys(AWAITING_NOD)).not.toContain(s)
  })
})

describe('a step in the list', () => {
  it('is made once on every node, with its copy and its numbers, and a second start does nothing', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    expect(await recorded('bed-a')).toBe(0)
    const first = await makeShapes()
    expect(first).toEqual([{ step: 'in_request', written: 2, refused: 0, left: 0 }])
    for (const n of NODES) expect(await recorded(n)).toBeGreaterThan(0)
    const after = await Promise.all(NODES.map(stored))
    expect((await fsp.readdir(path.join(WALNUT_HOME, 'org', 'threads-before-wip'))).length).toBeGreaterThan(0)
    expect(await makeShapes()).toEqual([])
    expect(await Promise.all(NODES.map(stored))).toEqual(after)
  })

  it('a node whose numbers do not add up is not written, and the next start tries it alone', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    wrong.node = 'bed-b'
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 1, left: 1 }])
    expect([await recorded('bed-a') > 0, await recorded('bed-b')]).toEqual([true, 0])
    expect(JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request.left).toEqual(['bed-b'])
    wrong.node = ''
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 0, left: 0 }])
    expect(await recorded('bed-b')).toBeGreaterThan(0)
    expect(await makeShapes()).toEqual([])
  })

  it('a node whose file cannot be read stays left, and is written at the first start after it can be', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    const whole = await fsp.readFile(file('bed-b'), 'utf8')
    await fsp.writeFile(file('bed-b'), whole.slice(0, whole.length >> 1))
    const left = async () => JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request.left
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 1, left: 1 }])
    expect(await left()).toEqual(['bed-b'])
    // A second start with the file still cut off: still left, and said so.
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 0, refused: 1, left: 1 }])
    expect(await left()).toEqual(['bed-b'])
    await fsp.writeFile(file('bed-b'), whole)
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 0, left: 0 }])
    expect(await recorded('bed-b')).toBeGreaterThan(0)
    expect(await makeShapes()).toEqual([])
  })

  it('a node left whose task has no threads any more is dropped, and the others left are written', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    wrong.node = 'bed-b'
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 1, left: 1 }])
    const state = JSON.parse(await fsp.readFile(stateFile(), 'utf8'))
    state.made.in_request.left = ['bed-b', 'bed-gone']
    await fsp.writeFile(stateFile(), JSON.stringify(state))
    // bed-b still does not add up at the next start, with bed-gone beside it: bed-b stays left, bed-gone goes.
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 0, refused: 1, left: 1 }])
    expect(JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request.left).toEqual(['bed-b'])
    wrong.node = ''
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 0, left: 0 }])
    expect(await recorded('bed-b')).toBeGreaterThan(0)
  })

  it('every node left gone, the step is made and the steps after it run', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    await makeShapes()
    const state = JSON.parse(await fsp.readFile(stateFile(), 'utf8'))
    state.made.in_request.left = ['bed-gone']
    await fsp.writeFile(stateFile(), JSON.stringify(state))
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 0, refused: 0, left: 0 }])
    expect(JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request).not.toHaveProperty('left')
    expect(await makeShapes()).toEqual([])
  })

  it('a node counted otherwise after its write is put back at once, named with the numbers of the run, and written at the next start', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    const laid = await stored('bed-b')
    // Something else in the store changes a card of bed-b right after the write, its time left as it was.
    let once = true
    _atNodeWriteForTesting(async (side, node) => {
      if (side !== 'after' || node !== 'bed-b' || !once) return
      once = false
      await store.rewriteThreads(node, (kept: any) => ({ file: { ...kept, threads: kept.threads.map((t: Raw, i: number) => (i ? t : { ...t, title: `${t.title} again` })) }, ids: new Set([kept.threads[0].id]) }))
    })
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 1, left: 1 }])
    const made = JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request
    expect(made.left).toEqual(['bed-b'])
    expect(made.runs).toHaveLength(1)
    expect(made.runs[0]).toMatchObject({ nodes: 2, to_write: 2, written: 1, refused: [], unlike: ['bed-b'], back: ['bed-b'] })
    expect(Object.keys(made.runs[0].before).sort()).toEqual(Object.keys(made.runs[0].after).sort())
    // Back as it was laid, but for that change, which is not the write's to take back.
    expect((await stored('bed-b')).map((t) => t.reqs)).toEqual(laid.map((t) => t.reqs))
    expect(await makeShapes()).toEqual([{ step: 'in_request', written: 1, refused: 0, left: 0 }])
    expect(await recorded('bed-b')).toBeGreaterThan(0)
    const after = JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request
    expect(after.runs.map((r: Raw) => r.written)).toEqual([1, 1])
    expect(JSON.stringify(after)).not.toContain(laid[0]!.title)
  })

  it('a step put after one made already is made at the next start, alone', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    await makeShapes()
    const after = await Promise.all(NODES.map(stored))
    _shapesForTesting(['in_request', 'ask_ids'])
    const next = await makeShapes()
    expect(next.map((x) => x.step)).toEqual(['ask_ids'])
    expect(next[0]).toMatchObject({ refused: 0, left: 0 })
    expect(Object.keys(JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made).sort()).toEqual(['ask_ids', 'in_request'])
    // Its records stand as in_request left them.
    expect((await Promise.all(NODES.map(stored))).map((ts) => ts.map((t) => t.reqs))).toEqual(after.map((ts) => ts.map((t) => t.reqs)))
    expect(await makeShapes()).toEqual([])
  })

  /** A decision waiting on bed-a as an older release stored it: no id on the card or on the message that asks it. */
  const ASKED = 'Which bed gets the new soil first? I suggest the east bed.'
  const older = (): Raw => ({
    id: 'th-0000000ed00c', title: 'Soil for the beds', titled: true, state: 'needs', by: 'agent', createdAt: at(0), updatedAt: at(300),
    latest: 'Two beds; I suggest the east one', ask: 'Which bed gets the new soil first?', needsAt: at(300), reply: ASKED, replyAt: at(300),
    options: [{ id: 'o1', label: 'East bed', recommended: true }, { id: 'o2', label: 'West bed' }],
    messages: [{
      id: 'tm-0000000ed005', at: at(60), text: 'which bed first?', via: 'follow-up', req: 95, round: 'R', readsNothing: true, inBox: true,
      asks: 'Which bed first?', answer: { text: ASKED, at: at(300) },
      replies: [{ name: 'R1', id: 'rp-0000000ed008', at: at(300), filedAt: at(300), kind: 'ask', text: ASKED, from: 'summary', placed: true }],
    }],
  })
  const withOlder = async (): Promise<void> => {
    const f = JSON.parse(await fsp.readFile(file('bed-a'), 'utf8'))
    await fsp.writeFile(file('bed-a'), JSON.stringify({ ...f, threads: [...f.threads, older()] }, null, 2) + '\n')
  }
  const askIdOf = async (): Promise<unknown> => (await stored('bed-a')).find((t) => t.id === 'th-0000000ed00c')?.askId

  it('the list as it lands mends what an older release stored, once: a second start writes nothing', async () => {
    await lay()
    await withOlder()
    _shapesForTesting(null)
    expect(await askIdOf()).toBeUndefined()
    const first = await makeShapes()
    expect(first.map((x) => x.step)).toEqual(['in_request', 'ask_ids', 'question_words'])
    for (const x of first) expect(x).toMatchObject({ refused: 0, left: 0 })
    expect(await askIdOf()).toMatch(/^ak-[0-9a-f]{10}$/)
    const after = await Promise.all(NODES.map(stored))
    expect(await makeShapes()).toEqual([])
    expect(await Promise.all(NODES.map(stored))).toEqual(after)
  })

  it('one task that cannot be read holds back no other: every step goes on for the rest, and that one is made at the first start it can be', async () => {
    await lay()
    await withOlder()
    _shapesForTesting(null)
    const whole = await fsp.readFile(file('bed-b'), 'utf8')
    await fsp.writeFile(file('bed-b'), whole.slice(0, whole.length >> 1))
    const first = await makeShapes()
    expect(first.map((x) => [x.step, 'left' in x ? x.left : x])).toEqual([['in_request', 1], ['ask_ids', 1], ['question_words', 1]])
    expect(await askIdOf()).toMatch(/^ak-/)
    expect(await recorded('bed-a')).toBeGreaterThan(0)
    const made = JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made
    for (const step of ['in_request', 'ask_ids', 'question_words']) expect(made[step].left).toEqual(['bed-b'])
    await fsp.writeFile(file('bed-b'), whole)
    const next = await makeShapes()
    expect(next.map((x) => [x.step, 'left' in x ? x.left : x])).toEqual([['in_request', 0], ['ask_ids', 0], ['question_words', 0]])
    expect(await recorded('bed-b')).toBeGreaterThan(0)
    expect(await makeShapes()).toEqual([])
  })

  it('on an install where an older release made in_request, the new steps run once, alone, and in_request is not made or copied again', async () => {
    await lay()
    await withOlder()
    _shapesForTesting(['in_request'])
    expect(await makeShapes()).toMatchObject([{ step: 'in_request', left: 0 }])
    const copies = async () => (await fsp.readdir(path.join(WALNUT_HOME, 'org', 'threads-before-wip'), { recursive: true })).length
    const had = await copies(), made = JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request
    _shapesForTesting(null)
    const next = await makeShapes()
    expect(next.map((x) => x.step)).toEqual(['ask_ids', 'question_words'])
    expect(await askIdOf()).toMatch(/^ak-/)
    expect(JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made.in_request).toEqual(made)
    // Copies only of what the new steps wrote: bed-a, whose decision took an id.
    expect(await copies()).toBeGreaterThan(had)
    const after = await Promise.all(NODES.map(stored)), all = await copies()
    expect(await makeShapes()).toEqual([])
    expect([await Promise.all(NODES.map(stored)), await copies()]).toEqual([after, all])
  })

  it('a task counted otherwise that could not be put back is passed by the later steps in that start, and made by them at the next', async () => {
    await lay()
    const f = JSON.parse(await fsp.readFile(file('bed-b'), 'utf8'))
    await fsp.writeFile(file('bed-b'), JSON.stringify({ ...f, threads: [...f.threads, older()] }, null, 2) + '\n')
    _shapesForTesting(null)
    backFails.on = true
    let once = true
    _atNodeWriteForTesting(async (side, node) => {
      if (side !== 'after' || node !== 'bed-b' || !once) return
      once = false
      await store.rewriteThreads(node, (kept: any) => ({ file: { ...kept, threads: kept.threads.map((t: Raw, i: number) => (i ? t : { ...t, title: `${t.title} again` })) }, ids: new Set([kept.threads[0].id]) }))
    })
    const first = await makeShapes()
    expect(first.map((x) => [x.step, 'left' in x ? x.left : x])).toEqual([['in_request', 0], ['ask_ids', 1], ['question_words', 1]])
    const askOnB = async () => (await stored('bed-b')).find((t) => t.id === 'th-0000000ed00c')?.askId
    expect(await askOnB()).toBeUndefined()
    const made = JSON.parse(await fsp.readFile(stateFile(), 'utf8')).made
    expect(made.in_request.runs[0]).toMatchObject({ unlike: ['bed-b'], back: [] })
    expect(made.ask_ids.left).toEqual(['bed-b'])
    backFails.on = false
    expect((await makeShapes()).map((x) => [x.step, 'left' in x ? x.left : x])).toEqual([['ask_ids', 0], ['question_words', 0]])
    expect(await askOnB()).toMatch(/^ak-/)
  })

  it('with Threads off nothing is made', async () => {
    await lay()
    _shapesForTesting(['in_request'])
    setThreadsOn(false)
    expect(await makeShapes()).toEqual([])
    setThreadsOn(true)
    expect(await recorded('bed-a')).toBe(0)
  })
})

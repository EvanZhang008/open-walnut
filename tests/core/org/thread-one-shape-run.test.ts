/**
 * The one change of the whole store to today's shape and its way back (src/core/org/thread-one-shape-run.ts), on made-up
 * threads of every shape in both backends, the JSON files and the Threads database: the numbers first, the copy, the
 * write, a second run, a run cut short on either side of a write, a session that writes meanwhile, an older server's
 * words after it, a thread no reader takes, and the way back. A temp home; invented words.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-one-shape'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb, threadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _dropThreadsCacheForTesting, _setThreadsExportEveryForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _atNodeWriteForTesting, BEFORE_DIR, runOneShape, takeOneShapeBack, type ShapeReport } from '../../../src/core/org/thread-one-shape-run.js'
import { MADE_UP_WORDS, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const NODES = ['bed-a', 'bed-b', 'bed-c', 'bed-d']
const HOURS = 3_600_000
const ago = (h: number) => new Date(Date.now() - h * HOURS).toISOString()
/** One per node, handed back with words marked working and nothing after them: his to read. */
const handedBack = (node: string): Raw => ({
  id: `th-${node.slice(-1).repeat(12)}`, title: 'The gate', state: 'answered', by: 'human', createdAt: ago(9), updatedAt: ago(7), tno: 900,
  messages: [{ id: `tm-${node.slice(-1).repeat(12)}`, at: ago(9), text: 'Is the pear tree tied?', via: 'chat', n: 1, req: 900, round: 'A', answerFiled: 'x',
    replies: [{ name: 'A1', id: `rp-${node.slice(-1).repeat(11)}1`, n: 2, at: ago(8), filedAt: ago(8), kind: 'working', text: 'Fetching the ladder.', from: 'summary' }, { name: 'A2', id: `rp-${node.slice(-1).repeat(11)}2`, n: 3, at: ago(7), filedAt: ago(7), kind: 'working', text: 'One wire is tied, the ladder waits for your word.', from: 'summary' }] }],
})
const made = (seed: number): Record<string, Raw> => {
  const random = seeded(seed)
  let i = 0
  return Object.fromEntries(NODES.map((n) => [n, { version: 1, taskId: n, threads: [...Array.from({ length: 12 }, () => JSON.parse(JSON.stringify(madeUpThread(random, ++i, i % 4 === 0))) as Raw), handedBack(n)] }]))
}
const file = (n: string) => path.join(WALNUT_HOME, 'org', 'threads', `${n}.json`)
const copy = (n: string) => path.join(WALNUT_HOME, BEFORE_DIR, n)
const working = (x: unknown): number => (JSON.stringify(x).match(/"kind":"working"/g) ?? []).length

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_, onDb) => {
  const stored = async (): Promise<Raw> => Object.fromEntries(await Promise.all(NODES.map(async (n) => [n, JSON.parse(JSON.stringify((await store.storedThreads(n)).stored))])))
  /** The store as an older server left it: its words in the files, and in the rows too. */
  const lay = async (nodes: Record<string, Raw>) => {
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    for (const [n, f] of Object.entries(nodes)) await fsp.writeFile(file(n), JSON.stringify(f, null, 2) + '\n')
    expect(await useThreadsDb()).toBe(onDb)
    if (!onDb) return
    for (const [n, f] of Object.entries(nodes)) {
      await store.readThreads(n)
      for (const t of f.threads as Raw[]) t.messages.forEach((m: Raw, seq: number) => {
        const row = threadsDb().prepare('SELECT body FROM thread_messages WHERE node = ? AND thread_id = ? AND seq = ?').get(n, t.id, seq) as { body: string } | undefined
        if (!row) return
        const body = JSON.parse(row.body) as Raw
        if (m.replies?.length === body.replies?.length) body.replies = m.replies
        threadsDb().prepare('UPDATE thread_messages SET body = ? WHERE node = ? AND thread_id = ? AND seq = ?').run(JSON.stringify(body), n, t.id, seq)
      })
      _dropThreadsCacheForTesting(n)
    }
  }
  const both = async (o: Parameters<typeof runOneShape>[0] = {}): Promise<{ dry: ShapeReport; wrote: ShapeReport }> => { const dry = await runOneShape({ ...o, dryRun: true }); return { dry, wrote: await runOneShape({ ...o, dryRunAt: dry.at }) } }

  beforeEach(async () => {
    _atNodeWriteForTesting(null)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(onDb)
    _forgetNumberMarks()
    setThreadsRequests(true)
  })

  it.each([1, 2, 3])('the numbers say what the write does, nothing is lost, and a second run changes nothing (seed %i)', async (seed) => {
    await lay(made(seed))
    const old = await stored()
    expect(working(old)).toBeGreaterThan(8)
    const dry = await runOneShape({ dryRun: true })
    expect(await stored()).toEqual(old)
    expect(dry.not_adding_up).toEqual({ count: 0, first: [], more: 0 })
    expect(dry.handed_back.count).toBeGreaterThanOrEqual(NODES.length)
    for (const n of NODES) expect(dry.handed_back.first).toContainEqual({ node: n, thread: handedBack(n).id, reply: handedBack(n).messages[0].replies[1].id })
    expect(dry.before.working).toBe(working(old))
    expect(dry.after).toEqual({ ...dry.before, working: 0, unread: dry.before.unread + dry.handed_back.count, unanswered: dry.after.unanswered, requests_wip: dry.after.requests_wip })
    expect(dry.before.requests_wip - dry.after.requests_wip).toBeLessThanOrEqual(dry.handed_back.count)
    for (const w of MADE_UP_WORDS) expect(JSON.stringify(dry).toLowerCase()).not.toContain(w)

    await expect(runOneShape()).rejects.toMatchObject({ code: 'dry_run_first' })
    await expect(runOneShape({ dryRunAt: ago(1) })).rejects.toMatchObject({ code: 'dry_run_first' })
    expect(await stored()).toEqual(old)

    const wrote = await runOneShape({ dryRunAt: dry.at })
    expect(wrote).toMatchObject({ dry_run: false, nodes: { all: 4, to_write: 4, written: 4, done_before: 0, refused: 0 }, before: dry.before, after: dry.after, handed_back: dry.handed_back, not_adding_up: { count: 0 } })
    const now = await stored()
    expect(working(now)).toBe(0)
    for (const n of NODES) expect(JSON.parse(await fsp.readFile(copy(`${n}.json`), 'utf8'))).toEqual(old[n])

    const again = await both()
    expect(again.wrote).toMatchObject({ nodes: { to_write: 0, written: 0, done_before: 4 }, before: dry.after, after: dry.after, handed_back: { count: 0 } })
    expect(await stored()).toEqual(now)
    if (onDb) { await flushThreadsExports(); for (const n of NODES) expect(working(await fsp.readFile(file(n), 'utf8').then(JSON.parse))).toBe(0) }
  })

  it.each([['before', 'its write'], ['after', 'its write is down']] as const)('cut short %s %s, it goes on where it stopped, and the way back still knows the first copy', async (side) => {
    await lay(made(4))
    const old = await stored()
    const dry = await runOneShape({ dryRun: true })
    _atNodeWriteForTesting(async (when, n) => { if (when === side && n === 'bed-b') throw new Error('the power went') })
    await expect(runOneShape({ dryRunAt: dry.at })).rejects.toThrow('the power went')
    const half = await stored()
    expect(half['bed-c']).toEqual(old['bed-c'])
    expect(working(half['bed-b'])).toBe(side === 'before' ? working(old['bed-b']) : 0)
    _atNodeWriteForTesting(null)
    const { wrote } = await both()
    expect(wrote).toMatchObject({ nodes: { done_before: 1, refused: 0 }, after: dry.after, not_adding_up: { count: 0 } })
    expect(working(await stored())).toBe(0)
    expect(JSON.parse(await fsp.readFile(copy('bed-b.json'), 'utf8'))).toEqual(old['bed-b'])
    const back = await takeOneShapeBack('all')
    expect(back.after).toEqual({ ...dry.before, working: 0 })
  })

  it('a session that writes between the copy and the write loses nothing', async () => {
    await lay(made(5))
    const dry = await runOneShape({ dryRun: true })
    let once = true
    _atNodeWriteForTesting(async (when, n) => {
      if (when !== 'before' || n !== 'bed-c' || !once) return
      once = false
      await store.fileThreadMessage(n, { text: 'And the north side?', via: 'chat', at: new Date().toISOString(), threadId: handedBack(n).id })
    })
    const wrote = await runOneShape({ dryRunAt: dry.at })
    expect(wrote).toMatchObject({ nodes: { refused: 0, done_before: 0 }, not_adding_up: { count: 0 } })
    // He wrote after those words, so they are no news to him any more.
    expect(wrote.handed_back.first.map((x) => x.node)).not.toContain('bed-c')
    const t = (await store.readThreads('bed-c')).threads.find((x) => x.id === handedBack('bed-c').id)!
    expect(t.messages.map((m) => m.text)).toContain('And the north side?')
    expect(working(await stored())).toBe(0)
  })

  it("an older server's words after it are read right, and no later run touches them", async () => {
    await lay(made(6))
    await both()
    const { message } = await store.fileThreadMessage('bed-a', { text: 'Is it dry there?', via: 'chat', at: ago(1) })
    await store.setThreadAnswers('bed-a', new Map([[message.id, { text: 'OK, on it.', at: ago(0.5), interim: true }]]))
    const now = await stored()
    expect(working(now)).toBe(0)
    const last = (now['bed-a'].threads as Raw[]).flatMap((t) => t.messages).find((m) => m.id === message.id)!
    expect(last.replies.map((r: Raw) => [r.kind, r.told, r.acted.how])).toEqual([['update', true, 'told']])
    const again = await both()
    expect(again.wrote.nodes).toMatchObject({ done_before: 4, written: 0 })
    expect(await stored()).toEqual(now)
  })

  it('taken back: what still reads as it was left is what it was, what he did since stays', async () => {
    await lay(made(7))
    const { dry } = await both()
    const mine = handedBack('bed-a'), other = handedBack('bed-b')
    await store.patchThread('bed-a', mine.id, { ack_replies: [{ req: 900, name: 'A2' }] }, 'human')
    const { message } = await store.fileThreadMessage('bed-b', { text: 'Tie the second one too.', via: 'chat', at: new Date().toISOString(), threadId: other.id })
    const now = await stored()
    const plan = await takeOneShapeBack('all', { dryRun: true })
    expect(await stored()).toEqual(now)
    expect(plan.messages).toEqual({ back: dry.handed_back.count - 1, kept_as_now: 1 })
    const did = await takeOneShapeBack('all')
    expect({ ...did, at: '', ms: 0, dry_run: true }).toEqual({ ...plan, at: '', ms: 0 })
    const replies = async (n: string, id: string) => (await store.readThreads(n)).threads.find((t) => t.id === id)!.messages.flatMap((m) => (m as Raw).replies ?? []).map((r: Raw) => [r.name, !!r.told, r.acted?.how])
    expect(await replies('bed-a', mine.id)).toEqual([['A1', true, 'told'], ['A2', false, 'ack']])
    expect((await replies('bed-b', other.id)).slice(0, 2)).toEqual([['A1', true, 'told'], ['A2', true, 'told']])
    expect((await store.readThreads('bed-b')).threads.find((t) => t.id === other.id)!.messages.map((m) => m.id)).toContain(message.id)
    await expect(takeOneShapeBack('all')).resolves.toMatchObject({ nodes: { all: 0 } })
    await expect(takeOneShapeBack(['bed-a'])).rejects.toMatchObject({ code: 'nothing_to_take_back' })
    // And made again: the way back is no end.
    expect((await both()).wrote).toMatchObject({ nodes: { written: expect.any(Number), done_before: 0, refused: 0 }, not_adding_up: { count: 0 } })
  })

  // The database keeps an id beside every row, so a thread with none is in the files alone.
  it.skipIf(onDb)('a node with a thread no reader takes is named and stays as it is; the others are written', async () => {
    const nodes = made(8)
    nodes['bed-d'].threads.push({ title: 'No id' })
    await lay(nodes)
    const was = (await stored())['bed-d']
    const { wrote } = await both()
    expect(wrote.nodes).toMatchObject({ written: 3, refused: 1 })
    expect(wrote.not_adding_up.first).toEqual([{ node: 'bed-d', what: 'threads read', before: 14, after: 13 }])
    expect((await stored())['bed-d']).toEqual(was)
  })
})

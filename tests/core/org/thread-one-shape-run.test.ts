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

/** The thread counted as one with one more to read once it is made (a rule gone wrong). */
const oneMore = vi.hoisted(() => ({ id: '' }))
vi.mock('../../../src/core/org/thread-one-shape.js', async (original) => {
  const is = await original<typeof import('../../../src/core/org/thread-one-shape.js')>()
  return { ...is, countThread: (kept: Raw, ...rest: [never, number]) => { const n = is.countThread(kept, ...rest); return oneMore.id && kept.id === oneMore.id && !n.working ? { ...n, unread: n.unread + 1 } : n } }
})

/** `gone`: no step has code, whoever still makes one stops here. `before`: a server that still made words and their decision one message. */
const steps = vi.hoisted(() => ({ gone: false, before: false }))
vi.mock('../../../src/core/org/thread-one-shape-steps.js', async (original) => {
  const is = await original<typeof import('../../../src/core/org/thread-one-shape-steps.js')>()
  const asBefore = (await import('../../helpers/words-with-their-decision.js')).withWordsAndDecision(is.inShape)
  return {
    ...is, stillMade: (s: string) => steps.before || is.stillMade(s),
    inShape: (...a: Parameters<typeof is.inShape>) => { if (steps.gone) throw new Error('no step is made here'); return (steps.before ? asBefore : is.inShape)(...a) },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb, threadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _dropThreadsCacheForTesting, _forgetThreadsSyncForTesting, _setThreadsExportEveryForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { diskWritesSince, diskWritesTotals } from '../../../src/core/observability/disk-writes.js'
import { _atNodeWriteForTesting, BEFORE_DIR, packShapeCopies, runOneShape, takeOneShapeBack, type BackReport, type ShapeReport } from '../../../src/core/org/thread-one-shape-run.js'
import { readCopy } from '../../../src/core/org/thread-copies-file.js'
import type { ShapeStep } from '../../../src/core/org/thread-one-shape-steps.js'
import { MADE_UP_WORDS, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const NODES = ['bed-a', 'bed-b', 'bed-c', 'bed-d']
const HOURS = 3_600_000
const ago = (h: number) => new Date(Date.now() - h * HOURS).toISOString()
/** One per node, whose last words are marked working with nothing of his after them. */
const lastWords = (node: string): Raw => ({
  id: `th-${node.slice(-1).repeat(12)}`, title: 'The gate', state: 'answered', by: 'human', createdAt: ago(9), updatedAt: ago(7), tno: 900,
  messages: [{ id: `tm-${node.slice(-1).repeat(12)}`, at: ago(9), text: 'Is the pear tree tied?', via: 'chat', n: 1, req: 900, round: 'A', answerFiled: 'x',
    replies: [{ name: 'A1', id: `rp-${node.slice(-1).repeat(11)}1`, n: 2, at: ago(8), filedAt: ago(8), kind: 'working', text: 'Fetching the ladder.', from: 'summary' }, { name: 'A2', id: `rp-${node.slice(-1).repeat(11)}2`, n: 3, at: ago(7), filedAt: ago(7), kind: 'working', text: 'One wire is tied, the ladder waits for your word.', from: 'summary' }] }],
})
const made = (seed: number): Record<string, Raw> => {
  const random = seeded(seed)
  let i = 0
  return Object.fromEntries(NODES.map((n) => [n, { version: 1, taskId: n, threads: [...Array.from({ length: 12 }, () => JSON.parse(JSON.stringify(madeUpThread(random, ++i, i % 4 === 0))) as Raw), lastWords(n)] }]))
}
const file = (n: string) => path.join(WALNUT_HOME, 'org', 'threads', `${n}.json`)
const copy = (n: string) => path.join(WALNUT_HOME, BEFORE_DIR, n)
/** The text of a copy, packed or not, and the copies in a folder by the names the notes give them. */
const textOf = async (n: string): Promise<string> => (await readCopy(copy(n)))!.toString('utf8')
const copiesIn = async (dir: string): Promise<string[]> => (await fsp.readdir(dir)).map((x) => x.replace(/\.gz$/, ''))
const working = (x: unknown): number => (JSON.stringify(x).match(/"kind":"working"/g) ?? []).length

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_, onDb) => {
  const stored = async (): Promise<Raw> => Object.fromEntries(await Promise.all(NODES.map(async (n) => [n, withoutWhichMessage((await store.storedThreads(n)).stored)])))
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
  /** Taken back: every step, or `step` and those after it; null, the last write. Where several writes stand, each by its name, the last one first. */
  const undo = async (step: ShapeStep | null = 'told'): Promise<BackReport> => {
    const one = async (o: { step?: ShapeStep; written?: string }) => takeOneShapeBack('all', { ...o, dryRunAt: (await takeOneShapeBack('all', { ...o, dryRun: true })).at })
    const named = step ? { step } : {}, no = await takeOneShapeBack('all', { ...named, dryRun: true }).then(() => null, (e: { code?: string; message: string }) => { if (e.code !== 'name_the_write') throw e; return e.message })
    if (no === null) return one(named)
    const writes = [...no.matchAll(/(?:They are: |; )([a-z_, ]+) written "([^"]+)"/g)].map((m) => ({ steps: m[1]!.split(', ') as ShapeStep[], written: m[2]! })).reverse()
    let out: BackReport | undefined
    for (const w of step ? writes : writes.slice(0, 1)) out = await one({ step: w.steps[0]!, written: w.written })
    return out!
  }
  const both = async (o: Parameters<typeof runOneShape>[0] = {}): Promise<{ dry: ShapeReport; wrote: ShapeReport }> => { const dry = await runOneShape({ ...o, dryRun: true }); return { dry, wrote: await runOneShape({ ...o, dryRunAt: dry.at }) } }

  beforeEach(async () => {
    _atNodeWriteForTesting(null)
    steps.gone = false
    steps.before = false
    // No file of the test before is still being written while its folder goes.
    await flushThreadsExports().catch(() => {})
    _forgetThreadsSyncForTesting()
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(onDb)
    _forgetNumberMarks()
  })

  it.each([1, 2, 3])('the numbers say what the write does, nothing is lost, and a second run changes nothing (seed %i)', async (seed) => {
    await lay(made(seed))
    const old = await stored()
    expect(working(old)).toBeGreaterThan(8)
    const dry = await runOneShape({ dryRun: true })
    expect(await stored()).toEqual(old)
    expect(dry.not_adding_up).toEqual({ count: 0, first: [], more: 0 })
    expect(dry.before.working).toBe(working(old))
    expect(dry.after).toEqual({ ...dry.before, working: 0 })
    for (const w of MADE_UP_WORDS) expect(JSON.stringify(dry).toLowerCase()).not.toContain(w)

    await expect(runOneShape()).rejects.toMatchObject({ code: 'dry_run_first' })
    await expect(runOneShape({ dryRunAt: ago(1) })).rejects.toMatchObject({ code: 'dry_run_first' })
    expect(await stored()).toEqual(old)

    const wrote = await runOneShape({ dryRunAt: dry.at })
    expect(wrote).toMatchObject({ dry_run: false, nodes: { all: 4, to_write: 4, written: 4, done_before: 0, refused: 0 }, before: dry.before, after: dry.after, not_adding_up: { count: 0 } })
    const now = await stored()
    expect(working(now)).toBe(0)
    for (const n of NODES) expect(withoutWhichMessage(JSON.parse(await textOf(`${n}.json`)))).toEqual(old[n])

    const again = await both()
    expect(again.wrote).toMatchObject({ nodes: { to_write: 0, written: 0, done_before: 4 }, before: dry.after, after: dry.after })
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
    expect(withoutWhichMessage(JSON.parse(await textOf('bed-b.json')))).toEqual(old['bed-b'])
    // Two writes of one step, for it was cut short: each goes back by its time, and together they are all of it.
    await undo()
    expect((await runOneShape({ dryRun: true })).before).toEqual(dry.before)
    expect(await stored()).toEqual(old)
  })

  it('a session that writes between the copy and the write loses nothing', async () => {
    await lay(made(5))
    const dry = await runOneShape({ dryRun: true })
    let once = true
    _atNodeWriteForTesting(async (when, n) => {
      if (when !== 'before' || n !== 'bed-c' || !once) return
      once = false
      await store.fileThreadMessage(n, { text: 'And the north side?', via: 'chat', at: new Date().toISOString(), threadId: lastWords(n).id })
    })
    const wrote = await runOneShape({ dryRunAt: dry.at })
    expect(wrote).toMatchObject({ nodes: { refused: 0, done_before: 0 }, not_adding_up: { count: 0 } })
    const t = (await store.readThreads('bed-c')).threads.find((x) => x.id === lastWords('bed-c').id)!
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
    const mine = lastWords('bed-a'), other = lastWords('bed-b')
    await store.patchThread('bed-a', mine.id, { ack_replies: [{ req: 900, name: 'A2' }] }, 'human')
    const { message } = await store.fileThreadMessage('bed-b', { text: 'Tie the second one too.', via: 'chat', at: new Date().toISOString(), threadId: other.id })
    const now = await stored()
    const plan = await takeOneShapeBack('all', { step: 'told', dryRun: true })
    expect(await stored()).toEqual(now)
    expect(plan.messages).toEqual({ back: dry.before.working - 1, kept_as_now: 1 })
    await expect(takeOneShapeBack('all')).rejects.toMatchObject({ code: 'dry_run_first' })
    expect(await stored()).toEqual(now)
    const did = await takeOneShapeBack('all', { step: 'told', dryRunAt: plan.at })
    expect({ ...did, at: '', ms: 0, dry_run: true }).toEqual({ ...plan, at: '', ms: 0 })
    const replies = async (n: string, id: string) => (await store.readThreads(n)).threads.find((t) => t.id === id)!.messages.flatMap((m) => (m as Raw).replies ?? []).map((r: Raw) => [r.name, !!r.told, r.acted?.how])
    expect(await replies('bed-a', mine.id)).toEqual([['A1', true, 'told'], ['A2', true, 'ack']])
    expect((await replies('bed-b', other.id)).slice(0, 2)).toEqual([['A1', true, 'told'], ['A2', true, 'told']])
    expect((await store.readThreads('bed-b')).threads.find((t) => t.id === other.id)!.messages.map((m) => m.id)).toContain(message.id)
    expect(await undo()).toMatchObject({ nodes: { all: 0 } })
    await expect(takeOneShapeBack(['bed-a'])).rejects.toMatchObject({ code: 'nothing_to_take_back' })
    // And made again: the way back is no end.
    expect((await both()).wrote).toMatchObject({ nodes: { written: expect.any(Number), done_before: 0, refused: 0 }, not_adding_up: { count: 0 } })
  })

  // 2026-12-28, a review: the number the change gave his message went back, its answers stayed, and the next write dropped them.
  it('an answer written on a changed card stays through the way back and the write after it', async () => {
    const id = 'th-0000000000e1', old = {
      id, title: 'The plum tree', state: 'answered', by: 'agent', createdAt: ago(9), updatedAt: ago(7), reply: 'It is tied with the blue rope.', replyAt: ago(7),
      messages: [{ id: 'tm-0000000000e1', at: ago(9), text: 'Is the plum tree tied?', via: 'chat', answer: { text: 'I am looking for the rope.', at: ago(8) } }],
    }
    await lay(Object.fromEntries(NODES.map((n) => [n, { version: 1, taskId: n, threads: n === 'bed-a' ? [JSON.parse(JSON.stringify(old))] : [] }])))
    const dry = await runOneShape({ dryRun: true, step: 'old_texts' })
    await runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts' })
    const card = async (): Promise<Raw> => (await stored())['bed-a'].threads[0], said = (t: Raw) => t.messages.flatMap((m: Raw) => (m.replies ?? []).map((r: Raw) => r.text)).sort()
    expect((await card()).messages[0].req, 'the change numbered his message').toBeTypeOf('number')
    const NEW = 'The rope broke, so I tied it anew.'
    await store.patchThread('bed-a', id, { reply: NEW, state: 'answered' }, 'task:bed-a')
    const back = await takeOneShapeBack('all', { step: 'old_texts', dryRun: true })
    await takeOneShapeBack('all', { step: 'old_texts', dryRunAt: back.at })
    const left = said(await card())
    expect(left).toContain(NEW)
    await store.fileThreadMessage('bed-a', { text: 'And the pear tree?', via: 'chat', at: new Date().toISOString(), threadId: id })
    expect(said(await card())).toEqual(expect.arrayContaining(left))
    expect(JSON.stringify(await card())).toContain('I am looking for the rope.')
  })

  // The database keeps an id beside every row, so a thread with none is in the files alone.
  it.skipIf(onDb)('a thread no reader takes is named and stays as it is; the others are written', async () => {
    const nodes = made(8), odd = { title: 'No id', messages: 'none' }
    nodes['bed-d'].threads.push(odd)
    await lay(nodes)
    const { wrote } = await both()
    expect(wrote).toMatchObject({ nodes: { written: 4, refused: 0 }, not_adding_up: { count: 0 }, no_reader: { count: 1, first: [{ node: 'bed-d', thread: 'undefined' }] } })
    expect((await stored())['bed-d'].threads.at(-1)).toEqual(odd)
  })

  it('what a reader leaves out of a thread is written as it was stored', async () => {
    await lay(made(9))
    const mine = lastWords('bed-a')
    const odd = [{ kind: 'answer', text: 'No time on it.' }, { name: 'A9', id: 'rp-aaaaaaaaaaa9', at: ago(8), filedAt: ago(8), kind: 'whisper', from: 'summary', text: 'Psst.' }]
    const spoil = (m: Raw): Raw => ({ ...m, replies: [...m.replies, ...odd] })
    if (onDb) {
      const row = threadsDb().prepare('SELECT body FROM thread_messages WHERE node = ? AND thread_id = ? AND seq = 0').get('bed-a', mine.id) as { body: string }
      threadsDb().prepare('UPDATE thread_messages SET body = ? WHERE node = ? AND thread_id = ? AND seq = 0').run(JSON.stringify(spoil(JSON.parse(row.body))), 'bed-a', mine.id)
      threadsDb().prepare("UPDATE threads SET body = json_set(body, '$.options', 7) WHERE node = ? AND id = ?").run('bed-a', mine.id)
      _dropThreadsCacheForTesting('bed-a')
    } else {
      const f = JSON.parse(await fsp.readFile(file('bed-a'), 'utf8')) as Raw, t = f.threads.find((x: Raw) => x.id === mine.id)
      t.messages[0] = spoil(t.messages[0]); t.options = 7
      await fsp.writeFile(file('bed-a'), JSON.stringify(f))
    }
    const old = await stored()
    const { dry, wrote } = await both()
    expect(wrote).toMatchObject({ nodes: { written: 4 }, before: dry.before, after: dry.after, not_adding_up: { count: 0 } })
    const t = (await stored())['bed-a'].threads.find((x: Raw) => x.id === mine.id)
    expect([t.options, t.messages[0].replies.slice(2)]).toEqual([7, odd])
    await undo()
    expect(await stored()).toEqual(old)
  })

  it('a copy that cannot be read stops the run, and nothing is written over it', async () => {
    await lay(made(10))
    const old = await stored(), dry = await runOneShape({ dryRun: true })
    await fsp.mkdir(copy('bed-b.json'), { recursive: true })
    await expect(runOneShape({ dryRunAt: dry.at })).rejects.toThrow()
    expect((await stored())['bed-b']).toEqual(old['bed-b'])
    expect((await fsp.readdir(copy(''))).filter((x) => x.startsWith('bed-b'))).toEqual(['bed-b.json'])
  })

  it('the copies of runs before are told by their bytes and never parsed: another text stays as it is, the same text is used again', async () => {
    await lay(made(10))
    const old = await stored(), text = JSON.stringify(old['bed-b']), dry = await runOneShape({ dryRun: true })
    // Neither is JSON, so whoever parses one stops the run: one of another length, one as long as this node's own text.
    const before = { 'bed-b.json': 'not JSON', 'bed-b.2.json': 'x'.repeat(Buffer.byteLength(text)), 'bed-b.3.json': text }
    await fsp.mkdir(copy(''), { recursive: true })
    for (const [name, body] of Object.entries(before)) await fsp.writeFile(copy(name), body)
    const wrote = await runOneShape({ dryRunAt: dry.at })
    expect(wrote).toMatchObject({ nodes: { written: 4, refused: 0 } })
    for (const [name, body] of Object.entries(before)) expect(await fsp.readFile(copy(name), 'utf8')).toBe(body)
    expect((await fsp.readdir(copy(''))).filter((x) => /^bed-b(\.\d+)?\.json$/.test(x)).sort()).toEqual(Object.keys(before).sort())
    expect(withoutWhichMessage(JSON.parse(await textOf('bed-a.json')))).toEqual(old['bed-a'])
    await undo()
    expect(await stored()).toEqual(old)
  })

  it('only a node the run changes is copied: the other is written down as done, and taking both back leaves both as they were', async () => {
    const nodes = made(10), { 'bed-a': a, 'bed-b': b } = nodes
    await lay({ 'bed-a': a, 'bed-b': b })
    await both()
    const same = await stored()
    await fsp.rm(copy(''), { recursive: true })
    // One node back in an older shape, the other as the run would leave it.
    await store.rewriteThreads('bed-a', () => ({ file: a, ids: new Set(a.threads.map((t: Raw) => t.id)) }))
    const old = await stored()
    expect(old['bed-b']).toEqual(same['bed-b'])
    expect((await both()).wrote).toMatchObject({ nodes: { all: 2, written: 1, done_before: 0, refused: 0 } })
    expect((await copiesIn(copy(''))).filter((x) => x.startsWith('bed-'))).toEqual(['bed-a.json'])
    expect((await both()).wrote).toMatchObject({ nodes: { written: 0, done_before: 2 } })
    const dry = await takeOneShapeBack(['bed-a', 'bed-b'], { dryRun: true, step: 'told' })
    expect(dry).toMatchObject({ nodes: { all: 2, taken_back: 1, none: 1 }, written_down: { nodes: 1, copies: 1, failed: [] } })
    // A thread of the unchanged node that went since shows in the numbers, though nothing of that node is taken back.
    const gone = structuredClone(old['bed-b']); gone.threads.pop()
    await store.rewriteThreads('bed-b', () => ({ file: gone, ids: new Set() }))
    expect((await takeOneShapeBack('all', { dryRun: true, step: 'told' })).before.threads).toBe(dry.before.threads - 1)
    await store.rewriteThreads('bed-b', () => ({ file: old['bed-b'], ids: new Set() }))
    await takeOneShapeBack(['bed-a', 'bed-b'], { dryRunAt: (await takeOneShapeBack(['bed-a', 'bed-b'], { dryRun: true, step: 'told' })).at, step: 'told' })
    expect(await stored()).toEqual(old)
    // Made again, the step looks at both: what it passed by the first time is not held as done.
    expect((await both()).wrote).toMatchObject({ nodes: { all: 2, written: 1, done_before: 0 } })
  })

  it('copies a run before kept unpacked are packed, and the store goes back by them to what it was', async () => {
    await lay(made(11))
    const old = await stored()
    await both()
    const all = [...(await copiesIn(copy(''))).filter((x) => x.startsWith('bed-')), ...(await copiesIn(copy('made'))).map((x) => `made/${x}`)]
    expect(all).toHaveLength(8)
    for (const n of all) { await fsp.writeFile(copy(n), await textOf(n)); await fsp.rm(copy(`${n}.gz`)) }
    expect(await packShapeCopies(1)).toMatchObject({ packed: 1, left: 7, failed: [] })
    expect(await packShapeCopies(1e9)).toMatchObject({ packed: 7, left: 0, failed: [] })
    for (const n of all) await expect(fsp.stat(copy(n))).rejects.toMatchObject({ code: 'ENOENT' })
    await undo()
    expect(await stored()).toEqual(old)
  })

  it('a node with one more for him to read after it than before is not written', async () => {
    await lay(made(13))
    const old = await stored(), t = lastWords('bed-c')
    oneMore.id = t.id
    const { wrote } = await both().finally(() => { oneMore.id = '' })
    expect(wrote).toMatchObject({ nodes: { written: 3, refused: 1 }, not_adding_up: { count: 1, first: [{ node: 'bed-c', thread: t.id, what: 'unread' }] } })
    expect((await stored())['bed-c']).toEqual(old['bed-c'])
  })

  it('a step added later is made on the nodes the first is done on, and both are taken back', async () => {
    steps.before = true
    const TWO = { steps: ['told', 'words_and_decision'] } as const
    const nodes = made(14), row = { write: 'row-1', msgId: 'row-1' }, said = 'The straw is dry.', ways = 'Bark or straw now?'
    const pair = {
      id: 'th-00000000beda', title: 'The bed', state: 'needs', by: 'agent', createdAt: ago(9), updatedAt: ago(7), tno: 901, needsAt: ago(7), ask: 'Bark?', askId: 'ask-00000000beda', options: [{ label: 'Bark' }, { label: 'Straw' }],
      messages: [{ id: 'tm-00000000beda', at: ago(9), text: 'What goes on the bed?', via: 'chat', n: 1, req: 901, round: 'A', replies: [
        { name: 'A1', id: 'rp-00000000bed1', n: 2, at: ago(8), filedAt: ago(8), kind: 'answer', from: 'answer', text: said, ...row },
        { name: 'A2', id: 'rp-00000000bed2', n: 3, at: ago(7), filedAt: ago(7), kind: 'ask', from: 'ask', text: ways, ask: 'Bark?', options: ['Bark', 'Straw'], askId: 'ask-00000000beda', ...row },
      ] }],
    }
    nodes['bed-a'].threads.push(pair)
    await lay(nodes)
    const old = await stored()
    await both({ steps: ['told'] })
    const first = await stored()
    expect(working(first)).toBe(0)
    const { dry, wrote } = await both(TWO)
    const ref = { node: 'bed-a', thread: pair.id, reply: 'rp-00000000bed2' }
    expect(wrote).toMatchObject({ steps: ['told', 'words_and_decision'], nodes: { written: 1, refused: 0, done_before: 0 }, before: dry.before, after: dry.after, not_adding_up: { count: 0 }, joined: { count: 1, first: [{ ...ref, gone: 'rp-00000000bed1' }] }, joined_unread: { count: 1, first: [ref] } })
    expect(dry.after).toEqual({ ...dry.before, messages: dry.before.messages - 1, unread: dry.before.unread - 1, characters: dry.before.characters - dry.said_twice, requests_wip: dry.after.requests_wip })
    const now = await stored(), t = now['bed-a'].threads.find((x: Raw) => x.id === pair.id)
    expect(t.messages[0].replies.map((r: Raw) => [r.id, r.kind, r.text])).toEqual([['rp-00000000bed2', 'ask', `${said}\n\n${ways}`]])
    expect((await both(TWO)).wrote).toMatchObject({ nodes: { done_before: 4, written: 0 } })
    // The last step alone goes back: what stood before it, the first step's work with it, and it can be made again.
    const back = await undo(null)
    expect(back).toMatchObject({ step: 'words_and_decision', messages: { back: 2, kept_as_now: 0 }, before: wrote.after, after: wrote.before })
    expect(await stored()).toEqual(first)
    expect((await both(TWO)).wrote).toMatchObject({ nodes: { written: 1, refused: 0 }, joined: { count: 1 } })
    expect(await stored()).toEqual(now)
    await undo(null)
    // Asked again with no step named, it goes no further back; and a plan of one step allows no other.
    for (const o of [{ dryRun: true }, { dryRunAt: back.at }]) await expect(takeOneShapeBack('all', o)).rejects.toMatchObject({ status: 409, code: 'name_the_step' })
    expect(await stored()).toEqual(first)
    const plan = await takeOneShapeBack('all', { step: 'told', dryRun: true })
    expect(plan.step).toBe('told')
    await expect(takeOneShapeBack('all', { step: 'words_and_decision', dryRunAt: plan.at })).rejects.toMatchObject({ code: 'dry_run_first' })
    expect((await takeOneShapeBack('all', { step: 'told', dryRunAt: plan.at })).messages.kept_as_now).toBe(0)
    expect(await stored()).toEqual(old)
    // Both steps made at once are two steps to take back, and both go by the name of the first.
    await both(TWO)
    expect(await stored()).toEqual(now)
    await undo(null)
    expect(await stored()).toEqual(first)
    await both(TWO)
    expect((await undo('told')).messages.kept_as_now).toBe(0)
    expect(await stored()).toEqual(old)
  })

  it('three steps, each taken back alone: a decision that took its words in and then went as a copy comes back with both', async () => {
    steps.before = true
    const nodes = made(17), row = { write: 'row-1', msgId: 'row-1' }, said = 'The straw is dry.', ways = 'Bark or straw for the long bed this winter?'
    const asked = { kind: 'ask', from: 'ask', ask: 'Bark?', options: ['Bark', 'Straw'], askId: 'ask-00000000beda' }
    const chain = {
      id: 'th-00000000bedc', title: 'The bed', state: 'needs', by: 'agent', createdAt: ago(9), updatedAt: ago(7), tno: 902, needsAt: ago(7), ask: 'Bark?', askId: asked.askId, options: [{ label: 'Bark' }, { label: 'Straw' }],
      messages: [{ id: 'tm-00000000bedc', at: ago(9), text: 'What goes on the bed?', via: 'chat', n: 1, req: 902, round: 'A', replies: [
        { name: 'A1', id: 'rp-0000000bedc1', n: 2, at: ago(8), filedAt: ago(8), kind: 'answer', from: 'answer', text: said, ...row },
        { name: 'A2', id: 'rp-0000000bedc2', n: 3, at: ago(7), filedAt: ago(7), text: ways, ...asked, ...row },
        { name: 'A3', id: 'rp-0000000bedc3', n: 4, at: ago(7), filedAt: ago(7), text: `${said}\n\n${ways}\n\nThe barrow is free.`, ...asked, ...row },
      ] }],
    }
    nodes['bed-c'].threads.push(chain)
    await lay(nodes)
    const old = await stored(), states: unknown[] = [old]
    for (const steps of [['told'], ['told', 'words_and_decision'], undefined] as const) {
      expect((await both(steps ? { steps } : {})).wrote).toMatchObject({ nodes: { refused: 0 }, not_adding_up: { count: 0 } })
      states.push(await stored())
    }
    const end = states[3]
    expect((end as Raw)['bed-c'].threads.find((x: Raw) => x.id === chain.id).messages[0].replies.map((r: Raw) => r.id)).toEqual(['rp-0000000bedc3'])
    for (const [i, step] of [[2, 'said_once'], [1, 'words_and_decision'], [0, 'told']] as const) {
      expect((await undo(step === 'said_once' ? null : step)).step).toBe(step)
      expect(await stored(), step).toEqual(states[i])
    }
    // Up to one step alone, as asked; its dry run allows no more than it counted.
    const dry = await runOneShape({ dryRun: true, step: 'words_and_decision' })
    expect(dry).toMatchObject({ steps: ['told', 'words_and_decision'], by_step: { words_and_decision: { joined: 1, stay_two: 0 } } })
    await expect(runOneShape({ dryRunAt: dry.at })).rejects.toMatchObject({ code: 'dry_run_first' })
    await runOneShape({ dryRunAt: dry.at, step: 'words_and_decision' })
    expect(await stored()).toEqual(states[2])
    const { wrote } = await both()
    expect(wrote.by_step).toEqual({ said_once: { joined: 1, joined_unread: 0, stay_two: expect.any(Number), why: expect.any(Object) } })
    // The copy here is a question: listed apart from words.
    expect([wrote.twice.questions.joined, wrote.twice.questions.stay_two.count]).toEqual([wrote.joined, 0])
    expect([wrote.twice.words.joined.count, wrote.twice.words.stay_two]).toEqual([0, wrote.stay_two])
    await undo('told')
    // All made at once on a store no step was made on, and all taken back at once.
    await both()
    expect(await stored()).toEqual(end)
    expect((await undo('told')).messages.kept_as_now).toBe(0)
    expect(await stored()).toEqual(old)
  })

  describe.each(['words_and_decision', 'said_once'] as const)('cut short in the step %s', (step) => {
    const earlier = step === 'said_once' ? 'words_and_decision' : 'told'
    const cases = (['before', 'after'] as const).flatMap((side) => (['bed-a', 'bed-b'] as const).flatMap((node) => [false, true].flatMap((goneOn) => [step, 'told' as const].map((to) => [side, node, goneOn ? 'gone on with' : 'left there', to] as const))))
    it.each(cases)('%s the write of %s, %s, then taken back to before %s: each message once, as it was', async (side, node, then, to) => {
      steps.before = true
      const nodes = made(18), row = { write: 'row-1', msgId: 'row-1' }, said = 'The straw for the long bed is dry and stands in the shed.'
      for (const [i, n] of ['bed-a', 'bed-b'].entries()) {
        const at = { at: ago(7), filedAt: ago(7), ...row }, first = ago(10), r = (k: number, over: Raw) => ({ name: `A${k}`, id: `rp-00000000c${i}0${k}`, n: k + 1, ...at, ...over })
        nodes[n].threads.push({ id: `th-00000000c${i}00`, title: 'The bed', state: 'needs', by: 'agent', createdAt: ago(9), updatedAt: ago(7), tno: 910 + i, needsAt: ago(7), ask: 'Bark?', askId: `ask-0000000c${i}00`, options: [{ label: 'Bark' }, { label: 'Straw' }], messages: [
          { id: `tm-00000000c${i}01`, at: ago(12), text: 'Is it dry?', via: 'chat', n: 1, req: 910 + 2 * i, round: 'A', replies: [r(1, { kind: 'answer', from: 'answer', text: `${said} The barrow is free.`, write: 'row-0', msgId: 'row-0', at: first }), r(2, { kind: 'update', from: 'summary', text: said, write: 'row-0', msgId: 'row-0', at: first, acted: { at: first, how: 'legacy' } })] },
          { id: `tm-00000000c${i}02`, at: ago(9), text: 'What goes on the bed?', via: 'chat', n: 9, req: 911 + 2 * i, round: 'A', replies: [r(3, { name: 'A1', kind: 'answer', from: 'answer', text: 'Both are here.' }), r(4, { name: 'A2', kind: 'ask', from: 'ask', text: 'Bark or straw for the long bed this winter?', ask: 'Bark?', options: ['Bark', 'Straw'], askId: `ask-0000000c${i}00` })] },
        ] })
      }
      await lay(nodes)
      const old = await stored()
      await both({ step: earlier })
      const found = await stored(), dry = await runOneShape({ dryRun: true, step })
      expect(dry.by_step[step]!.joined).toBeGreaterThanOrEqual(2)
      _atNodeWriteForTesting(async (s, n) => { if (s === side && n === node) throw new Error('cut') })
      await expect(runOneShape({ dryRunAt: dry.at, step })).rejects.toThrow('cut')
      _atNodeWriteForTesting(null)
      if (then === 'gone on with') await both({ step })
      expect((await undo(to)).messages.kept_as_now).toBe(0)
      expect(await stored()).toEqual(to === 'told' ? old : found)
    })
  })

  it('the marks of the first live run, which named no step beside a copy, keep their way back', async () => {
    steps.before = true
    const nodes = made(16)
    await lay(nodes)
    const old = await stored()
    await both({ steps: ['told'] })
    const first = await stored(), marks = path.join(WALNUT_HOME, BEFORE_DIR, 'run.json'), kept = JSON.parse(await fsp.readFile(marks, 'utf8'))
    for (const d of Object.values<Raw>(kept.nodes)) delete d.made
    await fsp.writeFile(marks, JSON.stringify(kept))
    await both()
    expect((await undo('words_and_decision')).messages.kept_as_now).toBe(0)
    expect(await stored()).toEqual(first)
    expect((await undo('told')).step).toBe('told')
    expect(await stored()).toEqual(old)
  })

  // 2026-12-30: each note of a node wrote run.json whole, every node in it: 440 MB a run on 300 nodes.
  it('a run writes its whole notes three times, however many nodes it has, and a line for each other note', async () => {
    await lay(made(18))
    const dry = await runOneShape({ dryRun: true })
    const since = diskWritesTotals()
    await runOneShape({ dryRunAt: dry.at })
    const wrote = Object.fromEntries(diskWritesSince(since).filter((w) => w.kind.startsWith('threads-before-wip/run.')).map((w) => [w.kind.split('/')[1], w.writes]))
    // Each node is noted twice, before its write and after: the first of a run whole, and the end of it.
    expect(wrote).toEqual({ 'run.json': 2, 'run.steps.jsonl': 2 * NODES.length - 1 })
    expect(await fsp.readdir(path.join(WALNUT_HOME, BEFORE_DIR))).not.toContain('run.steps.jsonl')
  })

  it('a run cut short with its lines not yet in the whole file, the last one torn, goes on and is taken back whole', async () => {
    const nodes = made(19)
    await lay(nodes)
    const old = await stored(), dry = await runOneShape({ dryRun: true }), dir = path.join(WALNUT_HOME, BEFORE_DIR)
    let lines = '', whole = ''
    _atNodeWriteForTesting(async (side, n) => {
      if (n !== 'bed-c' || side !== 'after') return
      lines = await fsp.readFile(path.join(dir, 'run.steps.jsonl'), 'utf8'); whole = await fsp.readFile(path.join(dir, 'run.json'), 'utf8')
      throw new Error('cut')
    })
    await expect(runOneShape({ dryRunAt: dry.at })).rejects.toThrow('cut')
    _atNodeWriteForTesting(null)
    // As the disk stood at that moment: no end of the run wrote them into one.
    await fsp.writeFile(path.join(dir, 'run.json'), whole)
    await fsp.writeFile(path.join(dir, 'run.steps.jsonl'), lines + lines.trimEnd().split('\n').at(-1)!.slice(0, 40))
    expect((await both()).wrote.nodes).toMatchObject({ done_before: 2 })
    expect((await undo('told')).messages.kept_as_now).toBe(0)
    expect(await stored()).toEqual(old)
  })

  it('lines left by a run cut short never stand over the whole file an older Walnut wrote since', async () => {
    const nodes = made(20)
    await lay(nodes)
    const old = await stored(), dir = path.join(WALNUT_HOME, BEFORE_DIR), marks = path.join(dir, 'run.json'), dry = await runOneShape({ dryRun: true })
    let lines = '', over = ''
    _atNodeWriteForTesting(async (side, n) => { if (n === 'bed-d' && side === 'after') { lines = await fsp.readFile(path.join(dir, 'run.steps.jsonl'), 'utf8'); over = JSON.parse(await fsp.readFile(marks, 'utf8')).run } })
    await runOneShape({ dryRunAt: dry.at })
    _atNodeWriteForTesting(null)
    expect(JSON.parse(lines.split('\n')[0]).run).toBe(over)
    expect((await undo('told')).messages.kept_as_now).toBe(0)
    // An older Walnut keeps the fields it knows, so not the mark, and leaves the lines where they are.
    const { run: _mark, ...known } = JSON.parse(await fsp.readFile(marks, 'utf8'))
    await fsp.writeFile(marks, JSON.stringify(known))
    await fsp.writeFile(path.join(dir, 'run.steps.jsonl'), lines)
    // Every node reads as taken back: the lines would have said it is done.
    expect((await both()).wrote.nodes).toMatchObject({ written: 4, done_before: 0 })
    expect((await undo('told')).messages.kept_as_now).toBe(0)
    expect(await stored()).toEqual(old)
  })

  it.skipIf(onDb)('an empty place in the list and an id that stands twice stay as they are', async () => {
    const nodes = made(15), twin = structuredClone(lastWords('bed-b'))
    twin.title = 'The other gate'
    nodes['bed-b'].threads.push(null, twin)
    await lay(nodes)
    const old = await stored(), { wrote } = await both()
    expect(wrote).toMatchObject({ nodes: { written: 4, refused: 0 }, not_adding_up: { count: 0 } })
    expect((await stored())['bed-b'].threads.slice(-2).map((t: Raw | null) => t?.title)).toEqual([undefined, 'The other gate'])
    await undo()
    expect(await stored()).toEqual(old)
  })

  it('writes only the nodes its dry run counted, and names the others', async () => {
    await lay(made(11))
    const old = await stored(), dry = await runOneShape({ dryRun: true, nodes: ['bed-c'] })
    const wrote = await runOneShape({ dryRunAt: dry.at })
    expect(wrote).toMatchObject({ nodes: { all: 1, written: 1, skipped: 3 }, skipped: { count: 3, first: ['bed-a', 'bed-b', 'bed-d'] } })
    expect({ ...(await stored()), 'bed-c': 0 }).toEqual({ ...old, 'bed-c': 0 })
  })

  describe('the way back is written down', () => {
    const NAMES = ['told', 'words_and_decision', 'said_once'] as const
    /** Words with their decision, and the same words again: every step has something to do, on two nodes. */
    const three = (): Record<string, Raw> => {
      const nodes = made(23), row = { write: 'row-1', msgId: 'row-1' }, said = 'The straw for the long bed is dry and stands in the shed.', t = ago(7), early = { at: ago(8), filedAt: ago(8) }
      for (const [i, n] of ['bed-a', 'bed-b'].entries()) {
        const r = (k: number, over: Raw) => ({ name: `A${k}`, id: `rp-00000000d${i}0${k}`, n: k + 1, at: t, filedAt: t, ...row, ...over })
        nodes[n].threads.push({ id: `th-00000000d${i}00`, title: 'The bed', state: 'needs', by: 'agent', createdAt: ago(9), updatedAt: t, tno: 930 + i, needsAt: t, ask: 'Bark?', askId: `ask-0000000d${i}00`, options: [{ label: 'Bark' }, { label: 'Straw' }], messages: [
          { id: `tm-00000000d${i}01`, at: ago(12), text: 'What goes on the bed?', via: 'chat', n: 1, req: 930 + i, round: 'A', replies: [
            r(1, { kind: 'working', from: 'summary', text: 'I look in the shed.', write: 'row-0', msgId: 'row-0' }), r(2, { kind: 'answer', from: 'answer', text: 'Both are here.' }),
            r(3, { kind: 'ask', from: 'ask', text: 'Bark or straw for the long bed this winter?', ask: 'Bark?', options: ['Bark', 'Straw'], askId: `ask-0000000d${i}00` }),
            r(4, { kind: 'update', from: 'summary', text: said, write: 'row-2', msgId: 'row-2', ...early, acted: { at: early.at, how: 'legacy' } }), r(5, { kind: 'answer', from: 'answer', text: `${said} The barrow is free.`, write: 'row-2', msgId: 'row-2', ...early })] }] })
      }
      return nodes
    }
    const written = path.join(WALNUT_HOME, BEFORE_DIR, 'made')

    it('each step is taken back from it alone, its code gone', async () => {
      steps.before = true
      await lay(three())
      const states: unknown[] = [await stored()]
      for (const step of NAMES) { const { wrote } = await both({ step }); if (step !== 'told') expect(wrote.by_step[step]!.joined).toBeGreaterThanOrEqual(2); states.push(await stored()) }
      steps.gone = true
      for (const [i, step] of [...NAMES.entries()].reverse()) {
        const back = await undo(step)
        expect([back.step, back.written_down.failed, back.unlike.count, back.messages.kept_as_now]).toEqual([step, [], 0, 0])
        expect(await stored(), step).toEqual(states[i])
      }
      await expect(runOneShape({ dryRun: true })).rejects.toThrow('no step is made here')
    })
    it('all steps of one run, the same', async () => {
      steps.before = true
      await lay(three())
      const old = await stored()
      await both()
      steps.gone = true
      await undo('told')
      expect(await stored()).toEqual(old)
    })
    it('the step whose code is gone: taken back on the server of today, and never made again', async () => {
      steps.before = true
      await lay(three())
      await both({ step: 'told' })
      const told = await stored()
      expect((await both({ step: 'words_and_decision' })).wrote.by_step.words_and_decision!.joined).toBe(2)
      const then = await stored()
      steps.before = false
      // Its marks stand: nothing more is to be made, and the step asked for by name is refused.
      const { wrote } = await both()
      expect([wrote.steps, Object.keys(wrote.by_step)]).toEqual([['told', 'said_once'], ['said_once']])
      for (const step of ['words_and_decision', 'moved_times'] as const) for (const o of [{ dryRun: true }, { dryRunAt: ago(0) }]) await expect(runOneShape({ ...o, step })).rejects.toMatchObject({ status: 409, code: 'step_is_over' })
      await undo('said_once')
      expect(await stored()).toEqual(then)
      const back = await undo('words_and_decision')
      expect([back.unlike.count, back.messages]).toEqual([0, { back: 4, kept_as_now: 0 }])
      expect(await stored()).toEqual(told)
      await both()
      expect(JSON.stringify(await stored())).toContain('rp-00000000d002')
    })
    it('a dry run back never parses two copies in one turn of the loop, however many a node has', async () => {
      steps.before = true
      await lay(three())
      for (const step of NAMES) await both({ step })
      const texts = new Map<string, string>()
      let copies = 0
      for (const name of (await copiesIn(copy(''))).filter((x) => /^bed-\w(\.\d+)?\.json$/.test(x))) { texts.set(await textOf(name), name); copies++ }
      expect([...texts.values()].filter((x) => x.startsWith('bed-a')).length).toBeGreaterThanOrEqual(2)
      let turn = 0, on = true
      const parsed: Array<[string, number]> = [], real = JSON.parse, next = (): void => { turn++; if (on) setImmediate(next) }
      setImmediate(next)
      const spy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => { const name = texts.get(String(text)); if (name) parsed.push([name, turn]); return real(text, reviver) })
      const dry = await takeOneShapeBack('all', { step: NAMES.at(-1)!, dryRun: true }).finally(() => { on = false; spy.mockRestore() })
      expect(dry.written_down).toMatchObject({ copies, failed: [] })
      expect(new Set(parsed.map(([name]) => name))).toEqual(new Set(texts.values()))
      expect(new Set(parsed.map(([, at]) => at)).size).toBe(parsed.length)
    })
    it('a copy whose way back is not written down: named, refused, and no step is made to know it', async () => {
      await lay(three())
      await both()
      const all = await stored()
      await fsp.rm(path.join(written, 'bed-b.json.gz'))
      const dry = await takeOneShapeBack(['bed-a'], { dryRun: true })
      expect(dry.written_down).toMatchObject({ failed: ['bed-b'] })
      await expect(takeOneShapeBack(['bed-b'], { dryRun: true })).rejects.toMatchObject({ status: 409, code: 'not_written_down' })
      expect(await stored()).toEqual(all)
      expect(await copiesIn(written)).not.toContain('bed-b.json')
    })
    it('what is written down, held against the threads of today: each message that is otherwise, with its node and why', async () => {
      steps.before = true
      await lay(three())
      const old = await stored()
      expect((await both()).wrote.by_step).toHaveProperty('said_once')
      const id = 'th-00000000d000', replies = (f: Raw): Raw[] => f.threads.find((x: Raw) => x.id === id).messages[0].replies, change = (f: (rs: Raw[]) => Raw[]) => store.rewriteThreads('bed-a', (is) => {
        const file = structuredClone(is) as Raw, t = file.threads.find((x: Raw) => x.id === id)
        t.messages[0].replies = f(t.messages[0].replies); t.updatedAt = ago(0)
        return { file, ids: new Set([id]) }
      })
      const was = replies((old as Raw)['bed-a']), ref = (k: number) => `rp-00000000d00${k}`
      const tells = async () => { const u = (await takeOneShapeBack('all', { dryRun: true })).unlike; return [u.nodes, u.what, u.first.filter((x) => x.thread === id).map((x) => [x.reply, x.what])] }
      expect(await tells()).toEqual([[], {}, []])
      // A copy that was joined away stands there again, and the told one is as it was before.
      await change((rs) => [...rs.map((r) => (r.id === ref(1) ? was.find((x) => x.id === ref(1))! : r)), was.find((x) => x.id === ref(4))!])
      expect(await tells()).toEqual([['bed-a'], { 'joined away, and still there': 1, 'as it was before the change': 1 }, [[ref(4), 'joined away, and still there'], [ref(1), 'as it was before the change']]])
      // One that took a copy's place is gone, and he acted since on the one that took its words in.
      await change((rs) => rs.filter((r) => r.id !== ref(5) && r.id !== ref(4)).map((r) => (r.id === ref(3) ? { ...r, acted: { at: ago(0), how: 'choice' } } : r)))
      expect((await tells())[2]).toEqual([[ref(1), 'as it was before the change'], [ref(5), 'not there any more'], [ref(3), 'written on since']])
      expect(JSON.stringify(await takeOneShapeBack('all', { dryRun: true }))).not.toMatch(/straw|shed|barrow/i)
    })
    it('a join that is not written down on an earlier copy is told, each message of it', async () => {
      steps.before = true
      await lay(three())
      await both({ step: 'words_and_decision' })
      const joined = (await stored() as Raw), was = await copiesIn(written)
      const { wrote } = await both()
      expect(joined).not.toEqual(await stored())
      // As if the steps' code of today had not made the join again: the file of the first copy says nothing of it.
      const file = path.join(written, was.find((x) => x.startsWith('bed-a'))!), kept = JSON.parse((await readCopy(file))!.toString('utf8')), stage = kept.stages.find((x: Raw) => x.step === 'words_and_decision')
      expect(Object.keys(stage.threads)).toEqual(['th-00000000d000'])
      stage.threads = {}
      await fsp.rm(`${file}.gz`)
      await fsp.writeFile(file, JSON.stringify(kept))
      const u = (await takeOneShapeBack('all', { dryRun: true, step: 'said_once', written: wrote.at })).unlike
      expect([u.nodes, u.first.map((x) => [x.thread, x.reply, x.what])]).toEqual([['bed-a'], [['th-00000000d000', 'rp-00000000d002', 'gone before the next copy, and not written down']]])
    })
    it('a node whose threads cannot be read now is named, and the others keep their way back', async () => {
      await lay(three())
      const old = await stored()
      await both()
      if (onDb) { threadsDb().prepare("UPDATE threads SET body = 'pear {' WHERE node = 'bed-b' AND pos = 0").run(); _dropThreadsCacheForTesting('bed-b') } else await fsp.writeFile(file('bed-b'), 'pear {')
      const dry = await takeOneShapeBack(['bed-a'], { dryRun: true, step: 'told' })
      expect([dry.written_down.failed, dry.nodes.taken_back]).toEqual([['bed-b'], 1])
      await takeOneShapeBack(['bed-a'], { dryRunAt: dry.at, step: 'told' })
      expect(withoutWhichMessage((await store.storedThreads('bed-a')).stored)).toEqual((old as Raw)['bed-a'])
    })
    it('a node that cannot be read is named, and stops only its own way back', async () => {
      await lay(three())
      await both()
      await fsp.writeFile(copy('bed-b.json.gz'), 'pear {')
      const dry = await takeOneShapeBack(['bed-a'], { dryRun: true })
      expect([dry.written_down.failed, dry.nodes.taken_back]).toEqual([['bed-b'], 1])
      await takeOneShapeBack(['bed-a'], { dryRunAt: dry.at })
      await expect(takeOneShapeBack(['bed-b'], { dryRun: true })).rejects.toThrow()
    })
  })

  it('a node whose threads cannot be read is named and skipped, with none of its words told', async () => {
    await lay(made(12))
    if (onDb) { threadsDb().prepare("UPDATE threads SET body = 'pear {' WHERE node = 'bed-b' AND pos = 0").run(); _dropThreadsCacheForTesting('bed-b') } else await fsp.writeFile(file('bed-b'), 'pear {')
    const { dry, wrote } = await both()
    expect(dry).toMatchObject({ nodes: { to_write: 3, refused: 1 }, not_adding_up: { count: 1, first: [{ node: 'bed-b', what: 'its threads cannot be read' }] } })
    expect(wrote).toMatchObject({ nodes: { written: 3, refused: 0, skipped: 1 }, skipped: { first: ['bed-b'] } })
    expect(JSON.stringify([dry, wrote])).not.toContain('pear')
  })
})

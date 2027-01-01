/**
 * The one change a version that reads by record makes of the cards of the release before (src/core/org/thread-old-reads.ts): what he had
 * read by the time of a later message of his gets the mark that says so, by itself, before anything reads or writes the card. A second
 * start does nothing, one cut short goes on, and nothing he wrote since is judged by the old guess. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-old-reads'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { setThreadsOn } from '../../../src/core/org/keeps-threads.js'
import { setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads } from '../../../src/core/org/reads-nothing.js'
import { oldReadsOf, withReads } from '../../../src/core/org/thread-old-reads.js'
import { overNodes, type NodeStep, type StepStore } from '../../../src/core/org/thread-node-steps.js'
import { messageStatus, status5Of, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { exchangesOf, hasThreadNews, summaryUnread } from '../../../src/core/org/thread-view.js'
import { armOldReads, disarmOldReads } from '../../../src/core/org/threads-boot-arm.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { fileThreadMessage, giveOldReadsEverywhere, patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { dbMutateThreads, dbPutOnThreads, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { at, card, cards, his, markedCards, next, readOne, said, slot, th, tm, type Raw } from '../../helpers/marked-cards.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

const N = 'bed-a', AWAY = 'bed-b', FAR = '2099-01-01T00:00:00.000Z'
const stateFile = () => path.join(WALNUT_HOME, 'org', 'threads-old-reads.json')
const state = async () => JSON.parse(await fsp.readFile(stateFile(), 'utf8')) as { since: string; left: string[] }
const stored = async (n = N): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(n)).stored)).threads
/** What of a card he has not read, by the marks. */
const unread = (t: OrgThread) => [...exchangesOf(t).filter((x) => (x.answer || x.opener) && !x.known).map((x) => x.messages.at(-1)?.id ?? 'opener'), ...(summaryUnread(t) ? ['description'] : [])]
/** A card but for the moment a Snooze on it ends, which the made-up ones count from now, a key of its marks nobody reads, which any write drops, and the messages its words are (which-message.test.ts). */
const plain = (t: unknown): Raw => { const c = JSON.parse(JSON.stringify(withoutWhichMessage(t)).replace(/"until":"[^"]*"/g, '"until":"later"')) as Raw; delete c.entriesRead?.later; return c }
const want = (): Raw[] => { const made = new Map(markedCards().map((c) => [c.kept.id, c.made])); return cards().map((c) => made.get(c.id) ?? c) }

afterAll(async () => { disarmOldReads(); await flushThreadsExports(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('the marks of one card', () => {
  const marked = (t: Raw, since = FAR) => { const was = readOne(JSON.parse(JSON.stringify(t))), m = oldReadsOf(was, since, Date.now()); return m ? withReads(was, m) : null }

  it('each card by hand: the marks it is known to need, and nothing else of it', () => {
    const made = new Map(markedCards().map((c) => [c.kept.id, c.made]))
    for (const c of cards()) { const is = marked(c); expect(is && plain(is), c.id).toEqual(made.has(c.id) ? plain(readOne(made.get(c.id))) : null) }
  })

  it('made-up cards: the marks the release before gave them by hand', () => {
    const live = [setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads], random = seeded(31), ago = () => new Date(MADE_UP_NOW - 60_000 * Math.ceil(random() * 100)).toISOString()
    /** Each mark in minutes before the made-up now, by its key; all 400 cards are compared by one digest, and by how many marks they got. */
    const before = (marks: Iterable<[string, string]>) => [...marks].map(([k, v]) => [k, (MADE_UP_NOW - Date.parse(v)) / 60_000] as const).sort(([a], [b]) => (a < b ? -1 : 1))
    const got: Array<Array<ReturnType<typeof before>> | null> = []
    for (const set of live) set(() => true)
    try {
      for (let i = 0; i < 400; i++) {
        const t: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0)))
        // His last word long after all of it on some; answers filed late, merged in, never marked as filed; put aside; closed by him.
        if (t.messages.length && random() < 0.6) t.messages.push({ id: 'tm-0000000000ff', at: new Date(MADE_UP_NOW - 90_000).toISOString(), text: 'And the hedge?' })
        for (const m of t.messages) if (m.answer && random() < 0.15) { if (random() < 0.5) m.answer.filedAt = ago(); else Object.assign(m, { mergedFrom: th(5), mergedAt: ago() }) }
        for (const m of t.messages) if (m.req !== undefined && m.answer && random() < 0.4) { delete m.replies; if (random() < 0.5) delete m.answerFiled }
        if (random() < 0.1) t.snoozed = { until: new Date(MADE_UP_NOW + 3_600_000).toISOString(), at: new Date(MADE_UP_NOW - 30_000).toISOString(), by: random() < 0.5 ? 'human' : 'agent' }
        if (random() < 0.15) t.closed = { how: 'acked', at: new Date(MADE_UP_NOW - 60_000).toISOString(), by: 'human', ...(random() < 0.5 ? { reacted: true } : {}) }
        const m = oldReadsOf(readOne(t, 'orchard'), FAR, MADE_UP_NOW)
        got.push(m && [before(m.readAt), before(Object.entries(m.entries as Record<string, string>))])
      }
      expect([got.filter(Boolean).length, got.flat(2).filter(Boolean).length]).toEqual([239, 425])
      expect(createHash('sha256').update(JSON.stringify(got)).digest('hex')).toBe('52c44b4ab1d3b9041a32ee7cd502d9dd22eb8516f5c65a97535bf4a69086d286')
    } finally { for (const set of live) set(() => false) }
  }, 60_000)

  it('words whose own reply he has not acted on, as the release before stored them: no news as before it, and the page says of each message what it said', () => {
    // What the release before said of the three: nothing new, nothing to sweep; the word on the message that he has not acted on is "read" (unread, his to acknowledge).
    const says = (t: OrgThread) => [statusItemsOf(t as never).map((i) => messageStatus(i.item, Date.now())), status5Of(t as never, Date.now())]
    for (const no of [17, 26, 27]) {
      const c = cards().find((x) => x.id === th(no))!, was = readOne(JSON.parse(JSON.stringify(c))), is = marked(c)!
      expect([unread(is), hasThreadNews(is), sweepUnseen(is, Date.now())], String(no)).toEqual([[], false, []])
      expect(says(is), String(no)).toEqual(says(was))
      expect(says(is)[0], String(no)).toContain('read')
      expect([hasThreadNews(was), unread(was).length > 0], String(no)).toEqual([true, true])
    }
  })

  it('no message of his from after this version first ran is judged by the guess', () => {
    const c = card(1, [his(1, 1, slot(2, 'The gate is oiled.')), next(2, 10)])
    expect(marked(c, at(5))).toBeNull()
    expect(marked(c, at(11))!.messages[0]!.readAt).toBe(at(10))
  })

  it('an old mark on the card keeps saying what it said of the other answers', () => {
    const c = card(1, [his(1, 1, slot(2, 'The gate is oiled.', { filedAt: at(4) })), his(2, 5, slot(6, 'The rake is back.')), next(3, 6.01), next(4, 20)], { known: { through: tm(1), at: at(5), by: 'agent' } })
    expect(marked(c)!.messages.slice(0, 2).map((m) => m.readAt)).toEqual([at(5), at(20)])
  })
})

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  const reopen = async () => { closeThreadsDb(); _resetThreadsBackendForTesting(onDb); expect(await useThreadsDb()).toBe(onDb) }
  /** A server's start on what is stored. */
  const start = async () => { disarmOldReads(); await reopen(); armOldReads() }
  beforeEach(async () => {
    // The files the last case still had to write out go first: one of them in the making would fail the next home's move to the database.
    disarmOldReads(); await flushThreadsExports(); closeThreadsDb(); setThreadsOn(true)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    for (const n of [N, AWAY]) await fsp.writeFile(path.join(dir, `${n}.json`), JSON.stringify({ version: 1, taskId: n, threads: n === N ? cards() : [{ ...cards()[0], id: th(99) }] }))
    await reopen()
  })

  it('the first read after a start gives every card with its marks, so does a write at the same moment, and nothing else of any card moves', async () => {
    // The failure this is for: with no start, each of these is unread again.
    expect((await readThreads(N)).threads.filter((t) => unread(t).length).length).toBeGreaterThan(15)
    await start()
    const [read, , again] = await Promise.all([readThreads(N), patchThread(N, th(11), { title: 'Beds by the wall' }, `task:${N}`), readThreads(N)])
    for (const f of [read, again]) expect(f.threads.map((t) => [t.id, unread(t)])).toEqual(want().map((c) => [c.id, unread(readOne(JSON.parse(JSON.stringify(c))))]))
    const now = Object.fromEntries((await stored()).map((t) => [t.id, plain(t)]))
    for (const c of want().map(plain).filter((x) => [1, 3, 4, 16, 22].map(th).includes(x.id))) expect([now[c.id]!.messages.map((m: Raw) => m.readAt), now[c.id]!.entriesRead], c.id).toEqual([c.messages.map((m: Raw) => m.readAt), c.entriesRead])
  })

  it('with nobody asking, every node is done after the start; a second start does nothing, and his chat words since read nothing', async () => {
    const away = await stored(AWAY)
    await start()
    await giveOldReadsEverywhere()
    expect((await state()).left).toEqual([])
    const done = [await stored(), await stored(AWAY)]
    expect(done[0]!.map(plain)).toEqual(want().map(plain))
    expect(done[1]![0]!.messages[0].readAt).toBe(at(10))
    expect({ ...done[1]![0], messages: null }).toEqual({ ...away[0], messages: null })
    // What readers are given after it is what a new process reads.
    const kept = JSON.stringify((await readThreads(N)).threads)
    await reopen()
    expect(JSON.stringify((await readThreads(N)).threads)).toBe(kept)
    const q = await fileThreadMessage(N, { text: 'And the hedge by the road?', via: 'chat', at: new Date(Date.now() - 600_000).toISOString() })
    const { setThreadAnswers } = await import('../../../src/core/org/threads-store.js')
    await setThreadAnswers(N, new Map([[q.message.id, { text: 'Cut.', at: new Date(Date.now() - 500_000).toISOString() }]]))
    await fileThreadMessage(N, { text: 'Which tools do you need for it?', via: 'chat', threadId: q.thread.id, at: new Date().toISOString() })
    const before = [await fsp.readFile(stateFile(), 'utf8'), await stored(), await stored(AWAY)]
    await start()
    await giveOldReadsEverywhere()
    expect([await fsp.readFile(stateFile(), 'utf8'), await stored(), await stored(AWAY)]).toEqual(before)
    expect(unread((await readThreads(N)).threads.find((t) => t.id === q.thread.id)!)).toEqual([q.message.id])
  })

  it('cut short after one of two nodes, the next start does the other, and leaves what he wrote since to the records', async () => {
    await start()
    await readThreads(N)
    const { since, left } = await state()
    expect(left.sort()).toEqual([N, AWAY])
    const done = await stored()
    // The process is gone here. Words since, on the node that was done, before the next start.
    await start()
    await giveOldReadsEverywhere()
    expect(await state()).toEqual({ since, left: [] })
    expect([await stored(), (await stored(AWAY))[0]!.messages[0].readAt]).toEqual([done, at(10)])
  })

  it('a folder that cannot be listed is not one with no nodes: the change stays to do, and the next start makes it by the time of the first', async () => {
    const was = await stored(), dir = path.join(WALNUT_HOME, 'org', 'threads'), full = () => Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
    const list = fsp.readdir, spy = vi.spyOn(fsp, 'readdir').mockImplementation(((p: string, ...a: never[]) => (String(p) === dir ? Promise.reject(full()) : list(p, ...a))) as never)
    try {
      disarmOldReads(); armOldReads()
      expect((await readThreads(N)).threads).toHaveLength(was.length)
      await giveOldReadsEverywhere()
    } finally { spy.mockRestore() }
    const { since, left } = await state()
    expect([typeof since, left, await stored()]).toEqual(['string', undefined, was])
    await start()
    await giveOldReadsEverywhere()
    expect([await state(), (await stored()).map(plain)]).toEqual([{ since, left: [] }, want().map(plain)])
  })

  it.runIf(onDb)('a thread written to after it was made ready and before its marks are stored keeps both', async () => {
    const ids = (await readThreads(N)).threads.map((t) => t.id)
    const both = (t: OrgThread) => ({ ...t, title: `${t.title} (marked)` })
    let other: Promise<boolean> | undefined
    const put = (t: OrgThread) => {
      // The first thread is ready: a write of the same one starts now, and is stored in the turn before the marks are.
      other ??= dbMutateThreads(N, (f) => ({ ...f, threads: f.threads.map((x) => (x.id === ids[0] ? { ...x, tldr: 'Written meanwhile' } : x)) }), () => true)
      return both(t)
    }
    expect(await dbPutOnThreads(N, ids, put, () => true)).toBe(true)
    expect(await other).toBe(true)
    await reopen()
    const now = (await readThreads(N)).threads
    expect(now.every((t) => t.title.endsWith(' (marked)'))).toBe(true)
    expect(now.find((t) => t.id === ids[0])).toMatchObject({ tldr: 'Written meanwhile' })
  })

  it.skipIf(onDb)('a file that cannot be read is not one with no cards: its node stays to do', async () => {
    const file = path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), read = fsp.readFile
    await start()
    const spy = vi.spyOn(fsp, 'readFile').mockImplementation(((p: string, ...a: never[]) => (String(p) === file ? Promise.reject(Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })) : read(p, ...a))) as never)
    try { await giveOldReadsEverywhere() } finally { spy.mockRestore() }
    expect((await state()).left).toEqual([N])
    await start()
    await giveOldReadsEverywhere()
    expect([(await state()).left, (await stored()).map(plain)]).toEqual([[], want().map(plain)])
  })

  it('with Threads off nothing is written, and turned on later the cards get their marks', async () => {
    const was = await stored()
    setThreadsOn(false)
    await start()
    await readThreads(N)
    await giveOldReadsEverywhere()
    expect(await stored()).toEqual(was)
    await expect(fsp.stat(stateFile())).rejects.toThrow()
    setThreadsOn(true)
    expect(unread((await readThreads(N)).threads.find((t) => t.id === th(1))!)).toEqual([])
  })
})

/** A step of its own that changes every card, kept in the file of the real one. */
const stepOver = (): NodeStep => overNodes({ keptIn: 'org/threads-old-reads.json', what: 'changed', changeOf: () => (t) => t })

it('a node that fails stays as it is, holds nobody up, and is tried again at the next start; one made later is in no list', async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }); setThreadsOn(true)
  let full = true
  const step = stepOver()
  const wrote: string[] = [], t = readOne(JSON.parse(JSON.stringify(card(1, [his(1, 1, { ...slot(2, 'The gate is oiled.'), ...said(1, 2, 'The gate is oiled.', { acted: { at: at(3), how: 'ack', by: 'human' } }) }), next(2, 10)]))))
  const store: StepStore = { nodes: async () => [N, AWAY], read: async () => [t], write: async (n) => { if (full && n === N) throw new Error('no space'); wrote.push(n) } }
  armOldReads()
  await Promise.all([step.given(N, store), step.given(N, store), step.given('bed-new', store)])
  await step.all(store)
  expect([wrote, (await state()).left]).toEqual([[AWAY], [N]])
  full = false
  armOldReads()
  await step.all(store)
  expect([wrote, (await state()).left, step.given(N, store)]).toEqual([[AWAY, N], [], undefined])
})

describe('many nodes at once', () => {
  let step = stepOver()
  const names = (n: number) => Array.from({ length: n }, (_, i) => `bed-n${i}`)
  beforeEach(async () => { disarmOldReads(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }); setThreadsOn(true); step = stepOver() })

  it('their changes run one after another, each in a turn of the loop of its own', async () => {
    let turn = 0, on = true, running = 0, most = 0
    const tick = () => { turn++; if (on) setImmediate(tick) }, turns: number[] = [], nodes = names(16), t = readOne(card(1, [his(1, 1, slot(2, 'The gate is oiled.')), next(2, 10)]))
    const store: StepStore = { nodes: async () => nodes, read: async () => { most = Math.max(most, ++running); turns.push(turn); return [t] }, write: async () => { running-- } }
    setImmediate(tick)
    armOldReads()
    try { await Promise.all(nodes.map((n) => step.given(n, store))) } finally { on = false }
    expect([most, turns.length, new Set(turns).size]).toEqual([1, 16, 16])
  })

  it('every one asked for before the server goes through them: that all are done is kept', async () => {
    const nodes = names(3), store: StepStore = { nodes: async () => nodes, read: async () => [], write: async () => {} }
    armOldReads()
    await Promise.all(nodes.map((n) => step.given(n, store)))
    expect((await state()).left).toEqual(nodes)
    await step.all(store)
    expect([(await state()).left, step.given(nodes[0]!, store)]).toEqual([[], undefined])
  })

  it('one somebody asks for has only the change under way before it', async () => {
    const order: string[] = [], nodes = names(4)
    let go = () => {}, begun = () => {}
    const gate = new Promise<void>((ok) => { go = ok }), first = new Promise<void>((ok) => { begun = ok })
    const store: StepStore = { nodes: async () => nodes, read: async (n) => { order.push(n); if (n === nodes[0]) { begun(); await gate } return [] }, write: async () => {} }
    armOldReads()
    const all = step.all(store)
    await first
    const asked = [step.given(nodes[3]!, store), step.given(nodes[2]!, store)]
    // Both are in line by now: the list of nodes was read long before.
    await new Promise((ok) => setImmediate(ok))
    go()
    await Promise.all([all, ...asked])
    expect(order).toEqual([0, 3, 2, 1].map((i) => nodes[i]))
  })
})

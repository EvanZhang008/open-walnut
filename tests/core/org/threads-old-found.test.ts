/**
 * A closed card past its week is in no list and still his to find: a call that names it by its id reads it, and a write
 * by its id lands on it, on the files and on the database (src/core/org/threads-named.ts). One reopened is an open card.
 * One written on and left closed is in sight again for a week, so nothing written on it goes unseen. Every other read,
 * and the number of cards it gives, is what it was.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-old-found'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb, threadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _forgetThreadsSyncForTesting, _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import { namingScope, namingThreads, threadsNamed } from '../../../src/core/org/threads-named.js'
import { findThreadHolder } from '../../../src/core/org/thread-holder-find.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { turnEndedWith } from '../../../src/core/org/reply-card.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { threadsNamedByRequest } from '../../../src/web/routes/threads-named-by-request.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _setRacyMsForTest } from '../../../src/utils/json-kept.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const ago = (days: number) => new Date(Date.now() - days * 24 * 3600_000).toISOString()
const OPEN = 'th-0000000000a1', OLD = 'th-0000000000a2', OTHER = 'th-0000000000a3', WAS = 'th-0000000000a4'
const card = (id: string, closedDays?: number, more: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Bed ${id.slice(-2)}`, titled: true, state: closedDays ? 'answered' : 'working', createdAt: ago(40), updatedAt: ago(closedDays ?? 39), by: 'human',
  messages: [{ id: `tm-${id.slice(3)}`, at: ago(40), text: `Which mulch for ${id.slice(-2)}?`, via: 'chat', answer: { text: 'Straw.', at: ago(39) }, readAt: ago(38) }],
  ...(closedDays ? { closed: { how: 'acked', at: ago(closedDays), by: 'human' } } : {}), ...more,
} as OrgThread)

describe.each([['the threads files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  // A node of its own for each test: what a turn's end still does after its test never meets the next test's file.
  let round = 0, NODE = '', file = ''
  const seen = async () => (await store.readThreads(NODE)).threads.map((t) => t.id)
  const stored = async (id: string) => ((await store.storedThreads(NODE)).stored as ThreadsFile).threads.find((t) => t.id === id)!
  /** Without what an ordinary write gives a card that has none: the numbers, the Requests' records, and which message its words are. */
  const unnumbered = async (id: string) => { const { tno: _t, nextN: _n, reqs: _r, ...t } = await stored(id) as OrgThread & { tno?: number; nextN?: number; reqs?: unknown }; return { ...t, messages: t.messages.map(({ id: m, text, answer, readAt }) => { const { whichMessage: _w, ...a } = answer ?? {}; return { m, text, answer: a, readAt } }) } }
  const named = <T,>(fn: () => Promise<T>, ids = [OLD]) => namingThreads(ids, fn)

  beforeEach(async () => {
    NODE = `vp-find-${onDb ? 'db' : 'json'}-${++round}`
    file = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
    closeThreadsDb()
    _forgetThreadsSyncForTesting()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.dirname(file), { recursive: true })
    _setThreadsExportEveryForTesting(0)
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: NODE, threads: [card(OPEN), card(OLD, 20, { was: [WAS] }), card(OTHER, 30, { closed: { how: 'acked', at: ago(30), by: `task:${NODE}`, why: 'The bed is done.' } }),
      { ...card(WAS, 20), messages: [], mergedInto: { id: OLD, title: 'Bed a2', at: ago(20), by: 'human' } } as OrgThread] }))
    expect(await useThreadsDb()).toBe(onDb)
  })
  afterAll(async () => {
    _resetThreadsBackendForTesting(undefined)
    _setThreadsExportEveryForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('a read that names it has it whole, every other read has not, and each gets one object for one version', async () => {
    expect(await seen()).toEqual([OPEN])
    _setRacyMsForTest(0) // A file written a moment ago is kept too.
    const it1 = await named(() => store.readThreads(NODE)), it2 = await named(() => store.readThreads(NODE))
    expect(it1.threads.map((t) => t.id)).toEqual([OPEN, OLD])
    expect(it1.threads[1]!.messages[0]!.text).toBe('Which mulch for a2?')
    expect(it2).toBe(it1)
    _setRacyMsForTest(null)
    expect(await named(() => store.readThreads(NODE), [WAS]).then((f) => f.threads.map((t) => t.id).sort())).toEqual([OPEN, OLD, WAS])
    expect(await seen()).toEqual([OPEN])
  })

  it('where it lives is found by its id, and by that of a card merged into it', async () => {
    expect((await findThreadHolder(OLD))?.node).toBe(NODE)
    expect((await findThreadHolder(WAS))?.node).toBe(NODE)
    expect(await findThreadHolder('th-0000000000ff')).toBeNull()
  })

  it('reopened it is an ordinary open card, with all it held', async () => {
    await named(() => store.patchThread(NODE, OLD, { reopen: true }, 'human'))
    expect(await seen()).toContain(OLD)
    const now = (await store.readThreads(NODE)).threads.find((t) => t.id === OLD)!
    expect([now.closed, now.messages.map((m) => m.id)]).toEqual([undefined, ['tm-0000000000a2']])
    expect((await stored(OTHER)).closed).toBeTruthy()
  })

  it('written on and left closed it is in sight for a week, its close its own', async () => {
    const was = (await stored(OLD)).closed!.at
    // A new title alone is no news on it.
    await named(() => store.patchThread(NODE, OLD, { title: 'Bed by the wall' }, 'human'))
    expect([await seen(), (await stored(OLD)).title]).toEqual([[OPEN], 'Bed by the wall'])
    await named(() => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === OLD ? { ...t, reply: 'Bark does as well.', replyAt: ago(0), updatedAt: ago(0) } as OrgThread : t)) }, out: null })))
    expect(await seen()).toContain(OLD)
    expect((await stored(OLD)).closed!.at).toBe(was)
  })

  it('his close of it once more, its line of where it stands and a read mark leave it where it is', async () => {
    const was = (await stored(OLD)).closed
    await named(() => store.patchThread(NODE, OLD, { close: 'acked' }, 'human'))
    await named(() => store.patchThread(NODE, OLD, { latest: 'Straw is on.' } as never, `task:${NODE}`))
    expect(await seen()).toEqual([OPEN])
    expect((await stored(OLD)).closed).toEqual(was)
  })

  it("a card line of a turn that names it puts its words there, and it is in his list again", async () => {
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
    setRequestResponse(true)
    try {
      const reply = `<walnut-card open="${OTHER}"/>\nStraw, five centimetres deep.\n<walnut-card thread="${OTHER}" needs="you" ask="Straw or bark?" options="Straw; Bark" kind="user_own" why="The bed is his own to choose for" latest="Bed a3: two kinds left"/>`
      await turnEndedWith({ task: { id: NODE, title: 'Beds', threads_on: true } as never, sessionId: `sid-${NODE}`, reply, replies: [reply] })
      await vi.waitFor(async () => expect(await seen()).toContain(OTHER), { timeout: 10_000 })
      const t = await stored(OTHER)
      expect([t.closed, t.ask]).toEqual([undefined, 'Straw or bark?'])
      expect(JSON.stringify(t)).toContain('Straw, five centimetres deep.')
      expect(t.messages[0]!.text).toBe('Which mulch for a3?')
    } finally { setRequestResponse(false); await updateConfig({ experimental: {} } as never) }
  })

  it('his message filed on it, and a new reply of an agent, bring it to his list', async () => {
    await named(() => store.fileThreadMessage(NODE, { text: 'And for the spring?', via: 'follow-up', threadId: OLD, at: new Date().toISOString() }))
    expect(await seen()).toContain(OLD)
    await named(() => store.patchThread(NODE, OTHER, { state: 'answered', reply: 'Bark from April on.' } as never, `task:${NODE}`), [OTHER])
    expect(await seen()).toContain(OTHER)
    const t = (await store.readThreads(NODE)).threads.find((x) => x.id === OTHER)!
    expect(t.reply).toBe('Bark from April on.')
  })

  it('a write that names it and changes another card leaves it as it was, out of sight', async () => {
    const was = JSON.stringify(await unnumbered(OLD))
    await named(() => store.patchThread(NODE, OPEN, { title: 'Bed by the gate' }, 'human'))
    expect(await seen()).toEqual([OPEN])
    expect(JSON.stringify(await unnumbered(OLD))).toBe(was)
    // One that changes nothing writes nothing.
    await named(() => store.writeThreadsFor(NODE, (cur) => ({ file: cur, out: null })))
    expect(JSON.stringify(await unnumbered(OLD))).toBe(was)
    expect(await seen()).toEqual([OPEN])
  })

  it('another card is not merged into it while it is closed, as into any closed card', async () => {
    await expect(named(() => store.mergeThread(NODE, OPEN, OLD, 'human'))).rejects.toMatchObject({ code: 'thread_closed' })
    expect(await seen()).toEqual([OPEN])
  })

  it('a card hung under it holds it in sight', async () => {
    await store.writeThreadsFor(NODE, (cur) => ({ file: cur, out: null }))
    await named(() => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === OPEN ? { ...t, branchOf: { id: OLD, by: 'human', at: ago(0), via: 'moved' as const } } : t)) }, out: null })))
    expect(await seen()).toEqual(expect.arrayContaining([OPEN, OLD]))
  })
})

it('the cards named that no card here is, all of them at once, are looked for in an index: no body is read for them', async () => {
  closeThreadsDb()
  _forgetThreadsSyncForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  const node = 'vp-find-index', file = path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`)
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: node, threads: [card(OPEN), card(OLD, 20, { was: [WAS] }), card(OTHER, 30)] }))
  _resetThreadsBackendForTesting(true)
  expect(await useThreadsDb()).toBe(true)
  await store.readThreads(node)
  // One row that holds a word where the list is breaks no look beside it.
  threadsDb().prepare("UPDATE threads SET body = json_set(body, '$.was', 'a word') WHERE id = ?").run(OTHER)
  const db = threadsDb(), asked: string[] = [], real = Object.getPrototypeOf(db).prepare as typeof db.prepare
  const spy = vi.spyOn(db, 'prepare').mockImplementation(function (sql: string) { asked.push(sql); return real.call(db, sql) } as never)
  const ids = Array.from({ length: 12 }, (_, i) => `th-00000000f${i.toString(16).padStart(3, '0')}`)
  let got: string[] = []
  try { got = (await namingThreads([...ids, WAS], () => store.readThreads(node))).threads.map((t) => t.id) } finally { spy.mockRestore() }
  expect(got).toEqual([OPEN, OLD])
  const looks = asked.filter((sql) => /body/.test(sql.split(/\bWHERE\b/)[1] ?? ''))
  expect(looks).toHaveLength(1)
  const plan = real.call(db, `EXPLAIN QUERY PLAN ${looks[0]}`).all(node, Date.now()) as Array<{ detail: string }>
  expect(plan.map((p) => p.detail).join()).toContain('USING COVERING INDEX threads_was')
})

it('a name holds only while its call runs', async () => {
  const scope = namingScope([OLD])!
  await scope.run(async () => { expect([...threadsNamed()]).toEqual([OLD]); scope.end(); expect(threadsNamed().size).toBe(0) })
  expect(namingScope(['not-an-id'])).toBeNull()
})

it('a request names the cards its path, query and body hold, until its work is over, also when the caller hung up', async () => {
  const res = new EventEmitter(), req = { path: `/org/threads/${OLD}/move`, query: { also: `${OTHER},x` }, body: { into: WAS, words: `about ${OPEN}` } }
  const go = Promise.withResolvers<void>(), names = Promise.withResolvers<Array<string[]>>()
  threadsNamedByRequest(req as never, res as never, () => { const before = [...threadsNamed()].sort(); void go.promise.then(() => names.resolve([before, [...threadsNamed()].sort()])) })
  res.emit('close')
  go.resolve()
  expect(await names.promise).toEqual([[OLD, OTHER, WAS], [OLD, OTHER, WAS]])
})

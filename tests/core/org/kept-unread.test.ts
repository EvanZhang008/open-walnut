/**
 * One private task whose threads cannot be read stops no other work (src/core/org/thread-kept-read.ts kindsNow): its
 * last read stands in for the threads it knows, and a thread it cannot place is shown as a kept one is, its id and one
 * sentence (uncheckedWords), read right before or never; nothing is refused, so a write that was stored never answers
 * "try again"; a task's own record, the reader's own threads and ids alone go out as before; mended, it reads as before. Logged once per task, not per call. On both stores, the threads read through the store's own door. Made-up garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-unread'))

const T = vi.hoisted(() => ({ P: 'mrose0bd-0001', Q: '', L: 'mfence00-0002', broken: new Set<string>() }))
// The org part: P keeps its threads from L, and Q, a task each case that needs one makes new (none read it before). The store's own read, with a failure put in for the database.
vi.mock('../../../src/core/org/org-store.js', async (orig) => ({ ...(await orig<object>()), orgTaskView: async () => [{ id: T.P }, { id: T.L }, ...(T.Q ? [{ id: T.Q }] : [])] }))
vi.mock('../../../src/core/org/thread-popup.js', async (orig) => ({ ...(await orig<object>()), keptFromViewer: async () => (owner: string) => owner === T.P || owner === T.Q }))
vi.mock('../../../src/core/org/threads-store.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/org/threads-store.js')>()
  return { ...m, readThreads: async (n: string) => { if (T.broken.has(n)) throw new Error('the disk did not answer'); return m.readThreads(n) } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { readThreads } from '../../../src/core/org/threads-store.js'
import { keptHitsWords, keptIndexFor, keptListWords, keptOut, uncheckedWords } from '../../../src/core/org/thread-kept-read.js'
import { log } from '../../../src/logging/index.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const { P, L } = T
const TH = { P: 'th-aaaaaaaaaaa1', Q: 'th-aaaaaaaaaaa2', L: 'th-bbbbbbbbbbb1' }
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const at = new Date(Date.now() - 3_600_000).toISOString()
const card = (id: string, node: string, title: string) => ({ id, title, titled: true, state: 'wip', by: `task:${node}`, createdAt: at, updatedAt: at, messages: [{ id: `tm-${id.slice(3)}`, at, text: `${title}, by the gate.` }] })
const file = (node: string) => path.join(dir, `${node}.json`)
const put = (node: string, id: string, title: string) => fsp.writeFile(file(node), JSON.stringify({ version: 1, taskId: node, threads: [card(id, node, title)] }))

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  /** The threads of `node` cannot be read: a corrupt file, or on the database a read that fails. */
  const breakIt = async (node: string) => { if (onDb) T.broken.add(node); else await fsp.writeFile(file(node), '{"threads": [') }
  const mend = async (node: string, id: string, title: string) => { T.broken.delete(node); await put(node, id, title) }

  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false); T.broken.clear(); T.Q = ''
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await put(P, TH.P, 'Lid over the pond'); await put(L, TH.L, 'Fence posts')
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(P); await readThreads(L) }
  })

  it('after a good read, the last read stands in while they cannot be read, logged once, and mended reads again', async () => {
    const warn = vi.spyOn(log.task, 'warn'), info = vi.spyOn(log.task, 'info')
    expect((await keptIndexFor(L))!.threads.has(TH.P)).toBe(true)
    await breakIt(P)
    for (let i = 0; i < 3; i++) {
      const ix = (await keptIndexFor(L))!
      expect([ix.threads.has(TH.P), [...ix.unread!]]).toEqual([true, [P]])
      expect(keptOut({ id: TH.P, title: 'Lid over the pond' }, ix)).toEqual({ id: TH.P, kept_private: expect.any(String) })
      // A thread opened after that read: shown as kept, not passed.
      expect(keptOut({ id: 'th-aaaaaaaaaaa9', title: 'Heron at dawn' }, ix)).toEqual({ id: 'th-aaaaaaaaaaa9', kept_private: uncheckedWords('th-aaaaaaaaaaa9') })
    }
    const said = warn.mock.calls.filter(([m]) => String(m).startsWith('private threads'))
    expect(said).toHaveLength(1)
    expect(said[0]![1]).toMatchObject({ taskId: P, lastRead: true })
    await mend(P, 'th-aaaaaaaaaaa3', 'Slate for the lid')
    const ix = (await keptIndexFor(L))!
    expect([ix.threads.has('th-aaaaaaaaaaa3'), ix.unread]).toEqual([true, undefined])
    expect(info.mock.calls.some(([m, f]) => String(m).startsWith('private threads') && (f as { taskId: string }).taskId === P)).toBe(true)
    warn.mockRestore(); info.mockRestore()
  })

  it('never read right since the start: a thread it cannot place is its id and one sentence, and mended it reads again', async () => {
    const Q = T.Q = onDb ? 'mpond00e-0004' : 'mpond00e-0003'
    await put(Q, TH.Q, 'Frogs at night')
    await breakIt(Q)
    const warn = vi.spyOn(log.task, 'warn')
    const ix = (await keptIndexFor(L))!
    expect([...(ix.unread ?? [])]).toEqual([Q])
    expect(warn.mock.calls.find(([m]) => String(m).startsWith('private threads'))?.[1]).toMatchObject({ taskId: Q, lastRead: false })
    warn.mockRestore()
    // A thread nobody can place, with words: its id and the sentence; a search hit on it is left out; a map by its id the same.
    const unsure = uncheckedWords(TH.Q)
    expect(keptOut({ threads: [{ id: TH.Q, title: 'Frogs at night' }, { id: TH.L, title: 'Fence posts' }] }, ix)).toEqual({ threads: [{ id: TH.Q, kept_private: unsure }, { id: TH.L, title: 'Fence posts' }] })
    expect(keptOut({ results: [{ type: 'thread', title: 'Frogs', thread: { node: Q, threadId: TH.Q } }] }, ix)).toEqual({ results: [], kept_private: keptHitsWords(1) })
    expect(keptOut({ states: { [TH.Q]: { title: 'Frogs at night' } }, said: { [TH.Q]: 'Frogs at night' } }, ix)).toEqual({ states: { [TH.Q]: { id: TH.Q, kept_private: unsure } }, said: { [TH.Q]: unsure } })
    // What goes out: Q's own record without its threads' words, L's own thread, ids alone, a kept thread read right.
    const task = { id: Q, title: 'Pond', phase: 'IN_PROGRESS', user_status: { state: 'needs', ask: 'Frogs or fish?' } }
    expect(keptOut({ task }, ix)).toEqual({ task: { id: Q, title: 'Pond', phase: 'IN_PROGRESS', user_status: { state: 'needs' }, kept_private: keptListWords(Q) } })
    expect(keptOut({ thread: { id: TH.L, title: 'Fence posts' } }, ix)).toEqual({ thread: { id: TH.L, title: 'Fence posts' } })
    expect(keptOut({ moved: { thread: TH.Q, task: Q } }, ix)).toEqual({ moved: { thread: TH.Q, task: Q } })
    expect(keptOut({ id: TH.P, title: 'Lid' }, ix)).toEqual({ id: TH.P, kept_private: expect.any(String) })
    await mend(Q, TH.Q, 'Frogs at night')
    const again = (await keptIndexFor(L))!
    expect([again.unread, again.threads.has(TH.Q)]).toEqual([undefined, true])
  })
})

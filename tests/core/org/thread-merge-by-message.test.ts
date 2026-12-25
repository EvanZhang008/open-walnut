/**
 * Two threads made one keep what he did with each message (2026-12-24): the word, the key and the group go by his act on
 * each reply (thread-status5.ts), and a merge moves the replies with their acts. Through the store, then the page's own
 * functions. Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-by-message'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { requestPage as page, requestSwitches as switches } from '../../helpers/request-page'

const PEAS = 'The peas are sown in the north bed.'
const BEANS = 'The beans climb by the garden wall.'
let NODE = 'node-garden'
let n = 0

beforeAll(() => switches(true))
afterAll(async () => {
  switches(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})
beforeEach(() => { NODE = `node-garden-${++n}`; _resetThreadsBackendForTesting(false) })

const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
/** A card the task opened itself, its words the first post. */
const opened = (text: string, state: 'answered' | 'working' = 'answered') => store.openNodeThread(NODE, { title: text.slice(4, 14), text, from: 'node', state }, 'task:garden').then((t) => t.id)
const press = async (id: string, ack: { id: string; at: string }) => { await store.patchThread(NODE, id, { ack_answers: [ack] }, 'human') }

describe('two threads made one', () => {
  it('two cards the task opened itself: his Acknowledge on one reads that one alone', async () => {
    for (const [first, then] of [[PEAS, BEANS], [BEANS, PEAS]] as const) {
      NODE = `node-garden-${++n}`
      const from = await opened(PEAS), into = await opened(BEANS)
      await store.mergeThread(NODE, from, into, 'human')
      const before = page(await read(into))
      expect(before).toMatchObject({ listed: true, group: 'Needs you', head: 'Needs you' })
      for (const words of [PEAS, BEANS]) expect(before.boxOf(words), words).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
      await press(into, before.boxOf(first).key!)
      const after = page(await read(into))
      expect(after, first).toMatchObject({ listed: true, group: 'Needs you', head: 'Needs you' })
      expect(after.boxOf(first)).toMatchObject({ word: 'Acknowledged', key: null })
      expect(after.boxOf(then)).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
    }
  })

  it('a card he read at its summary alone, made part of another, stays read', async () => {
    const q = await store.fileThreadMessage(NODE, { text: 'Are the peas in?', via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })
    await store.patchThread(NODE, q.thread.id, { reply: PEAS, state: 'working' }, 'task:garden')
    const was = await read(q.thread.id)
    await press(q.thread.id, { id: 'description', at: was.replyAt! })
    expect(page(await read(q.thread.id)).listed).toBe(false)
    const into = await opened(BEANS)
    await store.mergeThread(NODE, q.thread.id, into, 'human')
    const p = page(await read(into))
    expect(p.boxOf(PEAS)).toMatchObject({ key: null })
    expect(p.boxOf(BEANS)).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
    await press(into, p.boxOf(BEANS).key!)
    expect(page(await read(into))).toMatchObject({ listed: false })
  })

  it('a card whose first post he has not read, made part of a card at work: Needs you, and that post in view with its key', async () => {
    const into = await opened(BEANS, 'working')
    await press(into, page(await read(into)).boxOf(BEANS).key!)
    await store.fileThreadMessage(NODE, { text: 'Can you tie them up?', via: 'chat', at: new Date().toISOString(), threadId: into })
    expect(page(await read(into)).head).toBe('WIP')
    const from = await opened(PEAS)
    await store.mergeThread(NODE, from, into, 'human')
    const p = page(await read(into))
    expect(p).toMatchObject({ listed: true, group: 'Needs you', head: 'Needs you' })
    expect(p.boxOf(PEAS)).toMatchObject({ open: true, word: 'Needs you', key: expect.anything() })
  })
})

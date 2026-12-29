/**
 * A merge always has its one message on the kept card, whatever becomes of the words about what it leaves open
 * (src/core/org/thread-merge-left.ts noteLeft): written, they take its place; refused, it stays and the session is told
 * to write them itself. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { storedThreads } from '../../helpers/numbered-threads.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-left-refused'))
const refuse = vi.hoisted(() => ({ next: false }))
vi.mock('../../../src/core/org/turn-wrote.js', async (original) => {
  const real = await original<typeof import('../../../src/core/org/turn-wrote.js')>()
  const writtenByTurn: typeof real.writtenByTurn = (door, write) => { if (refuse.next) throw new Error('the card is held'); return real.writtenByTurn(door, write) }
  return { ...real, writtenByTurn }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { noteLeft } from '../../../src/core/org/thread-merge-left.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NODE = 'node-garden-left', FROM = 'th-00000000cf01', INTO = 'th-00000000cf02'
const AT = '2026-12-20T08:00:00.000Z', BY = `task:${NODE}` as const, LINE = `Merged in: [Bean poles](thread:${FROM})`
const FILE = path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`)
const card = (id: string, title: string, m: string, says = `The ${title.toLowerCase()} stand.`) => ({
  id, title, titled: true, state: 'answered', createdAt: AT, updatedAt: AT,
  messages: [{ id: m, at: AT, text: `How are the ${title.toLowerCase()}?`, via: 'chat', readsNothing: true, answer: { text: says, at: '2026-12-20T08:05:00.000Z' } }],
}) as unknown as OrgThread
/** The merge's messages on the kept card: its words, and how it was read. */
const said = (t: OrgThread) => t.messages.flatMap((m) => (m as { replies?: ThreadReply[] }).replies ?? []).filter((r) => r.mergeOf).map((r) => [r.text, r.acted?.how])

describe.each([['files', false], ['the database', true]] as const)('the words of what a merge leaves open, on %s', (_name, onDb) => {
  beforeEach(async () => {
    refuse.next = false
    closeThreadsDb()
    _resetThreadsBackendForTesting(onDb)
    _forgetNumberMarks()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { threads_reply_is_card: true } })
    await fsp.writeFile(FILE, storedThreads({ version: 1, taskId: NODE, threads: [card(FROM, 'Bean poles', 'tm-0000000000a1'), card(INTO, 'Pea nets', 'tm-0000000000b1')] }))
  })
  afterAll(async () => {
    closeThreadsDb()
    _resetThreadsBackendForTesting(undefined)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })
  const kept = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === INTO)!
  const left = () => noteLeft({ node: NODE, into: INTO, from: { id: FROM, title: 'Bean poles' }, left: 'Two poles are still to buy.', by: BY })

  it('refused: the message the merge wrote stays, and the session is told what is not on the card', async () => {
    await store.mergeThread(NODE, FROM, INTO, BY, {})
    refuse.next = true
    expect((await left()).unsaid).toContain('Two poles are still to buy.')
    expect(said(await kept())).toEqual([[LINE, 'done']])
  })

  it('written: they are the merge\'s one message, unread, and its Undo leaves none', async () => {
    await store.mergeThread(NODE, FROM, INTO, BY, {})
    expect((await left()).unsaid).toBeUndefined()
    expect(said(await kept())).toEqual([[`Two poles are still to buy.\n\n${LINE}`, undefined]])
    await splitBack(NODE, INTO, FROM, 'human')
    const back = await kept()
    expect(said(back)).toEqual([])
    expect(JSON.stringify(back)).not.toContain('Merged in:')
  })

  it('one reply the two cards both hold, not read: the merge has its Undo, and each card holds it unread again', async () => {
    const answers = async () => (await store.readThreads(NODE)).threads.filter((t) => !t.mergedInto).map((t) => [t.id, t.messages.map((m) => [m.answer?.text, m.answer?.at, m.readAt])])
    await fsp.writeFile(FILE, storedThreads({ version: 1, taskId: NODE, threads: [card(FROM, 'Bean poles', 'tm-0000000000a1', 'All of it stands.'), card(INTO, 'Pea nets', 'tm-0000000000b1', 'All of it stands.')] }))
    const before = await answers()
    await store.mergeThread(NODE, FROM, INTO, BY, {})
    await splitBack(NODE, INTO, FROM, 'human')
    expect(await answers()).toEqual(before)
  })
})

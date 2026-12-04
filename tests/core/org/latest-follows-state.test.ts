/**
 * The latest line follows the state (threads_reply_is_card, review round 1 S3 and 1b;
 * src/core/org/thread-latest-write.ts latestFollowsState, run on every write in threads-store.ts
 * mutateThreads). A move of a thread's state that gives no latest line of its own takes the old one
 * off, at every door: a patch, his message filed in the thread (it turns working), a moved copy
 * meeting what he wrote in the source meanwhile; a write that gives a line with the move keeps it;
 * a write that moves no state keeps it. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-latest-follows-state'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { addMovedMessages, emptyThreads, fileMessage, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { latestFollowsState } from '../../../src/core/org/thread-latest-write.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const LINE = 'Needs you: which wire for the fence'
const replyIsCard = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => replyIsCard(false))

/** A fence thread he asked about, answered, its latest line written at 2. */
function answeredWithLine(): { f: ThreadsFile; id: string; t: OrgThread } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'which wire for the fence?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Welded mesh or chicken wire: you pick.', at: at(1) }]])).file
  const r = updateThread(f, id, { title: 'Orchard fence', state: 'answered', reply: 'Welded mesh or chicken wire: you pick.', latest: LINE }, BY, at(2), undefined, { line: true })
  return { f: r.file, id, t: r.thread }
}
const latestOf = (f: ThreadsFile, id: string) => f.threads.find((x) => x.id === id)!.latest

describe('the rule, at each door of the model', () => {
  it('a patch that moves the state and gives no line: the line goes; one that gives a line, even the same, keeps it', () => {
    replyIsCard(true)
    const { f, id } = answeredWithLine()
    expect(latestOf(latestFollowsState(f, updateThread(f, id, { state: 'working' }, BY, at(5)).file), id)).toBeUndefined()
    expect(latestOf(latestFollowsState(f, updateThread(f, id, { state: 'working', latest: 'Pricing the wire' }, BY, at(5)).file), id)).toBe('Pricing the wire')
    expect(latestOf(latestFollowsState(f, updateThread(f, id, { state: 'working', latest: LINE }, BY, at(5)).file), id)).toBe(LINE)
    // No move of the state: the line stays.
    expect(latestOf(latestFollowsState(f, updateThread(f, id, { title: 'Orchard fence wire' }, 'human', at(5)).file), id)).toBe(LINE)
  })

  it('his follow-up filed in the thread turns it working: the old line goes', () => {
    replyIsCard(true)
    const { f, id } = answeredWithLine()
    const next = fileMessage(f, { text: 'and how high should it be?', via: 'chat', threadId: id, at: at(6) }).file
    expect(next.threads.find((x) => x.id === id)!.state).toBe('working')
    expect(latestOf(latestFollowsState(f, next), id)).toBeUndefined()
  })

  it('a moved copy meeting his words written in the source meanwhile turns working: the old line goes', () => {
    replyIsCard(true)
    const { f, id, t } = answeredWithLine()
    const left: OrgThread = { ...t, messages: [...t.messages, { id: 'tm-00000000f001', text: 'and the gate?', via: 'chat', at: at(7) }] }
    const next = addMovedMessages(f, left, at(8))
    expect(next.threads.find((x) => x.id === id)!.state).toBe('working')
    expect(latestOf(latestFollowsState(f, next), id)).toBeUndefined()
  })

  it('switch off: no thread holds a line, the file comes back as it was', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'which wire?', via: 'chat', at: at(0) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { state: 'answered', reply: 'Welded mesh.' }, BY, at(1)).file
    const next = updateThread(f, id, { state: 'working' }, BY, at(2)).file
    expect(latestFollowsState(f, next)).toBe(next)
  })
})

describe('the store runs it on every write', () => {
  const NODE = 'node-latest-follows-state'
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
  })
  afterAll(async () => { closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('patchThread and his message filed through the store both take the old line off', async () => {
    replyIsCard(true)
    const opened = await store.fileThreadMessage(NODE, { text: 'which wire for the fence?', via: 'chat', at: at(0) })
    const id = opened.thread.id
    await store.patchThread(NODE, id, { title: 'Orchard fence', state: 'answered', reply: 'Welded mesh or chicken wire: you pick.', latest: LINE }, BY)
    expect((await store.readThreads(NODE)).threads.find((x) => x.id === id)!.latest).toBe(LINE)
    // His words after that answer (the store's patch writes at now; a message older than it is filed late: thread-late.ts).
    await store.fileThreadMessage(NODE, { text: 'and how high should it be?', via: 'chat', threadId: id, at: new Date().toISOString() })
    const after = (await store.readThreads(NODE)).threads.find((x) => x.id === id)!
    expect(after.state).toBe('working')
    expect(after.latest).toBeUndefined()
    await store.patchThread(NODE, id, { state: 'answered', reply: 'Two metres, welded mesh.', latest: 'Result: 2 m welded mesh' }, BY)
    await store.patchThread(NODE, id, { state: 'working' }, BY)
    expect((await store.readThreads(NODE)).threads.find((x) => x.id === id)!.latest).toBeUndefined()
  })
})

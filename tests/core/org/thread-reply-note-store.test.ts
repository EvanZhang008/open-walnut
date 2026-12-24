/**
 * A stored reply holds its new words alone, never the card's earlier note under them
 * (src/core/org/thread-requests-replies.ts withoutNote, fileOlder; 2026-12-23), through the store's
 * one write and the writers that compose the note: a task's update over a result he has not read, a
 * decision over one, a status line's words above one, a merge. The older words are on the thread once,
 * with their own time and his read mark; the summary keeps the note for older builds and the phone.
 * Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reply-note'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { withEarlierWhole } from '../../../src/core/org/thread-one-matter.js'
import { descriptionOf, EARLIER_LABEL } from '../../../src/core/org/thread-reply-view.js'

const RESULT = 'The new seal is in the pump and it holds water since this morning.'
const NEWS = 'The hose at the greenhouse leaks at its joint; a washer is on order.'
const ASK = 'The washer is too small. A larger washer, or a new hose for forty?'
let NODE = ''
let n = 0
const by = () => `task:${NODE}` as const
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const replies = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((m) => (m as { replies?: ThreadReply[] } | undefined)?.replies ?? [])
const texts = (t: OrgThread) => replies(t).map((r) => r.text)
const labels = Object.values(EARLIER_LABEL)

/** His question with the node's result, written as the summary. */
async function answered(question = 'How is the pump?', result = RESULT): Promise<string> {
  const { thread } = await store.fileThreadMessage(NODE, { text: question, via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })
  await store.patchThread(NODE, thread.id, { state: 'answered', reply: result }, by())
  return thread.id
}

beforeEach(async () => {
  NODE = `node-note-${++n}`
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  setExperimentConfigReader(async () => ({ experimental: { threads_requests: true, threads_one_matter: true, threads_reply_tag: true, threads_card_check: true } }) as never)
  setThreadsRequests(true)
})
afterAll(async () => {
  setThreadsRequests(false)
  setExperimentConfigReader(undefined as never)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the earlier note never goes into a stored reply', () => {
  it('another task\'s update over a result he has not read', async () => {
    const id = await answered()
    const before = replies(await read(id))[0]!
    await store.patchThread(NODE, id, { state: 'answered', reply: NEWS }, 'task:node-shed')
    const t = await read(id)
    expect(t.reply).toBe(`${NEWS}\n\n${EARLIER_LABEL.en} ${RESULT}`)
    expect(texts(t)).toEqual([RESULT, NEWS])
    expect(replies(t)[0]).toMatchObject({ at: before.at, name: before.name })
    expect(replies(t).map((r) => !!r.acted)).toEqual([false, false])
  })

  it('a decision asked over a result he has not read', async () => {
    const id = await answered()
    await store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: `${ASK}\n\n${EARLIER_LABEL.en} ${RESULT}`, user_kind: 'user_own', user_kind_why: 'It is his own garden.', options: [{ label: 'Larger washer', description: 'I fit it today.', recommended: true }, { label: 'New hose', description: 'I order it today.' }] } as never, by())
    const t = await read(id)
    expect(texts(t)).toEqual([RESULT, ASK])
    expect(replies(t)[1]!.kind).toBe('ask')
  })

  it('a status line\'s words above the whole result', async () => {
    const id = await answered()
    const reply = withEarlierWhole(NEWS, RESULT, 2000)!
    expect(reply).toContain(EARLIER_LABEL.en)
    await store.patchThread(NODE, id, { state: 'answered', reply, words_over: RESULT } as never, by())
    expect(texts(await read(id))).toEqual([RESULT, NEWS])
  })

  it('a merge, then new words above the carried note', async () => {
    const kept = await answered()
    const other = await answered('And the greenhouse?', NEWS)
    await store.mergeThread(NODE, other, kept, by(), {})
    await store.patchThread(NODE, kept, { state: 'answered', reply: 'Both are done: the pump holds and the hose is dry.' }, 'task:node-shed')
    const t = await read(kept)
    expect(texts(t).sort()).toEqual([RESULT, NEWS, 'Both are done: the pump holds and the hose is dry.'].sort())
    for (const x of texts(t)) for (const l of labels) expect(x).not.toContain(l)
  })

  it('older words no reply holds become one before the new, with their time and his read mark', async () => {
    // Written while the switch was off: no reply holds the result yet.
    setThreadsRequests(false)
    for (const seen of [false, true]) {
      const id = await answered(seen ? 'How is the shed?' : 'How is the pump?')
      const at = (await read(id)).replyAt!
      await new Promise((r) => setTimeout(r, 5))
      if (seen) await store.patchThread(NODE, id, { known: 'all' } as never, 'human')
      setThreadsRequests(true)
      await store.patchThread(NODE, id, { state: 'answered', reply: `${NEWS}\n\n${EARLIER_LABEL.zh} ${RESULT}` }, by())
      setThreadsRequests(false)
      const t = await read(id)
      expect(texts(t)).toEqual([RESULT, NEWS])
      expect(replies(t)[0]!.at).toBe(at)
      expect(replies(t).map((r) => !!r.acted)).toEqual([seen, false])
    }
  })

  it('a note whose paragraphs stand in two replies files nothing, and one the card cut short is known the next time', async () => {
    const id = await answered()
    await store.patchThread(NODE, id, { state: 'answered', reply: NEWS }, 'task:node-shed')
    expect(texts(await read(id))).toEqual([RESULT, NEWS])
    await store.patchThread(NODE, id, { state: 'answered', reply: `Both are done.\n\n${EARLIER_LABEL.en} ${RESULT}\n\n${NEWS}` }, by())
    expect(texts(await read(id))).toEqual([RESULT, NEWS, 'Both are done.'])
    // Too short for the first words of a cut to name it: the mark itself does.
    const cut = 'Which wire do we t\u2026'
    await store.patchThread(NODE, id, { state: 'answered', reply: `The wire came.\n\n${EARLIER_LABEL.en} ${cut}` }, by())
    await store.patchThread(NODE, id, { state: 'answered', reply: `The wire is up.\n\n${EARLIER_LABEL.en} ${cut}` }, by())
    expect(texts(await read(id)).filter((x) => x.startsWith('Which wire'))).toEqual([cut])
  })
})

describe('a summary longer than the short field holds keeps its end', () => {
  const LONG = Array.from({ length: 60 }, (_, i) => `Row ${i} of the long bed is weeded and watered today.`).join(' ')
  it('written on a card: the stored reply, the answer under his message and the description hold all of it, the short field its head', async () => {
    const { thread, message } = await store.fileThreadMessage(NODE, { text: 'How is the long bed?', via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })
    await store.patchThread(NODE, thread.id, { state: 'answered', reply: LONG }, by())
    let t = await read(thread.id)
    expect(t.messages.find((m) => m.id === message.id)).toBeDefined()
    expect(texts(t)).toEqual([LONG])
    expect(descriptionOf(t)).toBe(LONG)
    expect(t.reply!.length).toBeLessThanOrEqual(2000)
    // The same words again are no news.
    const at = t.replyAt
    await store.patchThread(NODE, thread.id, { state: 'answered', reply: LONG }, by())
    t = await read(thread.id)
    expect([texts(t), t.replyAt]).toEqual([[LONG], at])
    // A short one after it leaves nothing of the long one in the summary; the reply stays.
    await store.patchThread(NODE, thread.id, { state: 'working', reply: 'Row 60 is next.' }, by())
    t = await read(thread.id)
    expect(t.replyWhole).toBeUndefined()
    expect(texts(t)).toContain(LONG)
  })

  it('given when the card is opened', async () => {
    const { id } = await store.openNodeThread(NODE, { title: 'The long bed', text: 'The long bed was due for weeding.', from: 'node', state: 'answered', reply: LONG } as never, by())
    const t = await read(id)
    expect(descriptionOf(t)).toBe(LONG)
    expect(texts(t).some((x) => x === LONG)).toBe(true)
  })

  it('a merge that puts it on top keeps it whole, and calls it no chat reply', async () => {
    const open = (title: string, text: string, more: object) => store.openNodeThread(NODE, { title, text, from: 'node', state: 'answered', ...more } as never, by())
    const kept = await open('The pump', 'The pump has a worn seal and leaks a little.', { reply: 'The seal is new.' })
    const from = await open('The long bed', 'The long bed was due for weeding.', { reply: LONG })
    await store.mergeThread(NODE, from.id, kept.id, 'human')
    const t = await read(kept.id)
    expect(descriptionOf(t)).toContain('Row 59 of the long bed')
    expect(t.replyIs).toBeUndefined()
  })
})

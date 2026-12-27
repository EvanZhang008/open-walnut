/**
 * A result he has not read is never copied under the words that take its place on the card
 * (2026-12-25: 95 replies stood on their cards twice), through the store's one write and each door
 * that did it: a task's update, a decision, a chat reply's part, a status line. It is on the thread
 * once, a reply of its own with its own time and his read mark (src/core/org/thread-requests-replies.ts
 * replacedWords, fileOlder), also where no reply held it yet. A note in a text written before, by a
 * merge or by a node goes into no stored reply either (withoutNote).
 * Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reply-note'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setStatusReads } from '../../../src/core/org/reads-nothing.js'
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
/** The reply as the card: a line's place is read only with it. */
const asCard = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => asCard(false))
afterAll(async () => {
  setThreadsRequests(false)
  setExperimentConfigReader(undefined as never)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The doors that write over a result he has not read: what each writes, and whether as a status line. */
const DOORS: ReadonlyArray<[string, Record<string, unknown>, `task:${string}` | null, boolean]> = [
  ['the node\'s own update', { state: 'answered', reply: NEWS }, null, false],
  ['another task\'s update', { state: 'answered', reply: NEWS }, 'task:node-shed', false],
  ['a decision', { state: 'needs', ask: NEWS, reply: NEWS, user_kind: 'user_own', user_kind_why: 'It is his own garden.', options: [{ label: 'Larger washer', description: 'I fit it today.', recommended: true }, { label: 'New hose', description: 'I buy one.' }] }, null, false],
  ['a chat reply\'s part', { state: 'answered', reply: NEWS, reply_is: 'reply' }, null, true],
  ['a status line', { state: 'answered', reply: NEWS, words_over: true }, null, true],
]

describe('new words over a result he has not read', () => {
  afterEach(() => setStatusReads(() => false))
  for (const [door, patch, from, line] of DOORS) for (const held of [true, false]) it(`${door}, the result ${held ? 'a reply already' : 'held by no reply yet'}: each stands once, both his to read`, async () => {
    setThreadsRequests(held)
    const id = await answered()
    const was = await read(id)
    expect(texts(was)).toEqual(held ? [RESULT] : [])
    await new Promise((r) => setTimeout(r, 5))
    setThreadsRequests(true)
    if (line) await store.writeOwnThreads(NODE, () => ({ writes: [{ id, patch: patch as never }], opens: [] }), by())
    else await store.patchThread(NODE, id, patch as never, from ?? by())
    const t = await read(id)
    expect([t.reply, t.replyEarlier]).toEqual([NEWS, undefined])
    expect(texts(t)).toEqual([RESULT, NEWS])
    expect(replies(t)[0]!.at).toBe(was.replyAt)
    expect(replies(t).map((r) => !!r.acted)).toEqual([false, false])
    // He reads the new one alone: the older one keeps the card in his sight.
    if (patch.state === 'needs') return
    await store.patchThread(NODE, id, { ack_replies: [{ req: 1, name: replies(t)[1]!.name }] }, 'human')
    const after = await read(id)
    expect(replies(after).map((r) => !!r.acted)).toEqual([false, true])
    // Set here: the store's first write loads the module that sets it from the config.
    setStatusReads(() => true)
    expect([status5Of(after as never, Date.now()).thread, shownToHim(after), !!after.closed]).toEqual(['read', true, false])
  })
})

describe('new words placed on another request than the newest', () => {
  it('the older words no reply holds stand unread under the newest, and the turn\'s own words never go over them', async () => {
    const { thread } = await store.fileThreadMessage(NODE, { text: 'How is the pump?', via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })
    await store.patchThread(NODE, thread.id, { state: 'answered', reply: 'It leaks at the seal.' }, by())
    await store.fileThreadMessage(NODE, { text: 'And the bed?', via: 'threads', threadId: thread.id, at: new Date().toISOString() } as never)
    // Written while the switch was off: no reply holds the result yet.
    setThreadsRequests(false)
    await store.patchThread(NODE, thread.id, { state: 'answered', reply: RESULT }, by())
    await new Promise((r) => setTimeout(r, 5))
    setThreadsRequests(true)
    asCard(true)
    const began = new Date().toISOString()
    await store.writeOwnThreads(NODE, () => ({ writes: [{ id: thread.id, patch: { state: 'answered', reply: NEWS } as never }], opens: [] }), by(), undefined, undefined, undefined, [{ thread: thread.id, kind: 'answer', reqs: [1] }] as never)
    const under = (t: OrgThread) => t.messages.map((m) => ((m as { replies?: ThreadReply[] }).replies ?? []).map((r) => [r.text, !!r.acted]))
    expect(under(await read(thread.id))).toEqual([[['It leaks at the seal.', false], [NEWS, false]], [[RESULT, false]]])
    // The end of the turn gives the reply its line filed its own words: that reply, never the older one filed in the same write.
    const now = await store.readThreads(NODE), said = 'The hose leaks at its joint.'
    // Its card says those words by then.
    const file = { ...now, threads: now.threads.map((x) => (x.id === thread.id ? { ...x, reply: said } : x)) }
    const asked = { sid: 'garden', began, since: began, replies: new Map([[thread.id, { ask: false, text: said, under: [] }]]) }
    const t = file.threads.find((x) => x.id === thread.id)!
    const end = withRequests(file, { ...file, threads: file.threads.map((x) => (x === t ? { ...t, updatedAt: new Date().toISOString() } : x)) }, { node: NODE, marks: FIRST_MARKS, at: new Date().toISOString(), asked }).file
    expect(under(end.threads.find((x) => x.id === thread.id)!)).toEqual([[['It leaks at the seal.', false], [said, false]], [[RESULT, false]]])
  })
})

describe('the earlier note never goes into a stored reply', () => {
  it('a decision asked over a result he has not read', async () => {
    const id = await answered()
    await store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: `${ASK}\n\n${EARLIER_LABEL.en} ${RESULT}`, user_kind: 'user_own', user_kind_why: 'It is his own garden.', options: [{ label: 'Larger washer', description: 'I fit it today.', recommended: true }, { label: 'New hose', description: 'I order it today.' }] } as never, by())
    const t = await read(id)
    expect(texts(t)).toEqual([RESULT, ASK])
    expect(replies(t)[1]!.kind).toBe('ask')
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

describe('a summary that is two replies joined goes off the card', () => {
  const rows = (bed: string, k: number) => Array.from({ length: k }, (_, i) => `Row ${i} of the ${bed} bed is weeded and watered today.`).join(' ')
  const PUMP = `The pump runs again.\n\n${rows('north', 22)}`, HOSE = `The hose is on the tap by the greenhouse door.\n\n${rows('south', 30)}\n\nThe tap needs a washer.`
  const SAID = 'The shed roof has a hole over the bench.', cut = (whole: string) => `${whole.slice(0, 1999).trimEnd()}\u2026`
  // The room left for the first reply when the cut falls ten letters into the second one's second line.
  const TAIL = '\n\nThe hose is on the tap by the greenhouse door.\n\nRow 0 of t', FULL = `${rows('north', 40).slice(0, 1998 - TAIL.length)}.`
  /** What stood on the card before, and whether it holds words no reply says. */
  const CASES: ReadonlyArray<[string, string, boolean]> = [
    ['both replies whole', [RESULT, NEWS].join('\n\n'), false],
    ['both, cut inside a paragraph of the second', cut([PUMP, HOSE].join('\n\n')), false],
['both, cut a few letters into a paragraph of the second', cut([FULL, HOSE].join('\n\n')), false],
    ['both, and one new sentence', [RESULT, NEWS, SAID].join('\n\n'), true],
    ['the first, and a new sentence cut after a few words', cut([FULL, `${SAID} ${SAID}`].join('\n\n')), true],
    ['both, one new sentence between them, cut', cut([PUMP, SAID, HOSE].join('\n\n')), true],
    ['a cut whose last words stand in no reply', cut([PUMP, rows('west', 30)].join('\n\n')), true],
  ]
  /** His card with the replies as messages, and `summary` as its words, as an older release left it: no reply of its own. */
  async function joinedCard(summary: string): Promise<string> {
    const id = await answered('How is the pump?', [RESULT, PUMP, FULL].find((x) => summary.startsWith(x)))
    await store.patchThread(NODE, id, { state: 'answered', reply: summary.startsWith(RESULT) ? NEWS : HOSE }, 'task:node-shed')
    setThreadsRequests(false)
    await store.patchThread(NODE, id, { state: 'answered', reply: summary }, by())
    setThreadsRequests(true)
    expect(replies(await read(id))).toHaveLength(2)
    return id
  }
  const DONE = 'All of the garden is ready for the winter.'
  for (const [what, summary, filed] of CASES) {
    it(`a write, ${what}: ${filed ? 'it is kept as a message' : 'no message is made of it'}`, async () => {
      const id = await joinedCard(summary), had = texts(await read(id))
      await store.patchThread(NODE, id, { state: 'answered', reply: DONE }, by())
      expect(texts(await read(id)).filter((x) => !had.includes(x) && x !== DONE)).toEqual(filed ? [summary] : [])
    })
    it(`a merge, ${what}: ${filed ? 'it is kept as a message' : 'no message is made of it'}`, async () => {
      const id = await joinedCard(summary), had = texts(await read(id)), kept = await answered('And the shed?', DONE)
      await store.mergeThread(NODE, id, kept, by(), {})
      expect(texts(await read(kept)).filter((x) => !had.includes(x) && x !== DONE)).toEqual(filed ? [summary] : [])
    })
  }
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

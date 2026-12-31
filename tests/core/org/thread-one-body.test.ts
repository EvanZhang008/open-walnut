/**
 * What the write that opens a thread says to him is stored once (src/core/org/thread-one-body.ts),
 * whichever way opened it, in the shape the one change of older threads leaves alone
 * (thread-one-shape.ts), read by one press, and a question asked again in other words is one box.
 * The real store and its openers; invented garden data, a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-body'))

import { WALNUT_HOME } from '../../../src/constants.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { cardView, sharedAnswers, shownToHim, summaryUnread, unreactedAnswers } from '../../../src/core/org/thread-view.js'
import { boxesOfCard } from '../../../src/core/org/thread-card-boxes.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { descriptionOf } from '../../../src/core/org/thread-reply-view.js'
import { oneMessage } from '../../../src/core/org/thread-one-body.js'
import { inShape, namedOn, SHAPE_STEPS } from '../../../src/core/org/thread-one-shape-steps.js'
import { openChatThread } from '../../../src/core/org/thread-explicit-open.js'
import { openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { threadToDocs } from '../../../src/core/search/thread-docs.js'
import { normalizeThreads, type OpenThreadInput, type OrgThread } from '../../../src/core/org/threads-model.js'

const NODE = 'node-one-body'
const BY = `task:${NODE}` as const
const SID = '0a0a0a0a-1111-4222-8333-444455556666'
const POST = 'The frost is over, so the tomato seedlings can go out this week.'
const PICK = 'Which bed do the tomatoes go in? The north bed gets full sun and the south bed is nearer the tap. Once you pick, I plant them there.'
const DONE = 'Eleven of the twelve beans came up, and the last pot was dry.'
const options = [{ label: 'North bed' }, { label: 'South bed' }]
const kind = { user_kind: 'user_own', user_kind_why: 'It is his own garden' }

const now = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const open = async (input: Partial<OpenThreadInput>): Promise<OrgThread> =>
  now((await store.openNodeThread(NODE, { title: 'Tomato bed', text: POST, from: 'mail', ref: 'Seed supplier', ...input } as OpenThreadInput, BY, { sid: SID, host: 'shed' })).id)
/** What the one change of older threads finds on it: its messages in numbers, and nothing to change. */
const look = (t: OrgThread) => {
  // The first post stands among the replies too, as its copy or as the question it puts: one message.
  const copies = ((t.opener as { replies?: Array<{ from?: string; text?: string; at?: string }> } | undefined)?.replies ?? []).filter((r) => r.from === 'opener' || oneMessage(t.opener!, r as { text: string; at: string })).length
  const x = inShape(JSON.parse(JSON.stringify(t)), (raw) => normalizeThreads({ version: 1, taskId: NODE, threads: [structuredClone(raw)] }, NODE).threads[0], Date.now(), SHAPE_STEPS, { named: namedOn([t as never]) })
  return { changes: x.changes, faults: x.faults, messages: x.before.messages - copies, unread: x.before.unread, decisions: x.before.decisions }
}
const boxes = (t: OrgThread) => {
  const b = boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), t.state === 'needs', Date.now())
  return [...(b.decision ? [b.decision] : []), ...b.open, ...b.earlier].map((x) => [x.kind, x.text])
}
const CLEAN = { changes: false, faults: [] }

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  _forgetNumberMarks()
})
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a thread as it opens holds one message', () => {
  it('a decision with a text and a reply: the reply is the decision, the text its Description', async () => {
    const t = await open({ ...kind, options, reply: PICK })
    expect([t.opener!.text, t.reply, t.description]).toEqual([PICK, PICK, POST])
    expect(t.opener).toMatchObject({ by: BY, from: 'mail', ref: 'Seed supplier', sid: SID, host: 'shed', at: t.createdAt })
    expect((t.opener as { replies?: unknown }).replies).toMatchObject([{ name: 'A1', kind: 'ask', text: PICK, options: ['North bed', 'South bed'] }])
    expect(boxes(t)).toEqual([['decision', PICK]])
    expect(look(t)).toMatchObject({ ...CLEAN, messages: 1, unread: 0, decisions: 1 })
    // Its words are the decision's box: the first post has none of its own to say a word of.
    expect(status5Of(t as never, Date.now()).boxes).toEqual({ decision: 'decide' })
    expect(JSON.stringify(threadToDocs(t, { id: NODE, title: 'Garden' } as never)).split('north bed gets').length).toBe(2)
  })
  it('a decision with a text alone: the text is the decision', async () => {
    const t = await open({ ...kind, options, text: PICK })
    expect([t.opener!.text, t.reply, t.replyAt, t.description]).toEqual([PICK, PICK, t.opener!.at, undefined])
    expect(boxes(t)).toEqual([['decision', PICK]])
    expect(look(t)).toMatchObject({ ...CLEAN, messages: 1, decisions: 1 })
  })
  it('a result with a text and a reply is one message he reads with one press', async () => {
    const t = await open({ state: 'answered', reply: DONE })
    expect([t.opener!.text, t.reply, t.description]).toEqual([DONE, DONE, POST])
    expect(boxes(t)).toEqual([['opener', DONE]])
    expect(unreactedAnswers(t)).toBe(1)
    expect(look(t)).toMatchObject({ ...CLEAN, messages: 1, unread: 1 })
    await store.patchThread(NODE, t.id, { ack_answers: [{ id: 'opener', at: t.opener!.at }] }, 'human')
    const read = await now(t.id)
    expect(unreactedAnswers(read)).toBe(0)
    expect((read.opener as { replies?: Array<{ acted?: { how: string } }> }).replies!.map((r) => !!r.acted)).toEqual([true])
  })
  it('his own first post keeps his words, and words no session wrote beside it are his own, never his to read', async () => {
    const { id } = await store.openNodeThread(NODE, { title: 'Beans', text: 'How do the beans do?', from: 'node', state: 'answered', reply: DONE }, 'human')
    const t = await now(id)
    expect([t.opener!.text, t.reply, t.description]).toEqual(['How do the beans do?', DONE, undefined])
    expect([summaryUnread(t), shownToHim(t)]).toEqual([false, false])
    // The node's answer on it is.
    await store.patchThread(NODE, id, { reply: 'The beans are up.', state: 'answered' }, BY, { sid: SID })
    const said = await now(id)
    expect([summaryUnread(said), shownToHim(said)]).toEqual([true, true])
  })
  it('a text alone stays the one message', async () => {
    const t = await open({ state: 'answered' })
    expect([t.opener!.text, t.reply, t.description]).toEqual([POST, undefined, undefined])
    expect(boxes(t)).toEqual([['opener', POST]])
    expect(look(t)).toMatchObject({ ...CLEAN, messages: 1, unread: 1 })
  })
  it('a chat thread keeps its description and its first post, drawn as one box', async () => {
    const id = (await openChatThread(NODE, { title: 'Tomato bed', tldr: 'Picking the bed', description: POST }, BY, { sid: SID })).thread.id
    const t = await now(id)
    expect([t.latest, t.opener!.text, t.description]).toEqual(['Picking the bed', POST, POST])
    expect(boxes(t)).toEqual([['opener', POST]])
    expect(look(t)).toMatchObject({ ...CLEAN, messages: 1 })
  })
  it('a letter and a Board choice: one stored message, nothing for the conversion to join', async () => {
    const at = new Date().toISOString()
    const letter = await store.writeThreadsFor(NODE, (cur) => { const r = openLetterThread(cur, { letter: { id: 'lt-garden', task: NODE, subject: 'Which bed?', detail: PICK, preview: POST, options: [{ id: 'n', label: 'North bed' }], createdAt: Date.now() - 86_400_000 }, by: BY, at }); return { file: r.file, out: r.thread.id } })
    const l = await now(letter)
    expect([l.opener!.text, l.opener!.ref, l.reply, l.description]).toEqual([PICK, 'lt-garden', PICK, POST])
    const choice = await store.writeThreadsFor(NODE, (cur) => { const r = openChoiceThread(cur, { choice: { board: NODE, id: 'bed', title: 'Which bed?', options: [{ value: 'n', label: 'North bed' }] }, by: BY, at }); return { file: r.file, out: r.thread.id } })
    const c = await now(choice)
    expect([c.opener!.text, c.reply, c.description]).toEqual(['Which bed?', 'Which bed?', undefined])
    for (const t of [l, c]) expect(look(t)).toMatchObject({ ...CLEAN, messages: 1, decisions: 1 })
  })
  it('the Description keeps what it was given, and only the paragraphs the message does not say, uncut', async () => {
    const long = Array.from({ length: 900 }, (_, i) => `Row ${i} is dry.`).join(' ')
    const t = await open({ state: 'answered', reply: DONE, text: `${DONE}\n\n${long}\n\nYes`, description: 'He asked how the beans do.' })
    expect(t.description).toBe(`He asked how the beans do.\n\n${long}\n\nYes`)
    expect((await open({ state: 'answered', text: DONE, reply: DONE })).description).toBeUndefined()
  })
  it('with numbers off the thread is the same, and the numbers given later join nothing', async () => {
    const t = await open({ ...kind, options, reply: PICK })
    expect([t.opener!.text, t.reply, t.description, boxes(t).length]).toEqual([PICK, PICK, POST, 1])
    expect(look(t)).toMatchObject(CLEAN)
  })
})

describe('later writes', () => {
  it('a question asked again in other words: one box and one message, which keeps the old words', async () => {
    const t = await open({ ...kind, options, reply: PICK })
    const next = 'The south bed flooded. Shall the tomatoes go in the north bed, or wait a week for the south one? Once you pick, I plant them there.'
    await store.patchThread(NODE, t.id, { state: 'needs', reply: next, ...kind }, BY)
    const u = await now(t.id)
    expect([u.opener!.text, u.reply]).toEqual([next, next])
    expect((u.opener as { replies?: unknown }).replies).toMatchObject([{ name: 'A1', kind: 'ask', text: next, options: ['North bed', 'South bed'], wordings: [{ text: PICK }] }])
    const b = boxesOfCard(u, cardView(u, new Set(), { reply: true }), new Set(), true, Date.now())
    expect([b.decision?.text, b.open.length, b.earlier.map((x) => x.text)]).toEqual([next, 0, []])
    expect(look(u)).toMatchObject({ ...CLEAN, messages: 1, unread: 0, decisions: 1 })
  })
  it('another question put in its place (a new ask, right after or later): the new one alone waits, the old post is read, never an unread box beside it', async () => {
    const next = 'The south bed flooded. Shall the tomatoes go in the north bed, or wait a week for the south one?'
    for (const first of [{ text: PICK }, { text: POST, reply: PICK }]) {
      const t = await open({ ...kind, options, ...first })
      await store.patchThread(NODE, t.id, { state: 'needs', ask: 'North bed now, or wait?', options, reply: next, ...kind }, BY)
      const u = await now(t.id)
      expect(u.entriesRead?.opener).toBe(u.opener!.at)
      const b = boxesOfCard(u, cardView(u, new Set(), { reply: true }), new Set(), true, Date.now())
      expect([b.decision?.text, b.open.map((x) => x.text)]).toEqual([next, []])
      expect(JSON.stringify(b.earlier.map((x) => x.text)), 'what it asked before is still on the card').toContain('Which bed do the tomatoes go in?')
    }
  })
  it('a result, then a question: the result he has not read stays his to read', async () => {
    const t = await open({ text: DONE, state: 'answered' })
    await store.patchThread(NODE, t.id, { state: 'needs', ask: 'Which bed?', options, reply: PICK, ...kind }, BY)
    expect((await now(t.id)).entriesRead?.opener).toBeUndefined()
  })
  it('a result followed by other words at once: both are kept, each his to read', async () => {
    const t = await open({ state: 'answered', reply: DONE })
    await store.patchThread(NODE, t.id, { reply: 'The last pot has a sprout now as well.' }, BY, { sid: SID })
    const u = await now(t.id)
    expect(boxes(u)).toEqual([['opener', DONE], ['update', 'The last pot has a sprout now as well.']])
    expect(look(u)).toMatchObject({ ...CLEAN, messages: 2, unread: 2 })
  })
  it('an old thread of two texts is left as it is', async () => {
    const at = new Date(Date.now() - 86_400_000).toISOString()
    const old = { id: 'th-0000000000aa', title: 'Marigold bed', state: 'answered', by: BY, createdAt: at, updatedAt: at, reply: DONE, replyAt: at, messages: [], opener: { text: POST, at, from: 'node', by: BY } }
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [old] }))
    await open({ state: 'answered' })
    expect(await now(old.id)).toMatchObject({ reply: DONE, opener: { text: POST } })
    expect((await now(old.id)).description).toBeUndefined()
  })
})

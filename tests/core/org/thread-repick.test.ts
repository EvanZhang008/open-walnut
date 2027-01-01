/**
 * His pick on a decision, changed (src/core/org/thread-repick.ts), through the store on both backends:
 * - another option sent to the decision's own box is his pick, and the message keeps what it was;
 * - the session is told the change once, both options named, whichever way his words reach it;
 * - it is offered until the node wrote anything after his pick, and never on a letter's decision.
 * A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-repick'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { replyOnThread, holdReplyWakesForTest } from '../../../src/core/org/thread-reply.js'
import { pressOf } from '../../../src/core/org/thread-pressed.js'
import { changedPicks, pickOf, repickAt, repickBy, repickHeld, repickOn, repicksHeld, wroteSince, type RepickThread } from '../../../src/core/org/thread-repick.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'

let NODE = 'node-repick'
let n = 0
const ID = 'th-00000e1c0001', M1 = 'tm-00000e1c01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const LABELS = ['Replace the sheet', 'Patch it', 'Leave it']
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
const view = (t: OrgThread) => t as unknown as RepickThread
const askOf = (t: OrgThread): ThreadReply => (t.messages[0] as unknown as { replies: ThreadReply[] }).replies.find((r) => r.kind === 'ask')!
const picked = (t: OrgThread) => pickOf(askOf(t), view(t))?.label

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-repick-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    const asks = { ask: 'Patch the roof or replace the sheet?', askId: 'ask-roof' }
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: [{
      id: ID, title: 'The shed roof', titled: true, state: 'needs', createdAt: ago(60), updatedAt: ago(30), by: 'agent', ...asks, needsAt: ago(30),
      reply: 'A patch lasts one winter.', replyAt: ago(30), options: LABELS.map((label, i) => ({ id: `o${i + 1}`, label })),
      messages: [{ id: M1, at: ago(60), text: 'the shed roof leaks again', via: 'chat', req: 1, round: 'A',
        replies: [{ name: 'A1', id: 'rp-00000e1c01', at: ago(30), filedAt: ago(30), kind: 'ask', from: 'ask', text: 'A patch lasts one winter.', options: LABELS, by: `task:${NODE}`, ...asks }] }],
    } as unknown as OrgThread] } }))
  })
  const pick = (text: string, box?: { re: string; replies: string[] }) => prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: text, inChat: true, threadId: ID, key: `qm-${n}-${text}`, ...(box ? { box } : { press: { ask: 'ask-roof', pick: text } }) })

  it('a question that waited beside it keeps his pick changeable; one asked since does not', async () => {
    await (await pick('Replace the sheet'))!.commit({ told: false })
    const t = view(await read()), r = askOf(t as unknown as OrgThread), other = (needsAt: string) => ({ ...t, state: 'needs', askId: 'ask-door', ask: 'Paint the door?', needsAt }) as unknown as RepickThread
    const withAsk = (at: string): RepickThread => { const x = other(at) as unknown as { messages: Array<{ replies?: ThreadReply[] }> }; return { ...x, messages: x.messages.map((m, n) => (n ? m : { ...m, replies: [...(m.replies ?? []), { name: 'A2', id: 'rp-00000e1c02', at, filedAt: at, kind: 'ask', from: 'ask', text: 'Paint the door?', ask: 'Paint the door?', askId: 'ask-door', by: `task:${NODE}` }] })) } as unknown as RepickThread }
    expect(repickAt(withAsk(ago(25)), r, M1)).toEqual({ re: M1, replies: ['A1'] })
    expect(repickAt(withAsk(new Date(Date.now() + 60_000).toISOString()), r, M1)).toBeNull()
  })

  it('another option is his pick, the change told once with both', async () => {
    const first = await pick('Replace the sheet')
    expect(threadHintText(first!.hint)).toContain('The user pressed this button')
    await first!.commit({ told: false })
    const t = await read()
    expect(picked(t)).toBe('Replace the sheet')
    const to = repickOn(view(t), 'ask-roof')
    expect(to).toEqual({ re: M1, replies: ['A1'] })
    // A decision is no message to mark unread: he changes its pick.
    await expect(store.patchThread(NODE, ID, { unack: { boxes: [askOf(t).id!, '#1 A1'] } }, 'human')).rejects.toMatchObject({ code: 'undo_gone', status: 409 })

    const second = await pick('Patch it', to!)
    const told = threadHintText(second!.hint)
    expect(told).toContain('The user changed their pick on the decision card on this thread: it was "Replace the sheet", it is now "Patch it". Go by the new one.')
    expect(told.match(/changed their pick/g)).toHaveLength(1)
    await second!.commit({ told: false })
    const now = await read()
    expect(now.messages.at(-1)).toMatchObject({ text: 'Patch it', repick: { was: 'Replace the sheet', askId: 'ask-roof' } })
    expect(picked(now)).toBe('Patch it')
    expect(askOf(now).acted).toMatchObject({ how: 'choice', at: now.messages.at(-1)!.at })
    // No question of his: nothing on the thread waits for an answer to it, and the choice stays his to change.
    expect(now.state).toBe('working')
    expect((now.messages.at(-1) as { req?: number }).req).toBeUndefined()
    expect(repickOn(view(now), 'ask-roof')).toEqual(to)

    // A third change says the one before it, not the first.
    await (await pick('Leave it', to!))!.commit({ told: false })
    expect((await read()).messages.at(-1)).toMatchObject({ repick: { was: 'Patch it' } })
  })

  it('from a card above, its reply keeps the change for the wake that brings it', async () => {
    const release = holdReplyWakesForTest()
    try {
      await (await pick('Replace the sheet'))!.commit({ told: false })
      const r = await replyOnThread({ viewer: 'node-above', node: NODE, threadId: ID, text: 'Patch it', by: 'human', at: new Date().toISOString(), viewerHeard: true, ...{ re: M1, reReplies: ['A1'] } })
      expect(r.message.answers).toBeUndefined()
      expect(pressOf(r.thread, r.message)).toMatchObject({ was: 'Replace the sheet', picked: ['Patch it'] })
      expect(picked(await read())).toBe('Patch it')
    } finally { release() }
  })

  it('a task never changes his pick, and its words are never counted as one', async () => {
    const release = holdReplyWakesForTest()
    try {
      await (await pick('Replace the sheet'))!.commit({ told: false })
      const sent = { viewer: 'node-above', node: NODE, threadId: ID, text: 'Patch it', by: 'task:node-above' as const, at: new Date().toISOString(), viewerHeard: true, re: M1, reReplies: ['A1'] }
      const r = await replyOnThread(sent)
      expect(r.message).toMatchObject({ text: 'Patch it', delivery: { by: 'task:node-above' } })
      expect(r.message.repick).toBeUndefined()
      expect(pressOf(r.thread, r.message)).toBeUndefined()
      const t = await read()
      expect(picked(t)).toBe('Replace the sheet')
      // The same with the id of the decision on it, and named as the writer.
      const named = { ...t, messages: t.messages.map((m) => (m.id === r.message.id ? { ...m, answers: { ask_id: 'ask-roof' } } : m)) }
      expect(picked(named)).toBe('Replace the sheet')
      const filed = await store.fileThreadMessage(NODE, { text: 'Leave it', via: 'follow-up', threadId: ID, at: new Date().toISOString(), re: M1, reReplies: ['A1'], writer: 'agent' })
      expect(filed.message.repick).toBeUndefined()
    } finally { release() }
  })

  it('another task that writes there changes nothing for him: only the agent whose decision it is acts on it', async () => {
    await (await pick('Replace the sheet'))!.commit({ told: false })
    const open = async () => repickOn(view(await read()), 'ask-roof')
    await store.patchThread(NODE, ID, { state: 'working', reply: 'The ladder is back in the shed.' }, 'task:node-above')
    expect((await read()).reply_by).toBe('task:node-above')
    expect(await open()).toEqual({ re: M1, replies: ['A1'] })
    await store.patchThread(NODE, ID, { state: 'working', reply: 'The sheet is ordered.' }, `task:${NODE}`)
    expect(await open()).toBeNull()
  })

  it('once the node wrote after his pick no option can be pressed', async () => {
    await (await pick('Replace the sheet'))!.commit({ told: false })
    const at = (await read()).messages.at(-1)!.at
    expect(wroteSince(view(await read()), at)).toBe(false)
    await store.patchThread(NODE, ID, { state: 'working', reply: 'The sheet is ordered, it comes on Friday.' }, 'agent')
    expect(wroteSince(view(await read()), at)).toBe(true)
    expect(repickOn(view(await read()), 'ask-roof')).toBeNull()
  })
})

describe('what counts as his pick, and as the node having written', () => {
  const ask = (more: object = {}): ThreadReply => ({ name: 'A1', at: ago(30), kind: 'ask', text: 'Which?', from: 'ask', options: LABELS, askId: 'a', acted: { how: 'choice', at: ago(20) }, ...more }) as unknown as ThreadReply
  const his = (text: string, min: number, more: object = {}) => ({ id: `tm-0000e1c${min}`, at: ago(min), text, answers: { ask_id: 'a' }, ...more })
  const thread = (messages: object[], more: object = {}): RepickThread => ({ messages: [{ id: M1, at: ago(60), replies: [ask()] }, ...messages], state: 'working', by: 'human', updatedAt: ago(20), ...more }) as RepickThread

  it('his newest one that went, with words of his under it too', () => {
    expect(pickOf(ask(), { messages: [his('Patch it', 25), his('Leave it\n\nit is dry anyway', 20)] })?.label).toBe('Leave it')
    expect(pickOf(ask(), { messages: [his('Patch it', 25), his('Leave it', 20, { delivery: { withdrawn: true } })] })?.label).toBe('Patch it')
    // A choice an older release stored, which kept no word of which: the option on the first line is all that says it, so the record would lose it.
    expect(pickOf(ask(), { messages: [his('Leave it\nonly this winter', 20)] })?.label).toBe('Leave it')
    // Stored as his words, or as another option chosen, the same message picks nothing: under the label he may say the opposite of it.
    expect(pickOf(ask({ acted: { how: 'reply', at: ago(20) } }), { messages: [his('Leave it\nis no good', 20)] })).toBeUndefined()
    expect(pickOf(ask({ acted: { how: 'choice', at: ago(25), pick: { label: 'Patch it' } } }), { messages: [his('Leave it\nis no good', 20)] })).toBeUndefined()
    expect(pickOf(ask(), { messages: [his('Leave it, only this winter', 20)] })).toBeUndefined()
    expect(pickOf(ask(), { messages: [his('what about the gutter?', 20)] })).toBeUndefined()
  })
  // Answers to two decisions can come close together: one read as a pick on the other would reopen the first one's choices for a second, opposite answer.
  it('his answer to another decision is no pick on this one, however near it came and whatever it says', () => {
    const yes = ask({ options: ['Yes', 'No'], acted: { how: 'choice', at: ago(20), pick: { label: 'Yes' }, there: { thread: 'th-00000e1c0002' } } })
    for (const more of [{ answers: { ask_id: 'b' } }, { onQuestion: { askId: 'b', named: true, pick: 'No' } }, { onQuestion: { askId: 'b' } }, { took: { askId: 'b' } }, { repick: { was: 'Yes', options: ['Yes', 'No'], askId: 'b' } }]) {
      const no = { id: 'tm-0000e1c195', at: ago(19.5), text: 'No', ...more }
      const t = thread([no], { messages: [{ id: M1, at: ago(60), replies: [yes] }, no] })
      expect(pickOf(yes, { messages: [no] }), JSON.stringify(more)).toBeUndefined()
      expect(repicksHeld(t), JSON.stringify(more)).toEqual({ a: null })
      expect(repickBy(t, M1, ['A1'], 'No'), JSON.stringify(more)).toBeUndefined()
    }
    // His answer to an older question kept open names only the reply it was put in, in the same box, another one or the first post.
    const older = ask({ name: 'A2', id: 'rp-00000e1c02', ask: 'And the gutter?', askId: 'g', options: ['Yes', 'No'] })
    for (const [re, t] of [[M1, { messages: [{ id: M1, at: ago(60), replies: [yes, older] }] }], ['opener', { opener: { replies: [older] }, messages: [{ id: M1, at: ago(60), replies: [yes] }] }]] as const) {
      const no = { id: 'tm-0000e1c195', at: ago(19.5), text: 'No', re, reReplies: ['A2'] }
      const on = thread([], { ...t, messages: [...t.messages, no] })
      expect(pickOf(yes, on), re).toBeUndefined()
      expect(repickBy(on, M1, ['A1'], 'No'), re).toBeUndefined()
      expect(pickOf(yes, { ...on, messages: [...t.messages, { ...no, re: M1, reReplies: ['A1'] }] })?.label, re).toBe('No')
    }
    // One of before the messages named their decision is still read by its time.
    expect(pickOf(yes, { messages: [{ id: 'tm-0000e1c195', at: ago(19.5), text: 'No' }] })?.label).toBe('No')
  })
  it('the picks before the last one are no messages of the card; words he sent with one stay', () => {
    const over = (messages: object[]) => [...changedPicks(thread(messages))]
    const changed = (text: string, min: number, more: object = {}) => his(text, min, { repick: { was: 'Patch it', options: ['Replace the sheet', 'Patch it'], askId: 'a' }, ...more })
    expect(over([his('Patch it', 20)])).toEqual([])
    expect(over([his('Patch it', 20), changed('Replace the sheet', 15)])).toEqual(['tm-0000e1c20'])
    expect(over([his('Patch it', 20), changed('Replace the sheet', 15), changed('Patch it', 12)])).toEqual(['tm-0000e1c20', 'tm-0000e1c15'])
    expect(over([his('Patch it\n\nBefore it rains', 20), changed('Replace the sheet', 15)])).toEqual([])
    // A pick sent with a picture stays too: hiding it would hide the picture.
    expect(over([his('Patch it', 20, { images: ['/tmp/garden/roof.png'] }), changed('Replace the sheet', 15), changed('Patch it', 12)])).toEqual(['tm-0000e1c15'])
    // On a question kept open the first pick names only the reply it was put in, with no decision id, so it is matched by that reply.
    const kept = (text: string, min: number, name: string, more: object = {}) => his(text, min, { answers: undefined, took: undefined, onQuestion: undefined, re: M1, reReplies: [name], ...more })
    expect(over([kept('Patch it', 20, 'A1'), changed('Replace the sheet', 15, { re: M1, reReplies: ['A1'] })])).toEqual(['tm-0000e1c20'])
    expect(over([kept('Patch it', 20, 'A2'), changed('Replace the sheet', 15, { re: M1, reReplies: ['A1'] })])).toEqual([])
    // The change he took back before it went takes no one's place.
    expect(over([his('Patch it', 20), changed('Replace the sheet', 15, { delivery: { withdrawn: true } })])).toEqual([])
  })
  it('an answer, an update, a new question or a new state of the node ends it; a letter never offers it', () => {
    expect(repickOn(thread([his('Patch it', 20)]))).toEqual({ re: M1, replies: ['A1'] })
    // In the visit he picked in the card holds the row that asks him, his pick on it alone.
    expect(repickOn(thread([], { state: 'needs', askId: 'a' }), 'a')).toBeNull()
    expect(repickHeld(thread([], { state: 'needs', askId: 'a' }), { askId: 'a' })).toEqual({ re: M1, replies: ['A1'] })
    expect(repickHeld(thread([], { state: 'needs', askId: 'b' }), { askId: 'a' })).toBeNull()
    // A letter or a Board choice, which has no id of its own on the thread, keeps its answer.
    expect(repickHeld(thread([his('Patch it', 20)]), {})).toBeNull()
    for (const [why, t] of Object.entries({
      answer: thread([his('Patch it', 20), { id: 'tm-0000e1cff', at: ago(40), answer: { at: ago(10) } }]),
      update: thread([his('Patch it', 20), { id: 'tm-0000e1cff', at: ago(40), replies: [{ name: 'B1', at: ago(10), kind: 'update', text: 'On it' }] }]),
      state: thread([his('Patch it', 20)], { by: 'agent', updatedAt: ago(10) }),
      asks: thread([his('Patch it', 20)], { state: 'needs' }),
      closed: thread([his('Patch it', 20)], { closed: { how: 'acked' } }),
      letter: thread([his('Patch it', 20, { via: 'letter' })]),
    })) expect(repickOn(t), why).toBeNull()
  })
})

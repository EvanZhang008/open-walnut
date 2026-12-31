/**
 * Words the user types in a box of a Request reply to all of it (src/core/org/request-replied.ts), so no separate
 * acknowledgement is needed: each message there said by then is read by them and a decision there is
 * answered, in the requests and in the old read marks alike; another Request, and what came after, stay as they are. Through
 * the store, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-replied'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { hisRepliesSince, repliesToPointed } from '../../../src/core/org/card-pointer.js'
import { exactWords } from '../../../src/core/same-ask.js'
import { answeredAsksOn } from '../../../src/core/org/his-answers.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { readByHisWords } from '../../../src/core/org/thread-goes-on.js'
import { cardView, exchangesOf, summaryUnread } from '../../../src/core/org/thread-view.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { DECISION_KEY, status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb, threadsDbPath } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads, rewriteThreads } from '../../../src/core/org/threads-store.js'
import { drawnTo } from '../../../src/core/org/request-replied.js'
import { boxOfWire, boxWire, drewLess, drewNot, drewTime, drewToOf, followUpWire, holdWire, pressOfWire, pressWire, threadPressOf } from '../../../src/core/org/box-ref.js'
import { endedHow } from '../../../src/core/sessions/standing-asks.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { heardOn, repliedOn } from '../../../web/src/components/org/thread-drawn-now.js'
import { answersReadWith, pressedOn } from '../../../web/src/components/org/thread-pressed.js'
import { setChoiceReadsRead } from '../../../src/core/org/reads-nothing.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, SID = '5e55104a-0000-4000-8000-0000000b0a02', T = 'th-0000000be001'
const T0 = Date.now() - 3 * 3600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
/** An answer of the agent's under his message, as the card keeps it: a reply of the Request, and the older field the old read marks go by. */
const reply = (n: number, name: string, min: number, over: Raw = {}): Raw => ({ id: rp(n), name, kind: 'answer', from: 'answer', at: at(min), filedAt: at(min), text: `Bed ${n} holds six quinces.`, ...over })
const his = (n: number, req: number, replies: Raw[] = [], over: Raw = {}): Raw => {
  const a = replies.filter((r) => r.kind === 'answer').at(-1)
  return { id: tm(n), at: at(n), text: `Is bed ${n} planted?`, via: 'follow-up', req, round: String.fromCharCode(64 + req), ownAnswer: true, ...(replies.length ? { replies } : {}), ...(a ? { answer: { text: a.text, at: a.at }, answerFiled: 'made-up', ...(a.acted ? { readAt: a.acted.at } : {}) } : {}), ...over }
}
/** The last two digits of a reply made here; one a write made keeps its whole id, whose end may be any two characters. */
const short = (id: string): string => (id.startsWith('rp-0000000000') ? id.slice(-2) : id)
const READ = { acted: { at: at(12), how: 'ack' } }
const ASK = { state: 'needs', ask: 'Medlar or quince?', askId: 'ask-trees1', options: [{ label: 'Medlar' }, { label: 'Quince' }], needsAt: at(33) }
const asked = (n: number, name: string, min: number): Raw => reply(n, name, min, { kind: 'ask', askId: ASK.askId, ask: ASK.ask, text: ASK.ask, options: ['Medlar', 'Quince'] })

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('his words in a box of a Request, on %s', (_store, onDb) => {
  const card = async (): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === T) as Raw
  const put = async (messages: Raw[], over: Raw = {}) => {
    const t = { id: T, title: 'Quince beds', titled: true, tno: 1, createdAt: at(0), updatedAt: at(40), state: 'answered', messages, ...over }
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    // The database starts from this file: one left from an earlier put of the same test knows the file's earlier texts as its own writes.
    await Promise.all(['', '-wal', '-shm'].map((x) => fsp.rm(`${threadsDbPath()}${x}`, { force: true })))
    await rewriteThreads(N, () => ({ file: { version: 1, taskId: N, threads: [t] }, ids: new Set([T]) }) as never)
    _resetThreadsBackendForTesting(onDb)
  }
  const type = async (over: Raw) => { await fileThreadMessage(N, { text: 'And the gate?', via: 'follow-up', threadId: T, at: at(60), ...over } as never); return card() }
  /** Each reply of the thread: how he handled it. */
  const acts = (t: Raw) => Object.fromEntries(t.messages.flatMap((m: Raw) => validReplies(m.replies) as Raw[]).map((r: Raw) => [short(r.id), r.acted?.how ?? 'unread']))
  /** And what the card says of each, by the one rule of the page. */
  const says = (t: Raw) => { const s = status5Of(t as never, Date.now()).messages as Raw; return Object.fromEntries(Object.entries(s).filter(([id]) => id.startsWith('rp-')).map(([id, x]) => [short(id), x])) }
  /** The answers the older count still has him read (thread-view.ts). */
  const unreadOld = (t: Raw) => (cardView(t as never, new Set(), { reply: true }).entries ?? []).map((x: Raw) => x.ackId?.slice(-2))
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
  })

  // Request 1 holds messages 10, 20 and 30 of his; Request 2, message 40.
  const two = (first: Raw = {}): Raw[] => [his(10, 1, [reply(11, 'A1', 11, first)]), his(20, 1), his(30, 1, [reply(31, 'A2', 31)]), his(40, 2, [reply(41, 'B1', 41)])]

  it.each<[string, Raw, Raw]>([
    ['the one he read long ago', READ, { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }],
    ['one of two he had not read', {}, { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }],
    ['the box alone', {}, { re: tm(30), reAt: at(31) }],
    ['no reply of the box', {}, { re: tm(20), reReplies: ['A0'] }],
  ])('naming %s, read every message of that Request, and none of another', async (_what, first, box) => {
    await put(two(first))
    const t = await type(box)
    expect(acts(t)).toEqual({ 11: first.acted ? 'ack' : 'reply', 31: 'reply', 41: 'unread' })
    expect(says(t)).toMatchObject({ 41: 'read' })
    expect(Object.entries(says(t)).filter(([, s]) => s === 'read').map(([id]) => id)).toEqual(['41'])
    expect(unreadOld(t)).toEqual(['40'])
    // His words are there to be answered, and the answer to them is his to read.
    await patchThread(N, T, { state: 'answered', reply: 'The gate is next.' } as never, BY as never, { sid: SID, host: '__local__' }, { author: true })
    const after = await card()
    // By the whole id: the new reply's is random, and its last two letters may be another's.
    expect(Object.entries(status5Of(after as never, Date.now()).messages).filter(([id, s]) => id.startsWith('rp-') && s === 'read').length).toBe(2)
  })

  it('leave what came while they were on their way', async () => {
    await put([his(10, 1, [reply(11, 'A1', 11)]), his(30, 1, [reply(31, 'A2', 61)])])
    const t = await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] })
    expect(acts(t)).toEqual({ 11: 'reply', 31: 'unread' })
    expect(unreadOld(t)).toEqual(['30'])
  })

  it('leave what reached the card after them, though it was said before: a turn whose end was written late', async () => {
    const late = (r: Raw) => ({ ...r, filedAt: at(61) })
    await put([his(10, 1, [reply(11, 'A1', 11)]), his(30, 1, [late(reply(31, 'A2', 58))])])
    expect(acts(await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }))).toEqual({ 11: 'reply', 31: 'unread' })
    await put([his(10, 1, [reply(11, 'A1', 11)]), his(30, 1, [late(asked(31, 'A2', 58))])], { ...ASK, needsAt: at(58) })
    const t = await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] })
    expect([t.state, acts(t)]).toEqual(['needs', { 11: 'reply', 31: 'unread' }])
  })

  it('read the one they name, though its time is after theirs: two clocks', async () => {
    await put([his(10, 1, [reply(11, 'A1', 61)]), his(30, 1, [reply(31, 'A2', 31)])])
    expect(acts(await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }))).toEqual({ 11: 'reply', 31: 'reply' })
  })

  const beside = (): Raw[] => [his(10, 1, [reply(11, 'A1', 11)]), his(30, 1, [asked(31, 'A2', 33)]), his(40, 2, [reply(41, 'B1', 41)])]
  it.each<[string, Raw]>([
    ['the box of the answer beside it', { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }],
    ['its own field in the box', { re: tm(30), reReplies: ['A2'] }],
    ['its own field on the card', {}],
  ])('answer a decision that waits there, typed in %s', async (_where, box) => {
    await put(beside(), ASK)
    const t = await type({ ...box, text: 'Neither, plant a pear.' })
    const ask = t.messages.flatMap((m: Raw) => m.replies ?? []).find((r: Raw) => r.kind === 'ask')
    expect([t.state, t.options, ask.acted.at, ask.acted.pick]).toEqual(['working', undefined, at(60), undefined])
    expect(['11', '41'].map((id) => acts(t)[id])).toEqual(['reply', 'unread'])
    expect(says(t)[31]).not.toBe('decide')
    expect(unreadOld(t)).toEqual(['40'])
  })

  /** Request 1 with an answer, the card's own decision, and an older one the card keeps open; Request 2 with one kept open too. */
  const kept = (n: number, name: string, min: number, askId: string, ask: string, over: Raw = {}): Raw => reply(n, name, min, { kind: 'ask', askId, ask, text: ask, options: ['Blue', 'White'], undecided: true, keptOpen: at(min + 1), ...over })
  const twoAsks = (): Raw[] => [his(10, 1, [reply(11, 'A1', 11)]), his(20, 1, [kept(21, 'A2', 21, 'ask-trees2', 'Paint the fence?')]), his(30, 1, [asked(31, 'A3', 33)]), his(40, 2, [kept(41, 'B1', 41, 'ask-trees3', 'Lock the gate?')])]
  const ends = (t: Raw) => Object.fromEntries(t.messages.flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.kind === 'ask').map((r: Raw) => [r.id.slice(-2), r.acted ? r.acted.pick?.label ?? 'his words' : 'waits']))
  it.each<[string, Raw, string, Raw]>([
    ['the box of the answer beside them', { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }, 'Neither, plant a pear.', { 21: 'his words', 31: 'his words', 41: 'waits' }],
    ['the box of the answer beside them, an option of one alone: its press', { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }, 'Blue', { 21: 'Blue', 31: 'waits', 41: 'waits' }],
    ['the box of the answer beside them, an option of the card\'s own alone', { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }, 'Quince', { 21: 'waits', 31: 'Quince', 41: 'waits' }],
    ['the field of one of them', { re: tm(20), reReplies: ['A2'] }, 'Not this year.', { 21: 'his words', 31: 'waits', 41: 'waits' }],
    ['the card\'s own field', {}, 'Neither, plant a pear.', { 21: 'his words', 31: 'his words', 41: 'waits' }],
    ['the field of one of them, an option of the other', { re: tm(20), reReplies: ['A2'] }, 'Quince', { 21: 'his words', 31: 'waits', 41: 'waits' }],
    ['the field of one of them, an option alone: a choice', { re: tm(20), reReplies: ['A2'] }, 'Blue', { 21: 'Blue', 31: 'waits', 41: 'waits' }],
  ])('answer the decisions that wait there, typed in %s', async (_where, box, text, ended) => {
    await put(twoAsks(), ASK)
    // What the agent is told with his words names each question they ended.
    const drawn = box.re ? { re: box.re, ...(box.reReplies ? { replies: box.reReplies } : {}), ...(box.reReply ? { reply: box.reReply.id } : {}) } : undefined
    const told = (await prepareThreadCapture({ task: { id: N, threads_on: true }, message: text, inChat: true, threadId: T, ...(drawn ? { box: drawn } : {}) } as never))!.hint as Raw
    const words = Object.entries(ended).flatMap(([id, how]) => (how === 'his words' || (how === 'Blue' && box.reReply) ? [id === '21' ? 'Paint the fence?' : ASK.ask] : []))
    expect(words.filter((w) => !String(told.endedQuestion ?? '').includes(w))).toEqual([])
    const t = await type({ ...box, text })
    expect(ends(t)).toEqual(ended)
    expect(t.state).toBe(ended[31] === 'waits' ? 'needs' : 'working')
    // Who asked each hears it answered. Each pointer holds the key of its question's words, as every stored one does (each writer sets it).
    const said = t.messages.at(-1), asks = t.messages.flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.kind === 'ask')
    const hears = asks.map((r: Raw) => [r.id.slice(-2), ended[r.id.slice(-2)] !== 'waits'])
    expect(asks.map((r: Raw) => [r.id.slice(-2), hisRepliesSince(t as never, { thread: T, decisionId: r.askId, askKey: exactWords(r.ask), at: at(50) } as never).length > 0])).toEqual(hears)
    // Words of his are never told as his choice: a task that follows it reads them, once the card's own task has moved on.
    const told2 = (id: string) => endedHow({ ask: '', with: '', at: at(50), node: N, threadId: T, decision: id }, { threads: [t as never] }) as Raw | null
    for (const r of asks.filter((x: Raw) => ended[x.id.slice(-2)] === 'his words')) expect([told2(r.askId)?.how, told2(r.askId)?.chose, told2(r.askId)?.pressed]).toEqual([ended[31] === 'waits' ? 'spoke' : undefined, undefined, undefined])
    expect(asks.map((r: Raw) => [r.id.slice(-2), repliesToPointed(t as never, { thread: T, decisionId: r.askId, askKey: exactWords(r.ask) } as never, said)])).toEqual(hears)
    // Every message there is read, by a press too.
    expect(acts(t)[11]).toBe('reply')
  })

  describe('an option two decisions there offer', () => {
    const GO = { ...ASK, options: [{ label: 'Go' }, { label: 'Stop' }] }, both = (): Raw[] => [his(10, 1, [reply(11, 'A1', 11)]), his(20, 1, [kept(21, 'A2', 21, 'ask-trees2', 'Paint the fence?', { options: ['Go', 'Stop'] })]), his(30, 1, [{ ...asked(31, 'A3', 33), options: ['Go', 'Stop'] }])]
    it.each(['Go', 'Go\nafter lunch'])('typed in the box beside them, is the pick of none: "%s"', async (text) => {
      await put(both(), GO)
      const told = (await prepareThreadCapture({ task: { id: N, threads_on: true }, message: text, inChat: true, threadId: T, box: { re: tm(10), reply: rp(11), replies: ['A1'] } } as never))!.hint as Raw
      expect([told.endedQuestion.includes('Paint the fence?'), told.endedQuestion.includes(ASK.ask), told.pressed]).toEqual([true, true, undefined])
      const t = await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'], text })
      expect([ends(t), t.state, acts(t)[11]]).toEqual([{ 21: 'his words', 31: 'his words' }, 'working', 'reply'])
      // Only the label alone could be a pick of either; with words under it, it is his sentence from the start.
      expect(t.messages.at(-1).onQuestion.several).toBe(text === 'Go' ? true : undefined)
      // Read anew from what is stored: still no pick of either.
      expect(answeredAsksOn(t as never).map((x) => x.pick)).toEqual([undefined, undefined])
    })
    // Pressed: the page names the option, whatever words go with it. Typed: only the label and nothing more is a pick.
    it.each([['Go', false], ['Go', true], ['Go\nafter lunch', true]] as const)('given in the field of one, is the pick of that one, and the other waits: "%s" (pressed: %s)', async (text, pressed) => {
      const press = (ask: string) => (pressed ? { press: { ask, pick: 'Go' } } : {})
      await put(both(), GO)
      expect(ends(await type({ re: tm(20), reReplies: ['A2'], text, ...press('ask-trees2') }))).toEqual({ 21: 'Go', 31: 'waits' })
      await put(both(), GO)
      expect(ends(await type({ text, ...press((await card()).askId) }))).toEqual({ 21: 'waits', 31: 'Go' })
    })
    it('typed in the field of one over words of his, ends that one with no pick, and the other waits', async () => {
      await put(both(), GO)
      expect(ends(await type({ re: tm(20), reReplies: ['A2'], text: 'Go\nis too soon' }))).toEqual({ 21: 'his words', 31: 'waits' })
    })
  })

  it('leave a decision of another Request waiting', async () => {
    await put(beside(), ASK)
    const t = await type({ re: tm(40), reReply: { id: rp(41) }, reReplies: ['B1'] })
    expect([t.state, t.ask, acts(t)]).toEqual(['needs', ASK.ask, { 11: 'unread', 31: 'unread', 41: 'reply' }])
    expect(says(t)[31]).toBe('decide')
  })

  it.each<[string, Raw]>([['its box', { re: tm(30), reReplies: ['A2'] }], ['the card', {}]])('an option of the decision, pressed in the field of %s, is a choice, reads what stood in its Request, and nothing of another', async (_where, box) => {
    await put(beside(), ASK)
    const t = await type({ ...box, text: 'Quince' })
    expect([t.state, acts(t)]).toEqual(['working', { 11: 'reply', 31: 'choice', 41: 'unread' }])
    expect([says(t)[11] === 'read', says(t)[41], unreadOld(t)]).toEqual([false, 'read', ['40']])
  })

  it.each<[string, Raw]>([['the one that waits on him', { press: { ask: ASK.askId, pick: 'Quince' }, text: 'Quince' }], ['one the card keeps open beside it', { press: { ask: 'ask-trees2', pick: 'Blue' }, text: 'Blue' }], ['one he pressed in the chat', { via: 'chat', press: { ask: 'ask-trees2', pick: 'Blue' }, text: 'Blue' }]])('an option pressed on %s reads the rest of its Request, what came since excepted, and another decision there waits on', async (_which, press) => {
    const late = reply(12, 'A4', 61)
    await put([...twoAsks(), his(50, 1, [late])], ASK)
    const t = await type(press), first = press.text === 'Quince'
    expect(ends(t)).toEqual({ 21: first ? 'waits' : 'Blue', 31: first ? 'Quince' : 'waits', 41: 'waits' })
    expect([acts(t)[11], acts(t)[12]]).toEqual(['reply', 'unread'])
    expect([says(t)[11] === 'read', says(t)[12]]).toEqual([false, 'read'])
    expect(unreadOld(t)).not.toContain('10')
  })

  it('an option pressed is drawn so on the page before the server answers', async () => {
    await put(beside(), ASK)
    setChoiceReadsRead(() => true)
    const t = { ...await card(), status5: status5Of(await card() as never, Date.now()) } as never, sent = heardOn(t, undefined, 'Quince', at(60)) as Raw, pressed = pressedOn(t, [{ id: DECISION_KEY }], at(60)) as Raw
    expect([acts(sent)[11], acts(sent)[41]]).toEqual(['reply', 'unread'])
    expect(acts(pressed)).toEqual({ 11: 'reply', 31: 'choice', 41: 'unread' })
  })

  it.each(['Blue', 'Neither, plant a pear.'])('his answer to a question the card keeps open beside another reads on the page, from his press, what the server reads with it: "%s"', async (text) => {
    await put([...twoAsks(), his(50, 1, [reply(12, 'A4', 41)])], ASK)
    const was = { ...await card(), status5: status5Of(await card() as never, Date.now()) } as never, before = acts(was), box = { re: tm(20), replies: ['A2'], answers: true as const, seen: null }
    const page = [repliedOn(was, text, at(60), box), heardOn(was, undefined, text, at(60), box)] as Raw[]
    const server = acts(await type({ re: tm(20), reReplies: ['A2'], text }))
    expect(server, 'the updates of its Request').toMatchObject({ 11: 'reply', 12: 'reply' })
    for (const drawn of page) {
      for (const id of ['11', '12', '21']) expect(acts(drawn)[id], id).toBe(server[id])
      expect(ends(drawn)['21']).toBe(text === 'Blue' ? 'Blue' : 'his words')
      // Every other question is the server's to end.
      for (const id of ['31', '41']) expect(acts(drawn)[id]).toBe(before[id])
      expect(drawn.messages.map((m: Raw) => m.id), 'his answer stands in the question').toEqual((was as Raw).messages.map((m: Raw) => m.id))
    }
  })

  it('a Branch out reads the one it is on alone', async () => {
    await put(two())
    expect(acts(await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1', 'Z0'] }))).toEqual({ 11: 'reply', 31: 'unread', 41: 'unread' })
  })

  it('his "ok, thanks" in a box reads its Request as any words there do: what they say is not read', async () => {
    await put(two())
    expect(acts(await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'], text: 'ok, thanks' }))).toEqual({ 11: 'reply', 31: 'reply', 41: 'unread' })
  })

  // His card was drawn at 34; the update of 50 was filed before his act at 60, and he never saw it. The one of 20 he put aside until later.
  const DREW = at(34), LATER = { snoozed: { until: at(24 * 60 * 30), at: at(25), by: 'human' } }
  const unseen = (): Raw[] => [his(10, 1, [reply(11, 'A1', 11), reply(12, 'A2', 20, LATER), reply(32, 'A4', 50, { kind: 'update' })]), his(30, 1, [asked(31, 'A3', 33)])]
  it.each<[string, Raw, Raw]>([
    ['words typed there', { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }, { re: tm(10), reply: rp(11), replies: ['A1'], seen: null }],
    ['a press on an option', { text: 'Quince', press: { ask: ASK.askId, pick: 'Quince' } }, {}],
  ])('%s: what his card had not drawn stays his to read, one he put aside stays aside, on the server and on the page', async (what, over, box) => {
    await put(unseen(), ASK)
    const drawn = { ...await card(), status5: status5Of(await card() as never, Date.now()) } as never
    const press = over.press ? { press: { ...over.press, drewTo: DREW } } : { drewTo: DREW }
    const t = await type({ ...over, ...press })
    expect({ ...acts(t), 31: 0 }, what).toEqual({ 11: 'reply', 12: 'unread', 31: 0, 32: 'unread' })
    expect(acts(t)[31], what).not.toBe('unread')
    expect((t.messages[0].replies as Raw[]).find((r) => r.id === rp(12))!.snoozed.until, what).toBe(LATER.snoozed.until)
    setChoiceReadsRead(() => true)
    const page = (box.re ? heardOn(drawn, undefined, 'And the gate?', at(60), { ...box, drewTo: DREW } as never) : heardOn(drawn, undefined, 'Quince', at(60), undefined, undefined, undefined, DREW)) as Raw
    expect({ ...acts(page), 31: 0 }, what).toEqual({ 11: 'reply', 12: 'unread', 31: 0, 32: 'unread' })
    if (!box.re) expect(acts(pressedOn(drawn, [{ id: DECISION_KEY, drewTo: DREW }], at(60)) as Raw), what).toEqual({ 11: 'reply', 12: 'unread', 31: 'choice', 32: 'unread' })
    // A client that says nothing of its card: all that stood there by the server's clock, but the one put aside.
    await put(unseen(), ASK)
    expect({ ...acts(await type(over)), 31: 0 }, what).toEqual({ 11: 'reply', 12: 'unread', 31: 0, 32: 'reply' })
  })

  it.each<[string, Raw, Raw]>([
    ['words typed there', { re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'] }, { re: tm(10), reply: rp(11), replies: ['A1'], seen: null }],
    ['a press on an option', { text: 'Quince', press: { ask: ASK.askId, pick: 'Quince' } }, {}],
  ])('%s: a message drawn before his act that his page says was not on his screen stays his to read, and one after it there does not', async (what, over, box) => {
    await put([his(10, 1, [reply(11, 'A1', 11), reply(12, 'A2', 20), reply(13, 'A3', 30)]), his(30, 1, [asked(31, 'A4', 33)])], ASK)
    const less = drewLess(DREW, [rp(12)]), was = { ...await card(), status5: status5Of(await card() as never, Date.now()) } as never
    const page = (box.re ? heardOn(was, undefined, 'And the gate?', at(60), { ...box, drewTo: less } as never) : heardOn(was, undefined, 'Quince', at(60), undefined, undefined, undefined, less)) as Raw
    const t = await type({ ...over, ...(over.press ? { press: { ...over.press, drewTo: less } } : { drewTo: less }) })
    for (const [who, x] of [['the server', t], ['the page', page]] as const) expect({ ...acts(x), 31: 0 }, `${what}, ${who}`).toEqual({ 11: 'reply', 12: 'unread', 13: 'reply', 31: 0 })
    expect(status5Of(t as never, Date.now()).messages[rp(12)], 'the record goes on asking him to read it').toBe('read')
    if (!box.re) expect(acts(pressedOn(was, [{ id: DECISION_KEY, drewTo: less }], at(60)) as Raw)[12]).toBe('unread')
  })

  it('the reach goes over every hop as it is; one that is no time, or names what is no reply, is dropped', () => {
    const less = drewLess(DREW, [rp(11), rp(12)]), box = { re: tm(10), drewTo: less }, press = { ask: ASK.askId, drewTo: less }
    expect([boxOfWire(boxWire(box))?.drewTo, pressOfWire(pressWire(press))?.drewTo, drewTime(less), [...drewNot(less)]]).toEqual([less, less, DREW, [rp(11), rp(12)]])
    expect([drewLess(less, []), drewLess(undefined, [rp(11)]), [...drewNot(DREW)]]).toEqual([DREW, undefined, []])
    expect([drewToOf(`soon -${rp(11)}`), drewToOf(`${DREW} -tm-1`), drewToOf(DREW)]).toEqual([{}, {}, { drewTo: DREW }])
    // Of a decision no id names, it goes alone, and only with a thread: in a box it is the box's, and a send to no thread names a question or nothing.
    const alone = { drewTo: less }, wire = pressWire(alone)
    expect([wire, threadPressOf(wire), followUpWire(wire), holdWire(wire)]).toEqual([{ threadDrewTo: less }, alone, wire, {}])
    expect([threadPressOf(boxWire(box)), threadPressOf(pressWire(press)), threadPressOf({ threadAsk: 'two words', threadDrewTo: less }), threadPressOf({})]).toEqual([undefined, press, undefined, undefined])
    // A release from before reads the whole string as the time it begins with.
    expect([at(33) <= less, DREW <= less, at(35) <= less]).toEqual([true, true, false])
  })

  it('a press reads, beside a later one in the same box, the answer he had before him by its own name', async () => {
    await put(unseen(), ASK)
    expect(answersReadWith({ ...await card(), status5: status5Of(await card() as never, Date.now()) } as never, DREW)).toEqual([{ id: '#1 A1', at: at(11) }])
  })

  it('answer no decision his card had not drawn, and the page says how far it went by the newest message it holds', async () => {
    await put([his(10, 1, [reply(11, 'A1', 11)]), his(30, 1, [asked(31, 'A2', 33)])], ASK)
    expect(drawnTo(await card() as never)).toBe(at(33))
    const t = await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'], drewTo: at(11) })
    expect([t.state, acts(t)]).toEqual(['needs', { 11: 'reply', 31: 'unread' }])
  })

  it('a card with no message of its task goes as far as the thread itself, so the first that comes is news', () => {
    expect(drawnTo({ messages: [his(10, 1)], createdAt: at(5) } as never)).toBe(at(5))
  })

  it('answer the decision, and leave a later message in the same words that his card had not drawn', async () => {
    const twice = (): Raw[] => [his(30, 1, [asked(31, 'A3', 33), reply(32, 'A4', 50, { text: ASK.ask })])]
    for (const [drewTo, how] of [[DREW, 'unread'], [at(50), 'reply']] as const) {
      await put(twice(), ASK)
      const t = await type({ text: 'Neither, plant a pear.', drewTo })
      expect([t.state, acts(t)[32]], drewTo).toEqual(['working', how])
    }
  })

  it('leave the message they name when its task wrote more into it after the card was drawn', async () => {
    const grew = { filedAt: at(11) }
    for (const [min, how] of [[50, 'unread'], [20, 'reply']] as const) {
      await put([his(10, 1, [reply(11, 'A1', min, grew)])])
      expect(acts(await type({ re: tm(10), reReplies: ['A1'], drewTo: DREW })), String(min)).toEqual({ 11: how })
    }
  })

  // The decision's own field names the question and no box. What came as he typed is a result of its task, so the question is no longer the last word of its Request.
  describe('typed in the own field of a decision, a result just come', () => {
    const NAMED = { press: { ask: ASK.askId, drewTo: at(33) } }, PICKED = { press: { ...NAMED.press, pick: 'Quince' } }, WALLS = { ask: 'Red or white?', askId: 'ask-walls1' }
    const shelf = (over: Raw = {}, late: Raw = reply(42, 'A3', 42)) => [his(10, 1, [reply(11, 'A1', 11), { ...asked(33, 'A2', 33), ...over }, late])]
    const kept = shelf({ keptOpen: at(42) })
    it.each<[string, Raw, Raw[], Raw, string]>([
      ['the card waits on it', ASK, shelf(), NAMED, 'reply'],
      ['the send names no question, as from the foot of the card', ASK, shelf(), { drewTo: at(33) }, 'reply'],
      ['the task went on working and keeps it open', { state: 'working', askId: ASK.askId }, kept, NAMED, 'reply'],
      ['the task has answered and keeps it open', { state: 'answered' }, kept, NAMED, 'reply'],
      ['the card waits on another question by now', { ...ASK, ...WALLS, options: [{ label: 'Red' }, { label: 'White' }], needsAt: at(42) }, shelf({ keptOpen: at(42), undecided: true }, { ...asked(42, 'A3', 42), ...WALLS, options: ['Red', 'White'] }), NAMED, 'reply'],
      ['an option with words of his', ASK, shelf(), { text: 'Quince\n\nbut the smaller one', ...PICKED }, 'choice'],
      ['an option with words of his, the task at work again', { state: 'working' }, kept, { text: 'Quince\n\nbut the smaller one', ...PICKED }, 'choice'],
      ['an option alone, the task at work again', { state: 'working' }, kept, { text: 'Quince', ...PICKED }, 'choice'],
    ])('read what his card had drawn before them and answer that question alone: %s', async (_name, state, messages, over, how) => {
      await put(messages, state)
      const t = await type({ text: 'Take the smaller one', ...over })
      expect(acts(t)).toEqual({ 11: 'reply', 33: how, 42: 'unread' })
      expect(says(t)).toMatchObject({ 11: 'acknowledged', 33: 'acknowledged' })
      expect(['decide', 'read']).toContain(says(t)[42])
    })
    // The other question of the Request, still open.
    const WATER = { ask: 'Who waters the beds?', askId: 'ask-water1', options: ['Ada', 'Ben'] }
    const both = (late: Raw[] = [reply(42, 'A4', 42)], over: Raw = {}) => [his(10, 1, [reply(11, 'A1', 11), { ...asked(12, 'A2', 12), ...WATER, undecided: true, keptOpen: at(33) }, { ...asked(33, 'A3', 33), ...over }, ...late])]
    it.each<[string, Raw, Raw[]]>([
      ['the card waits on the one he answers', ASK, both()],
      ['nothing came after the question', ASK, both([])],
      ['the task at work again', { state: 'working' }, both(undefined, { undecided: true, keptOpen: at(42) })],
    ])('leave another decision of that Request waiting: %s', async (_name, state, messages) => {
      await put(messages, state)
      const t = await type({ text: 'Take the smaller one', ...NAMED })
      expect(acts(t)).toMatchObject({ 11: 'reply', 12: 'unread', 33: 'reply' })
      expect(says(t)).toMatchObject({ 12: 'decide', 33: 'acknowledged' })
      // The page draws the same before the server answers.
      const drawn = heardOn({ id: T, title: 'Quince beds', createdAt: at(0), updatedAt: at(40), messages, ...state } as never, undefined, 'Take the smaller one', at(60), undefined, undefined, undefined, at(33)) as Raw
      if (state.state === 'needs') expect(acts(drawn)).toMatchObject({ 11: 'reply', 12: 'unread' })
      expect(says(drawn)).toMatchObject({ 12: 'decide' })
    })
    it('and so by the send of the task\'s own card, the agent told of the one he answered', async () => {
      await put(both([]), ASK)
      const plan = (await prepareThreadCapture({ task: { id: N, threads_on: true }, message: 'Take the smaller one', inChat: true, threadId: T, press: NAMED.press } as never))!
      await plan.commit({ told: true })
      const t = await card()
      expect(plan.hint).toMatchObject({ endedQuestion: `"${ASK.ask}" (${ASK.askId})` })
      expect(acts(t)).toEqual({ 11: 'reply', 12: 'unread', 33: 'reply' })
    })
    // A result under the two questions, which his card had drawn or had not.
    it.each<[string, Raw[], Raw]>([
      ['the card itself', both([]), { drewTo: at(33) }],
      ['the card itself, a result just come', both(), { drewTo: at(33) }],
      ['the Request, as from the foot of the card', both(), { re: tm(10), drewTo: at(33) }],
      ['the Request, a result under them he had before him', both(), { re: tm(10), drewTo: at(42) }],
      ['a Reply on that result', both(), { re: tm(10), reReply: { id: rp(42) }, reReplies: ['A4'], drewTo: at(42) }],
    ])('and words that name none answer both: %s', async (_name, messages, over) => {
      await put(messages, ASK)
      const t = await type({ text: 'Take the smaller one', ...over })
      expect(acts(t)).toMatchObject({ 11: 'reply', 12: 'reply', 33: 'reply', ...(messages[0]!.replies.length > 3 ? { 42: over.drewTo === at(42) ? 'reply' : 'unread' } : {}) })
      expect([t.state, says(t)[12], says(t)[33]]).toEqual(['working', 'acknowledged', 'acknowledged'])
    })
    it('end nothing and read nothing by a question no message of the card holds', async () => {
      await put([his(10, 1, [reply(11, 'A1', 11), asked(33, 'A2', 33)])], ASK)
      const t = await type({ text: 'Answer to "Who mends the gate?": Me, on Friday', press: { ask: 'ask-gone1', drewTo: at(33) } })
      expect(acts(t)).toEqual({ 11: 'unread', 33: 'unread' })
      expect(says(t)).toMatchObject({ 33: 'decide' })
    })
    it('and in a field of its letter, which names the message the question stands in', async () => {
      await put(shelf(), ASK)
      expect(acts(await type({ text: 'Take the smaller one', re: tm(10), reReplies: ['A2'], drewTo: at(33) }))).toMatchObject({ 11: 'reply', 42: 'unread' })
    })
    it('his thanks there read as any words there do', async () => {
      await put(shelf(), ASK)
      expect(acts(await type({ text: 'ok, thanks', ...NAMED }))).toMatchObject({ 11: 'reply', 42: 'unread' })
    })
  })

  it.each<[string, Raw]>([
    ['an option of it', { text: 'Me', press: { ask: 'ask-gone1', pick: 'Me' } }],
    ['words of his', { text: 'Ada does, on Friday', press: { ask: 'ask-gone1' } }],
    ['its words quoted', { text: 'Answer to "Who mends the gate?": Me', press: { ask: 'ask-gone1' } }],
  ])('to an older question of its task the card only showed leave its own decision waiting: %s', async (_what, over) => {
    const was = [{ id: 'ask-gone1', ask: 'Who mends the gate?', at: at(5), options: ['Me', 'Ada'] }]
    await put([his(10, 1, [reply(11, 'A1', 11), { ...asked(33, 'A2', 33), text: 'The medlar is early, the quince is late.' }])], { ...ASK, reportAsk: { id: 'ask-other1', ask: 'Which gate?', at: at(20), was } })
    expect(says(await card())).toMatchObject({ 33: 'decide' })
    const t = await type(over), own = t.messages[0].replies.find((r: Raw) => r.id === rp(33))
    expect([t.state, t.askId, own.kind, own.acted]).toEqual(['needs', ASK.askId, 'ask', undefined])
    expect(says(t)).toMatchObject({ 33: 'decide' })
    // The older one is kept with his answer.
    expect(t.messages[0].replies.filter((r: Raw) => r.askId === 'ask-gone1').map((r: Raw) => [r.kind, !!r.acted])).toEqual([['ask', true]])
  })

  it('on a message he had put aside read that one', async () => {
    await put([his(10, 1, [reply(11, 'A1', 11, LATER), reply(12, 'A2', 20)])])
    expect(acts(await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'], drewTo: at(20) }))).toEqual({ 11: 'reply', 12: 'reply' })
  })

  it('are drawn so on the page before the server answers', async () => {
    await put(two(READ))
    const t = await card(), drawn = heardOn({ ...t, status5: status5Of(t as never, Date.now()) } as never, undefined, 'And the gate?', at(60), { re: tm(10), reply: rp(11), replies: ['A1'], seen: null }) as Raw
    expect(acts(drawn)).toEqual({ 11: 'ack', 31: 'reply', 41: 'unread' })
    expect(Object.entries(drawn.status5.messages).filter(([id, s]) => id.startsWith('rp-') && s === 'read').map(([id]) => id)).toEqual([rp(41)])
  })

  it('leave a message a merge brought into their Request after the card was drawn', async () => {
    for (const [drewTo, how] of [[DREW, 'unread'], [at(50), 'reply']] as const) {
      await put([his(10, 1, [reply(11, 'A1', 11)]), his(30, 1, [reply(31, 'A2', 31)], { mergedFrom: 'th-0000000be009', mergedAt: at(50) })])
      expect(acts(await type({ re: tm(10), reReply: { id: rp(11) }, reReplies: ['A1'], drewTo })), drewTo).toEqual({ 11: 'reply', 31: how })
    }
  })

  // The two records of what he read: the act on each message, and the older marks every count and close still asks.
  const records = (t: Raw) => ({ acts: acts(t), old: Object.fromEntries(exchangesOf(t as never).filter((x) => x.answer).map((x) => [x.messages[0]!.id.slice(-2), x.known])) })
  it('a press on a question he answered before reads the rest of its own Request, and nothing of another, on both records', async () => {
    const over = { ...kept(21, 'A2', 21, 'ask-trees2', 'Paint the fence?'), acted: { at: at(25), how: 'choice', pick: { label: 'White' } }, undecided: undefined, keptOpen: undefined }
    await put([his(10, 1, [reply(11, 'A1', 11)]), his(20, 1, [over]), his(40, 2, [reply(41, 'B1', 41)])])
    expect(records(await type({ press: { ask: 'ask-trees2', pick: 'Blue', drewTo: at(45) }, text: 'Blue' }))).toMatchObject({ acts: { 11: 'reply', 41: 'unread' }, old: { 10: true, 40: false } })
  })

  describe('his "ok, thanks" to the card as a whole', () => {
    const newest = (): Raw[] => [his(10, 1, [reply(11, 'A1', 11)]), his(40, 2, [reply(41, 'B1', 41)]), his(50, 2, [reply(51, 'B2', 51)])]
    it.each<[string, Raw, boolean]>([
      ['all it had drawn', { drewTo: at(51) }, true],
      ['a message came since', { drewTo: at(41) }, false],
      ['a client that says nothing of its card', {}, true],
    ])('acts on no reply, as any words to the card, and the older record reads what it had drawn: %s', async (_what, over, last) => {
      await put(newest())
      const r = records(await type({ text: 'ok, thanks', ...over }))
      expect(r.acts).toEqual({ 11: 'unread', 41: 'unread', 51: 'unread' })
      expect([r.old[40], r.old[50]]).toEqual([true, last])
    })
    it('typed in the chat reads nothing on either, until the agent says it goes on from the last one: then that and the summary written after it', async () => {
      const summary = { reply: 'All beds hold quinces now.', replyAt: at(55), reply_by: BY }
      await put([his(10, 1, [reply(11, 'A1', 11)]), his(50, 2, [reply(51, 'B2', 51)])], summary)
      const t = await type({ text: 'ok, thanks', via: 'chat' })
      expect([records(t), summaryUnread(t as never)]).toEqual([{ acts: { 11: 'unread', 51: 'unread' }, old: { 10: false, 50: false } }, true])
      expect(await readByHisWords(N, [{ thread: T, his: t.messages.at(-1).id }], Date.parse(at(62)))).toEqual([])
      const is = await card()
      expect([records(is), summaryUnread(is as never)]).toEqual([{ acts: { 11: 'unread', 51: 'reply' }, old: { 10: false, 50: true } }, false])
    })
  })
})

/**
 * A decision he answered never comes back as a new message (2026-12-29). One turn writes it twice: the card line puts it on the card and stores
 * it as a message, then the turn's end puts its own words into that message, and those can be shorter. The card goes on saying the longer ones,
 * so at the write after his answer no message had the very words it took off, and they were filed as news. Which message they are is known by its
 * id (OrgThread.last), never by the two texts. Through the store, on both backends. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answered-decision-once'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
const SID = 'sess-garden-paint', KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden' }
const long = (what: string, n: number) => Array.from({ length: n }, (_, i) => `${what}, point ${i + 1}: ${'the posts by the gate and by the wall wait for it, '.repeat(6)}and that is all of ${i + 1}.`).join('\n\n')
const OLDER = long('The wood', 9), NEWER = long('The paint', 9), ASK = 'Shall I paint the fence green or grey?', HEAD = 'Both paints are in the shed.'
/** What the card line put on the card, and what the turn's end filed of the same block. */
const TURNS: Record<string, [line: string, end: string]> = {
  'the same words': [NEWER, NEWER],
  'the line has the question too': [`${NEWER}\n\n${ASK}`, NEWER],
  'a short one, the line has the question too': [`${HEAD}\n\n${ASK}`, HEAD],
  'the line has a paragraph more above': [`${HEAD}\n\n${NEWER}`, NEWER],
  'the end says it otherwise': [NEWER, 'The paint, told otherwise: the shed has both.'],
}
const NEXT: Record<string, Any> = {
  'the agent says how it goes': { state: 'working', reply: 'The brushes are ordered.' },
  'the agent asks the next thing': { state: 'needs', ask: 'Which day?', options: [{ label: 'Monday' }, { label: 'Friday' }], reply: 'Two days are free.', ...KIND },
}

let n = 0
describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-12-20T08:00:00.000Z'))
  })
  beforeEach(() => setAnswerBeforeAsk(false))
  afterAll(async () => { vi.useRealTimers(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  let node = '', id = '', turns = 0
  const later = (s = 60) => vi.setSystemTime(Date.now() + s * 1000), now = () => new Date().toISOString()
  const read = async (): Promise<Any> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
  const replies = (t: Any): Any[] => t.messages.flatMap((m: Any) => m.replies ?? [])
  const says = (patch: Any) => store.patchThread(node, id, patch, `task:${node}`, { sid: SID, host: '__local__' } as Any)
  /** A turn that asks: its line, then its end, which files the block under his message. */
  const asks = async (ask: string, options: string[], line: string, end: string) => {
    const began = now(), row = `msg-${++turns}`, under = [(await read()).messages.at(-1).id]
    await writtenByTurn({ sid: SID, at: began, row } as Any, () => says({ state: 'needs', ask, options: options.map((label) => ({ label })), reply: line, ...KIND }))
    later(1)
    await store.setThreadAnswers(node, new Map(under.map((m) => [m, { text: end, at: now(), sid: SID, part: true, msgId: row }])) as Any, { asked: { sid: SID, began, since: began, replies: new Map([[id, { ask: true, text: end, under }]]) } } as Any)
  }
  const answers = async (how: string, label: string) => {
    // Typed, his words end the question by the switch that is on for everybody: no word of his is read for a yes.
    if (how === 'typed') setAnswerBeforeAsk(true)
    const t = await read()
    await store.fileThreadMessage(node, { text: how === 'pressed' ? label : 'Take the one that is in the shed, please.', via: 'follow-up', threadId: id, at: now(), ...(how === 'pressed' ? { answers: { ask_id: t.askId } } : {}) } as Any)
    later()
  }
  const unread = (t: Any): string[] => { const s = status5Of(t, Date.now()).messages as Record<string, string>; return replies(t).filter((r) => s[r.id] === 'read').map((r) => r.text) }
  const start = async () => {
    node = `garden-paint-${++n}`
    id = (await store.fileThreadMessage(node, { text: 'What about the fence?', via: 'chat', at: now(), sid: SID } as Any)).thread.id
    later(); await asks('Larch or oak?', ['Larch', 'Oak'], OLDER, OLDER); later(); await answers('pressed', 'Larch')
  }

  it.each(Object.keys(TURNS).flatMap((k) => ['pressed', 'typed'].flatMap((how) => Object.keys(NEXT).map((next) => [k, how, next] as const))))('%s, %s: nothing of it is new to him after his answer, when %s', async (k, how, next) => {
    const [line, end] = TURNS[k]!
    await start(); await asks(ASK, ['Green', 'Grey'], line, end); later()
    const was = await read(), asked = replies(was).find((r) => r.id === was.last)
    expect([asked.kind, asked.askId]).toEqual(['ask', was.askId])
    await answers(how, 'Green')
    expect(status5Of(await read(), Date.now()).thread, 'his answer is the last word').toBe('wip')
    // Words he typed have their answer before he is asked again.
    for (const patch of [...(how === 'typed' ? [{ state: 'answered', reply: 'I take that one.' }] : []), NEXT[next], { state: 'working', reply: 'It is half done.' }]) { await says(patch); later() }
    const t = await read(), its = replies(t), said = its.find((r) => r.id === asked.id)
    expect(unread(t).filter((x) => ![NEXT[next].reply, 'It is half done.', 'I take that one.'].includes(x))).toEqual([])
    expect(['choice', 'reply']).toContain(said.acted.how)
    // No word of either is lost, and only words that differ stand beside it: behind Earlier, read.
    for (const w of [OLDER, line, end]) expect(its.some((r) => r.text.includes(w)), w.slice(0, 40)).toBe(true)
    const beside = its.filter((r) => r.id !== asked.id && (r.text.includes('The paint') || r.text.includes(HEAD)))
    if (k === 'the end says it otherwise') expect(beside).toMatchObject([{ text: line, acted: { how: 'legacy' }, stoodUnder: asked.askId }])
    else expect(beside).toEqual([])
    expect(its.filter((r) => r.text.includes('The wood')).map((r) => r.acted?.how)).toEqual(['choice'])
  })

  // He writes something else on the card, so the question stays open and its message says less than the card.
  it.each(Object.keys(NEXT).concat('the agent answers').flatMap((next) => ['above', 'below'].map((more) => [more, next] as const)))('he never answered it, and the card holds words more %s: they stay his to read when %s', async (more, next) => {
    const [line, end, only] = more === 'above' ? [`${HEAD}\n\n${NEWER}`, NEWER, HEAD] : [`${NEWER}\n\n${HEAD}`, NEWER, HEAD]
    await start(); await asks(ASK, ['Green', 'Grey'], line, end); later()
    await store.fileThreadMessage(node, { text: 'And the gate, number 5?', via: 'follow-up', threadId: id, at: now() } as Any); later()
    const was = await read(), asked = replies(was).find((r) => r.id === was.last)
    expect([was.state, asked.kind, asked.text, asked.acted]).toEqual(['working', 'ask', end, undefined])
    await says(NEXT[next] ?? { state: 'answered', reply: 'It is all painted.' }); later()
    expect(unread(await read()).some((x) => x.includes(only))).toBe(true)
  })

  it('an answer he acknowledged, taken back after the next write: it is his to read again, and no word of it is lost', async () => {
    const [line, end] = TURNS['the line has a paragraph more above']!
    await start()
    const began = now(), row = `msg-${++turns}`, mine = (await read()).messages.at(-1)
    await writtenByTurn({ sid: SID, at: began, row } as Any, () => says({ state: 'answered', reply: line }))
    later(1)
    await store.setThreadAnswers(node, new Map([[mine.id, { text: end, at: now(), sid: SID, msgId: row }]]) as Any)
    later()
    const its = (await read()).messages.find((m: Any) => m.replies?.some((r: Any) => !r.acted && r.text.includes(end))), said = its.replies.find((r: Any) => !r.acted && r.text.includes(end))
    const pressed = await store.patchThread(node, id, { ack_replies: [{ req: its.req, name: said.name }] } as Any, 'human') as Any; later()
    expect(unread(await read())).toEqual([])
    await says({ state: 'working', reply: 'The brushes are ordered.' }); later()
    const press = pressed.ackUndo.at(-1)
    await store.patchThread(node, id, { unack: { at: press.at, boxes: press.boxes } } as Any, 'human')
    const t = await read()
    expect(unread(t).some((x) => x.includes(end))).toBe(true)
    for (const w of [line, end]) expect(replies(t).some((r) => r.text.includes(w)), w.slice(0, 40)).toBe(true)
  })

  it.each(Object.keys(TURNS))('%s, and he has not answered when another decision takes its place: no word of it turns read or is lost', async (k) => {
    const [line, end] = TURNS[k]!
    await start(); await asks(ASK, ['Green', 'Grey'], line, end); later()
    await says({ state: 'answered', reply: 'The shed was locked, so nothing is painted yet.' }); later()
    const t = await read(), its = replies(t)
    for (const r of its) if (r.text.includes('The paint') || r.text.includes(HEAD)) expect(['ack', 'reply', 'choice'], r.text.slice(0, 40)).not.toContain(r.acted?.how)
    expect(its.some((r) => r.text.includes(end))).toBe(true)
  })
})

/**
 * What is gone of the decisions he settled, found and added (src/core/org/thread-questions-lost.ts and
 * thread-questions-back.ts through the one run of thread-one-shape-run.ts, step questions): the question his pick was on,
 * where only the pick stands, and the choices whole where the question keeps its labels alone. Read from his own message,
 * the item, or the node as its git history had it. And which one he picked, on a question that does not say it. A temp home with a real git repository; invented words.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-questions-lost'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { setBoardChoice } from '../../../src/core/boards/board-items.js'
import { setBoardHtml } from '../../../src/core/boards/board-store.js'
import { answerLetter, sendLetter } from '../../../src/core/human-inbox/store.js'
import { choicesOf } from '../../../src/core/org/thread-ask-choices.js'
import { threadGroupOf } from '../../../src/core/org/thread-groups.js'
import { BEFORE_DIR, runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { rewriteThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), TH = 'th-00000000000a', AK = 'ak-0000000001'
const git = (min: number, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: WALNUT_HOME, env: { ...process.env, GIT_AUTHOR_DATE: at(min), GIT_COMMITTER_DATE: at(min) } })
const put = async (node: string, threads: Raw[]) => { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads })) }
/** The node's file as it is now, as a version of that minute. */
const version = (min: number) => { git(min, 'init', '-q'); git(min, 'add', '-A'); git(min, 'commit', '-qm', 'x', '--allow-empty') }
const stored = async (node = 'bed-a'): Promise<Raw[]> => withoutWhichMessage((await storedThreads(node)).stored as Raw).threads

const OPTIONS = [{ id: 'wood', label: 'Oak', detail: 'Lasts ten years.', recommended: true }, { id: 'ash', label: 'Ash', detail: 'Bends without a crack.' }]
const WHOLE = [{ label: 'Oak', id: 'wood', detail: 'Lasts ten years.', recommended: true }, { label: 'Ash', id: 'ash', detail: 'Bends without a crack.' }]
const said = (k: number, text: string, more: Raw = {}): Raw => ({ name: `A${k}`, id: `rp-00000000000${k}`, n: k + 1, at: at(k), filedAt: at(k), kind: 'answer', from: 'summary', text, acted: { at: at(k + 1), how: 'ack' }, ...more })
const his = (more: Raw = {}): Raw => ({ id: 'tm-00000000000a', at: at(1), text: 'Which wood for the frame?', via: 'chat', n: 1, req: 1, round: 'A', answer: { text: 'Two would do.', at: at(2) }, readAt: at(3), replies: [said(2, 'Two would do.')], ...more })
const pick = (more: Raw = {}): Raw => ({ id: 'tm-00000000000b', at: at(40), text: 'Oak', via: 'follow-up', n: 4, chose: true, notLive: true, readsNothing: true, answers: { ask_id: AK }, ...more })
const thread = (more: Raw = {}): Raw => ({ id: TH, title: 'Frame', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(50), reply: 'Two would do.', replyAt: at(2), messages: [his(), pick()], nextN: 5, ...more })
/** The thread while it asked. */
const asking = (more: Raw = {}): Raw => thread({ state: 'needs', needsAt: at(20), ask: 'Oak or ash?', askId: AK, options: OPTIONS, updatedAt: at(20), messages: [his()], ...more })
const question = (more: Raw = {}): Raw => said(20, 'Both would hold. Oak or ash?', { name: 'A2', id: 'rp-00000000ques', n: 3, kind: 'ask', from: 'ask', ask: 'Oak or ash?', askId: AK, options: ['Oak', 'Ash'], acted: { at: at(40), how: 'choice' }, ...more })
const dry = (o: Raw = {}) => runOneShape({ dryRun: true, step: 'questions', ...o })
const both = async () => { const first = await dry(); return { first, wrote: await runOneShape({ step: 'questions', dryRunAt: first.at }) } }
const repliesOf = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((h: Raw | undefined) => h?.replies ?? [])
const NO_WORDS = /oak|ash\b|bends|lasts|hold|frame|two would/i

beforeEach(async () => { _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([false, true])('sqlite %s', (database) => {
  /** The node in the store, its git file beside it whatever the store is. */
  const hold = async (threads: Raw[]) => {
    await put('bed-a', threads)
    if (!database) return
    _resetThreadsBackendForTesting(true)
    await rewriteThreads('bed-a', (s) => ({ file: { ...(s as object), version: 1, taskId: 'bed-a', threads }, ids: new Set(threads.map((t) => t.id)) }) as never)
  }

  it('the question his pick was on comes back where only the pick stands: its words, choices and time, settled by the pick, and nothing else moves', async () => {
    await put('bed-a', [asking()]); version(25)
    const now = thread(); await hold([now])
    const { first, wrote } = await both()
    expect(first.questions_lost!.picks).toMatchObject({ all: 1, with_message: 0, asked_still: 0, no_message: { open: 1, closed: 0 }, found: { git: { whole: 1, labels: 0, words: 0 } }, no_source: { count: 0 } })
    expect([first.not_adding_up.count, wrote.not_adding_up.count, wrote.nodes.written, wrote.questions]).toEqual([0, 0, 1, { asked: 1, choices: 0, picks: 0, threads: 1, by: { git: 1 }, asked_open: [{ node: 'bed-a', thread: TH, reply: expect.stringMatching(/^rp-/), message: 'tm-00000000000b' }], left: { count: 0, first: [], more: 0 }, why: {} }])
    expect([wrote.after.unread, wrote.after.decisions, wrote.after.unanswered, wrote.after.messages]).toEqual([wrote.before.unread, wrote.before.decisions, wrote.before.unanswered, wrote.before.messages + 1])
    const [is] = await stored(), q = repliesOf(is!)[1]!
    expect(q).toEqual({ name: 'A3', id: q.id, n: 5, at: at(20), filedAt: at(20), kind: 'ask', from: 'ask', text: 'Oak or ash?', ask: 'Oak or ash?', options: ['Oak', 'Ash'], choices: WHOLE, askId: AK, acted: { at: at(40), how: 'choice', pick: { id: 'wood', label: 'Oak' } } })
    // Only that message is new.
    expect({ ...is, nextN: 5, messages: [{ ...is!.messages[0], replies: [is!.messages[0].replies[0]] }, is!.messages[1]] }).toEqual(now)
    expect(JSON.stringify([first, wrote])).not.toMatch(NO_WORDS)
    const again = await dry()
    expect([again.questions_lost!.picks.with_message, again.nodes.to_write, again.questions!.asked]).toEqual([1, 0, 0])
    const back = await takeOneShapeBack('all', { dryRun: true, step: 'questions' }); await takeOneShapeBack('all', { dryRunAt: back.at, step: 'questions' })
    expect({ ...(await stored())[0], nextN: 5 }).toEqual(now)
  })

  it('a question that kept its labels alone gets their detail, from the version that still asked it; its words and labels stay', async () => {
    await put('bed-a', [asking({ messages: [his({ replies: [said(2, 'Two would do.'), question({ acted: undefined })] })] })]); version(25)
    const now = thread({ messages: [his({ replies: [said(2, 'Two would do.'), question()] }), pick()] }); await put('bed-a', [now]); version(41); await hold([now])
    const { first, wrote } = await both()
    expect([first.questions_lost!.picks.with_message, first.questions_lost!.labels_only]).toEqual([1, { all: 1, asked_still: 0, found: { took: 0, item: 0, copy: 0, git: 1 }, nothing_more: 0, no_source: { count: 0, why: {}, by_day: {}, first: [] } }])
    expect([wrote.questions!.choices, wrote.questions!.picks, wrote.not_adding_up.count]).toEqual([1, 1, 0])
    const [is] = await stored(), q = repliesOf(is!)[1]!
    expect([q, choicesOf(q as never)]).toEqual([{ ...JSON.parse(JSON.stringify(question())), choices: WHOLE, acted: { at: at(40), how: 'choice', pick: { id: 'wood', label: 'Oak' } } }, WHOLE])
    const back = await takeOneShapeBack('all', { dryRun: true, step: 'questions' }); await takeOneShapeBack('all', { dryRunAt: back.at, step: 'questions' })
    expect((await stored())[0]).toEqual(JSON.parse(JSON.stringify(now)))
  })
})

const labels = (r: Raw) => r.questions_lost.labels_only
it('his own message, the item on the thread and a copy of the node say it too, each named; of labels alone nothing is added', async () => {
  const id = (k: number) => `th-0000000000a${k}`, ak = (k: number) => `ak-000000000${k}`
  const own = (k: number, more: Raw = {}, q: Raw = {}): Raw => thread({ id: id(k), messages: [his({ id: `tm-000000000a${k}0`, replies: [said(2, 'Two would do.', { id: `rp-000000000a${k}0` }), question({ id: `rp-000000000a${k}1`, askId: ak(k), ...q })] }), pick({ id: `tm-000000000a${k}1`, answers: { ask_id: ak(k) } })], ...more })
  const taken = thread({ id: id(1), messages: [his(), pick({ answers: { ask_id: ak(1) }, took: { ask: 'Oak or ash?', options: OPTIONS, askId: ak(1), needsAt: at(20) } })] })
  const letter = own(2, { title: 'Oak or ash?', opener: { text: 'Oak or ash?', at: at(0), from: 'letter', by: 'agent' }, letter: { id: 'lt-frame', done: true, options: [{ id: 'wood', label: 'Oak', description: 'Lasts ten years.', recommended: true }, { id: 'ash', label: 'Ash', description: 'Bends without a crack.' }] } }, { options: undefined })
  await put('bed-a', [taken, letter, own(3), own(4)])
  await fsp.mkdir(path.join(WALNUT_HOME, BEFORE_DIR), { recursive: true })
  const copy = [asking({ id: id(3), askId: ak(3), messages: [] }), asking({ id: id(4), askId: ak(4), options: [{ id: 'a', label: 'Oak' }, { id: 'b', label: 'Ash' }], messages: [] })]
  await fsp.writeFile(path.join(WALNUT_HOME, BEFORE_DIR, 'bed-a.json'), JSON.stringify({ version: 1, taskId: 'bed-a', threads: copy }))
  await fsp.writeFile(path.join(WALNUT_HOME, BEFORE_DIR, 'run.json'), JSON.stringify({ version: 1, nodes: { 'bed-a': { at: at(30), steps: ['told'], copies: ['bed-a.json'], made: { 'bed-a.json': { steps: ['told'], at: at(30) } } } } }))
  const { first, wrote } = await both()
  expect(first.questions_lost!.picks).toMatchObject({ all: 4, with_message: 3, found: { took: { whole: 1 } } })
  expect(labels(first)).toMatchObject({ all: 3, found: { took: 0, item: 1, copy: 1, git: 0 }, nothing_more: 1, no_source: { count: 0 } })
  expect([wrote.questions!.by, wrote.questions!.why, wrote.not_adding_up.count]).toEqual([{ took: 1 + 2, item: 1, copy: 1 }, {}, 0])
  const is = await stored()
  expect(is.map((t) => repliesOf(t)[1]!.choices)).toEqual([WHOLE, WHOLE, WHOLE, undefined])
  // A question asked on that thread once the letter was over is another one: the letter's choices are not its.
  await put('bed-a', [{ ...letter, title: 'The frame', opener: { ...letter.opener, text: 'The frame waits.' } }])
  expect(labels(await dry()).all).toBe(0)
})

it('one still asked is left to the next write, one no version holds is named with why; the same labels on another question are not taken for it', async () => {
  const older = question({ id: 'rp-00000000old1', askId: 'ak-0000000008', at: at(5), acted: { at: at(9), how: 'choice' } })
  await put('bed-a', [asking({ messages: [his({ replies: [older] })] })]); version(25)
  await put('bed-a', [asking({ messages: [his({ replies: [older, question({ acted: undefined })] }), pick({ answers: { ask_id: 'ak-0000000009' }, at: at(12) })] })])
  const r = await dry()
  expect(r.questions_lost!.picks).toMatchObject({ all: 1, no_message: { open: 1 }, no_source: { count: 1, why: { 'no version while it was asked': 1 }, by_day: { '2026-12-20': 1 }, first: [{ node: 'bed-a', thread: TH, message: 'tm-00000000000b', ask_id: 'ak-0000000009', at: at(12) }] } })
  expect(labels(r)).toMatchObject({ all: 2, asked_still: 1, no_source: { count: 1, first: [{ reply: 'rp-00000000old1' }] } })
  expect([r.nodes.to_write, r.questions!.asked + r.questions!.choices]).toEqual([0, 0])
})

it('words written with the question are its words, unless another message says them already', async () => {
  const words = 'Both would hold. Oak or ash?', other = said(21, `${words} Tell me by noon.`, { id: 'rp-00000000othr', name: 'A3' })
  await put('bed-a', [asking({ reply: words, replyAt: at(20) })]); version(25)
  for (const [more, text] of [[[], words], [[other], 'Oak or ash?']] as Array<[Raw[], string]>) {
    await put('bed-a', [thread({ messages: [his({ replies: [said(2, 'Two would do.'), ...more] }), pick()] })])
    await both()
    expect(repliesOf((await stored())[0]!).at(-1)!.text).toBe(text)
  }
})

it('under the message it stood under then, else his newest one before it was asked; never one that still waits for its answer', async () => {
  const second = his({ id: 'tm-00000000000c', at: at(30), text: 'And the hinges?', n: 3, req: 2, round: 'B', replies: [said(31, 'Brass.', { id: 'rp-00000000brss', name: 'B1' })] })
  await put('bed-a', [asking({ messages: [his({ replies: [question({ acted: undefined })] }), second] })]); version(35)
  await put('bed-a', [thread({ messages: [his(), second, pick()] })])
  await both()
  expect((await stored())[0]!.messages.map((m: Raw) => (m.replies ?? []).map((r: Raw) => [r.name, r.id]))).toEqual([[['A2', 'rp-000000000002'], ['A3', 'rp-00000000ques']], [['B1', 'rp-00000000brss']], []])
  await put('bed-a', [thread({ state: 'working', reply: undefined, replyAt: undefined, messages: [his({ answer: undefined, readAt: undefined, replies: [] }), pick()] })])
  const r = await dry()
  expect([r.questions!.asked, r.questions!.why]).toEqual([0, { only_one_that_waits: 1 }])
})

it('which one he picked: a changed pick by his newest message, a letter and a Board choice by their own record; his own words and another task\'s answer are named, and an act that is there keeps its time', async () => {
  const id = (k: number) => `th-0000000000b${k}`, FULL = { choices: WHOLE }
  const own = (k: number, more: Raw, said: Raw[] = []): Raw => thread({ id: id(k), messages: [his({ id: `tm-000000000b${k}0`, replies: [question({ id: `rp-000000000b${k}1`, askId: `ak-00000000b${k}`, ...FULL, ...more })] }), ...said.map((m, i) => pick({ id: `tm-000000000b${k}${i + 1}`, answers: { ask_id: `ak-00000000b${k}` }, ...m }))] })
  const changed = own(1, { acted: { at: at(45), how: 'choice' } }, [{ at: at(40) }, { at: at(48), answers: { ask_id: 'ak-00000000b1', stale: true } }, { at: at(45), text: 'Ash', answers: undefined, repick: { was: 'Oak', options: ['Oak', 'Ash'], askId: 'ak-00000000b1' } }])
  const words = own(2, {}, [{ text: 'Neither, we use steel.' }])
  const sent = async (subject: string) => sendLetter({ type: 'action_required', subject, html: '<p>Both would hold.</p>', actions: [{ id: 'wood', label: 'Oak' }, { id: 'ash', label: 'Ash' }], sender: { taskId: 'bed-a', sessionId: 's-1', name: 'Beds' } } as never)
  const [byHim, byLead] = [await sent('Oak or ash for the gate?'), await sent('Oak or ash for the shed?')]
  await answerLetter(byHim.id, { actionId: 'ash' }); await answerLetter(byLead.id, { actionId: 'ash', by: { sessionId: 's-2', name: 'Lead' } } as never)
  await setBoardHtml('bed-a', '<html><body><walnut-choice id="posts" title="Oak or ash?" options="wood:Oak,ash:Ash"></walnut-choice></body></html>', { by: 'task:bed-a' }); await setBoardChoice('bed-a', 'posts', { option: 'wood' })
  const item = (k: number, kind: string, mark: Raw, ask = 'Oak or ash?'): Raw => ({ ...own(k, { options: undefined, choices: [{ label: 'Oak', id: 'wood' }, { label: 'Ash', id: 'ash' }], askId: undefined, acted: undefined, ask, text: ask }), title: ask, closed: { how: 'acked', at: at(50), by: 'human' }, [kind]: { done: true, options: [{ [kind === 'letter' ? 'id' : 'value']: 'wood', label: 'Oak' }, { [kind === 'letter' ? 'id' : 'value']: 'ash', label: 'Ash' }], ...mark } })
  await put('bed-a', [changed, words, item(3, 'letter', { id: byHim.id, task: 'bed-a' }, byHim.subject), item(4, 'letter', { id: byLead.id, task: 'bed-a' }, byLead.subject), item(5, 'choice', { board: 'bed-a', id: 'posts' }), item(6, 'choice', { board: 'bed-a', id: 'gone' })])
  const { first, wrote } = await both()
  expect(first.questions_lost!.picks_unsaid).toEqual({ all: 6, found: { took: 1, item: 2 }, own_words: 2, no_record: 1 })
  expect([wrote.questions!.picks, wrote.not_adding_up.count, wrote.after.unread - wrote.before.unread]).toEqual([3, 0, 0])
  const acts = (await stored()).map((t) => repliesOf(t)[0]!.acted)
  expect(acts.map((a) => a?.pick)).toEqual([{ id: 'ash', label: 'Ash' }, undefined, { id: 'ash', label: 'Ash' }, undefined, { id: 'wood', label: 'Oak' }, undefined])
  expect([acts[0].at, Date.parse(acts[2].at) > T0, acts[3], acts[5]]).toEqual([at(45), true, undefined, undefined])
  expect(JSON.stringify([first, wrote])).not.toMatch(NO_WORDS)
})

const HEDGE = 'Shall I cut the old hedge?', GATE = 'Shall I paint the gate?', YES_NO = ['Yes', 'No']
const picksOn = async () => repliesOf((await stored())[0]!).filter((r) => r.kind === 'ask').map((r) => r.acted?.pick?.label)

it('one id asked twice: each asking gets the pick made on it, by the time of its act, and one he answered in his own words gets none', async () => {
  const first = (more: Raw = {}) => question({ id: 'rp-0000000000a1', at: at(20), acted: { at: at(22), how: 'choice' }, ...more }), then = (more: Raw = {}) => question({ id: 'rp-0000000000a2', name: 'A3', at: at(30), acted: { at: at(42), how: 'choice' }, ...more })
  const elm = { options: ['Oak', 'Elm'] }
  for (const [a, b, texts, want] of [
    [first(), then(), ['Oak', 'Ash'], ['Oak', 'Ash']],
    [first(), then(elm), ['Neither, use steel.', 'Oak'], [undefined, 'Oak']],
    // An act of another time than his message (an older release): the message between the two askings, never the later one.
    [first({ acted: { at: at(23), how: 'choice' } }), then(), ['Ash', 'Oak'], ['Ash', 'Oak']],
    [first({ acted: { at: at(23), how: 'choice' } }), then(), ['Neither, use steel.', 'Oak'], [undefined, 'Oak']],
  ] as Array<[Raw, Raw, [string, string], unknown[]]>) {
    await put('bed-a', [thread({ messages: [his({ replies: [said(2, 'Two would do.'), a, b] }), pick({ at: at(22), text: texts[0] }), pick({ id: 'tm-00000000000d', at: at(42), text: texts[1], n: 6 })] })])
    const { wrote } = await both()
    expect([await picksOn(), wrote.not_adding_up.count], texts.join(' / ')).toEqual([want, 0])
  }
})

it('one id asked twice, its message gone: the first asking comes back with the pick made on it, and the report counts it', async () => {
  await put('bed-a', [asking()]); version(21)
  // Asked again within two minutes of his pick, with other words for each choice.
  await put('bed-a', [asking({ needsAt: at(23), options: OPTIONS.map((o) => ({ ...o, detail: 'Of the second asking.' })), messages: [his(), pick({ at: at(22) })] })]); version(23)
  await put('bed-a', [thread({ messages: [his(), pick({ at: at(22) }), pick({ id: 'tm-00000000000d', at: at(42), text: 'Ash', n: 6 })] })])
  const { first } = await both()
  expect(first.questions_lost!.picks).toMatchObject({ all: 1, answered_twice: 1, no_message: { open: 1 } })
  expect(repliesOf((await stored())[0]!).at(-1)).toMatchObject({ at: at(20), choices: WHOLE, acted: { at: at(22), pick: { id: 'wood', label: 'Oak' } } })
})

it('two questions with the same labels: the choices of one are never given to the other, with an id or without', async () => {
  const hedge = (more: Raw = {}) => question({ id: 'rp-0000000hedge', ask: HEDGE, text: HEDGE, at: at(10), askId: undefined, options: YES_NO, acted: { at: at(29), how: 'choice' }, ...more })
  const gate = (more: Raw = {}) => asking({ ask: GATE, askId: undefined, needsAt: at(30), options: [{ id: 'y', label: 'Yes', detail: 'Paint it green.' }, { id: 'n', label: 'No', detail: 'Leave it bare.' }], ...more })
  for (const [name, r, asks, when] of [
    ['asked within two minutes of his pick', hedge(), gate(), 31],
    ['the older one has no act', hedge({ acted: undefined }), gate(), 31],
    ['by an id the version does not hold', hedge({ askId: 'ak-0000000066' }), gate({ askId: 'ak-0000000077', needsAt: at(12) }), 12],
  ] as Array<[string, Raw, Raw, number]>) {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await put('bed-a', [{ ...asks, messages: [his({ replies: r.askId ? [] : [r] })] }]); version(when)
    await put('bed-a', [thread({ messages: [his({ replies: [said(2, 'Two would do.'), r] })] })])
    const { first } = await both()
    expect([repliesOf((await stored())[0]!)[1]!.choices, first.questions_lost!.labels_only.no_source.count], name).toEqual([undefined, 1])
  }
  // Its own, by its own words: found.
  await put('bed-a', [{ ...gate({ ask: HEDGE, needsAt: at(10) }), messages: [his({ replies: [hedge({ acted: undefined })] })] }]); version(12)
  await put('bed-a', [thread({ messages: [his({ replies: [said(2, 'Two would do.'), hedge()] })] })])
  await both()
  expect(repliesOf((await stored())[0]!)[1]!.choices).toMatchObject([{ label: 'Yes', detail: 'Paint it green.' }, { label: 'No' }])
})

it('a Board choice that asks something else under its id since: what he picked there is no pick on the older question; one whose options were only reworded is', async () => {
  await setBoardHtml('bed-a', '<html><body><walnut-choice id="posts" title="Brass or steel?" options="a:Brass,b:Steel"></walnut-choice></body></html>', { by: 'task:bed-a' }); await setBoardChoice('bed-a', 'posts', { option: 'b' })
  const older = question({ options: undefined, askId: undefined, acted: undefined, choices: [{ label: 'Oak', id: 'a' }, { label: 'Ash', id: 'b' }] })
  await put('bed-a', [thread({ title: 'Oak or ash?', choice: { board: 'bed-a', id: 'posts', done: true, options: [{ value: 'a', label: 'Oak' }, { value: 'b', label: 'Ash' }] }, messages: [his({ replies: [older] })] })])
  const { first } = await both()
  expect([first.questions_lost!.picks_unsaid, await picksOn()]).toEqual([{ all: 1, found: { took: 0, item: 0 }, own_words: 1, no_record: 0 }, [undefined]])
  await setBoardHtml('bed-a', `<html><body><walnut-choice id="posts" title="${String(older.ask)}" options="a:Oak posts,b:Ash posts"></walnut-choice></body></html>`, { by: 'task:bed-a' }); await setBoardChoice('bed-a', 'posts', { option: 'a' })
  await both()
  expect(repliesOf((await stored())[0]!).find((r) => r.kind === 'ask')!.acted!.pick).toEqual({ id: 'a', label: 'Oak posts' })
})

it.each([
  ['another title with the same Yes and No', 'Shall I paint the gate?', 'y:Yes,n:No', 'n', 'Shall I cut the old hedge?', [['y', 'Yes'], ['n', 'No']], 'Yes', undefined],
  ['no title, and other options', undefined, 'a:Brass,b:Steel', 'b', 'Answer the choice on its Board.', [['a', 'Oak'], ['b', 'Ash']], 'Oak', undefined],
  ['no title, and the pick its thread ends with', undefined, 'a:Oak,b:Ash', 'b', 'Answer the choice on its Board.', [['a', 'Oak'], ['b', 'Ash']], 'Ash \u201cThe tall one.\u201d', { id: 'b', label: 'Ash' }],
  ['a title reworded, and the pick its thread ends with', 'Shall I cut the old hedge now?', 'y:Yes,n:No', 'y', 'Shall I cut the old hedge?', [['y', 'Yes'], ['n', 'No']], 'Yes', { id: 'y', label: 'Yes' }],
] as Array<[string, string | undefined, string, string, string, Array<[string, string]>, string, Raw | undefined]>)('a pick on a Board choice goes back only where it surely answers that question: %s', async (_name, title, options, option, ask, asked, ended, want) => {
  await setBoardHtml('bed-a', `<html><body><walnut-choice id="posts"${title ? ` title="${title}"` : ''} options="${options}"></walnut-choice></body></html>`, { by: 'task:bed-a' }); await setBoardChoice('bed-a', 'posts', { option })
  const older = question({ ask, text: ask, options: undefined, askId: undefined, acted: undefined, choices: asked.map(([id, label]) => ({ label, id })) })
  await put('bed-a', [thread({ title: ask, reply: `You answered: ${ended}`, choice: { board: 'bed-a', id: 'posts', done: true, options: asked.map(([value, label]) => ({ value, label })) }, messages: [his({ replies: [older] })] })])
  await both()
  expect(repliesOf((await stored())[0]!).filter((r) => r.kind === 'ask').map((r) => r.acted?.pick)).toEqual([want])
})

it('what changed between the dry run and the write is left as it is now: a question that came back by itself, one he answered anew', async () => {
  await put('bed-a', [asking()]); version(25); await put('bed-a', [thread()])
  const gone = await dry(), now = thread({ messages: [his({ replies: [said(2, 'Two would do.'), question({ acted: { at: at(40), how: 'choice', pick: { label: 'Oak' } }, choices: WHOLE })] }), pick()] })
  await put('bed-a', [now])
  expect((await runOneShape({ step: 'questions', dryRunAt: gone.at })).questions).toMatchObject({ asked: 0, why: { there: 1 } })
  expect((await stored())[0]).toEqual(now)

  const held = (acted: Raw, more: Raw[] = []) => thread({ messages: [his({ replies: [question({ choices: WHOLE, acted })] }), pick(), ...more] })
  await put('bed-a', [held({ at: at(40), how: 'choice' })])
  const unsaid = await dry(), anew = held({ at: at(60), how: 'choice' }, [pick({ id: 'tm-00000000000e', at: at(60), text: 'Neither, use steel.', n: 7 })])
  expect(unsaid.questions!.picks).toBe(1)
  await put('bed-a', [anew])
  expect((await runOneShape({ step: 'questions', dryRunAt: unsaid.at })).questions).toMatchObject({ picks: 0, why: { pick_there: 1 } })
  expect((await stored())[0]).toEqual(JSON.parse(JSON.stringify(anew)))
})

it('on made-up threads: what is added is all that changes, taken back they are as they were, and each stays in the group it was in', () => {
  const random = seeded(11), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]
  let asked = 0, choices = 0, picks = 0
  for (let i = 0; i < 1200; i++) {
    const t: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0))), last = t.messages.at(-1)
    const gone = last ? [{ message: last.id, picked_at: t.updatedAt, source: 'git', asked: { ask_id: `ak-made${i}`, at: last.at, ask: 'Thick or thin?', text: 'Thick or thin?', choices: WHOLE } }] : []
    for (const r of repliesOf(t)) { delete r.choices; if (i % 3 === 0 && r.kind === 'ask') r.acted = { at: r.at, how: 'choice' } }
    const bare = repliesOf(t).filter((r) => r.kind === 'ask' && r.options?.length).map((r) => ({ reply: String(r.id ?? r.name), source: 'git', choices: r.options.map((label: string) => ({ label, detail: 'More of it.' })) }))
    const was = JSON.stringify(t), x = inShape(t, read, MADE_UP_NOW, ['questions'], { named: new Set(), questions: { [t.id]: { asked: gone, choices: bare, picks: bare.map((c) => ({ reply: c.reply, source: 'took', at: t.updatedAt, ...((a) => (a ? { acted: a } : {}))(repliesOf(t).find((r) => String(r.id ?? r.name) === c.reply)!.acted?.at), pick: { label: c.choices[0].label } })) } }, there: new Set() })
    expect([x.faults, JSON.stringify(t)], String(i)).toEqual([[], was])
    const group = (raw: Raw) => { const v = read(raw); return v && threadGroupOf(v as never, true, MADE_UP_NOW) }
    expect(group(x.made), String(i)).toBe(group(t))
    asked += x.questions!.put.length; choices += x.questions!.filled.length; picks += x.questions!.picked.length
  }
  expect(asked).toBeGreaterThan(200); expect(choices).toBeGreaterThan(20); expect(picks).toBeGreaterThan(5)
})

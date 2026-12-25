/**
 * A decision's message keeps its choices whole (src/core/org/thread-ask-choices.ts): the detail of each and
 * which is recommended, after his pick too, when the thread's own options are gone. Through the store with the
 * switches of daily use, on both backends: every door that asks; his pick, a changed pick, a split, a merge and a
 * move after it; and a message an older release stored with labels alone. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-choices'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { choiceThreadId, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { settleHeldInWords } from '../../../src/core/org/held-his-words.js'
import { writeHeldThread } from '../../../src/core/org/held-threads.js'
import { letterThreadId, openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { choicesOf, storedChoices, withChoices } from '../../../src/core/org/thread-ask-choices.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { repickOn, type RepickThread } from '../../../src/core/org/thread-repick.js'
import { validReplies, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { sameQuestion } from '../../../src/core/org/thread-said-twice.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ASK = 'Sow the beans now, or wait?'
const OPTIONS = [{ id: 'now', label: 'Sow now', detail: 'The soil is at 12 degrees', recommended: true }, { id: 'wait', label: 'Wait', detail: 'Two weeks, until the frost is over' }]
const WHOLE = [{ label: 'Sow now', id: 'now', detail: 'The soil is at 12 degrees', recommended: true }, { label: 'Wait', id: 'wait', detail: 'Two weeks, until the frost is over' }]
const NEEDS = { state: 'needs', ask: ASK, reply: 'The beds are ready.', options: OPTIONS, user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money' } as never
let NODE = '', n = 0
const by = () => `task:${NODE}` as const

const heads = (t: OrgThread) => [t.opener, ...t.messages] as Array<{ replies?: unknown } | undefined>
const asksOn = (t: OrgThread): ThreadReply[] => heads(t).flatMap((h) => validReplies(h?.replies)).filter((r) => r.ask || r.kind === 'ask')
const read = async (id: string, node = NODE): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const mine = async (text = 'What do we do with the beans?') => (await store.fileThreadMessage(NODE, { text, via: 'chat', at: at(1) })).thread.id
const pick = async (id: string, text: string, box?: { re: string; replies: string[] }) => (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: text, inChat: true, threadId: id, key: `qm-${n}-${text}`, ...(box ? { box } : {}) }))!.commit({ told: false })

describe.each([['the files', false], ['the database', true]] as const)('kept in %s', (_name, database) => {
  beforeEach(async () => {
    NODE = `node-choices-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: database } })
    _resetThreadsBackendForTesting(database)
    _forgetNumberMarks()
    await refreshPromptInputs()
  })
  afterAll(async () => {
    closeThreadsDb()
    _resetThreadsBackendForTesting(undefined)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('thread_update, which a card line that asks goes through too: whole from the moment it is asked, and after his pick', async () => {
    const id = await mine()
    await store.patchThread(NODE, id, NEEDS, by())
    expect(asksOn(await read(id)).map((r) => [r.options, r.choices])).toEqual([[['Sow now', 'Wait'], WHOLE]])
    await pick(id, 'Wait')
    const t = await read(id)
    expect(t.options).toBeUndefined()
    expect(asksOn(t).map((r) => [r.acted?.how, choicesOf(r)])).toEqual([['choice', WHOLE]])
  })

  it('thread_create: the first message asks, with its choices whole', async () => {
    const t = await store.openNodeThread(NODE, { title: 'Beans', text: 'The beans can go in.', from: 'node', ...(NEEDS as object) } as never, by())
    expect(asksOn(await read(t.id)).map((r) => choicesOf(r))).toEqual([WHOLE])
  })

  it('a letter and a Board choice: the item\'s own choices, on a message that has no labels of its own', async () => {
    const letter = { id: 'lt-beans-1', task: NODE, subject: ASK, detail: 'The beds are ready.', createdAt: T0, options: OPTIONS.map(({ detail, ...o }) => ({ ...o, description: detail })) }
    const board = { board: 'board-beds', id: 'c-beans', task: NODE, title: ASK, options: OPTIONS.map((o) => ({ value: o.id, label: o.label })), recommended: 'now' }
    const ITEMS = [
      ['letter', letterThreadId('lt-beans-1'), (cur: never) => openLetterThread(cur, { letter, by: by(), at: at(1) } as never), WHOLE],
      ['choice', choiceThreadId('board-beds', 'c-beans'), (cur: never) => openChoiceThread(cur, { choice: board, by: by(), at: at(1) } as never), WHOLE.map(({ detail: _d, ...c }) => c)],
    ] as const
    for (const [kind, id, open, whole] of ITEMS) {
      await writeHeldThread(NODE, id, open as never)
      await writeHeldThread(NODE, id, (cur) => { const r = settleHeldInWords(cur, id, kind, { kind: 'his', words: 'You answered: Wait' }, undefined, at(5)); return r && { file: r.file, changed: 'settled' as const } })
      expect(asksOn(await read(id)).map((r) => [r.options, choicesOf(r)]), kind).toEqual([[undefined, whole]])
    }
  })

  it('a changed pick, a split, a merge and a move leave the choices on their message', async () => {
    const id = await mine()
    await store.patchThread(NODE, id, NEEDS, by())
    await pick(id, 'Wait')
    const to = repickOn(await read(id) as unknown as RepickThread, asksOn(await read(id))[0]!.askId!)!
    await pick(id, 'Sow now', to)
    expect(asksOn(await read(id)).map(choicesOf)).toEqual([WHOLE])
    expect((await read(id)).messages.at(-1)).toMatchObject({ repick: { was: 'Wait', options: ['Sow now', 'Wait'] } })

    const more = await store.fileThreadMessage(NODE, { text: 'And the peas?', via: 'follow-up', threadId: id, at: at(40) })
    const split = await store.splitThread(NODE, id, more.message.id, 'human')
    expect([...asksOn(split.from), ...asksOn(split.thread)].map(choicesOf)).toEqual([WHOLE])
    await store.mergeThread(NODE, id, split.thread.id, 'human')
    expect(asksOn(await read(split.thread.id)).map(choicesOf)).toEqual([WHOLE])
    const there = `${NODE}-there`
    await store.moveThread({ from: { task: NODE, title: NODE }, to: { task: there, title: there }, threadId: split.thread.id, by: 'human' })
    expect(asksOn(await read(split.thread.id, there)).map(choicesOf)).toEqual([WHOLE])
  })

  it('asked by an older release, with labels alone: an open one gets its choices at the next write, his pick itself too; one already settled reads as labels', async () => {
    const reply = (more: object) => ({ name: 'A1', id: 'rp-00000bea0001', at: at(2), filedAt: at(2), kind: 'ask', from: 'ask', text: 'The beds are ready.', ask: ASK, askId: 'ask-beans', options: ['Sow now', 'Wait'], ...more })
    const card = (id: string, more: object, r: object = {}) => ({ id, title: 'Beans', titled: true, createdAt: at(1), updatedAt: at(2), by: by(), reply: 'The beds are ready.', replyAt: at(2), messages: [{ id: `tm-${id.slice(3)}`, at: at(1), text: 'What do we do with the beans?', via: 'chat', req: 1, round: 'A', replies: [reply(r)] }], ...more })
    const open = { state: 'needs', ask: ASK, askId: 'ask-beans', needsAt: at(2), options: OPTIONS }
    const seeded = async (thread: object) => {
      NODE = `${NODE}-x`
      await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
      await fsp.writeFile(`${WALNUT_HOME}/org/threads/${NODE}.json`, JSON.stringify({ version: 1, taskId: NODE, threads: [thread] }))
      _resetThreadsBackendForTesting(undefined)
      closeThreadsDb()
    }
    const id = 'th-00000bea0001', labels = [[{ label: 'Sow now' }, { label: 'Wait' }]]
    for (const next of [() => store.patchThread(NODE, id, { title: 'The beans' }, 'human'), () => pick(id, 'Wait')]) {
      await seeded(card(id, open))
      expect(asksOn(await read(id)).map(choicesOf)).toEqual(labels)
      await next()
      expect(asksOn(await read(id)).map(choicesOf)).toEqual([WHOLE])
    }
    await seeded(card(id, { state: 'working' }, { acted: { at: at(3), how: 'choice' } }))
    await store.patchThread(NODE, id, { title: 'The beans' }, 'human')
    expect(asksOn(await read(id)).map(choicesOf)).toEqual(labels)

    // Two questions with the same labels, the first never marked as over: only the one asked now gets them, whichever of the two has an id.
    const old = { name: 'A1', text: 'Move the shed?', ask: 'Move the shed?', filedAt: at(1), at: at(1) }, now = { name: 'A2', id: 'rp-00000bea0002' }
    for (const [first, second, asked] of [[undefined, undefined, undefined], ['ask-shed', undefined, undefined], [undefined, 'ask-beans', 'ask-beans'], [undefined, undefined, 'ask-beans']]) {
      const two = card(id, { ...open, askId: asked })
      two.messages[0]!.replies = [reply({ ...old, askId: first }), reply({ ...now, askId: second })]
      await seeded(two)
      await store.patchThread(NODE, id, { title: 'The beans' }, 'human')
      expect(asksOn(await read(id)).map(choicesOf), `${first} ${second} ${asked}`).toEqual([...labels, WHOLE])
    }
  })
})

it('labels stay what a choice is matched by, and one asked with details is the same question as one without', () => {
  const asked = { choices: WHOLE as never }
  expect(withChoices({ options: ['Sow now', 'Wait'] }, asked)).toEqual({ options: ['Sow now', 'Wait'], choices: WHOLE })
  // Other labels: not the choices it asked with. No labels at all: only an item's own message takes them.
  for (const r of [{ options: ['Sow now', 'Never'] }, { options: ['Sow now'] }, {}]) expect(withChoices(r, asked)).toBe(r)
  expect(withChoices({}, { ...asked, item: true })).toEqual({ choices: WHOLE })
  const full = { options: ['Sow now', 'Wait'], choices: WHOLE }
  expect(withChoices(full as never, asked)).toBe(full)
  // The labels decide: a release from before changed them and left the rest.
  expect(choicesOf({ options: ['Wait', 'Never'], choices: WHOLE as never })).toEqual([WHOLE[1], { label: 'Never' }])
  expect(sameQuestion({ text: ASK, ask: ASK, choices: WHOLE } as never, { text: ASK, ask: ASK } as never)).toBe(true)
  for (const bad of [[], 'x', [{ id: 'now' }], [{ label: 'Wait', detail: 3 }], [{ label: 'Wait', recommended: 'yes' }]]) expect(storedChoices(bad)).toBeUndefined()
})

/**
 * What he picked stays on the message that asked (`acted.pick`, src/core/org/thread-picked.ts): from the thread's own
 * options, a letter and a Board choice; another pick after it, and one taken back; none where he answered in words of his
 * own or another task answered. Through the store with the switches of daily use, on both backends. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-picked'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { setBoardChoice } from '../../../src/core/boards/board-items.js'
import { setBoardHtml } from '../../../src/core/boards/board-store.js'
import { syncBoardChoiceThreads } from '../../../src/core/boards/choice-threads.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { choiceOutcome, choiceThreadId, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { settleHeldInWords } from '../../../src/core/org/held-his-words.js'
import { writeHeldThread } from '../../../src/core/org/held-threads.js'
import { letterThreadId, openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { repickOn, type RepickThread } from '../../../src/core/org/thread-repick.js'
import { validReplies, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ASK = 'Sow the beans now, or wait?'
const OPTIONS = [{ id: 'now', label: 'Sow now', detail: 'The soil is at 12 degrees', recommended: true }, { id: 'wait', label: 'Wait', detail: 'Two weeks, until the frost is over' }]
const NEEDS = { state: 'needs', ask: ASK, reply: 'The beds are ready.', options: OPTIONS, user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money' } as never
let NODE = '', n = 0
const by = () => `task:${NODE}` as const

const heads = (t: OrgThread) => [t.opener, ...t.messages] as Array<{ replies?: unknown } | undefined>
const asksOn = (t: OrgThread): ThreadReply[] => heads(t).flatMap((h) => validReplies(h?.replies)).filter((r) => r.ask || r.kind === 'ask')
const read = async (id: string, node = NODE): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const mine = async (text = 'What do we do with the beans?') => (await store.fileThreadMessage(NODE, { text, via: 'chat', at: at(1) })).thread.id
const pick = async (id: string, text: string, box?: { re: string; replies: string[] }, press?: { ask: string; pick?: string }) => (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: text, inChat: true, threadId: id, key: `qm-${n}-${text}`, ...(box ? { box } : {}), ...(press ? { press } : {}) }))!.commit({ told: false })

describe.each([['the files', false], ['the database', true]] as const)('kept in %s', (_name, database) => {
  beforeEach(async () => {
    NODE = `node-picked-${++n}`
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

  const acted = async (id: string) => asksOn(await read(id)).map((r) => r.acted)
  const asked = async () => { const id = await mine(); await store.patchThread(NODE, id, NEEDS, by()); return id }
  const again = async (id: string) => { const t = await read(id); return repickOn(t as unknown as RepickThread, asksOn(t)[0]!.askId!)! }

  it('an option he presses, with its id; another one after it takes its place; words of his own after it change nothing', async () => {
    const id = await asked()
    await pick(id, 'Wait')
    expect(await acted(id)).toEqual([{ at: expect.any(String), how: 'choice', pick: { id: 'wait', label: 'Wait' } }])
    // Only the question says it, no other message read with it.
    expect(heads(await read(id)).flatMap((h) => validReplies(h?.replies)).filter((r) => r.kind !== 'ask' && r.acted?.pick)).toEqual([])
    const to = await again(id), ask = asksOn(await read(id))[0]!.askId!
    await pick(id, 'Sow now\n\nBut only the first row.', to, { ask, pick: 'Sow now' })
    expect(await acted(id)).toMatchObject([{ how: 'choice', pick: { id: 'now', label: 'Sow now' } }])
    expect((await read(id)).messages.at(-1)).toMatchObject({ repick: { was: 'Wait' }, onQuestion: { pick: 'Sow now', by: 'press' } })
    // A sentence of his after it, in the same field: the pick stands, and the sentence is a further reply of his there.
    const stood = (await acted(id))[0]
    await pick(id, 'Thanks, tell me once the bed is ready.', to)
    expect((await acted(id))[0]).toEqual(stood)
    await pick(id, 'wait', to)
    expect(await acted(id)).toMatchObject([{ how: 'choice', pick: { id: 'wait', label: 'Wait' } }])
  })

  it('a sentence typed later in the field he picked in, the question kept beside the card\'s own: the pick stands, before and after more words, and the agent is told of no question ended', async () => {
    const id = await asked()
    await store.patchThread(NODE, id, { state: 'answered', done: true, reply: 'The compost came.' } as never, by())
    const t = await read(id), r = asksOn(t)[0]!, box = { re: t.messages.find((m) => JSON.stringify(m).includes(r.askId!))?.id ?? 'opener', replies: [r.name] }
    const send = async (words: string, key: string, press?: string) => {
      const sent = (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: words, inChat: true, threadId: id, key: `qm-${n}-${key}`, box, press: { ask: r.askId!, ...(press ? { pick: press } : {}) } }))!
      const told = threadHintText(sent.hint)
      await sent.commit({ told: true })
      return told
    }
    expect(await send('Wait', 'pick', 'Wait')).toMatch(/pressed this button/)
    const stood = (await acted(id))[0]!
    expect(stood).toMatchObject({ how: 'choice', pick: { label: 'Wait' } })
    for (const [i, words] of ['Thanks, tell me once the bed is ready.', 'And bring the net.'].entries()) {
      expect(await send(words, `later-${i}`)).not.toMatch(/no option chosen|ended the question|button/)
      expect((await acted(id))[0]).toEqual(stood)
      expect((await read(id)).messages.at(-1)!.text).toBe(words)
    }
    await send('Sow now', 'other', 'Sow now')
    expect((await acted(id))[0]).toMatchObject({ how: 'choice', pick: { label: 'Sow now' } })
  })

  /** The field of a question the card keeps while its agent wrote on: the send names the message that asks, never an answer to the card's own. */
  it.each([
    ['pressed', 'Wait', true, 'Wait', /pressed this button/],
    ['pressed, with words of his', 'Wait\n\nuntil the frost is over', true, 'Wait', /opens with the button "Wait"/],
    ['typed', 'wait', false, 'Wait', /typed "wait"/],
    ['typed over words of his', 'Wait\n\nis too late', false, undefined, /no option chosen/],
  ])('in the field of a question kept beside the card\'s own, %s: kept and told as what it is', async (_how, words, press, label, tells) => {
    const id = await asked()
    await store.patchThread(NODE, id, { state: 'answered', done: true, reply: 'The compost came.' } as never, by())
    const t = await read(id), r = asksOn(t)[0]!, re = t.messages.find((m) => validReplies((m as { replies?: unknown }).replies).includes(r) || JSON.stringify(m).includes(r.askId!))?.id ?? 'opener'
    expect(r.acted).toBeUndefined()
    const sent = (await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: words, inChat: true, threadId: id, key: `qm-${n}-kept`, box: { re, replies: [r.name] }, press: { ask: r.askId!, ...(press ? { pick: label! } : {}) } }))!
    const hint = threadHintText(sent.hint)
    await sent.commit({ told: true })
    expect((await acted(id))[0]).toMatchObject(label ? { how: 'choice', pick: { label } } : { how: 'reply' })
    expect(hint).toMatch(tells)
    if (label) expect(hint).not.toContain('no option chosen')
    else expect(hint).not.toMatch(/button|chose this/)
  })

  it('the same words with no press named are his own sentence, and change no pick', async () => {
    const id = await asked()
    await pick(id, 'Wait')
    const stood = (await acted(id))[0]
    await pick(id, 'Sow now\n\nis too early.', await again(id), { ask: asksOn(await read(id))[0]!.askId! })
    expect((await acted(id))[0]).toEqual(stood)
  })

  it('a changed pick he takes back before it went: the one before it, at its own time; the first one taken back: none', async () => {
    const id = await asked()
    await pick(id, 'Wait')
    const first = (await acted(id))[0]!
    for (const at = Date.now(); Date.now() === at;) { /* the next pick has a time of its own */ }
    await pick(id, 'Sow now', await again(id))
    expect((await acted(id))[0]!.pick).toEqual({ id: 'now', label: 'Sow now' })
    await store.noteWordsTakenBack(NODE, `qm-${n}-Sow now`)
    expect(await acted(id)).toEqual([first])
    expect(first.pick).toEqual({ id: 'wait', label: 'Wait' })

    const other = await asked()
    await pick(other, 'Wait')
    await store.noteWordsTakenBack(NODE, `qm-${n}-Wait`)
    // Both threads hold words of that key; the one read by nobody since asks again.
    expect((await read(other)).state).toBe('needs')
    expect(await acted(other)).toEqual([undefined])
  })

  it('a letter and a Board choice: the item\'s own option; words of his own, and an answer another task gave, leave none', async () => {
    const letter = (k: string) => ({ id: `lt-beans-${k}`, task: NODE, subject: ASK, detail: 'The beds are ready.', createdAt: T0, options: OPTIONS.map(({ detail, ...o }) => ({ ...o, description: detail })) })
    const board = (k: string) => ({ board: 'board-beds', id: `c-beans-${k}`, task: NODE, title: ASK, options: OPTIONS.map((o) => ({ value: o.id, label: o.label })), recommended: 'now' })
    const record = (answered?: object, thread: object[] = []) => ({ answered, thread }) as never
    const { letterOutcome } = await import('../../../src/core/human-inbox/letter-threads.js')
    const PICK = { id: 'wait', label: 'Wait' }
    const CASES = [
      ['letter', '1', letterOutcome(record({ actionId: 'wait', label: 'Wait', at: T0 }), 'withdrawn'), PICK],
      ['letter', '2', letterOutcome(record({ actionId: 'wait', label: 'Wait', at: T0, by: { sessionId: 's-1', name: 'Lead' } }), 'withdrawn'), undefined],
      ['choice', '1', choiceOutcome({ option: 'wait', label: 'Wait' }), PICK],
      ['choice', '2', choiceOutcome({ option: 'wait' }), { id: 'wait', label: 'wait' }],
      ['choice', '3', choiceOutcome({ option: '', text: 'We cover the bed first.' }), undefined],
      ['choice', '4', choiceOutcome({ option: 'wait', label: 'Wait', by: 'task:other', by_name: 'Lead' }), undefined],
    ] as const
    for (const [kind, k, outcome, want] of CASES) {
      const id = kind === 'letter' ? letterThreadId(`lt-beans-${k}`) : choiceThreadId('board-beds', `c-beans-${k}`)
      await writeHeldThread(NODE, id, (cur) => (kind === 'letter' ? openLetterThread(cur, { letter: letter(k), by: by(), at: at(1) } as never) : openChoiceThread(cur, { choice: board(k), by: by(), at: at(1) } as never)))
      const settle = (o: typeof outcome, min: number) => writeHeldThread(NODE, id, (cur) => { const r = settleHeldInWords(cur, id, kind, o!, undefined, at(min)); return r && { file: r.file, changed: 'settled' as const } })
      await settle(outcome, 5)
      expect((await acted(id)).map((a) => a?.pick), `${kind} ${k}`).toEqual([want])
      if (!want) continue
      // The same record read again changes nothing; another option picked on its page since does.
      const was = await read(id)
      await settle(outcome, 6)
      expect(await read(id)).toEqual(was)
      await settle({ kind: 'his', words: 'You answered: Sow now', pick: { id: 'now', label: 'Sow now' }, ...(kind === 'choice' ? { asks: ASK } : {}) }, 7)
      expect(await acted(id)).toEqual([{ at: at(7), how: 'choice', pick: { id: 'now', label: 'Sow now' } }])
    }
  })

  it.each(['a pick', 'words'])('on the Board itself, answered first by %s: the question keeps the option of his that stands there, and none after his own words or another task\'s answer', async (first) => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: database, brief_off: true } })
    const sync = () => syncBoardChoiceThreads(NODE, [{ id: NODE, title: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress', threads_on: true }] as never)
    await setBoardHtml(NODE, `<html><body><walnut-choice id="beans" title="${ASK}" options="now:Sow now,wait:Wait"></walnut-choice></body></html>`, { by: by() })
    await sync()
    const id = choiceThreadId(NODE, 'beans')
    expect((await read(id)).state).toBe('needs')
    const WAIT = { id: 'wait', label: 'Wait' }, NOW = { id: 'now', label: 'Sow now' }, WORDS = { option: '', text: 'We cover the bed first.' }, lead = { writer: { by: 'task:lead', by_name: 'Lead' }, overrideUser: true }
    const steps: Array<[{ option: string; text?: string }, typeof WAIT | undefined, object?]> = [[{ option: 'wait' }, WAIT], [{ option: 'now' }, NOW], [WORDS, undefined], [{ option: 'now' }, NOW], [{ option: 'wait' }, undefined, lead], [{ option: 'wait' }, WAIT]]
    for (const [answer, want, who] of first === 'words' ? steps.slice(2) : steps) {
      await setBoardChoice(NODE, 'beans', answer, who as never)
      await sync()
      expect((await acted(id)).map((a) => a?.pick), `${JSON.stringify(answer)} ${!!who}`).toEqual([want])
      const was = await read(id)
      await sync()
      expect(await read(id)).toEqual(was)
    }
  })

  it('a Board choice that asks something else under its id since: what he picks there is no pick on the question he answered', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: database, brief_off: true } })
    const sync = () => syncBoardChoiceThreads(NODE, [{ id: NODE, title: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress', threads_on: true }] as never)
    const board = (title: string, options: string) => setBoardHtml(NODE, `<html><body><walnut-choice id="beans" title="${title}" options="${options}"></walnut-choice></body></html>`, { by: by() })
    await board(ASK, 'now:Sow now,wait:Wait')
    await sync()
    await setBoardChoice(NODE, 'beans', { option: 'wait' })
    await sync()
    const id = choiceThreadId(NODE, 'beans'), was = await acted(id)
    expect(was.map((a) => a?.pick)).toEqual([{ id: 'wait', label: 'Wait' }])
    for (const [options, option] of [['net:Net,fleece:Fleece', 'net'], ['now:Net,wait:Fleece', 'now'], ['now:Sow now,wait:Wait', 'now']] as const) {
      await board('Net or fleece over the beds?', options)
      await setBoardChoice(NODE, 'beans', { option })
      await sync()
      expect(await acted(id), options).toEqual(was)
    }
    await setBoardChoice(NODE, 'beans', { option: 'wait' }, { writer: { by: 'task:lead', by_name: 'Lead' }, overrideUser: true } as never)
    await sync()
    expect(await acted(id), 'what another task answers there').toEqual(was)
  })

  it('a pick his page kept while Walnut was away never replaces one he made after it, and still stands where nothing came since', async () => {
    await setBoardHtml(NODE, '<html><body><walnut-choice id="beans" title="When?" options="now:Sow now,wait:Wait"></walnut-choice></body></html>', { by: by() })
    await setBoardChoice(NODE, 'beans', { option: 'now' })
    await expect(setBoardChoice(NODE, 'beans', { option: 'wait' }, { pressedAt: new Date(Date.now() - 60_000).toISOString() })).rejects.toMatchObject({ code: 'choice_answered' })
    expect((await setBoardChoice(NODE, 'beans', { option: 'now' }, { pressedAt: new Date(Date.now() - 60_000).toISOString() })).choice?.option).toBe('now')
    expect((await setBoardChoice(NODE, 'beans', { option: 'wait' }, { pressedAt: new Date(Date.now() + 1_000).toISOString() })).choice?.option).toBe('wait')
  })

  it('a Board choice with no title: another pick among the same options takes its place, and one on other options under its id changes nothing', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: database, brief_off: true } })
    const sync = () => syncBoardChoiceThreads(NODE, [{ id: NODE, title: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress', threads_on: true }] as never)
    const board = (options: string) => setBoardHtml(NODE, `<html><body><walnut-choice id="beans" options="${options}"></walnut-choice></body></html>`, { by: by() })
    await board('a:Oak,b:Ash')
    await sync()
    await setBoardChoice(NODE, 'beans', { option: 'a' })
    await sync()
    const id = choiceThreadId(NODE, 'beans')
    expect((await acted(id)).map((a) => a?.pick)).toEqual([{ id: 'a', label: 'Oak' }])
    await setBoardChoice(NODE, 'beans', { option: 'b' })
    await sync()
    const was = await acted(id)
    expect(was.map((a) => a?.pick)).toEqual([{ id: 'b', label: 'Ash' }])
    for (const options of ['a:Brass,b:Steel', 'a:Oak,b:Ash,c:Elm']) {
      await board(options)
      await setBoardChoice(NODE, 'beans', { option: 'a' })
      await sync()
      expect(await acted(id), options).toEqual(was)
    }
  })

  it('a Board choice whose options were reworded, or added to, under the same question keeps the one he picks there now', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: database, brief_off: true } })
    const sync = () => syncBoardChoiceThreads(NODE, [{ id: NODE, title: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress', threads_on: true }] as never)
    const board = (options: string) => setBoardHtml(NODE, `<html><body>${['beans', 'peas'].map((c) => `<walnut-choice id="${c}" title="${ASK}" options="${options}"></walnut-choice>`).join('')}</body></html>`, { by: by() })
    const picks = async (choice: string) => (await acted(choiceThreadId(NODE, choice))).map((a) => [a?.how, a?.pick])
    await board('now:Sow now,wait:Wait')
    await sync()
    await setBoardChoice(NODE, 'beans', { option: 'now' })
    await sync()
    expect(await picks('beans')).toEqual([['choice', { id: 'now', label: 'Sow now' }]])
    await board('now:Sow this week,wait:Wait a month,never:Leave the bed empty')
    await sync()
    expect(await picks('beans'), 'new words alone change no pick').toEqual([['choice', { id: 'now', label: 'Sow now' }]])
    for (const [option, label] of [['wait', 'Wait a month'], ['never', 'Leave the bed empty']] as const) {
      await setBoardChoice(NODE, 'beans', { option })
      await sync()
      expect(await picks('beans')).toEqual([['choice', { id: option, label }]])
    }
    // The other still waited on him when its options were reworded.
    await setBoardChoice(NODE, 'peas', { option: 'wait' })
    await sync()
    expect(await picks('peas')).toEqual([['choice', { id: 'wait', label: 'Wait a month' }]])
  })

  it('a split, a merge and a move carry it', async () => {
    const id = await asked()
    await pick(id, 'Wait')
    const more = await store.fileThreadMessage(NODE, { text: 'And the peas?', via: 'follow-up', threadId: id, at: at(40) })
    const split = await store.splitThread(NODE, id, more.message.id, 'human'), there = `${NODE}-there`
    await store.mergeThread(NODE, id, split.thread.id, 'human')
    await store.moveThread({ from: { task: NODE, title: NODE }, to: { task: there, title: there }, threadId: split.thread.id, by: 'human' })
    expect(asksOn(await read(split.thread.id, there)).map((r) => r.acted?.pick)).toEqual([{ id: 'wait', label: 'Wait' }])
  })
})

it('read tolerant: a malformed pick is left out, and the act and the rest of the message stay', () => {
  const reply = (pick: unknown) => ({ name: 'A1', at: at(2), filedAt: at(2), kind: 'ask', from: 'ask', text: ASK, ask: ASK, acted: { at: at(3), how: 'choice', pick } })
  for (const bad of ['Wait', null, {}, { id: 'wait' }, { label: '' }, { label: 'Wait', id: 3 }]) expect(validReplies([reply(bad)])[0], JSON.stringify(bad)).toEqual({ ...reply(0), acted: { at: at(3), how: 'choice' } })
  expect(validReplies([reply({ label: 'Wait' })])[0]!.acted!.pick).toEqual({ label: 'Wait' })
})

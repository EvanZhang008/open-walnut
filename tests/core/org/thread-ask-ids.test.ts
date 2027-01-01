/**
 * A card that waits on a decision stored before decisions had ids (src/core/org/thread-ask-ids.ts): his press on it came as words
 * alone and stood as a reply. Given an id by the step, the press is his pick; the step is run by name through the one-shape runner, names a
 * card of a task kept local as any other, and goes back. Invented garden data, in the shape such a card was stored.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-ask-ids'))
// One of the two nodes is kept local: the step names its cards as any other's.
vi.mock('../../../src/core/org/org-store.js', async (orig) => ({ ...(await orig<object>()), orgTaskView: async () => [{ id: 'beds-k310' }, { id: 'beds-held', sync_hold: { at: '2026-12-01T00:00:00.000Z' } }, { id: 'beds-under', parent_task_id: 'beds-held' }] }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { askIdGiven } from '../../../src/core/org/thread-ask-ids.js'
import { choicesIn } from '../../../src/core/org/thread-ask-choices.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Raw = Record<string, any>
const T0 = Date.now() - 6 * 3600_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ASKED = '**Which way does the soil come in on Friday? I suggest the side door.** The truck does not fit the west gate.'
const card = (): Raw => ({
  id: 'th-0000000ed00c', title: 'Open the west gate for the delivery', titled: true, state: 'needs', by: 'agent', createdAt: at(0), updatedAt: at(300),
  latest: 'Three ways in; I suggest the side door', ask: 'Which way does the soil come in on Friday?', needsAt: at(300), reply: ASKED, replyAt: at(300),
  options: [
    { id: 'o1', label: 'Take the west gate off its hinges for the morning', detail: 'Half a day of work, and the gate has to be hung again' },
    { id: 'o2', label: 'Side door', detail: 'Forty bags by hand, nothing is taken apart', recommended: true },
    { id: 'o3', label: 'Wait', detail: 'The garden club lays the beds again in spring' },
  ],
  messages: [{
    id: 'tm-0000000ed005', at: at(60), text: 'find out how the soil gets in on friday', via: 'follow-up', req: 95, round: 'R', readsNothing: true, inBox: true,
    asks: 'How does the soil get in on Friday?', answer: { text: ASKED, at: at(300) },
    replies: [
      { name: 'R1', id: 'rp-0000000ed006', at: at(61), filedAt: at(61), kind: 'update', text: 'Asking the driver how wide the truck is.', from: 'answer', placed: true },
      { name: 'R2', id: 'rp-0000000ed007', at: at(200), filedAt: at(200), kind: 'update', text: 'The truck is 2.4 m wide, the west gate is 2.2 m.', from: 'summary', placed: true },
      { name: 'R3', id: 'rp-0000000ed008', at: at(300), filedAt: at(300), kind: 'ask', text: ASKED, from: 'summary', placed: true },
    ],
  }],
})
const asks = (t: Raw): Raw[] => (t.messages as Raw[]).flatMap((m) => validReplies(m.replies) as Raw[]).filter((r) => r.kind === 'ask')

describe('a decision stored with no id', () => {
  it('takes one on the card and on the message that asks it, with the card\'s choices; a second run changes nothing', () => {
    const { made, id: askId, message } = askIdGiven(card())
    expect(askId).toMatch(/^ak-[0-9a-f]{10}$/)
    expect(message).toBe('rp-0000000ed008')
    expect(made.askId).toBe(askId)
    expect(asks(made)).toEqual([{ ...asks(card())[0], askId, options: card().options.map((o: Raw) => o.label), choices: [
      { label: 'Take the west gate off its hinges for the morning', id: 'o1', detail: 'Half a day of work, and the gate has to be hung again' },
      { label: 'Side door', id: 'o2', detail: 'Forty bags by hand, nothing is taken apart', recommended: true },
      { label: 'Wait', id: 'o3', detail: 'The garden club lays the beds again in spring' },
    ] }])
    expect(askIdGiven(card()).id).toBe(askId)
    expect(askIdGiven(made).made).toBe(made)
    // Nothing else moves.
    const { askId: _a, ...rest } = made
    expect({ ...rest, messages: (rest.messages as Raw[]).map((m) => ({ ...m, replies: (m.replies as Raw[]).map(({ askId: _i, options: _o, choices: _c, ...r }) => r) })) }).toEqual(card())
  })

  it('a card whose id is not its waiting question\'s takes that one, and its message the card\'s choices; with several waiting it stays', () => {
    const asked = (ids: string[]): Raw => { const t = card(), m = t.messages[0]; m.replies = [...m.replies.slice(0, 2), ...ids.map((x, i) => ({ ...m.replies[2], name: `R${3 + i}`, id: `rp-00000000ed0${8 + i}`, askId: x }))]; return { ...t, askId: 'ak-00000000aa' } }
    const one = asked(['ak-00000000bb'])
    const labels = card().options.map((o: Raw) => o.label), choices = choicesIn({ options: card().options })
    expect(askIdGiven(one)).toEqual({ made: { ...one, askId: 'ak-00000000bb', messages: [{ ...one.messages[0], replies: one.messages[0].replies.map((r: Raw) => (r.kind === 'ask' ? { ...r, options: labels, choices } : r)) }] }, id: 'ak-00000000bb', was: 'ak-00000000aa', message: 'rp-00000000ed08' })
    expect(askIdGiven(asked(['ak-00000000bb', 'ak-00000000cc']))).toEqual({ made: asked(['ak-00000000bb', 'ak-00000000cc']), left: 'several' })
    expect(askIdGiven(asked(['ak-00000000aa'])).id).toBeUndefined()
  })

  it('names only a message that asks the card\'s own question, and gives it the card\'s choices in every case', () => {
    const ask = (more: Raw): Raw => ({ name: 'R9', id: 'rp-00000000ed09', at: at(100), filedAt: at(100), kind: 'ask', text: 'Soil or bark first?', ask: 'Soil or bark first?', from: 'summary', placed: true, ...more })
    const on = (t: Raw, replies: Raw[]): Raw => ({ ...t, messages: [{ ...t.messages[0], replies: [...t.messages[0].replies, ...replies] }] })
    const labels = card().options.map((o: Raw) => o.label)
    // The card asks a newer question no message holds; an older one under another id still has no act: it is not the card's.
    const older = on({ ...card(), askId: 'ak-00000000aa', messages: [{ ...card().messages[0], replies: card().messages[0].replies.slice(0, 2) }] }, [ask({ askId: 'ak-00000000bb' })])
    expect(askIdGiven(older)).toEqual({ made: older, id: 'ak-00000000bb', was: 'ak-00000000aa', left: 'other_question' })
    // Split, the message as such cards were stored (no question, no choices of its own): it takes the card's choices too.
    const split = { ...card(), askId: 'ak-00000000aa', messages: card().messages.map((m: Raw) => ({ ...m, replies: m.replies.map((r: Raw) => (r.kind === 'ask' ? { ...r, askId: 'ak-00000000bb' } : r)) })) }
    expect(asks(askIdGiven(split).made)).toMatchObject([{ askId: 'ak-00000000bb', options: labels }])
    // Split, the message kept other choices than the card has now: it stays.
    const other = { ...split, messages: split.messages.map((m: Raw) => ({ ...m, replies: m.replies.map((r: Raw) => (r.kind === 'ask' ? { ...r, options: ['Soil', 'Bark'] } : r)) })) }
    expect(askIdGiven(other)).toMatchObject({ made: other, left: 'other_question' })
    // A card with an id whose message has none: the message takes the card's. A card with none whose message has one: the card takes it.
    expect(asks(askIdGiven({ ...card(), askId: 'ak-00000000aa' }).made)).toMatchObject([{ askId: 'ak-00000000aa', options: labels }])
    const held = { ...card(), messages: split.messages }
    expect(askIdGiven(held)).toMatchObject({ id: 'ak-00000000bb', message: 'rp-0000000ed008', made: { askId: 'ak-00000000bb' } })
    // A card a task report asks on is left out; empty words name nothing.
    expect(askIdGiven({ ...card(), reportAsk: { id: 'ra-1', at: at(300) } })).toEqual({ made: { ...card(), reportAsk: { id: 'ra-1', at: at(300) } } })
    const blank = { ...card(), reply: '', messages: card().messages.map((m: Raw) => ({ ...m, replies: m.replies.map((r: Raw) => (r.kind === 'ask' ? { ...r, text: '', at: at(299) } : r)) })) }
    expect(askIdGiven(blank).message).toBeUndefined()
  })

  it('stays as it is done with, or with no question of its own', () => {
    for (const more of [{ state: 'working' }, { closed: { how: 'acked', at: at(310) } }, { ask: ' ' }]) {
      const was = { ...card(), ...more }
      expect(askIdGiven(was)).toEqual({ made: was })
    }
  })
})

describe('his press on such a card', () => {
  const N = 'beds-k310'
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: false } })
    _resetThreadsBackendForTesting(false); _forgetNumberMarks(); await refreshPromptInputs()
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
  const stored = (t: Raw) => fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] }))
  /** What his page sends: the card's id for the decision where it has one, and the label he pressed. */
  const press = async () => {
    const t = (await store.readThreads(N)).threads[0]!
    await (await prepareThreadCapture({ task: { id: N, threads_on: true }, message: 'Wait', inChat: true, threadId: t.id, key: 'qm-k310', ...(t.askId ? { press: { ask: t.askId, pick: 'Wait' } } : {}) } as never))!.commit({ told: false })
    return asks((await store.readThreads(N)).threads[0] as never).map((r) => r.acted)
  }

  it('is a reply on the card as stored, and his pick once the step gave it an id', async () => {
    await stored(card())
    expect((await press())[0]?.pick).toBeUndefined()
    await stored(askIdGiven(card()).made)
    expect(await press()).toEqual([{ at: expect.any(String), how: 'choice', pick: { id: 'o3', label: 'Wait' } }])
  })

  it('is his pick on a card split from its message, before the step and after it', async () => {
    const split = { ...card(), askId: 'ak-00000000aa', messages: card().messages.map((m: Raw) => ({ ...m, replies: m.replies.map((r: Raw) => (r.kind === 'ask' ? { ...r, askId: 'ak-00000000bb' } : r)) })) }
    const PICK = [{ at: expect.any(String), how: 'choice', pick: { id: 'o3', label: 'Wait' } }]
    await stored(split)
    expect(await press()).toContainEqual(PICK[0])
    await stored(askIdGiven(split).made)
    expect(await press()).toEqual(PICK)
  })
})

describe('the step ask_ids, by name', () => {
  const step = 'ask_ids' as const
  const file = (node: string) => path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`)
  const stored = async (node: string): Promise<Raw[]> => JSON.parse(await fsp.readFile(file(node), 'utf8')).threads
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: false } })
    _resetThreadsBackendForTesting(false); _forgetNumberMarks(); await refreshPromptInputs()
    // The second card of the open task asks under an id the card does not name (split-ask-id.ts).
    const split = { ...card(), id: 'th-0000000ed00d', askId: 'ak-00000000aa', messages: card().messages.map((m: Raw) => ({ ...m, id: 'tm-0000000ed00e', replies: m.replies.map((r: Raw) => (r.kind === 'ask' ? { ...r, askId: 'ak-00000000bb' } : r)) })) }
    for (const node of ['beds-k310', 'beds-held', 'beds-under']) await fsp.writeFile(file(node), JSON.stringify({ version: 1, taskId: node, threads: node === 'beds-k310' ? [card(), split] : [card()] }))
  })

  it('names the decision on the card of every task, one kept local too, finds nothing again, and goes back', async () => {
    const before = await stored('beds-k310')
    const dry = await runOneShape({ dryRun: true, step })
    expect(await stored('beds-k310'), 'a dry run writes nothing').toEqual(before)
    const askId = askIdGiven(card()).id!
    expect([dry.steps, dry.not_adding_up.count, dry.ask_ids]).toEqual([[step], 0, {
      given: { count: 4, first: [{ node: 'beds-held', thread: 'th-0000000ed00c', ask_id: askId }, { node: 'beds-k310', thread: 'th-0000000ed00c', ask_id: askId }, { node: 'beds-k310', thread: 'th-0000000ed00d', ask_id: 'ak-00000000bb', was: 'ak-00000000aa' }, { node: 'beds-under', thread: 'th-0000000ed00c', ask_id: askId }], more: 0 },
      left: { count: 0, first: [], more: 0 },
    }])
    expect(dry.after).toEqual(dry.before)
    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect(wrote.ask_ids).toEqual(dry.ask_ids)
    const [now, split] = await stored('beds-k310')
    expect([now!.askId, asks(now!).map((r) => r.askId)]).toEqual([askId, [askId]])
    expect([split!.askId, asks(split!).map((r) => r.askId)]).toEqual(['ak-00000000bb', ['ak-00000000bb']])
    for (const node of ['beds-under', 'beds-held']) expect(asks((await stored(node))[0]!).map((r) => r.askId), node).toEqual([askId])
    expect((await runOneShape({ dryRun: true, step })).ask_ids?.given.count).toBe(0)
    // The same step under its own mark, for an install where an older ask_ids left the cards of tasks kept local: it finds none left here.
    expect((await runOneShape({ dryRun: true, step: 'ask_ids_again' })).ask_ids?.given.count).toBe(0)
    const back = await takeOneShapeBack('all', { step, dryRun: true })
    await takeOneShapeBack('all', { step, dryRunAt: back.at })
    expect(await stored('beds-k310')).toEqual(before)
  })
})

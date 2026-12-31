/**
 * A turn that answers more than one of his Requests on one card (2026-12-26): each answer goes into the Request its own
 * line names (continues=, replaces=), on the writer's own card and on a card another task holds. The turn became one line
 * per card, its last one's: two results for two Requests were one reply under one of them, and a result named for an older
 * one, followed by a line with no name, stood under his newest question. Whatever a line names and Walnut cannot take is
 * told. The same whether the turn gave them in several messages or as several blocks of one message (its second block was
 * read by nobody: card-turn-blocks.ts). The whole turn's end is run (reply-card.ts applyReplyCards), on both stores.
 * Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-two-requests'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { updateThread, type OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const PUMP = 'The pump runs since noon.'
const FILTER = 'The filter was cleaned this morning.'
const SEAL = 'It takes the 40 mm seal.'
const DECISION = { state: 'needs', ask: 'Order a spare seal?', options: [{ label: 'Order it' }, { label: 'Wait' }], reply: 'One seal is left. Order a spare?', user_kind: 'user_own', user_kind_why: 'He asked to choose the seal himself' }
let n = 0

async function switches(on: boolean): Promise<void> {
  await updateConfig({ experimental: { threads_one_matter: on, threads_reply_tag: on, threads_reply_is_card: on, threads_request_response: on } } as never)
  setRequestResponse(on)
}

afterAll(async () => {
  await switches(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** One card with three questions of his, #1 to #3, none answered. */
async function card(node: string, more: Record<string, unknown> = {}): Promise<string> {
  let id = ''
  for (const [i, text] of ['Is the pond pump running?', 'And is the filter clean?', 'Which seal does it take?'].entries()) {
    const m = await store.fileThreadMessage(node, { text, via: 'chat', at: ago(60 - i * 10) })
    if (id) await store.mergeThread(node, m.thread.id, id, `task:${node}`, { record: false })
    else id = m.thread.id
  }
  if (Object.keys(more).length) await store.writeThreadsFor(node, (cur) => ({ file: updateThread(cur, id, more as never, `task:${node}`, ago(20)).file, out: undefined }))
  return id
}

/** A part of the turn: its words and the line that ends them. `''`: the line alone, opened too in a message of several blocks. */
const part = (words: string, attrs: string) => (id: string, block = false) => `${words || block ? `<walnut-card open="${id}"/>\n` : ''}${words ? `${words}\n` : ''}<walnut-card thread="${id}" ${attrs} latest="Pond pump: looked at"/>`

type Part = ReturnType<typeof part>
type Kept = OrgThread & { messages: Array<{ req?: number; title?: string; answer?: { text: string }; replies?: Array<{ name: string; kind: string; text: string; told?: true; replaces?: string; acted?: { how: string } }> }> }

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  describe.each([
    ['the writer\'s own card, a message each', true, false], ['a card another task holds, a message each', false, false],
    ['the writer\'s own card, blocks of one message', true, true], ['a card another task holds, blocks of one message', false, true],
  ] as const)('%s', (_whose, own, blocks) => {
    let writer = '', holder = '', id = ''
    beforeEach(async () => {
      closeThreadsDb()
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
      await fsp.mkdir(WALNUT_HOME, { recursive: true })
      _resetThreadsBackendForTesting(db)
      _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
      await switches(true)
      writer = `writer-${++n}`; holder = own ? writer : `holder-${n}`
    })
    const kept = async () => (await store.readThreads(holder)).threads.find((t) => t.id === id)! as Kept
    /** Each Request's replies, by its number. */
    const replies = async () => Object.fromEntries((await kept()).messages.map((m) => [m.req!, (m.replies ?? []).filter((r) => r.kind !== 'ask').map((r) => r.text)]))
    const waiting = async () => { const t = await kept(); return t.messages.filter((m) => m.id !== 'tm-late' && (status5Of(t as never, Date.now()).unanswered ?? []).includes(m.id)).map((m) => m.req) }
    const ended = ago(1)
    /** The turn's end, read now; the same end again when called twice. */
    const messages = (texts: Part[]) => (blocks ? [`Two things.\n\n${texts.map((x) => x(id, true)).join('\n\n')}`] : texts.map((x) => x(id)))
    const read = async (texts: Part[]) => {
      const said = messages(texts)
      const res = await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: said.at(-1)!, replies: said, endedAt: ended, turn: { after: ago(65), upTo: ended } as never }) // it began before his questions: they are of this turn
      return JSON.stringify([...res.refused, ...res.notes])
    }
    const turn = async (texts: Part[], more?: Record<string, unknown>) => { id = await card(holder, more); return read(texts) }
    /** He writes once more, after the turn's end: a question of its own (#4), or one more line of #3. */
    const writes = (joins: boolean) => store.writeThreadsFor(holder, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => (t.id !== id ? t : { ...t, messages: [...t.messages, { id: 'tm-late', text: 'Does the seal need grease?', at: new Date().toISOString(), via: 'chat', ...(joins ? { req: 3 } : { req: 4, round: 'D' }) } as never] })) } }))
    const late = async () => (await kept()).messages.find((m) => (m as { id?: string }).id === 'tm-late')!

    it('one line that names an older Request is under it', async () => {
      await turn([part(PUMP, 'state="done" continues="#1"')])
      expect(await replies()).toEqual({ 1: [PUMP], 2: [], 3: [] })
    })

    it('two answers, each naming its Request, are two replies, each under its own', async () => {
      await turn([part(PUMP, 'state="done" continues="#1"'), part(FILTER, 'state="done" continues="#2"')])
      expect(await replies()).toEqual({ 1: [PUMP], 2: [FILTER], 3: [] })
      expect(await waiting(), 'only the question nobody answered waits').toEqual([3])
    })

    it('a late answer that names its Request, then one that names none: that one is for his newest question', async () => {
      await turn([part(PUMP, 'state="done" continues="#1"'), part(SEAL, 'state="done"')])
      expect(await replies()).toEqual({ 1: [PUMP], 2: [], 3: [SEAL] })
    })

    it('and the other way round', async () => {
      await turn([part(SEAL, 'state="done"'), part(PUMP, 'state="done" continues="#1"')])
      expect(await replies()).toEqual({ 1: [PUMP], 2: [], 3: [SEAL] })
    })

    it.each([['the same passage said again', PUMP, 'update'], ['a line with no words', '', 'wip']])('%s, on a line with no name: the answer stays once, where the first line put it', async (_what, words, state) => {
      await turn([part(PUMP, 'state="update" continues="#1"'), part(words, `state="${state}"`)])
      expect(await replies()).toEqual({ 1: [PUMP], 2: [], 3: [] })
    })

    it.each([['after', false], ['before', true]])('a progress word %s a named answer is a block of its own, for his newest question', async (_when, first) => {
      const blocks = [part(PUMP, 'state="update" continues="#1"'), part('Tidying up.', 'state="wip"')]
      await turn(first ? blocks.reverse() : blocks)
      expect(await replies()).toEqual({ 1: [PUMP], 2: [], 3: ['Tidying up.'] })
      expect(await waiting()).toEqual([2])
    })

    it('and that question then reads as it does after such a word alone', async () => {
      await turn([part('Tidying up.', 'state="wip"')])
      expect(await replies()).toEqual({ 1: [], 2: [], 3: ['Tidying up.'] })
      expect(await waiting()).not.toContain(3)
    })

    it('over a decision he has not made, each is under its Request', async () => {
      await turn([part(PUMP, 'state="update" continues="#1"'), part(FILTER, 'state="update" continues="#2"')], DECISION)
      expect(await replies()).toEqual({ 1: [PUMP], 2: [FILTER], 3: [] })
    })

    it('a number that is no Request of the card is told, and the words are kept', async () => {
      const told = await turn([part(PUMP, 'state="done" continues="#8"'), part(FILTER, 'state="done" continues="#2"')])
      expect(told).toContain('#8 is no request of')
      expect(await replies()).toEqual({ 1: [], 2: [FILTER], 3: [PUMP] })
    })

    it('so is one on the last line', async () => {
      expect(await turn([part(PUMP, 'state="done" continues="#1"'), part(FILTER, 'state="done" replaces="#9"')])).toContain('#9 is no request of')
      expect(await replies()).toEqual({ 1: [PUMP], 2: [], 3: [FILTER] })
    })

    it('a correction beside a new answer replaces the reply it names', async () => {
      await turn([part(PUMP, 'state="done" continues="#1"')])
      const said = messages([part('The pump stopped at two.', 'state="done" replaces="#1"'), part(FILTER, 'state="done" continues="#2"')])
      await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: said.at(-1)!, replies: said, endedAt: ago(0), turn: { after: ago(1), upTo: ago(0) } as never })
      const [first, second] = (await kept()).messages
      expect(first!.replies!.map((r) => [r.name, r.text, r.replaces])).toEqual([['A1', PUMP, undefined], ['A2', 'The pump stopped at two.', 'A1']])
      expect(second!.replies!.map((r) => r.text)).toEqual([FILTER])
    })

    it.each((['done', 'update'] as const).flatMap((state) => (['#1', '#2'] as const).flatMap((no) => [false, true].flatMap((had) => ([undefined, false, true] as const).map((joins) => [state, no, had ? 'over an earlier turn\'s answer' : 'the first there', joins === undefined ? 'nothing' : joins ? 'one more line' : 'a new question', had, joins] as const)))))('an answer (%s) to %s, then its correction in the same turn, %s, he writes %s after it: two replies, each once', async (state, no, _had, _after, had, joins) => {
      id = await card(holder)
      const k = no === '#1' ? 0 : 1
      if (had) await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: part(FILTER, `state="done" continues="${no}"`)(id), replies: [part(FILTER, `state="done" continues="${no}"`)(id)], endedAt: ago(8), turn: { after: ago(12), upTo: ago(8) } as never })
      if (joins !== undefined) await writes(joins)
      const said = [part(PUMP, `state="${state}" continues="${no}"`), part('The pump stopped at two.', `state="done" replaces="${no}"`)]
      for (const _time of ['read', 'read again']) {
        await read(said)
        const at = (await kept()).messages.map((m) => (m.replies ?? []).map((r) => r.text))
        expect(at[k]).toEqual([...(had ? [FILTER] : []), PUMP, 'The pump stopped at two.'])
        expect(at.filter((_r, i) => i !== k).flat()).toEqual([])
      }
      const last = (await kept()).messages[k]!.replies!
      expect(last.at(-1)!.replaces).toBe(last.at(-2)!.name)
    })

    it('what a line says of his Requests is written, whichever line of the turn says it', async () => {
      const told = await turn([part(PUMP, 'state="done" continues="#1" request="#1" title="Pump state" about="Whether the pump runs"'), part(FILTER, 'state="done" continues="#2"')])
      expect(JSON.stringify(await kept())).toContain('Pump state')
      expect(told).not.toContain('title for a Request')
    })

    describe.each([['a question of its own', false], ['one more line of the same Request', true]])('a message he sent after the turn ended, %s', (_kind, joins) => {
      it('is answered by none of its words, written after it', async () => {
        id = await card(holder)
        await writes(joins)
        await read([part(SEAL, 'state="done"'), part(PUMP, 'state="done" continues="#1"')])
        expect((await late()).answer).toBeUndefined()
        expect((await late()).replies ?? []).toEqual([])
        expect((await kept()).messages.map((m) => (m.replies ?? []).map((r) => r.text))).toEqual([[PUMP], [], [SEAL], []])
      })

      it('nor by the same end read again', async () => {
        const said = [part(SEAL, 'state="done"'), part(PUMP, 'state="done" continues="#1"')]
        await turn(said)
        await writes(joins)
        await read(said)
        expect((await late()).answer).toBeUndefined()
        expect((await kept()).messages.map((m) => (m.replies ?? []).map((r) => r.text))).toEqual([[PUMP], [], [SEAL], []])
      })
    })

    const NEWEST = { 'before it was read': true, 'never': false }
    it.each(([['#1', 0], ['#2', 1]] as const).flatMap(([no, k]) => (['done', 'update'] as const).flatMap((state) => Object.entries(NEWEST).flatMap(([when, late]) => (late ? [false, true] : [false]).map((joins) => [no, state, when, k, late, joins] as const)))))('an answer that names %s, then a %s line with no name, he writes again %s: that one is the answer to his newest question of the turn', async (no, state, _when, k, wrote, joins) => {
      id = await card(holder)
      if (wrote) await writes(joins)
      await read([part(PUMP, `state="done" continues="${no}"`), part(SEAL, `state="${state}"`)])
      const said = (await kept()).messages.map((m) => (m.replies ?? []).map((r) => r.text))
      expect(said.slice(0, 3)).toEqual([k === 0 ? [PUMP] : [], k === 1 ? [PUMP] : [], [SEAL]])
      expect(said[3] ?? []).toEqual([])
      if (wrote) expect((await late()).answer).toBeUndefined()
      if (state === 'done') expect(await waiting(), 'his newest question of the turn is answered').not.toContain(3)
    })

    it.each([
      ['a number that is none, then no name', [part(PUMP, 'state="done" continues="#9"'), part(SEAL, 'state="done"')], '#9 is no request of'],
      ['no name, then a number that is none', [part(PUMP, 'state="done"'), part(SEAL, 'state="done" continues="#9"')], '#9 is no request of'],
      ['no name, then a correction of nothing', [part(PUMP, 'state="done"'), part(SEAL, 'state="done" replaces="#3"')], 'nothing of yours to replace'],
    ])('%s: one reply under his newest question, told, and the same read again', async (_what, said, told) => {
      expect((await turn(said)).split(told).length - 1, 'told once').toBe(1)
      const once = { 1: [], 2: [], 3: [`${PUMP}\n\n${SEAL}`] }
      expect(await replies()).toEqual(once)
      await read(said)
      expect(await replies()).toEqual(once)
    })

    it('a correction of nothing, then no name: the words stay under the Request it names, told, and the same read again', async () => {
      const said = [part(PUMP, 'state="done" replaces="#2"'), part(SEAL, 'state="done"')], once = { 1: [], 2: [PUMP], 3: [SEAL] }
      expect((await turn(said)).split('nothing of yours to replace').length - 1, 'told once').toBe(1)
      expect(await replies()).toEqual(once)
      await read(said)
      expect(await replies()).toEqual(once)
    })

    it('a refused place beside a named answer and one with no name: two replies', async () => {
      await turn([part(PUMP, 'state="done" continues="#9"'), part(FILTER, 'state="done" continues="#2"'), part(SEAL, 'state="done"')])
      expect(await replies()).toEqual({ 1: [], 2: [FILTER], 3: [`${PUMP}\n\n${SEAL}`] })
    })

    const ASKS = 'needs="you" options="Order it; Wait" kind="user_own" why="He asked to choose the seal himself"'
    it.each([['the decision it asks already', DECISION], ['a new decision', undefined]])('an answer that names its Request, then a line with %s: the answer is kept', async (_what, more) => {
      await turn([part(PUMP, 'state="done" continues="#1"'), part('One seal is left. Order a spare?', ASKS)], more)
      expect((await replies())[1]).toEqual([PUMP])
      const t = await kept()
      expect(t.state).toBe('needs')
      expect(JSON.stringify(t).split(PUMP).length - 1, 'under #1 and as its answer, nowhere else').toBe(2)
    })

    it('before a decision line with no words it is what the decision is asked on, under the Request it named', async () => {
      await turn([part(PUMP, 'state="done" continues="#1"'), part('', ASKS)], DECISION)
      expect((await kept()).messages.map((m) => (m.replies ?? []).filter((r) => r.text.includes(PUMP)).map((r) => [r.kind, r.text]))).toEqual([[['ask', PUMP]], [], []])
    })

    it('three answers, each naming its Request: three replies, all his to read', async () => {
      await turn([part(PUMP, 'state="done" continues="#1"'), part(FILTER, 'state="done" continues="#2"'), part(SEAL, 'state="done" continues="#3"')])
      expect(await replies()).toEqual({ 1: [PUMP], 2: [FILTER], 3: [SEAL] })
      expect((await kept()).messages.flatMap((m) => m.replies ?? []).filter((r) => r.acted || r.told)).toEqual([])
    })

    it('two parts that name no Request are one answer that goes on', async () => {
      await turn([part(PUMP, 'state="wip" needs="you"'), part(SEAL, 'state="done"')])
      expect(await replies()).toEqual({ 1: [], 2: [], 3: [`${PUMP}\n\n${SEAL}`] })
    })

    it('a named answer, then a close on his words: the answer is under its Request', async () => {
      await turn([part(PUMP, 'state="done" continues="#1"'), part(SEAL, 'state="done" words="Which seal does it take?"')])
      expect((await replies())[1]).toEqual([PUMP])
    })

    it.runIf(blocks)('a block below the decision of its card is an answer beside it, and the decision stands', async () => {
      const told = await turn([part('One seal is left. Order a spare?', ASKS), part(PUMP, 'state="done" continues="#1"')])
      expect(told).not.toContain('went on no card')
      expect(await kept()).toMatchObject({ state: 'needs', reply: 'One seal is left. Order a spare?' })
      expect(await replies()).toEqual({ 1: [PUMP], 2: [], 3: [] })
    })
  })
})

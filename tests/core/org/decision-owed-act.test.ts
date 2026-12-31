/**
 * What he picks or writes on a decision waits for the agent until the agent writes after it (thread-status5.ts hisOf, the one
 * judge; 2026-12-26). Typed in the decision's own field it has no number of its own (`reactsTo`), and it was owed by nobody:
 * the card asked nobody for an answer. His words are a question with no reply yet; a choice he pressed asks for no words, but
 * it is owed an act before the card closes. A decision asked beside either goes up and ends neither (2026-12-27).
 * Through the store's own doors, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-decision-owed-act'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { pickedOf, status5Of, unansweredOf } from '../../../src/core/org/thread-status5.js'
import { endedUnanswered, owedSinceAsk } from '../../../src/core/org/thread-return.js'
import { answerSaid } from '../../../src/core/org/answer-said.js'
import { questionRefusal } from '../../../src/core/org/thread-owed.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { unwrittenRefusals, unwrittenText } from '../../../src/core/org/reply-card-told.js'
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, ID = 'th-00000000000a', TWO = 'th-00000000000b', SID = '5e55104a-0000-4000-8000-0000000b0a01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const Q = 'Larch or oak for the raised bed?', PICKS = ['Larch', 'Oak']

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const card = (id: string, n: number, title: string): Raw => ({ id, title, titled: true, state: 'answered', by: BY, tno: n, createdAt: ago(90), updatedAt: ago(80), messages: [
    { id: tm(n), at: ago(90), text: `${title}?`, asks: `${title}?`, via: 'chat', req: n, round: 'A', answer: { text: `Answer ${n}.`, at: ago(89) },
      replies: [{ name: 'A1', id: rp(n), at: ago(89), filedAt: ago(89), kind: 'answer', text: `Answer ${n}.`, from: 'answer', placed: true, acted: { at: ago(88), how: 'ack' } }] }] })
  const put = async (threads: Raw[]) => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }
  beforeEach(() => put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')]))
  const thread = async (id = ID): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === id) as Raw
  const heads = (t: Raw): Raw[] => [t.opener, ...t.messages].filter(Boolean)
  const asks = async (id = ID): Promise<Raw[]> => heads(await thread(id)).flatMap((m) => validReplies(m.replies) as Raw[]).filter((r) => r.ask)
  const door = { author: true } as const, from = { sid: SID, host: '__local__' }
  const node = (patch: Raw, id = ID, more: Raw = {}) => patchThread(N, id, patch as never, BY, from, { ...door, ...more })
  const ask = (q = Q, id = ID, options = PICKS) => node({ state: 'needs', ask: q, reply: q, options, user_kind: 'user_own', user_kind_why: 'It is his garden.' }, id)
  const write = (text: string, more: Raw = {}, id = ID) => fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: id, sid: SID, ...more } as never)

  /** What the card and the agent's doors read of him on it now. */
  const reads = async (id = ID) => {
    const t = (await thread(id)) as never, s = status5Of(t, Date.now())
    return { head: s.thread, unanswered: s.unanswered?.length ?? 0, picked: pickedOf(t).length, owed: owedSinceAsk(t).length, forSame: owedSinceAsk(t, true).length, ended: endedUnanswered(t) }
  }
  const REFUSED = { code: 'returned_ask' }
  const NOTHING = { unanswered: 0, picked: 0, owed: 0, forSame: 0, ended: false }
  const tick = () => new Promise((r) => setTimeout(r, 5))
  /** Asked, and he answers it by the door `d`. */
  type Door = 'the card composer' | 'the decision field' | 'the chat'
  const DOORS: Door[] = ['the card composer', 'the decision field']
  const answers = async (d: Door, text: string) => {
    const q = (await asks()).at(-1)!, box = heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.name === q.name))!
    await tick()
    await write(text, d === 'the chat' ? { via: 'chat' } : d === 'the decision field' ? { re: box.id, reReplies: [q.name] } : {})
    await tick()
    return (await thread()).messages.at(-1) as Raw
  }

  // His chat words end no decision by themselves (asked-answer.ts; decision-stays.test.ts has those the agent marks).
  it('a question he types back in the chat waits for its answer beside the decision, which asks on', async () => {
    await ask()
    const m = await answers('the chat', 'What does larch cost?')
    expect(await reads()).toEqual({ head: 'decide', unanswered: 1, picked: 0, owed: 1, forSame: 1, ended: false })
    expect(unansweredOf((await thread()) as never)).toEqual([m.id])
    await expect(node({ close: 'acked' })).rejects.toMatchObject({ status: 409 })
  })

  it('an answer from the chat that the agent marked holds a wordless close until it says what came of it', async () => {
    for (const [text, how] of [['Oak', 'picked'], ['the darker one, please', 'answered']] as const) {
      await put([card(ID, 1, 'Raised bed')]); await ask()
      await answers('the chat', text)
      expect(await answerSaid(N, ID, text, { writer: N })).toBeNull()
      expect(await reads(), text).toEqual({ head: 'wip', unanswered: 0, picked: 1, owed: 0, forSame: 1, ended: false })
      await expect(node({ close: 'acked' }), text).rejects.toMatchObject({ message: expect.stringContaining(`he ${how} "${text}"`) })
      await node({ state: 'answered', reply: 'Oak it is: the boards are ordered.' })
      expect(await reads(), text).toMatchObject(NOTHING)
    }
  })

  describe.each(DOORS)('typed in %s', (d) => {
    it('a question he types back waits for its answer: the card says so, it holds the close, and no decision comes first', async () => {
      await ask()
      const m = await answers(d, 'What does larch cost?')
      expect(await reads()).toEqual({ head: 'wip', unanswered: 1, picked: 0, owed: 1, forSame: 1, ended: true })
      expect(unansweredOf((await thread()) as never), 'it names his message').toEqual([m.id])
      await expect(ask(), 'the same decision again').rejects.toMatchObject(REFUSED)
      await expect(ask('Water by hand or by hose?', ID, ['Hand', 'Hose']), 'another one').rejects.toMatchObject(REFUSED)
      expect(questionRefusal((await thread()) as never, 'closed')?.message, 'a close over it').toContain(`his message ${m.id} "What does larch cost?" has no answer yet`)
      await expect(node({ close: 'acked' })).rejects.toMatchObject({ status: 409 })
      await node({ state: 'answered', reply: 'Larch costs 40 for the whole bed.' })
      expect(await reads(), 'answered, it is over').toMatchObject(NOTHING)
      await ask('Water by hand or by hose?', ID, ['Hand', 'Hose'])
      expect((await reads()).head).toBe('decide')
    })

    it('a choice he picks asks for no words, and that decision waits for what the agent does with it', async () => {
      await ask()
      const m = await answers(d, 'Oak')
      expect(m.picked).toBe(true)
      expect(await reads(), 'nobody owes him an answer').toEqual({ head: 'wip', unanswered: 0, picked: 1, owed: 0, forSame: 1, ended: false })
      expect(status5Of((await thread()) as never, Date.now()).boxes[m.id]).toBe('acknowledged')
      await expect(ask(), 'the same decision again').rejects.toMatchObject(REFUSED)
      await node({ state: 'answered', reply: 'Oak it is: the boards are ordered.' })
      expect(await reads(), 'the agent wrote after it').toMatchObject(NOTHING)
    })

    it('another decision may follow a choice at once', async () => {
      await ask()
      await answers(d, 'Oak')
      await ask('Water by hand or by hose?', ID, ['Hand', 'Hose'])
      expect((await reads()).head).toBe('decide')
    })

    it('a choice with words of his own under it is owed an answer', async () => {
      await ask()
      await answers(d, 'Oak\nWhat does it cost?')
      expect(await reads()).toMatchObject({ unanswered: 1, owed: 1, ended: true })
      await expect(ask('Water by hand or by hose?', ID, ['Hand', 'Hose'])).rejects.toMatchObject(REFUSED)
    })
  })

  it('a choice that reads as a plain ok is a choice all the same', async () => {
    await ask('Order the oak boards?', ID, ['Yes', 'Not yet'])
    await answers('the decision field', 'Yes')
    expect(await reads()).toMatchObject({ unanswered: 0, picked: 1, owed: 0, forSame: 1 })
    await expect(ask('Order the oak boards?', ID, ['Yes', 'Not yet'])).rejects.toMatchObject(REFUSED)
  })

  it('his thanks typed in a decision\'s field is his words to it as any: the decision ends, and the agent owes him a word on them', async () => {
    await ask()
    await answers('the decision field', 'ok, thanks')
    expect(await reads()).toMatchObject({ unanswered: 1, picked: 0, owed: 1, ended: true, forSame: 1 })
  })

  it('words that only say the work goes on answer neither', async () => {
    for (const text of ['What does larch cost?', 'Oak']) {
      await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')])
      await ask()
      await answers('the decision field', text)
      await node({ state: 'working', reply: 'On it.' })
      expect(await reads(), text).toMatchObject({ forSame: 1 })
    }
  })

  describe('on a decision with a newer request of his after it', () => {
    /** The decision stands in his first request, answered in words there; the newer request has its answer too. */
    const older = async () => {
      await ask()
      const q = (await asks())[0]!, box = heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.name === q.name))!
      await tick(); await write('How deep is the bed?', { via: 'chat' })
      await tick(); await node({ state: 'answered', reply: 'The bed is 30 cm deep.' })
      await tick()
      return async (text: string) => { await write(text, { re: box.id, reReplies: [q.name] }); await tick(); return (await thread()).messages.at(-1) as Raw }
    }
    const under = async (words: string) => heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.text.includes(words)))?.req

    it('the answer to his words there stands under that decision, and the wait is over', async () => {
      const say = await older(), m = await say('What does larch cost?')
      expect(m.reactsTo, 'it has no number of its own').toMatchObject({ req: 1 })
      expect(await reads()).toMatchObject({ unanswered: 1 })
      await node({ state: 'answered', reply: 'Larch costs 40 for the whole bed.' })
      expect(await under('Larch costs 40')).toBe(1)
      expect(await reads()).toMatchObject(NOTHING)
    })

    it('a choice there is taken up by any words of the agent after it', async () => {
      const say = await older(); await say('Oak')
      expect(await reads()).toMatchObject({ unanswered: 0, picked: 1 })
      await node({ state: 'answered', reply: 'The oak boards are ordered.' })
      expect(await reads()).toMatchObject(NOTHING)
    })
  })

  describe('done or closed with no words over a choice he pressed', () => {
    const line = async (more: Raw) => {
      const file = await readThreads(N), plan = planThreadWrites(file, [{ id: ID, state: 'done', ...more } as never], [])
      return { writes: plan.writes.map((w) => w.patch), told: unwrittenRefusals(plan.outcomes).map((r) => unwrittenText(ID, 'nothing_to_read', (r as Raw).store)) }
    }
    const picked = async () => { await ask(); await answers('the decision field', 'Oak') }

    it('the agent\'s own call is refused and told which choice it said nothing of; the card stays in progress', async () => {
      await picked()
      await expect(node({ state: 'answered' })).rejects.toMatchObject({ code: 'nothing_to_read', message: expect.stringContaining(`he picked "Oak" on ${ID}`) })
      for (const close of ['acked', 'dropped']) await expect(node({ close }), close).rejects.toMatchObject({ code: 'no_answer', message: expect.stringContaining('he picked "Oak"') })
      expect(await reads()).toMatchObject({ head: 'wip', picked: 1 })
      expect((await thread()).closed).toBeUndefined()
    })

    it('with words, a new one line, or why it closes, it goes through', async () => {
      const ways: Array<[string, Raw]> = [['a reply', { state: 'answered', reply: 'The oak boards are ordered.' }], ['a one line', { state: 'answered', latest: 'Oak boards ordered' }],
        ['a close with its reason', { close: 'dropped', close_why: 'The bed was sold.' }], ['a close on his words', { close: 'acked', user_words: 'Oak' }]]
      for (const [name, patch] of ways) {
        await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')]); await picked()
        await expect(node(patch).then(() => 'written', (e) => `${e.code} ${e.message}`), name).resolves.toBe('written')
      }
    })

    it('a write that ends nothing is let through, and so is his own close', async () => {
      await picked()
      await node({ latest: 'Asking the shop' }); await node({ state: 'working' }); await node({ title: 'Raised bed boards' })
      await patchThread(N, ID, { close: 'dropped' } as never, 'human')
      expect((await thread()).closed?.by).toBe('human')
    })

    it('a card line that says nothing writes nothing and is told which choice; one with words is written', async () => {
      await picked()
      expect(await line({})).toEqual({ writes: [], told: [expect.stringContaining('he picked "Oak"')] })
      // A status answer's line meets the older rule first: his newest message there waits, and it is told so.
      const file = await readThreads(N), side = planThreadWrites(file, [{ id: ID, state: 'done' } as never], [], {}, true)
      expect({ writes: side.writes, why: side.outcomes.map((o) => o.why) }).toEqual({ writes: [], why: ['answer_in_reply'] })
      for (const more of [{ progress: 'The oak boards are ordered.' }, { latest: 'Oak boards ordered' }]) expect(await line(more), JSON.stringify(more)).toMatchObject({ writes: [{ state: 'answered' }], told: [] })
    })

    it('words that only say the work goes on are not what came of it; an answer is, and a bare done after it is let through', async () => {
      await picked()
      await node({ state: 'working', reply: 'The shop has oak: ordering it.' })
      await expect(node({ state: 'answered' })).rejects.toMatchObject({ code: 'nothing_to_read' })
      await node({ state: 'answered', reply: 'The oak boards are ordered.' })
      await node({ state: 'working' })
      expect((await line({})).told).toEqual([])
      await node({ state: 'answered' })
    })
  })

  describe('as older releases stored it', () => {
    const acted = (text: string, how: Raw, more: Raw = {}, card5: Raw = {}): Raw => ({ ...card(ID, 1, 'Raised bed'), state: 'working', needsAt: ago(60), ...card5, messages: [
      { ...card(ID, 1, 'Raised bed').messages[0], replies: [...card(ID, 1, 'Raised bed').messages[0].replies,
        { name: 'A2', id: rp(8), at: ago(60), filedAt: ago(60), kind: 'ask', text: Q, ask: Q, askId: 'dc-1', from: 'ask', options: PICKS, placed: true, acted: { at: ago(50), ...how } }] },
      { id: tm(8), at: ago(50), text, via: 'follow-up', re: tm(1), reReplies: ['A2'], reactsTo: { req: 1 }, ...more }] })
    const WORDS = { how: 'reply', ended: true }, PICK = { how: 'choice', pick: { label: 'Oak' } }
    const newer = (reply: Raw): Raw => ({ id: tm(9), at: ago(55), text: 'How deep is the bed?', via: 'chat', req: 3, round: 'B', replies: [{ name: 'B1', id: rp(9), at: ago(54), filedAt: ago(54), kind: 'answer', text: 'It is 30 cm.', from: 'answer', acted: { at: ago(53), how: 'ack' } }, reply] })
    const B2 = { name: 'B2', id: rp(10), at: ago(40), filedAt: ago(40), kind: 'answer', text: 'Larch costs 40.', from: 'summary' }

    it('words of his with nothing after them wait on an open card, and a closed one stays Done', async () => {
      await put([acted('What does larch cost?', WORDS)])
      expect(await reads()).toMatchObject({ head: 'wip', unanswered: 1, owed: 1 })
      await put([acted('What does larch cost?', WORDS, {}, { state: 'answered', closed: { at: ago(30), by: 'human', how: 'acked' } })])
      expect(await reads()).toMatchObject({ head: 'done', unanswered: 0, ended: false })
    })

    it('an answer said after them, under a request he sent before, was their answer', async () => {
      const t = acted('What does larch cost?', WORDS, {}, { state: 'answered' })
      t.messages.splice(1, 0, newer(B2))
      await put([t])
      expect(await reads()).toMatchObject(NOTHING)
    })

    it('a choice with no mark of its own is read by its words, and one he took back is none', async () => {
      await put([acted('Oak', PICK)])
      expect(await reads()).toMatchObject({ unanswered: 0, picked: 1, forSame: 1 })
      await put([acted('Oak', PICK, { delivery: { state: 'dropped', at: ago(49), withdrawn: true } })])
      expect(await reads()).toMatchObject(NOTHING)
    })
  })
})

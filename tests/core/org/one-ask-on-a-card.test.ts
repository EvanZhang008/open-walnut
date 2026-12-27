/**
 * A card asks him one thing at a time (src/core/org/held-over.ts). Replays 2026-12-25 on invented garden data: a card
 * held an unanswered decision letter, its agent wrote another decision on it with other choices, and both stood, so
 * his press under the new question would have answered the old letter. And hours later the letter was settled, which
 * closed the card that was asking its own question by then, with Walnut's "Settled: ..." line left for him to read.
 *
 * For both items a card can hold (a decision letter, a Board choice), on both thread stores: a question the write calls new
 * takes the item off the card and ends the item itself in the same write; the same decision in any other words
 * leaves it, and so does a merge (2026-12-27: his unanswered letter went because its card was written anew); an item that cannot be ended refuses
 * the new question; and an item that ends by itself ends nothing else. A temp home, no server, no session.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-ask-on-a-card'))

/** `fail`: the item cannot be ended at its source. `old`: the store of before the rule, which left both standing. */
const now = vi.hoisted(() => ({ fail: false, old: false }))
vi.mock('../../../src/core/human-inbox/store.js', async (real) => { const m = await real<typeof import('../../../src/core/human-inbox/store.js')>(); return { ...m, endLetterQuietly: (...a: Parameters<typeof m.endLetterQuietly>) => (now.fail ? Promise.reject(new Error('the disk is full')) : m.endLetterQuietly(...a)) } })
vi.mock('../../../src/core/boards/board-items.js', async (real) => { const m = await real<typeof import('../../../src/core/boards/board-items.js')>(); return { ...m, endChoiceQuietly: (...a: Parameters<typeof m.endChoiceQuietly>) => (now.fail ? Promise.reject(new Error('the disk is full')) : m.endChoiceQuietly(...a)) } })
vi.mock('../../../src/core/org/held-over.js', async (real) => { const m = await real<typeof import('../../../src/core/org/held-over.js')>(); return { ...m, itemsOver: (...a: Parameters<typeof m.itemsOver>) => (now.old ? [] : m.itemsOver(...a)) } })

import { WALNUT_HOME } from '../../../src/constants.js'
import { getBoard, setBoardHtml } from '../../../src/core/boards/board-store.js'
import { setBoardChoice } from '../../../src/core/boards/board-items.js'
import { syncBoardChoiceThreads } from '../../../src/core/boards/choice-threads.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { buildLetterDeliveryText } from '../../../src/core/human-inbox/letter-ops.js'
import { answerLetter, getLetter, humanReply, sendLetter, setArchived, settleLetter, withdrawLetter } from '../../../src/core/human-inbox/store.js'
import { lettersAsThreadsOn, syncLetterThread } from '../../../src/core/human-inbox/letter-threads.js'
import { briefOffOn } from '../../../src/core/org/brief-off.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { applySupersedes } from '../../../src/core/org/thread-supersede.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import type { OrgThread, ThreadPatch } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'

const OLD = { ask: 'Cut the old hedge down to the ground?', labels: ['Cut it', 'Leave it'] }
const NEW = { ask: 'Which seeds go into the north bed?', options: [{ label: 'Peas', detail: 'I sow the peas on Friday' }, { label: 'Beans', detail: 'I sow the beans on Friday' }, { label: 'Leave it fallow', detail: 'I sow nothing there this year' }] }
const KIND = { user_kind: 'user_own', user_kind_why: 'He asked to choose the seeds himself' } as const
const WHY = 'The north bed is dug and both seeds are on the bench. I recommend the peas, since the soil is still cold; after your pick I sow it and water it in.'

afterAll(async () => {
  setThreadsPopUp(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  describe.each(['letter', 'choice'] as const)('a card that holds a %s', (kind) => {
    let node = '', n = 0
    let item: { id: string; threadId: string }
    const by = () => `task:${node}` as const
    const card = async (): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === item.threadId)!
    const sync = async () => { if (kind === 'letter') await syncLetterThread((await getLetter(item.id))!); else await syncBoardChoiceThreads(node) }
    /** Whether he can still answer the item anywhere: what its own door says to his press. */
    const press = (): Promise<unknown> => (kind === 'letter' ? answerLetter(item.id, { actionId: 'one' }) : setBoardChoice(node, item.id, { option: 'one' }))
    const live = (t: OrgThread) => !!t[kind] && !t[kind]!.done && !t[kind]!.off
    /** Its agent says it works on it, so the next question is put before him anew. */
    const handsOn = () => store.patchThread(node, item.threadId, { state: 'working' } as ThreadPatch, by())
    /** The item ends by itself: a lead settles the letter, the choice is taken off the Board. */
    const end = async () => { if (kind === 'letter') await settleLetter(item.id, { reason: 'The hedge stays, the neighbour said so', by: { sessionId: 'sess-lead' } }); else await setBoardHtml(node, '<h1>Garden</h1>', { by: by() } as never); await sync() }
    /** What of the card still waits on him, as his page counts it. */
    const waits = (t: OrgThread) => {
      const words = new Map([t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).map((r) => [r.id as string, r.ask ?? r.text] as const))
      return Object.entries(status5Of(t as never, Date.now()).messages).filter(([, s]) => s === 'read' || s === 'decide').map(([k, s]) => `${s}: ${words.get(k) ?? k}`)
    }
    const ask = (patch: Partial<ThreadPatch>) => store.patchThread(node, item.threadId, { state: 'needs', reply: WHY, ...KIND, ...patch } as ThreadPatch, by())

    beforeEach(async () => {
      now.fail = false; now.old = false
      closeThreadsDb()
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
      await fsp.mkdir(WALNUT_HOME, { recursive: true })
      _resetThreadsBackendForTesting(db)
      setThreadsPopUp(true)
      await updateConfig({ experimental: { letters_as_threads: true, brief_off: true, threads_pop_up: true, threads_reply_tag: true, threads_reply_is_card: true, threads_requests: true } } as never)
      await lettersAsThreadsOn(); await briefOffOn()
      node = (await addTask({ title: `The garden ${++n}`, project: 'Garden' } as never)).task.id
      await updateTaskRaw(node, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
      if (kind === 'letter') {
        const l = await sendLetter({ subject: OLD.ask, type: 'action_required', markdown: `${OLD.ask} It is forty years old.`, sender: { sessionId: 'sess-garden', taskId: node }, actions: OLD.labels.map((label, i) => ({ id: ['one', 'two'][i]!, label })) } as never)
        item = { id: l.id, threadId: '' }
      } else {
        await setBoardHtml(node, `<h1>Garden</h1><walnut-choice id="hedge" title="${OLD.ask}" options="one:${OLD.labels[0]},two:${OLD.labels[1]}"></walnut-choice>`, { by: by() } as never)
        item = { id: 'hedge', threadId: '' }
      }
      await sync()
      const t = (await store.readThreads(node)).threads.find((x) => !!x[kind])!
      item.threadId = t.id
      expect(live(t)).toBe(true)
    })

    it('another question takes its place: the item is off the card and ended itself, its words kept', async () => {
      const opener = (await card()).opener!.text
      await handsOn(); await ask({ ...NEW, decision: 'new' })
      const t = await card()
      expect(live(t)).toBe(false)
      expect(t).toMatchObject({ state: 'needs', ask: NEW.ask })
      expect(t.closed).toBeUndefined()
      expect(t.options!.map((o) => o.label)).toEqual(NEW.options.map((o) => o.label))
      expect(t.opener!.text).toBe(opener)
      expect(waits(t)).toEqual([`decide: ${NEW.ask}`])
      expect(t[kind]!.options.map((o) => o.label)).toEqual(OLD.labels)
      // Nowhere can he answer the old one: not by an old page, an old phone, or the item's own page.
      await expect(press()).rejects.toThrow()
      if (kind === 'letter') expect((await getLetter(item.id))!.answered).toBeUndefined()
      else expect((await getBoard(node))!.html).toContain(OLD.ask)
      // What the item's end does later changes nothing here.
      await sync()
      expect(await card()).toMatchObject({ state: 'needs', ask: NEW.ask })
      expect((await card()).closed).toBeUndefined()
    })

    it.runIf(kind === 'letter').each(['Ask the neighbour first, she may want it.', 'Peas'])('his words to the letter another question replaced (%s) answer that letter alone', async (words) => {
      await handsOn(); await ask({ ...NEW, decision: 'new' })
      const letter = (await getLetter(item.id))!
      await humanReply(item.id, { text: words, clientId: `old-${words.length}` })
      await sync()
      const cap = await prepareThreadCapture({ task: { id: node, threads_on: true }, message: buildLetterDeliveryText(letter, { text: words }), key: `row-${words.length}`, sid: 'sess-garden' } as never)
      await cap!.commit({ told: false })
      const t = await card()
      expect(t).toMatchObject({ state: 'needs', ask: NEW.ask })
      expect(t.closed).toBeUndefined()
      expect(t.options!.map((o) => o.label)).toEqual(NEW.options.map((o) => o.label))
      expect(waits(t)).toEqual([`decide: ${NEW.ask}`])
      // They stand on the card once, for his agent to act on.
      expect(t.messages.filter((m) => m.text === words)).toHaveLength(1)
      expect(t.messages.at(-1)).not.toHaveProperty('picked')
      // His answer to the question that waits still ends it.
      const own = await store.fileThreadMessage(node, { text: 'Peas', via: 'follow-up', at: new Date(Date.now() + 1000).toISOString(), threadId: item.threadId })
      expect(own.thread.state).toBe('working')
      expect(waits(await card())).toEqual([])
      // The result came and he writes under the old letter once more: his agent's turn again, never words on a done card.
      await store.patchThread(node, item.threadId, { state: 'answered', reply: 'The peas are sown and watered in.' } as ThreadPatch, by())
      const again = await store.fileThreadMessage(node, { text: 'Tell the neighbour about the hedge.', via: 'letter', letter: item.id, at: new Date(Date.now() + 2000).toISOString(), threadId: item.threadId })
      expect(again.thread.state).toBe('working')
    })

    it('the item ends with nothing else asked: the card closes, and Walnut\'s own line about it is not his to read', async () => {
      await end()
      const t = await card()
      expect(live(t)).toBe(false)
      expect(t.closed).toMatchObject({ how: 'dropped' })
      expect(waits(t)).toEqual([])
    })

    it('a letter\'s card that waits on him refuses another decision as before, a choice\'s takes it: never both', async () => {
      const put = ask({ ...NEW, decision: 'new' })
      if (kind === 'letter') {
        await expect(put).rejects.toThrow()
        expect(await card()).toMatchObject({ state: 'needs', ask: OLD.ask })
        expect(live(await card())).toBe(true)
        await expect(press()).resolves.toBeDefined()
      } else {
        await put
        expect(await card()).toMatchObject({ state: 'needs', ask: NEW.ask })
        expect(live(await card())).toBe(false)
        await expect(press()).rejects.toThrow()
      }
    })

    it('other choices under new words alone take its place too, and the old question is not left over them', async () => {
      await handsOn(); await ask({ options: NEW.options, reply: `${NEW.ask} ${WHY}`, decision: 'new' })
      const t = await card()
      expect(live(t)).toBe(false)
      expect(t.ask ?? '').not.toBe(OLD.ask)
      await expect(press()).rejects.toThrow()
    })

    it('the same question again, its words and choices as they were, is still the item\'s', async () => {
      await handsOn(); await ask({ decision: 'same', ask: OLD.ask, options: OLD.labels.map((label) => ({ label, detail: `I ${label.toLowerCase()} on Friday` })) })
      expect(live(await card())).toBe(true)
      await expect(press()).resolves.toBeDefined()
    })

    it('the same decision in quite other words, the choices left out: the item stays his to answer', async () => {
      await handsOn(); await ask({ decision: 'same', ask: 'Shall I take the saw to the bushes by the lane?' })
      expect(live(await card())).toBe(true)
      await expect(press()).resolves.toBeDefined()
      await sync()
      expect(live(await card())).toBe(false)
      expect(waits(await card())).toEqual([])
    })

    it('"the same decision" with other choices says two things: refused with both ways out, nothing written, the item stays', async () => {
      await handsOn()
      const was = await card()
      for (const patch of [{ ...NEW }, { options: NEW.options }]) await expect(ask({ ...patch, decision: 'same' })).rejects.toThrow(/decision "same" keeps this card's.*Leave the choices out, or say decision "new"/)
      expect(await card()).toEqual(was)
      await expect(press()).resolves.toBeDefined()
    })

    it('a write that changes the question alone and does not say which decision it is: refused, the item stays', async () => {
      await handsOn()
      const was = await card()
      await expect(store.patchThread(node, item.threadId, { state: 'needs', ...KIND, ask: 'Shall I take the saw to the bushes by the lane?' } as ThreadPatch, by())).rejects.toThrow(/Say decision "same".*"new"/)
      expect(await card()).toEqual(was)
      await expect(press()).resolves.toBeDefined()
    })

    it('an item that cannot be ended: the new question is refused with why, and he is asked the old one alone', async () => {
      await handsOn()
      const was = await card()
      now.fail = true
      await expect(ask({ ...NEW, decision: 'new' })).rejects.toThrow(/could not be taken back \(the disk is full\).*send it again/)
      expect(await card()).toEqual(was)
      now.fail = false
      await ask({ ...NEW, decision: 'new' })
      expect(live(await card())).toBe(false)
    })

    const REPORTS = {
      'another matter': { id: 'ask-seeds1', ask: NEW.ask, options: NEW.options.map((o, i) => ({ id: `s${i}`, ...o })) },
      'the same matter in other words': { id: 'ask-hedge1', ask: 'I wait for your word on the hedge before I start the saw.' },
    }
    it.each(Object.entries(REPORTS))('he asks about the item on its card, then Walnut places the task\'s own question (%s): the item stays his to answer', async (_what, report) => {
      await store.fileThreadMessage(node, { text: 'How old is that hedge?', via: 'follow-up', threadId: item.threadId, at: new Date().toISOString() } as never)
      await store.placeTaskAsk(node, report)
      expect((await card()).reportAsk).toBeUndefined()
      expect(live(await card())).toBe(true)
      // Another card that can take it does.
      const other = await store.fileThreadMessage(node, { text: 'What grows in the north bed?', via: 'chat', at: new Date().toISOString() } as never)
      await store.placeTaskAsk(node, report)
      expect((await store.readThreads(node)).threads.find((t) => t.id === other.thread.id)!.reportAsk).toMatchObject({ id: report.id })
      expect((await card()).reportAsk).toBeUndefined()
      expect(live(await card())).toBe(true)
      await expect(press()).resolves.toBeDefined()
    })

    it('he has just answered the item and its card has not heard: the new question waits for his answer', async () => {
      await handsOn()
      await press()
      await expect(ask({ ...NEW, decision: 'new' })).rejects.toThrow(/answered a moment ago/)
      await sync()
      expect(live(await card())).toBe(false)
      if (kind === 'letter') expect((await getLetter(item.id))!.answered).toMatchObject({ actionId: 'one' })
      else expect((await getBoard(node))!.choices.hedge).toMatchObject({ option: 'one' })
      await ask({ ...NEW, decision: 'new' })
      expect(await card()).toMatchObject({ state: 'needs', ask: NEW.ask })
    })

    it('a card from before the rule, holding both: his pin on it withdraws nothing', async () => {
      now.old = true
      await handsOn(); await ask({ ...NEW, decision: 'new' })
      now.old = false
      await store.patchThread(node, item.threadId, { watch: true } as ThreadPatch, 'human')
      expect(live(await card())).toBe(true)
      await expect(press()).resolves.toBeDefined()
    })

    it('a merge said to be one decision keeps the item, its question and its choices', async () => {
      await handsOn()
      const other = await store.fileThreadMessage(node, { text: NEW.ask, via: 'chat', at: new Date().toISOString() } as never)
      await store.patchThread(node, other.thread.id, { state: 'needs', reply: WHY, ...KIND, ...NEW } as ThreadPatch, by())
      await store.mergeThread(node, other.thread.id, item.threadId, by(), { sameDecision: true } as never)
      const t = await card()
      expect(t).toMatchObject({ state: 'needs', ask: OLD.ask })
      expect(t.options?.map((o) => o.label) ?? OLD.labels).toEqual(OLD.labels)
      expect(live(t)).toBe(true)
      await expect(press()).resolves.toBeDefined()
      await sync()
      expect(waits(await card())).toEqual([])
    })

    it('a card that `supersedes` this one ends the item with it, by the same act', async () => {
      const other = await store.fileThreadMessage(node, { text: NEW.ask, via: 'chat', at: new Date().toISOString() } as never)
      await store.patchThread(node, other.thread.id, { state: 'needs', reply: WHY, ...KIND, ...NEW } as ThreadPatch, by())
      await applySupersedes(node, [{ kind: 'thread', id: item.threadId, title: OLD.ask } as never], { id: other.thread.id, title: 'The north bed' }, by())
      const t = await card()
      expect(t.closed).toMatchObject({ how: 'dropped' })
      expect(live(t)).toBe(false)
      expect(waits(t)).toEqual([])
      await expect(press()).rejects.toThrow()
    })

    it('the item ended first, then the card asks: the new question alone waits on him', async () => {
      await end(); await store.patchThread(node, item.threadId, { reopen: true } as ThreadPatch, 'human')
      await ask(NEW)
      expect(waits(await card())).toEqual([`decide: ${NEW.ask}`])
    })

    it('he watches the card: the item ends, it stays open, and Walnut\'s own line is not his to read', async () => {
      await store.patchThread(node, item.threadId, { watch: true } as ThreadPatch, 'human')
      await end()
      const t = await card()
      expect(live(t)).toBe(false)
      expect(t.closed).toBeUndefined()
      expect(waits(t)).toEqual([])
    })

    /** Every way the item itself can end, by its own doors. */
    const ENDS: Record<string, () => Promise<unknown>> = kind === 'letter' ? {
      settled: () => settleLetter(item.id, { reason: 'The hedge stays', by: { sessionId: 'sess-lead' } }),
      withdrawn: () => withdrawLetter(item.id, { note: 'The hedge stays' }),
      archived: () => setArchived(item.id, true),
      'answered by another task': () => answerLetter(item.id, { actionId: 'two', by: { sessionId: 'sess-lead', name: 'The lead' } } as never),
      'answered by him': () => answerLetter(item.id, { actionId: 'two' }),
    } : {
      'off the Board': () => setBoardHtml(node, '<h1>Garden</h1>', { by: by() } as never),
      'answered by another task': () => setBoardChoice(node, item.id, { option: 'two' }, { writer: { by: 'task:lead', name: 'The lead' } } as never),
      'answered by him': () => setBoardChoice(node, item.id, { option: 'two' }),
      'answered in his words': () => setBoardChoice(node, item.id, { text: 'Leave it, it is older than me.' }),
    }
    it.each(Object.keys(ENDS))('a card from before the rule, holding both: the item %s ends the item alone', async (how) => {
      now.old = true
      await handsOn(); await ask({ ...NEW, decision: 'new' })
      now.old = false
      const was = await card()
      expect(live(was)).toBe(true)
      await ENDS[how]!()
      await sync()
      const t = await card()
      expect(live(t)).toBe(false)
      expect(t).toMatchObject({ state: 'needs', ask: NEW.ask, reply: was.reply, options: was.options! })
      expect(t.closed).toBeUndefined()
      expect(t.messages).toEqual(was.messages)
      expect(waits(t)).toEqual([`decide: ${NEW.ask}`])
    })
  })
})

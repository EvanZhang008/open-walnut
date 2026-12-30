/**
 * One answer to a Request that holds several lines of his is stored once, under the newest of them the turn had read, and
 * answers them all (2026-12-27: a card line with continues="#1" filed it under the newest line, the same turn's end filed the
 * same words again under the older one, and he had one answer twice to read). On the writer's own card and another task's,
 * on both stores. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-answer-two-lines'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { noteLinesTold, resetLinesTold } from '../../../src/core/org/lines-told.js'
import { sessionsReadForTesting } from '../../../src/core/org/reply-queued.js'
import { enqueueMessage, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { resetTurnEndsHeard } from '../../../src/core/org/turn-end-late.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { askOnTurnReply } from '../../../src/core/org/ask-on-reply.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { markThreadDecision } from '../../../src/core/org/thread-report-ask.js'
import { bus } from '../../../src/core/event-bus.js'
import { opTurn, writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import * as store from '../../../src/core/org/threads-store.js'

/** When the test began: a line a row is known for by its words must be as old as that row, to 2 minutes, and the whole file can run longer. */
let START = Date.now()
const ago = (min: number) => new Date(START - min * 60_000).toISOString()
const T = 'th-00000000be01', ANSWER = 'The near bed is two feet deep, and stony.'
let n = 0

afterAll(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** `queue`: whose session's queue the line still waits in. `seen`: its words were read on the card all the same. */
type Line = { req: number; min: number; text: string; said?: string; queue?: 'writer' | 'holder'; byWords?: boolean; seen?: boolean }
type Reply = { id: string; text: string; for?: number[] }

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  describe.each([['the writer\'s own card', true], ['a card another task holds', false]] as const)('%s', (_whose, own) => {
    let writer = '', holder = ''
    beforeEach(async () => {
      setAnswerBeforeAsk(false)
      START = Date.now(); closeThreadsDb()
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
      _resetThreadsBackendForTesting(db); _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards(); resetCache(); resetLinesTold()
      await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
      writer = `writer-${++n}`; holder = own ? writer : `holder-${n}`
    })

    const sidOf = (whose: 'writer' | 'holder') => `sid-${whose === 'writer' ? writer : holder}`
    /** His card, holding these lines of his. */
    const card = async (...lines: Line[]) => {
      const messages = lines.map((l, i) => ({
        id: `tm-0000000be0${i + 1}`, at: ago(l.min), text: l.text, via: 'chat', readsNothing: true, req: l.req, round: 'A',
        ...(l.queue ? { ...(l.byWords ? {} : { key: `qm-bed-${i}` }), sid: sidOf(l.queue) } : {}), ...(l.seen ? { delivery: { state: 'pending', at: ago(l.min), seen: ago(l.min - 1) } } : {}),
        ...(l.said ? { answer: { text: l.said, at: ago(l.min - 1) }, replies: [{ id: `rp-0000000be0${i + 1}`, name: 'A1', at: ago(l.min - 1), filedAt: ago(l.min - 1), kind: 'answer', text: l.said, from: 'answer', placed: true, acted: { how: 'ack', at: ago(l.min - 2) } }] } : {}),
      }))
      const thread = { id: T, title: 'Two beds', titled: true, state: 'working', createdAt: ago(90), updatedAt: ago(5), messages }
      await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${holder}.json`), JSON.stringify({ version: 1, taskId: holder, threads: [thread] }))
      // The database learns of a file written beside it when the card is read: the holder's lookup goes by a list of files kept for a moment.
      expect((await now()).messages).toHaveLength(lines.length)
      for (const [i, l] of lines.entries()) if (l.queue) await enqueueMessage(sidOf(l.queue), composeHinted(l.text, { before: [renderHintBlock('threads', `filed under thread ${T} "Two beds"`)], after: [] }), { sentBy: 'person', id: `qm-bed-${i}` })
    }
    /** One turn of the writer, ended `end` minutes ago or at that time, answers on the card. */
    const says = async (words: string, attrs: string, end: number | string) => {
      const reply = `<walnut-card open="${T}"/>\n${words}\n<walnut-card thread="${T}" state="answered" ${attrs}/>`, at = typeof end === 'string' ? end : ago(end)
      await applyReplyCards({ task: { id: writer, title: 'Beds', threads_on: true } as never, sessionId: `sid-${writer}`, reply, replies: [reply], endedAt: at, turn: { after: new Date(Date.parse(at) - 120_000).toISOString(), upTo: at } as never } as never)
    }
    const now = async () => (await store.readThreads(holder)).threads.find((t) => t.id === T)!
    /** Under each line of his, the answers kept there. */
    const kept = async () => (await now()).messages.map((m) => ((m as unknown as { replies?: Reply[] }).replies ?? []).map((r) => r.text))
    /** The lines that wait for an answer, and how many answers he is asked to read. */
    const left = async () => {
      const s = status5Of(await now() as never, Date.now()), all = (await now()).messages
      return { wait: (s.unanswered ?? []).map((id) => all.findIndex((m) => m.id === id) + 1), read: Object.values(s.messages).filter((x) => x === 'read').length }
    }

    it.each([
      ['two lines', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'And is it stony?' }], [[], [ANSWER]]],
      ['three lines', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 25, text: 'And is it stony?' }, { req: 1, min: 20, text: 'Can I plant there?' }], [[], [], [ANSWER]]],
      ['two lines after one that has its answer', [{ req: 1, min: 40, text: 'Is there a near bed?', said: 'Yes, by the wall.' }, { req: 1, min: 30, text: 'How deep is it?' }, { req: 1, min: 20, text: 'And is it stony?' }], [['Yes, by the wall.'], [], [ANSWER]]],
      ['two lines, the last one no question', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'ok, thanks' }], [[], [ANSWER]]],
      ['two lines with another Request between', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 2, min: 25, text: 'Is the gate shut?', said: 'It is shut.' }, { req: 1, min: 20, text: 'And is it stony?' }], [[], ['It is shut.'], [ANSWER]]],
      ['two lines, and a newer Request that still waits', [{ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 25, text: 'And is it stony?' }, { req: 2, min: 20, text: 'Is the gate shut?' }], [[], [ANSWER], []], [3]],
    ] as Array<[string, Line[], string[][], number[]?]>)('%s: the answer stands once, under the newest, and answers them all', async (_what, lines, want, wait = []) => {
      await card(...lines)
      await says(ANSWER, 'continues="#1"', 1)
      expect(await kept()).toEqual(want)
      expect(await left()).toEqual({ wait, read: 1 })
    })

    it('the same end read again files nothing more', async () => {
      await card({ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'And is it stony?' })
      await says(ANSWER, 'continues="#1"', 1)
      resetHeldCards()
      await says(ANSWER, 'continues="#1"', 1)
      expect(await kept()).toEqual([[], [ANSWER]])
      expect(await left()).toEqual({ wait: [], read: 1 })
    })

    it('a line he wrote after the turn ended holds nothing of it and waits', async () => {
      await card({ req: 1, min: 30, text: 'How deep is the near bed?' }, { req: 1, min: 20, text: 'And is it stony?' }, { req: 1, min: 3, text: 'Can I plant there?' })
      await says(ANSWER, 'continues="#1"', 10)
      expect(await kept()).toEqual([[], [ANSWER], []])
      expect(await left()).toEqual({ wait: [3], read: 1 })
    })

    // 2026-12-27: he added a line while the agent worked; the answer it was writing stood under that line, which read as answered.
    describe.each([['the writer\'s', 'writer'], ['the holder\'s', 'holder']] as const)('a line still in %s queue', (_q, queue) => {
      it.each([
        ['after a line that has its answer', 'Yes, by the wall.'],
        ['after a line that waits', undefined],
      ] as const)('%s: it holds nothing of the answer and waits, until a turn that read it answers', async (_what, said) => {
        await card({ req: 1, min: 30, text: 'How deep is the near bed?', ...(said ? { said } : {}) }, { req: 1, min: 5, text: 'And is it stony?', queue })
        for (const _ of [1, 2]) {
          await says('It is two feet deep.', 'continues="#1"', 3)
          expect(await kept()).toEqual([[...(said ? [said] : []), 'It is two feet deep.'], []])
          expect(await left()).toEqual({ wait: [2], read: 1 })
          resetHeldCards()
        }
        await markProcessing(sidOf(queue)); await removeProcessed(sidOf(queue))
        await says('Stony, yes.', 'continues="#1"', 1)
        expect((await kept())[1]).toEqual(['Stony, yes.'])
        expect((await left()).wait).toEqual([])
      })

      it('one the agent read on the card is answered by what it says next', async () => {
        await card({ req: 1, min: 30, text: 'How deep is the near bed?', said: 'Two feet.' }, { req: 1, min: 5, text: 'And is it stony?', queue, seen: true })
        await says('Stony, yes.', 'continues="#1"', 1)
        expect(await kept()).toEqual([['Two feet.'], ['Stony, yes.']])
        expect(await left()).toEqual({ wait: [], read: 1 })
      })

      it('one alone in the Request the line names is answered: the agent knew its number', async () => {
        await card({ req: 1, min: 30, text: 'Is the gate shut?', said: 'It is shut.' }, { req: 2, min: 5, text: 'Is it stony?', queue })
        await says('Stony, yes.', 'continues="#2"', 1)
        expect(await kept()).toEqual([['It is shut.'], ['Stony, yes.']])
        expect(await left()).toEqual({ wait: [], read: 1 })
      })
    })

    // The same for the two other ways the agent answers there: by thread_update while its turn runs, and by a line that asks him.
    describe.each([['the writer\'s', 'writer'], ['the holder\'s', 'holder']] as const)('a line still in %s queue holds no', (_q, queue) => {
      const lines = (said?: string): Line[] => [{ req: 1, min: 30, text: 'How deep is the near bed?', ...(said ? { said } : {}) }, { req: 1, min: 5, text: 'And is it stony?', queue }]
      it.each([['after a line that has its answer', 'Yes, by the wall.'], ['after a line that waits', undefined]] as const)('thread_update reply, %s', async (_what, said) => {
        await card(...lines(said))
        const by = `task:${writer}` as const, source = { sid: sidOf('writer'), host: 'test' }
        await writtenByTurn(opTurn(source as never, 'thread_update', 'op-bed-1'), () => store.patchThread(holder, T, { reply: 'It is two feet deep.', state: 'answered' } as never, by, source as never))
        expect(await kept()).toEqual([[...(said ? [said] : []), 'It is two feet deep.'], []])
        expect(await left()).toEqual({ wait: [2], read: 1 })
      })

      // Nobody can say what a writer that is not known has seen: its words answer the newest line, as on a card with nothing in a queue.
      it('but for words of a write that names no session, which are read as said with all of it seen', async () => {
        await card(...lines())
        await store.patchThread(holder, T, { reply: 'It is two feet deep.', state: 'answered' } as never, `task:${writer}`)
        expect((await kept())[1]).toEqual(['It is two feet deep.'])
        expect((await left()).wait).not.toContain(2)
      })

      describe.each([['by its id', false], ['by its words alone', true]] as const)('until Walnut gave the session its words, its row known %s: what it says next answers it', (_row, byWords) => {
        // By its words, a row is his line only when it is as old.
        const beds = (): Line[] => lines('Two feet.').map((l) => ({ ...l, byWords, ...(byWords && l.queue ? { min: 0 } : {}) }))
        const op = (words: string) => { const source = { sid: sidOf('writer'), host: 'test' }; return writtenByTurn(opTurn(source as never, 'thread_update', `op-${words.length}`), () => store.patchThread(holder, T, { reply: words, state: 'answered' } as never, `task:${writer}`, source as never)) }
        it.each([['thread_update', op], ['a card line', (words: string) => says(words, '', new Date().toISOString())]] as const)('by %s', async (_way, write) => {
          await card(...beds())
          noteLinesTold('sid-somebody-else', (await now()).messages)
          await write('I look at it.')
          expect((await kept())[1]).toEqual([])
          noteLinesTold(sidOf('writer'), (await now()).messages)
          await write('Stony, yes.')
          expect((await kept())[1]).toEqual(['Stony, yes.'])
          expect((await left()).wait).toEqual([])
        })
      })

      // After a restart nothing says whether its CLI had taken the row (reply-queued.ts `unsure`).
      it('nor when nothing says whether it was handed over: it counts as seen', async () => {
        await card(...lines('Two feet.'))
        await markProcessing(sidOf(queue), undefined, { tracked: true })
        const source = { sid: sidOf('writer'), host: 'test' }
        await writtenByTurn(opTurn(source as never, 'thread_update', 'op-bed-9'), () => store.patchThread(holder, T, { reply: 'Stony, yes.', state: 'answered' } as never, `task:${writer}`, source as never))
        expect(await kept()).toEqual([['Two feet.'], ['Stony, yes.']])
        expect((await left()).wait).toEqual([])
      })

      it('the same with 60 other sessions waiting on other cards: none of them is looked at', async () => {
        const looks = async (others: number) => {
          await card(...lines())
          for (let i = 0; i < others; i++) await enqueueMessage(`sid-other-${n}-${i}`, composeHinted(lines()[1]!.text, { before: [renderHintBlock('threads', 'filed under thread th-0000000bedff "Another bed"')], after: [] }), { sentBy: 'person' } as never)
          const before = sessionsReadForTesting()
          const source = { sid: sidOf('writer'), host: 'test' }
          await writtenByTurn(opTurn(source as never, 'thread_update', 'op-bed-3'), () => store.patchThread(holder, T, { reply: 'It is two feet deep.', state: 'answered' } as never, `task:${writer}`, source as never))
          expect(await kept()).toEqual([['It is two feet deep.'], []])
          return sessionsReadForTesting() - before
        }
        const alone = await looks(0)
        expect(alone).toBeGreaterThan(0)
        resetCache()
        expect(await looks(60)).toBe(alone)
      })

      // The question of the turn's status report stands on the reply of that turn, written after the end and by no turn's door.
      it.runIf(own)('question of the status report, put on the reply of its turn', async () => {
        await card(...lines())
        const source = { sid: sidOf('writer'), host: 'test' }, since = ago(3)
        await writtenByTurn(opTurn(source as never, 'thread_update', 'op-bed-2'), () => store.patchThread(holder, T, { reply: 'It is two feet deep.', state: 'answered' } as never, `task:${writer}`, source as never))
        const report = { state: 'needs', ask_id: 'ask-0000be01', ask: 'Dig the near bed deeper?', ask_thread: T, ask_kind: 'choice', ask_options: [{ label: 'Dig' }, { label: 'Leave it' }], ask_own: { kind: 'user_own', why: 'It is his bed' } }
        expect(await askOnTurnReply({ taskId: writer, sid: source.sid, report: report as never, turn: { since, endedMs: Date.now() } as never, scope: undefined })).toBe(T)
        expect((await now()).messages.map((m) => ((m as unknown as { replies?: Array<{ kind: string }> }).replies ?? []).map((r) => r.kind))).toEqual([['ask'], []])
        expect((await left()).wait).toContain(2)
      })

      // 2026-12-29, review: asked again under the id he had answered on this very card, the write took that id off and gave another.
      it.runIf(own).each([['he picked', 'Dig'], ['he wrote words of his own', 'Only the front half, please.']] as const)('question of the status report, asked again on the card where %s: under its own id, with what the report says of it', async (_what, his) => {
        await card(...lines())
        const source = { sid: sidOf('writer'), host: 'test' }, id = 'ask-0000be01', ask = 'Dig the near bed deeper?', MORE = 'The frost comes on Friday.'
        await store.patchThread(writer, T, { state: 'needs', ask, reply: 'It is two feet deep.', options: [{ label: 'Dig' }, { label: 'Leave it' }], user_kind: 'user_own', user_kind_why: 'It is his bed' } as never, `task:${writer}`, source as never)
        expect(await markThreadDecision(writer, T, id, 'certain')).toBe(true)
        // Words of his own end the question with threads_answer_before_ask; with it off the question is open still, and the card that has it keeps it.
        setAnswerBeforeAsk(true)
        await store.fileThreadMessage(writer, { text: his, via: 'follow-up', at: new Date().toISOString(), threadId: T } as never)
        const since = new Date().toISOString(); await new Promise((r) => setTimeout(r, 5))
        await writtenByTurn(opTurn(source as never, 'thread_update', 'op-bed-3'), () => store.patchThread(holder, T, { reply: 'The soil is hard; I look at it again.', state: 'answered' } as never, `task:${writer}`, source as never))
        const report = { state: 'needs', ask_id: id, ask, ask_more: MORE, ask_thread: T, ask_kind: 'choice', ask_options: [{ label: 'Dig' }, { label: 'Leave it' }], ask_own: { kind: 'user_own', why: 'It is his bed' } }
        expect(await askOnTurnReply({ taskId: writer, sid: source.sid, report: report as never, turn: { since, endedMs: Date.now() } as never, scope: undefined })).toBe(T)
        const t = await now()
        expect(t).toMatchObject({ state: 'needs', askId: id })
        expect(JSON.stringify(t.messages)).toContain(MORE)
      })

      // 2026-12-29: the id came in a second write, and a pass that met the card between the two left the task's report with an id no card has.
      it.runIf(own).each([['that no other card had: the card has it', false], ['another card had: the card has one of its own', true]] as const)('question of the status report with an id %s, from the write that puts it up', async (_what, had) => {
        await card(...lines())
        const source = { sid: sidOf('writer'), host: 'test' }, since = ago(3), id = 'ask-0000be01', ask = 'Dig the near bed deeper?'
        const other = had ? await store.openNodeThread(writer, { title: 'The far bed', text: 'It is stony too.', from: 'node', state: 'needs', ask, options: [{ label: 'Dig' }, { label: 'Leave it' }], user_kind: 'user_own', user_kind_why: 'It is his bed' } as never, `task:${writer}`, source as never) : undefined
        if (other) expect(await markThreadDecision(writer, other.id, id, 'certain')).toBe(true)
        await writtenByTurn(opTurn(source as never, 'thread_update', 'op-bed-2'), () => store.patchThread(holder, T, { reply: 'It is two feet deep.', state: 'answered' } as never, `task:${writer}`, source as never))
        const writes: string[] = [], seen = (e: { data?: unknown }) => { writes.push(String((e.data as { threadId?: string } | undefined)?.threadId)) }
        bus.subscribe('one-id-test', seen as never, { global: true } as never)
        const report = { state: 'needs', ask_id: id, ask, ask_thread: T, ask_kind: 'choice', ask_options: [{ label: 'Dig' }, { label: 'Leave it' }], ask_own: { kind: 'user_own', why: 'It is his bed' } }
        if (other) await store.fileThreadMessage(writer, { text: 'Dig', via: 'follow-up', at: new Date().toISOString(), threadId: other.id } as never)
        if (other) await store.patchThread(writer, other.id, { state: 'answered', reply: 'Dug.' } as never, `task:${writer}`, source as never)
        writes.length = 0
        const on = await askOnTurnReply({ taskId: writer, sid: source.sid, report: report as never, turn: { since, endedMs: Date.now() } as never, scope: undefined })
        bus.unsubscribe('one-id-test')
        expect(on).toBe(T)
        const t = await now(), asking = (t.messages.flatMap((m) => (m as unknown as { replies?: Array<{ kind: string; askId?: string }> }).replies ?? [])).filter((r) => r.kind === 'ask')
        expect(t.askId).toMatch(/^ask-/)
        expect(t.askId === id).toBe(!had)
        expect(asking.map((r) => r.askId)).toEqual([t.askId])
        expect(writes.filter((x) => x === T)).toHaveLength(1)
      })

      it.each([['after a line that has its answer', 'Yes, by the wall.'], ['after a line that waits', undefined]] as const)('decision, %s', async (_what, said) => {
        await card(...lines(said))
        const reply = `<walnut-card open="${T}"/>\nShall I dig the near bed deeper?\n<walnut-card thread="${T}" state="needs" continues="#1" ask="Shall I dig the near bed deeper?" options="Dig; Leave it" kind="user_own" why="It is his bed"/>`, at = ago(1)
        await applyReplyCards({ task: { id: writer, title: 'Beds', threads_on: true } as never, sessionId: sidOf('writer'), reply, replies: [reply], endedAt: at, turn: { after: ago(3), upTo: at } as never } as never)
        const asks = (await now()).messages.map((m) => ((m as unknown as { replies?: Array<{ kind: string }> }).replies ?? []).filter((r) => r.kind === 'ask').length)
        expect(asks).toEqual([1, 0])
        expect((await left()).wait).toContain(2)
      })
    })

    it('the same short words of two turns stay two answers, each under its line', async () => {
      await card({ req: 1, min: 30, text: 'Water the near bed.' })
      // In real time, one after the other: each turn ends after what stands on the card by then.
      const tick = async () => { await new Promise((r) => setTimeout(r, 5)); return new Date().toISOString() }
      await says('Done.', 'continues="#1"', await tick())
      const more = { id: 'tm-0000000be02', at: await tick(), text: 'Now the far bed.', via: 'chat', readsNothing: true, req: 1, round: 'A' }
      await store.writeThreadsFor(holder, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === T ? { ...t, messages: [...t.messages, more as never] } : t)) }, out: undefined, changed: { kind: 'updated' as const, threadId: T } }))
      const end = await tick()
      for (const again of [false, true]) {
        if (again) { resetHeldCards(); resetTurnEndsHeard() }
        await says('Done.', 'continues="#1"', end)
        expect(await kept(), again ? 'the same end read again' : 'read once').toEqual([['Done.'], ['Done.']])
      }
      expect((await left()).wait).toEqual([])
    })
  })
})

/**
 * A card line that asks the decision its card asks already only draws the card (src/core/org/reply-card-decision.ts
 * asksStanding, needsPatch). 2026-12-26: an agent wrote a decision whole with thread_update (its link, what each choice
 * leads to) and ended its reply with a line of the same choices, so the chat draws the card. The line, which names no
 * question of its own, put a second ask with the question alone, and the whole one was read: he opened the card and saw
 * neither the link nor the choices' words. In the turn that put the decision, whoever wrote it, on this task's thread or
 * another's: one message, with every word of both. In a later turn the same choices alone are no sign: a new asking takes
 * its place, as before, but one he only wrote on is asked again whole. Through the turn end's own write, on both stores.
 * Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-same-ask'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { pressOf } from '../../../src/core/org/thread-pressed.js'
import { pressedButtonLine } from '../../../src/core/pressed-button.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000a5c04', OTHER = '5e55104a-0000-4000-8000-0000000a5c05'
const NOW = Date.parse('2026-12-26T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const LABELS = ['By hand', 'Hire the digger'], ASK = 'How do I break up the clay?'
const WHOLE = 'Water stands in the pear bed for an hour: the drawing is at https://garden.example/bed.\n\nBy hand takes two evenings. The digger takes one day and costs 90 euros.'
const QUESTION = 'How do you want the clay broken up?', NEWS = 'The digger costs 120 euros now.'
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const all = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies)
const asks = async (id: string) => (await all(id)).filter((r) => r.kind === 'ask').map((r) => ({ text: r.text, acted: r.acted?.how ?? null }))
/** What is his to read or decide there, as the card counts it. */
const waits = async (id: string) => {
  const t = await read(id), s = status5Of(t as never, Date.now()).messages
  const texts = (await all(id)).filter((r) => ['read', 'decide'].includes(s[r.id!]!)).map((r) => r.text)
  // A decision an answer came after on the card stands under the card's own key, with the card's words.
  return s.decision === 'decide' ? [...texts, t.reply!] : texts
}
const line = (id: string, more = '', options = LABELS) => `<walnut-card thread="${id}" needs="you" options="${options.join('; ')}" kind="user_own" why="The digger costs him money." latest="Clay: how to break it up"${more}/>`
/** `prev`: when the session's turn before ended, minutes ago (none given: before his message). */
const ends = (reply: string, o: { prev?: number; task?: string; min?: number } = {}) => {
  vi.setSystemTime(NOW - (o.min ?? 1) * 60_000)
  return applyReplyCards({ task: { id: o.task ?? NODE, title: 'Garden', threads_on: true } as never, sessionId: o.task ? OTHER : SID, reply, replies: [reply], endedAt: ago(o.min ?? 1), prevEndedAt: ago(o.prev ?? 70), turn: { after: ago(o.prev ?? 70), upTo: ago(o.min ?? 1) } as never })
}

afterAll(async () => {
  vi.useRealTimers()
  setThreadsRequests(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = ''
  const put = (patch: Record<string, unknown> = {}, min = 5, sid: string | undefined = SID) => {
    vi.setSystemTime(NOW - min * 60_000)
    return store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: WHOLE, options: [{ label: LABELS[0], recommended: true, detail: 'Two evenings, no cost.' }, { label: LABELS[1], detail: 'One day, 90 euros.' }], user_kind: 'user_own', user_kind_why: 'The digger costs him money.', ...patch } as ThreadPatch, `task:${NODE}`, sid ? ({ sid } as never) : undefined)
  }
  /** The decision as he reads it: up, whole, its choices with what each leads to. */
  const whole = async (text: string, before: Array<{ text: string; acted: string }> = []) => {
    const t = await read(id)
    expect({ state: t.state, ask: t.ask, reply: t.reply, details: t.options?.map((o) => o.detail) }).toEqual({ state: 'needs', ask: ASK, reply: text, details: ['Two evenings, no cost.', 'One day, 90 euros.'] })
    expect(await asks(id)).toEqual([...before, { text, acted: null }])
    expect(await waits(id)).toEqual([text])
  }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-same-ask-${++n}`
    closeThreadsDb(); resetHeldCards()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
    setThreadsRequests(true); setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
    vi.setSystemTime(NOW - 60 * 60_000)
    id = (await store.fileThreadMessage(NODE, { text: 'How is the pear bed?', via: 'chat', at: ago(60) })).thread.id
  })

  describe.each([
    ['this session, this turn', SID, {}],
    ['a call that names no session', undefined, {}],
    ['another session of the task', OTHER, {}],
    ['its own task, the line another task\'s', SID, { task: 'node-other' }],
  ] as const)('the decision put in this turn by %s', (_name, sid, turn) => {
    it.each([['no words', ''], ['words the decision says', 'By hand takes two evenings.\n\n']])('a line under %s changes nothing', async (_w, words) => {
      await put({}, 5, sid)
      await ends(`${words}${line(id)}`, turn)
      await whole(WHOLE)
    })
    it.each([QUESTION, NEWS])('a line under words of its own (%s): they stand in the one message, after the whole ones', async (words) => {
      await put({}, 5, sid)
      await ends(`${words}\n\n${line(id)}`, turn)
      await whole(`${WHOLE}\n\n${words}`)
      // Said again, in this turn or a later one, it adds nothing.
      await ends(`${words}\n\n${line(id)}`, turn)
      await ends(`${words}\n\n${line(id)}`, { ...turn, prev: 1, min: 0 })
      await whole(`${WHOLE}\n\n${words}`)
    })
  })

  it('the line first, then the thread_update of the same turn: one that waits, the whole one', async () => {
    await ends(`${QUESTION}\n\n${line(id)}`, { min: 6 })
    await put()
    expect(await waits(id)).toEqual([WHOLE])
  })

  it('the choices in another order are the same choices, and the first is its pick now', async () => {
    await put()
    await ends(line(id, '', [...LABELS].reverse()))
    expect(await asks(id)).toEqual([{ text: WHOLE, acted: null }])
    expect((await read(id)).options?.map((o) => [o.label, o.detail, !!o.recommended])).toEqual([['Hire the digger', 'One day, 90 euros.', true], ['By hand', 'Two evenings, no cost.', false]])
  })

  it('words that do not fit beside the ones that stand: the whole ones stay the decision, the others are his to read', async () => {
    await put()
    const long = Array.from({ length: 900 }, (_x, i) => `Trench ${i} is wet.`).join(' ').slice(0, 15_950).replace(/[^.]*$/, '')
    await ends(`${long}\n\n${line(id)}`)
    expect(await asks(id)).toEqual([{ text: WHOLE, acted: null }])
    expect((await waits(id)).sort()).toEqual([long, WHOLE].sort())
  })

  it('another question with the same two choices, in a later turn, takes its place and is never joined to it', async () => {
    const YES = ['Yes', 'No'], SHED = 'Shall I paint the shed green?', COMPOST = 'Shall I also order the compost? It costs 90 euros and cannot go back.'
    await put({ ask: SHED, reply: SHED, options: YES.map((label) => ({ label })) })
    await ends(`${COMPOST}\n\n${line(id, '', YES)}`, { prev: 3 })
    const t = await read(id)
    expect([t.reply, t.ask]).toEqual([COMPOST, 'Clay: how to break it up'])
    expect(await asks(id)).toEqual([{ text: SHED, acted: 'legacy' }, { text: COMPOST, acted: null }])
  })

  it('the very same question in a later turn is that decision: its new words stand in it', async () => {
    await put()
    await ends(`${NEWS}\n\n${line(id, ` ask="${ASK}"`)}`, { prev: 3 })
    await whole(`${WHOLE}\n\n${NEWS}`)
  })

  describe.each([['this session', {}], ['another task', { task: 'node-other' }]] as const)('he asks about the decision, and the answer ends with the same line, by %s', (_name, turn) => {
    const HIS = 'Does the digger fit through the gate?', ANSWER = 'Yes, with ten centimetres to spare.'
    const asksBack = async (text = HIS) => { vi.setSystemTime(NOW - 4 * 60_000); await store.fileThreadMessage(NODE, { text, via: 'chat', at: ago(4), threadId: id }) }
    const LEADS = '- By hand: Two evenings, no cost.\n- Hire the digger: One day, 90 euros.'
    it('the same where his question ended the ask, as his message in the app does', async () => {
      await put()
      await asksBack()
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m: any) => ({ ...m, ...(m.replies ? { replies: m.replies.map((r: any) => (r.kind === 'ask' ? { ...r, acted: { at: ago(4), how: 'reply', ended: true } } : r)) } : {}) })) })) } as never, out: undefined, changed: { kind: 'updated', threadId: id } }))
      await ends(`${ANSWER}\n\n${line(id)}`, { prev: 4.5, ...turn })
      await whole(`${ANSWER}\n\n${WHOLE}`, [{ text: WHOLE, acted: 'reply' }])
    })
    it.each([
      ['no question of its own', '', ANSWER],
      ['no question of its own, under his question said again', '', `You asked: ${HIS}\n\n${ANSWER}`],
      ['his own question in bold, answered', '', `**${HIS}** ${ANSWER}`],
      ['the very same question', ` ask="${ASK}"`, ANSWER],
      ['the very same question in its words', '', `${ANSWER}\n\n**${ASK}**`],
      ['what its choices lead to in its words', '', `${ANSWER}\n\n${LEADS}`],
    ])('it is asked again whole, its question and what each choice leads to with it, by a line with %s', async (_n, more, words) => {
      await put()
      await asksBack()
      await ends(`${words}\n\n${line(id, more)}`, { prev: 4.5, ...turn })
      await whole(`${words}\n\n${WHOLE}`, [{ text: WHOLE, acted: 'legacy' }])
      expect((await read(id)).latest).toBe('Clay: how to break it up')
    })
    it.each([
      ['', undefined], ['One evening each.', 'Two evenings.'],
    ])('the answer raises another matter and asks nothing (its choices lead to: %s): his press says which question it stood under', async (yes, no) => {
      const DOOR = 'Shall I paint the shed door green?'
      await put({ ask: DOOR, reply: DOOR, options: [{ label: 'Yes', ...(yes ? { detail: yes } : {}) }, { label: 'No', ...(no ? { detail: no } : {}) }] })
      await asksBack('Does it smell?')
      await ends(`No smell. The shed roof leaks too: a new one costs 4,000 euros.\n\n${line(id, '', ['Yes', 'No']).replace('Clay: how to break it up', 'Order the new roof')}`, { prev: 4.5, ...turn })
      expect((await read(id)).ask).toBe(DOOR)
      vi.setSystemTime(NOW)
      const { message, thread } = await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(0), threadId: id })
      expect(pressedButtonLine(pressOf(thread, message)!)).toContain(`The question over them: "${DOOR}"`)
    })
    it.each([
      ['in bold: that is what the card asks', '**Shall I hire the digger for Friday?** It is free then.', 'Shall I hire the digger for Friday?'],
      ['in plain words', 'Shall I hire the digger for Friday?', 'Clay: how to break it up'],
    ])('a line whose words ask another way, %s: the older question, words and choices stand below as text, no button says them', async (_n, words, ask) => {
      await put()
      await asksBack()
      await ends(`${words}\n\n${line(id)}`, { prev: 4.5, ...turn })
      const t = await read(id)
      expect([t.ask, t.reply, t.options?.map((o) => o.detail)]).toEqual([ask, `${words}\n\n${ASK}\n\n${WHOLE}\n\n${LEADS}`, [undefined, undefined]])
      expect(await waits(id)).toEqual([t.reply])
    })
    describe('the next question has the same Yes and No', () => {
      const SHED = 'Shall I paint the shed green?', COMPOST = 'Shall I order the compost for 90 euros?', YES = [{ label: 'Yes', detail: 'I paint the shed, two evenings.' }, { label: 'No', detail: 'The shed stays bare.' }]
      it.each(['Yes', 'Yes, paint it.', 'No, leave it bare.'])('after he made the first (%s) nothing of it comes back', async (his) => {
        await put({ ask: SHED, reply: SHED, options: YES })
        await asksBack(his)
        await ends(`Done as you said. ${COMPOST}\n\n${line(id, '', ['Yes', 'No'])}`, { prev: 4.5, ...turn })
        const t = await read(id)
        expect([t.reply, ...(t.options ?? []).map((o) => o.detail)]).toEqual([`Done as you said. ${COMPOST}`, undefined, undefined])
      })
      it('while the first is open: no button says what the other question led to', async () => {
        await put({ ask: SHED, reply: 'The shed is bare wood.', options: YES })
        await asksBack('What does the compost cost?')
        await ends(`90 euros. ${COMPOST}\n\n${line(id, '', ['Yes', 'No'])}`, { prev: 4.5, ...turn })
        const t = await read(id)
        expect(t.options?.map((o) => o.detail)).toEqual([undefined, undefined])
        expect(t.reply).toBe(`90 euros. ${COMPOST}\n\n${SHED}\n\nThe shed is bare wood.\n\n- Yes: I paint the shed, two evenings.\n- No: The shed stays bare.`)
      })
    })
    it.each([['other choices', '', ['Now', 'In spring'], ANSWER], ['words about another thing', '', LABELS, 'The hedge is next: https://garden.example/hedge.']])('with %s it is another decision, as before', async (_n, more, options, words) => {
      await put()
      await asksBack()
      await ends(`${words}\n\n${line(id, more, options)}`, { prev: 4.5, ...turn })
      expect((await read(id)).reply).toBe(words)
    })
  })

  it.each([
    ['a question of its own', ' ask="Who digs the pear bed?"', LABELS, QUESTION],
    ['decision="new"', ' decision="new"', LABELS, QUESTION],
    ['other choices', '', ['By hand', 'Leave it wet'], QUESTION],
    ['words that name another thing', '', LABELS, 'Take the drawing at https://garden.example/hedge?'],
  ])('a line of a later turn with %s is another decision, as before', async (_name, more, options, words) => {
    await put()
    await ends(`${words}\n\n${line(id, more, options)}`, { prev: 3 })
    const threads = (await store.readThreads(NODE)).threads, up = threads.filter((t) => t.state === 'needs' && !t.closed)
    expect(up.map((t) => t.reply)).toEqual([words])
  })

  it('one he picked on already is not the one that stands: the line puts its own', async () => {
    await put()
    vi.setSystemTime(NOW - 4 * 60_000)
    await store.fileThreadMessage(NODE, { text: 'By hand', via: 'chat', at: ago(4), threadId: id })
    await ends(`${QUESTION}\n\n${line(id)}`, { prev: 3 })
    expect(await waits(id)).toContain(QUESTION)
    expect((await asks(id)).at(-1)).toEqual({ text: QUESTION, acted: null })
  })

  it('a line that says which of his requests it answers keeps the one message, under that one', async () => {
    await put()
    vi.setSystemTime(NOW - 4 * 60_000)
    const req = requestsOf(await read(id))[0]!.no
    await ends(`${QUESTION}\n\n${line(id, ` continues="#${req}"`)}`)
    await whole(`${WHOLE}\n\n${QUESTION}`)
  })
})

/**
 * A card line that asks the decision its card asks already only draws the card (src/core/org/reply-card-decision.ts
 * asksStanding, needsPatch). 2026-12-26: an agent wrote a decision whole with thread_update (its link, what each choice
 * leads to) and ended its reply with a line of the same choices, so the chat draws the card. The line, which names no
 * question of its own, put a second ask with the question alone, and the whole one was read: he opened the card and saw
 * neither the link nor the choices' words. In the turn that put the decision, whoever wrote it, on this task's thread or
 * another's: one message, with every word of both. In a later turn the same choices alone are no sign: a new asking takes
 * its place, as before; one he only wrote on is asked again whole by a line that says it is that one (ask= or decision="same";
 * 2026-12-27: the line's words are never read for it). Through the turn end's own write, on both stores.
 * A line of a later turn that asks the same decision with words of its own replaces the words that stand: two drafts of one
 * letter never stand in one message. The first ones stay a message where they are all he was told under his message, for they
 * may hold an answer, and no rule judges what kind of text they are; it is his to read till he acts. Those between are in the list.
 * Garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-line-same-ask'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards, turnEndedWith } from '../../../src/core/org/reply-card.js'
import { queueCardWrite } from '../../../src/core/sessions/status-thread-carded.js'
import { resetTurnEnds } from '../../../src/core/sessions/turn-ends.js'
import { createSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { resetLineWrote } from '../../../src/core/org/reply-card-op.js'
import { _setTranscriptReadForTesting } from '../../../src/core/org/turn-lines-durable.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { earlierAsksOf } from '../../../src/core/org/ask-earlier.js'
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
const line = (id: string, more = '', options = LABELS) => `<walnut-card thread="${id}" needs="you" options="${options.join('; ')}" kind="user_own" why="It is a choice about the garden." latest="Clay: how to break it up"${more}/>`
/** `prev`: when the session's turn before ended, minutes ago (none given: before his message). */
/** `row`: the turn's chat message. `late`: ms after the turn's recorded end at which its lines are written, as on a live server. */
const ends = (reply: string, o: { prev?: number; task?: string; min?: number; late?: number; row?: string } = {}) => {
  vi.setSystemTime(NOW - (o.min ?? 1) * 60_000 + (o.late ?? 0))
  return applyReplyCards({ task: { id: o.task ?? NODE, title: 'Garden', threads_on: true } as never, sessionId: o.task ? OTHER : SID, reply, replies: [reply], ...(o.row ? { replyIds: [o.row] } : {}), endedAt: ago(o.min ?? 1), prevEndedAt: ago(o.prev ?? 70), turn: { after: ago(o.prev ?? 70), upTo: ago(o.min ?? 1) } as never })
}

afterAll(async () => {
  vi.useRealTimers()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = ''
  const put = (patch: Record<string, unknown> = {}, min = 5, sid: string | undefined = SID) => {
    vi.setSystemTime(NOW - min * 60_000)
    return store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: WHOLE, options: [{ label: LABELS[0], recommended: true, detail: 'Two evenings, no cost.' }, { label: LABELS[1], detail: 'One day, all at once.' }], user_kind: 'user_own', user_kind_why: 'It is a choice about the garden.', ...patch } as ThreadPatch, `task:${NODE}`, sid ? ({ sid } as never) : undefined)
  }
  /** The decision as he reads it: up, whole, its choices with what each leads to. */
  /** What the one message that asks said before, kept in its list (ask-wordings.ts), oldest first. */
  const before = async () => (await all(id)).filter((r) => r.kind === 'ask').flatMap((r) => (r as { wordings?: Array<{ text: string }> }).wordings ?? []).map((w) => w.text)
  /** What he was told first under his message, in a question's own words that are put otherwise since: a message, his to read till he acts (ask-wordings.ts answersWithAsk). */
  const first = async () => (await all(id)).filter((r) => r.kind === 'answer' && r.acted?.how !== 'done').map((r) => [r.text, r.acted?.how ?? null])
  const whole = async (text: string, was: Array<{ text: string; acted: string }> = [], told: string[] = []) => {
    const t = await read(id)
    expect({ state: t.state, ask: t.ask, reply: t.reply, details: t.options?.map((o) => o.detail) }).toEqual({ state: 'needs', ask: ASK, reply: text, details: ['Two evenings, no cost.', 'One day, all at once.'] })
    expect([await asks(id), await before(), await first()]).toEqual([[...was, { text, acted: null }], [], told.map((x) => [x, null])])
    expect(await waits(id)).toEqual([...told, text])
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
      // Said again in this turn it adds nothing; a later turn's words are the decision's words, whole.
      await ends(`${words}\n\n${line(id)}`, turn)
      await whole(`${WHOLE}\n\n${words}`)
      await ends(`${words}\n\n${line(id)}`, { ...turn, prev: 1, min: 0 })
      await whole(words, [], [`${WHOLE}\n\n${words}`])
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
    expect((await read(id)).options?.map((o) => [o.label, o.detail, !!o.recommended])).toEqual([['Hire the digger', 'One day, all at once.', true], ['By hand', 'Two evenings, no cost.', false]])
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

  describe('the same decision asked again in a later turn with another draft of the text he approves', () => {
    const letter = (body: string) => `This goes to the neighbour in your name:\n\n> Dear Rosa, ${body}`
    const OLD = letter('the pear bed floods into your garden after rain. We would like to dig a drain along the fence in May, on our side, at our cost.\n\n> It takes one day.'), NEW = letter('may we dig a drain along the fence in May?')
    const SHORTER = OLD.split('\n\n').slice(0, 2).join('\n\n'), LONG = letter(Array.from({ length: 120 }, (_x, i) => `Row ${i} stands in water.`).join(' '))
    const same = (more = ` ask="${ASK}"`) => line(id, more)
    const idOf = async () => (await read(id)).askId
    /** Only `now` is the message he decides on, whole; the draft he was `told` first is a message of its own, not read, and each between is kept in the list. */
    const replaced = async (now: string, told: string[] = [], ...drafts: string[]) => {
      const t = await read(id), rows = (await all(id)).filter((r) => r.kind === 'ask')
      expect(t.replyWhole ?? t.reply).toBe(now)
      expect([rows.map((r) => [r.text, r.acted?.how ?? null]), await before(), await first()]).toEqual([[[now, null]], drafts, told.map((x) => [x, null])])
      expect([t.state, t.ask, t.options?.map((o) => o.detail)]).toEqual(['needs', ASK, ['Two evenings, no cost.', 'One day, all at once.']])
    }
    it.each([['other words', NEW], ['the first draft with its end cut off', SHORTER], ['a draft longer than the card\'s head', LONG]])('put by a thread_update, then a line with %s: the new one alone asks, the old one is a message', async (_n, draft) => {
      await put({ reply: OLD })
      const was = await idOf()
      await ends(`${draft}\n\n${same()}`, { prev: 3 })
      await replaced(draft, [OLD])
      expect(await idOf()).toBe(was)
      expect(await waits(id)).toEqual([OLD, draft])
    })
    it.each([['', false], [', the server restarted between them', true]])('put by a line, written just after its turn\'s recorded end, then a line of the next turn%s: the new one alone asks', async (_n, restart) => {
      // The turn's own chat message names its write (no transcript here: the streamed one is taken).
      _setTranscriptReadForTesting({ read: async () => null })
      try {
        await ends(`${OLD}\n\n${same()}`, { min: 4, late: 40, row: 'msg-1' })
        if (restart) resetLineWrote()
        await ends(`${NEW}\n\n${same()}`, { prev: 4, row: 'msg-2' })
      } finally { _setTranscriptReadForTesting(null) }
      const rows = (await all(id)).filter((r) => r.kind === 'ask')
      expect([rows.map((r) => [r.text, r.acted?.how ?? null]), await before(), await first()]).toEqual([[[NEW, null]], [], [[OLD, null]]])
      expect((await read(id)).reply).toBe(NEW)
    })
    it('by its decision="same" alone, with no question and no words of the first', async () => {
      await put({ reply: OLD })
      await ends(`${NEW}\n\n${same(' decision="same"')}`, { prev: 3 })
      expect([(await asks(id)).map((r) => [r.text, r.acted]), await before(), await first()]).toEqual([[[NEW, null]], [], [[OLD, null]]])
    })
    /** The versions before it that the decision's box opens, newest first. */
    const earlier = async () => earlierAsksOf(await read(id)).map((v) => [v.text, !!v.unread])
    it('the draft he was told first and has not read is one press away too, and the one between, which its agent wrote anew by itself, is not', async () => {
      await put({ reply: OLD }, 9)
      expect(await earlier()).toEqual([])
      await ends(`${NEW}\n\n${same()}`, { prev: 8, min: 6 })
      expect(await earlier()).toEqual([[OLD, true]])
      await ends('Nothing new here.', { prev: 6, min: 5 })
      await put({ reply: LONG }, 3)
      expect(await earlier()).toEqual([[OLD, true]])
    })
    it.each([[' ask="' + ASK + '"'], [' decision="same"']])('he asks "Is the ladder back?" under it and the line (%s) says only that: the letter is one press away', async (more) => {
      await put({ reply: OLD })
      vi.setSystemTime(NOW - 4 * 60_000)
      await store.fileThreadMessage(NODE, { text: 'Is the ladder back?', via: 'chat', at: ago(4), threadId: id })
      await ends(`Yes, it is back.\n\n${line(id, more)}`, { prev: 4.5 })
      expect((await read(id)).reply).toBe('Yes, it is back.')
      expect(await earlier()).toEqual([[OLD, false]])
    })
    it('by a thread_update after his words: its earlier version is one press away too', async () => {
      await put({ reply: OLD })
      vi.setSystemTime(NOW - 4 * 60_000)
      await store.fileThreadMessage(NODE, { text: 'Can the letter be shorter?', via: 'chat', at: ago(4), threadId: id })
      await put({ reply: NEW, since_you_wrote: 'It is shorter.' }, 2)
      expect(await earlier()).toEqual([[OLD, false]])
    })
    it('a question he decided is no earlier version of the same question asked for the next time', async () => {
      await put({ reply: OLD }, 9)
      vi.setSystemTime(NOW - 7 * 60_000)
      await store.fileThreadMessage(NODE, { text: 'By hand', via: 'chat', at: ago(7), threadId: id })
      await put({ reply: NEW, since_you_wrote: 'The first drain is dug.' }, 3)
      expect((await read(id)).state).toBe('needs')
      expect(await earlier()).toEqual([])
    })
    it('three drafts, the last one the first again: that one alone, the other kept with it', async () => {
      await put({ reply: OLD }, 9)
      await ends(`${NEW}\n\n${same()}`, { prev: 8, min: 6 })
      await ends(`${OLD}\n\n${same()}`, { prev: 6, min: 3 })
      await replaced(OLD, [], NEW)
    })
    it('a line with no words of its own, or its question alone, changes no words', async () => {
      await put({ reply: OLD })
      await ends(same(), { prev: 3, min: 2 })
      await ends(`**${ASK}**\n\n${line(id)}`, { prev: 2 })
      await replaced(OLD)
    })
    it('by a thread_update of a later turn: the new one alone asks', async () => {
      await put({ reply: OLD })
      await ends('Nothing new here.', { prev: 6, min: 4 })
      await put({ reply: NEW }, 2)
      await replaced(NEW, [OLD])
    })
    it('a line, then a thread_update and a line of the next turn: the words of that turn join, the old draft is behind them', async () => {
      await ends(`${OLD}\n\n${same()}`, { min: 6, late: 40 })
      await put({ reply: NEW }, 3)
      await ends(`${NEWS}\n\n${same()}`, { prev: 6 })
      const rows = (await all(id)).filter((r) => r.kind === 'ask')
      expect([rows.map((r) => [r.text, r.acted?.how ?? null]), await first()]).toEqual([[[`${NEW}\n\n${NEWS}`, null]], [[OLD, null]]])
    })
    describe('in turns that end with background work still open, whose end is no recorded end of the session', () => {
      /** The end of a turn with work still open (session-hooks/builtins.ts), its write waited for. `ids`: the turn's own chat messages. */
      const held = async (reply: string, min: number, ids: string[], more: { replies?: string[]; withheld?: true } = { withheld: true }) => {
        vi.setSystemTime(NOW - min * 60_000)
        const record = await getSessionByClaudeId(SID)
        void turnEndedWith({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: more.replies ?? [reply], replyIds: ids, settledBy: 'withheld-result', ...(more.withheld ? { withheld: true } : {}), ...(record ? { record } : {}) })
        await queueCardWrite(SID, async () => {})
        await vi.waitFor(async () => { await queueCardWrite(SID, async () => {}) })
      }
      /** All this server held in memory of the session's turns goes, as at a restart; its record stays. */
      const restart = () => { resetHeldCards(); resetTurnEnds() }
      const drafts = async () => (await asks(id)).map((r) => [r.text, r.acted])
      beforeEach(async () => { resetTurnEnds(); await createSessionRecord(SID, NODE, 'Garden', WALNUT_HOME, {}); _setTranscriptReadForTesting({ read: async () => null }) })
      afterEach(() => { _setTranscriptReadForTesting(null) })

      it.each([['', false], [', the server restarted between them', true]])('a draft on one such end, another on the next%s: the new one alone asks', async (_n, again) => {
        await held(`${OLD}\n\n${same()}`, 6, ['msg-1'])
        if (again) restart()
        await held(`${NEW}\n\n${same()}`, 3, ['msg-2'])
        expect([await drafts(), await before(), await first()]).toEqual([[[NEW, null]], [], [[OLD, null]]])
      })
      it.each([['', false], [', the server restarted between them', true]])('a draft by a thread_update in one such turn, another on the end of the next%s: the new one alone asks', async (_n, again) => {
        await put({ reply: OLD }, 8)
        await held('The bed is measured.\n\n' + `<walnut-card thread="th-ffffffffffff" state="working"/>`, 6, ['msg-1'])
        if (again) restart()
        await held(`${NEW}\n\n${same()}`, 3, ['msg-2'])
        expect([await drafts(), await before(), await first()]).toEqual([[[NEW, null]], [], [[OLD, null]]])
      })
      it('a draft on such an end, another at the end of the last turn: the new one alone asks', async () => {
        await held(`${OLD}\n\n${same()}`, 6, ['msg-1'])
        await held(`${NEW}\n\n${same()}`, 3, ['msg-2'], {})
        expect([await drafts(), await before(), await first()]).toEqual([[[NEW, null]], [], [[OLD, null]]])
      })
      it('a thread_update and the line of one such turn join, and that end read again changes nothing, a restart between or not', async () => {
        await held('The bed is measured.\n\n' + `<walnut-card thread="th-ffffffffffff" state="working"/>`, 9, ['msg-0'])
        await put({ reply: OLD }, 7)
        await held(`${NEWS}\n\n${same()}`, 6, ['msg-1'])
        const joined = [[`${OLD}\n\n${NEWS}`, null]]
        expect(await drafts()).toEqual(joined)
        await held(`${NEWS}\n\n${same()}`, 5, ['msg-1'])
        expect(await drafts()).toEqual(joined)
        restart()
        await held(`${NEWS}\n\n${same()}`, 4, ['msg-1'])
        expect(await drafts()).toEqual(joined)
      })
      it('an older such end read again after a restart never puts its draft over the newer one', async () => {
        await held(`${OLD}\n\n${same()}`, 6, ['msg-1'])
        await held(`${NEW}\n\n${same()}`, 3, ['msg-2'])
        restart()
        await held(`${OLD}\n\n${same()}`, 2, ['msg-1'])
        expect([await drafts(), await before(), await first()]).toEqual([[[NEW, null]], [], [[OLD, null]]])
      })
      it('the question of another such turn under the same two choices is never read as the one that waits', async () => {
        const YES = ['Yes', 'No'], SHED = 'Shall I paint the shed green?', COMPOST = 'Shall I also order the compost? It costs 90 euros and cannot go back.'
        await put({ ask: SHED, reply: SHED, options: YES.map((label) => ({ label })) }, 8)
        await held('The shed is dry.\n\n' + `<walnut-card thread="th-ffffffffffff" state="working"/>`, 6, ['msg-1'])
        await held(`${COMPOST}\n\n${line(id, '', YES)}`, 3, ['msg-2'])
        const t = await read(id)
        expect([t.reply, t.ask]).toEqual([COMPOST, 'Clay: how to break it up'])
      })
      it('words before and after a tool call in one such turn, each with its line: both are the decision\'s', async () => {
        const first = `${OLD}\n\n${same()}`, then = `${NEWS}\n\n${same()}`
        await held(then, 3, ['msg-1', 'msg-2'], { withheld: true, replies: [first, then] })
        expect(await drafts()).toEqual([[`${OLD}\n\n${NEWS}`, null]])
      })
    })
    // The usual way: he reads the draft, asks for a change, the next draft comes. Whole turn ends, as on a live server; his chat message joins the card by the line.
    describe.each([['a thread_update', true], ['the turn\'s line', false]] as const)('he read the draft, put by %s, and asks for a change', (_n, byUpdate) => {
      // A session of its own for each: what a turn read is kept by session.
      let sid = ''
      const turnEnd = async (reply: string, min: number, prev?: number) => {
        vi.setSystemTime(NOW - min * 60_000)
        const record = await getSessionByClaudeId(sid)
        void turnEndedWith({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: sid, reply, replies: [reply], replyIds: [`msg-${min}`], endedAt: ago(min), ...(prev ? { prevEndedAt: ago(prev) } : {}), ...(record ? { record } : {}) })
        for (let i = 0; i < 3; i++) await queueCardWrite(sid, async () => {})
      }
      const words = async () => { const s = status5Of(await read(id) as never, Date.now()).messages; return (await all(id)).map((r) => [r.text, s[r.id!], r.acted?.how ?? null]) }
      const CHANGE = 'Make it shorter, please.'
      beforeEach(async () => {
        sid = `5e55104a-0000-4000-8000-${String(n).padStart(12, '0')}`
        // As on his server: each message is read by itself, so his chat words join a card that asks.
        setRequestResponse(true)
        resetTurnEnds(); _setTranscriptReadForTesting({ read: async () => null }); await createSessionRecord(sid, NODE, 'Garden', WALNUT_HOME, {})
        vi.setSystemTime(NOW - 60 * 60_000)
        id = (await store.fileThreadMessage(NODE, { text: 'Write to Rosa about the drain.', via: 'chat', at: ago(60), sid })).thread.id
        if (byUpdate) { await put({ reply: OLD }, 50, sid); await turnEnd('It is up.', 49) } else await turnEnd(`${OLD}\n\n${same()}`, 49)
        vi.setSystemTime(NOW - 20 * 60_000)
      })
      afterEach(() => { _setTranscriptReadForTesting(null); setRequestResponse(false) })
      it('typed on the card: the first draft is handled, and only the second asks', async () => {
        await store.fileThreadMessage(NODE, { text: CHANGE, via: 'follow-up', at: ago(20), threadId: id, re: (await read(id)).messages.at(-1)!.id, drewTo: ago(21), sid } as never)
        await turnEnd(`${NEW}\n\n${same()}`, 10, 49)
        expect(await words()).toEqual([[OLD, 'acknowledged', 'reply'], [NEW, 'decide', null]])
      })
      it.each([['with seen="yes": the first draft is handled', ' seen="yes"', ['acknowledged', 'reply']], ['with no word that he read it: the first draft is still his to read', '', ['read', null]]] as const)('in the chat, and the line comes %s, and only the second asks', async (_w, seen, was) => {
        await store.fileThreadMessage(NODE, { text: CHANGE, via: 'chat', at: ago(20), sid, asksLines: true } as never)
        await turnEnd(`${NEW}\n\n${same()}`.replace('/>', `${seen}/>`), 10, 49)
        expect((await read(id)).messages.map((m) => m.text)).toEqual(['Write to Rosa about the drain.', CHANGE])
        expect(await words()).toEqual([[OLD, ...was], [NEW, 'decide', null]])
      })
    })
    it.each([' ask="' + ASK + '"', ' decision="same"'])('he asks for a shorter one, and the line names the decision (%s): the new draft alone', async (more) => {
      await put({ reply: OLD })
      vi.setSystemTime(NOW - 4 * 60_000)
      await store.fileThreadMessage(NODE, { text: 'Can the letter be shorter?', via: 'chat', at: ago(4), threadId: id })
      await ends(`${NEW}\n\n${line(id, more)}`, { prev: 4.5 })
      const t = await read(id)
      expect([t.reply!.includes('Dear Rosa, may we dig'), t.reply!.includes('floods into your garden')]).toEqual([true, false])
      expect([t.state, t.ask, t.options?.map((o) => o.detail)]).toEqual(['needs', ASK, ['Two evenings, no cost.', 'One day, all at once.']])
      expect((await asks(id)).map((r) => r.text.includes('floods into your garden'))).toEqual([true, false])
    })
  })

  describe.each([['this session', {}], ['another task', { task: 'node-other' }]] as const)('he asks about the decision, and the answer ends with the same line, by %s', (_name, turn) => {
    const HIS = 'Does the digger fit through the gate?', ANSWER = 'Yes, with ten centimetres to spare.'
    const asksBack = async (text = HIS) => { vi.setSystemTime(NOW - 4 * 60_000); await store.fileThreadMessage(NODE, { text, via: 'chat', at: ago(4), threadId: id }) }
    const LEADS = '- By hand: Two evenings, no cost.\n- Hire the digger: One day, all at once.'
    it('the same where his question ended the ask, as his message in the app does', async () => {
      await put()
      await asksBack()
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m: any) => ({ ...m, ...(m.replies ? { replies: m.replies.map((r: any) => (r.kind === 'ask' ? { ...r, acted: { at: ago(4), how: 'reply', ended: true } } : r)) } : {}) })) })) } as never, out: undefined, changed: { kind: 'updated', threadId: id } }))
      await ends(`${ANSWER}\n\n${line(id, ` ask="${ASK}"`)}`, { prev: 4.5, ...turn })
      await whole(ANSWER, [{ text: WHOLE, acted: 'reply' }])
    })
    it('a line with the very same question asks it again with its own words, what each choice leads to with it, and the older words stay in the message before', async () => {
      await put()
      await asksBack()
      await ends(`${ANSWER}\n\n${line(id, ` ask="${ASK}"`)}`, { prev: 4.5, ...turn })
      await whole(ANSWER, [{ text: WHOLE, acted: 'legacy' }])
      expect((await read(id)).latest).toBe('Clay: how to break it up')
    })
    it.each([
      ['nothing more', ANSWER], ['his question said again', `You asked: ${HIS}\n\n${ANSWER}`], ['another question in bold', '**Does the clay go under the hedge?** It is dry there.'],
      ['the very same question in its words', `${ANSWER}\n\n**${ASK}**`],
    ])('a line that names no question asks what it says itself, whatever its words are (%s), and the older one stays on the card, whole', async (_n, words) => {
      await put()
      await asksBack()
      await ends(`${words}\n\n${line(id)}`, { prev: 4.5, ...turn })
      const t = await read(id)
      expect([t.ask, t.reply, t.options?.map((o) => o.detail)]).toEqual(['Clay: how to break it up', words, [undefined, undefined]])
      expect(await asks(id)).toEqual([{ text: WHOLE, acted: 'legacy' }, { text: words, acted: null }])
    })
    it.each([
      ['', undefined], ['One evening each.', 'Two evenings.'],
    ])('the answer raises another matter and asks nothing (its choices lead to: %s): his press says which question it stood under', async (yes, no) => {
      const DOOR = 'Shall I paint the shed door green?'
      await put({ ask: DOOR, reply: DOOR, options: [{ label: 'Yes', ...(yes ? { detail: yes } : {}) }, { label: 'No', ...(no ? { detail: no } : {}) }] })
      await asksBack('Does it smell?')
      await ends(`No smell. The path is full of leaves too.\n\n${line(id, '', ['Yes', 'No']).replace('Clay: how to break it up', 'Sweep the path')}`, { prev: 4.5, ...turn })
      expect((await read(id)).ask).toBe('Sweep the path')
      vi.setSystemTime(NOW)
      const { message, thread } = await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(0), threadId: id })
      expect(pressedButtonLine(pressOf(thread, message)!)).toContain('The question over them: "Sweep the path"')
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
        await ends(`It is dark soil. ${COMPOST}\n\n${line(id, '', ['Yes', 'No'])}`, { prev: 4.5, ...turn })
        const t = await read(id)
        expect(t.options?.map((o) => o.detail)).toEqual([undefined, undefined])
        expect(t.reply).toBe(`It is dark soil. ${COMPOST}`)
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

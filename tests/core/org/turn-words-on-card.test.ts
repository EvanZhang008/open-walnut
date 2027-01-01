/**
 * Which words of a turn stand on a card. An agent tells in plain words how its work goes, between two tool calls; such a sentence stood on a card
 * as an unread answer, under a message that came after it was written. A line says itself whether an answer is there: one at work takes no words from
 * elsewhere in the turn, one that is done takes the turn's last words no line has, and never words older than the message they would answer.
 * The whole turn's end is run (reply-card.ts turnEndedWith's write, applyReplyCards) on made-up garden talks, on both stores.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-words-on-card'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { TurnWindow } from '../../../src/core/session-hooks/turn-window.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Kept = OrgThread & { messages: Array<{ id: string; text: string; req?: number; reactions?: unknown[]; replies?: Array<{ text: string; kind: string }> }> }
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const PROGRESS = 'I send an agent to check this first, then I answer.'
const ANSWER = 'The small sample file loads, with no error.'
const THUMB = 'react="\u{1f44d}"'
const line = (id: string, attrs: string) => `<walnut-card thread="${id}" ${attrs} latest="Garden: looked at"/>`
const block = (id: string, words: string, attrs: string) => `<walnut-card open="${id}"/>\n${words}\n${line(id, attrs)}`

beforeAll(async () => {
  _resetThreadsBackendForTesting(false)
  _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  await refreshPromptInputs()
})
afterAll(async () => {
  closeThreadsDb(); _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, db) => {
  describe.each([['the writer\'s own cards', true], ['cards another task holds', false]] as const)('%s', (_whose, own) => {
    let writer = '', holder = '', sid = ''
    beforeEach(() => { closeThreadsDb(); _resetThreadsBackendForTesting(db); writer = `writer-${++n}`; holder = own ? writer : `holder-${n}`; sid = `sid-${writer}` })
    /** He asks `text`, `min` minutes ago: a card of its own, or on card `on`. `row`: the queue row it was sent in. */
    const asks = async (text: string, min: number, on?: string, row?: string): Promise<string> => {
      const m = await store.fileThreadMessage(holder, { text, via: 'chat', at: ago(min), sid, ...(row ? { key: row } : {}) } as never)
      if (!on) return m.thread.id
      await store.mergeThread(holder, m.thread.id, on, `task:${holder}`, { record: false })
      return on
    }
    const card = async (id: string): Promise<Kept> => (await store.readThreads(holder)).threads.find((t) => t.id === id)! as Kept
    const words = (t: Kept) => t.messages.flatMap((m) => [...(m.replies ?? []).map((r) => r.text), ...(m.answer?.text ? [m.answer.text] : [])])
    /** The words under each of his messages, by what he wrote. */
    const under = (t: Kept) => Object.fromEntries(t.messages.map((m) => [m.text, (m.replies ?? []).map((r) => r.text)]))
    const waits = (t: Kept) => { const open = status5Of(t as never, Date.now()).unanswered ?? []; return t.messages.filter((m) => open.includes(m.id)).map((m) => m.text) }
    /** A turn that began 30 minutes ago and ends now, of these messages, each begun `began[i]` minutes ago; `takes`: the rows its CLI took, each after so many messages. */
    const turn = async (messages: string[], began?: number[], takes: Array<[string, number]> = []): Promise<string> => {
      const endedAt = ago(1), window: TurnWindow = { messages: messages.map((text, i) => ({ text, seq: 10 * (i + 1), ...(began ? { at: Date.now() - began[i]! * 60_000 } : {}) })), takes: takes.map(([row, after]) => ({ rowIds: [row], seq: 10 * after + 5, at: Date.now() })), opening: [] }
      const res = await applyReplyCards({ task: { id: writer, title: 'Garden', threads_on: true } as never, sessionId: sid, reply: messages.at(-1)!, replies: messages, window, endedAt, turn: { sid, after: ago(30), upTo: endedAt } as never })
      return [...res.refused, ...res.notes].map((r) => r.reason).join('\n')
    }

    it.each([['an emoji, still owed', `state="wip" owed="yes" ${THUMB}`], ['at work', 'state="wip"'], ['put aside', 'state="snoozed"'], ['done, but the answer still owed', 'state="done" owed="yes"']])('a plain sentence before more work is on no card where the lines say %s', async (_name, attrs) => {
      const a = await asks('Does the small sample file load?', 40), b = await asks('Which sample column is empty?', 10)
      const told = await turn([PROGRESS, `${line(a, attrs)}\n${line(b, attrs)}`], [20, 2])
      for (const id of [a, b]) { const t = await card(id); expect([words(t), t.reply ?? '']).toEqual([[], '']) }
      expect(waits(await card(b))).toEqual(['Which sample column is empty?'])
      // His message that was there before them may be what they answer: the agent is told so, with its next message. Not where an emoji says what it gets.
      expect(told.includes(`${a}: this line has no words, so what you wrote is in the chat only`)).toBe(!attrs.includes('react'))
      expect(told).not.toMatch(/he still waits there/)
      expect(told).not.toContain(b)
      if (own && attrs.includes('react')) expect((await card(b)).messages[0]!.reactions).toHaveLength(1)
    })

    it('an answer before one more tool call is on the card whose line says it is done', async () => {
      const b = await asks('Does the small sample file load?', 25)
      expect(await turn([ANSWER, line(b, 'state="done"')], [20, 2])).toBe('')
      expect([under(await card(b)), waits(await card(b))]).toEqual([{ 'Does the small sample file load?': [ANSWER] }, []])
    })

    it('beside a line at work, the one done line takes them', async () => {
      const a = await asks('Which sample column is empty?', 26), b = await asks('Does the small sample file load?', 25)
      await turn([ANSWER, `${line(a, 'state="wip"')}\n${line(b, 'state="done"')}`], [20, 2])
      expect([words(await card(a)), under(await card(b))]).toEqual([[], { 'Does the small sample file load?': [ANSWER] }])
    })

    it('two lines for two questions of one card, one done and one at work: the done one takes them', async () => {
      const a = await asks('Does the small sample file load?', 25)
      await asks('Which sample column is empty?', 24, a)
      const [one, two] = (await card(a)).messages.map((m) => m.req)
      await turn([ANSWER, `${line(a, `state="done" request="#${one}"`)}\n${line(a, `state="wip" owed="yes" request="#${two}"`)}`], [20, 2])
      expect([under(await card(a)), waits(await card(a))]).toEqual([{ 'Does the small sample file load?': [ANSWER], 'Which sample column is empty?': [] }, ['Which sample column is empty?']])
    })

    it('a done line that names an older question takes them, though he asked another after they were written', async () => {
      const a = await asks('Does the small sample file load?', 25)
      await asks('Which sample column is empty?', 10, a)
      await turn([ANSWER, line(a, `state="done" request="#${(await card(a)).messages[0]!.req}"`)], [20, 2])
      expect([under(await card(a)), waits(await card(a))]).toEqual([{ 'Does the small sample file load?': [ANSWER], 'Which sample column is empty?': [] }, ['Which sample column is empty?']])
    })

    it('two done lines with no words: neither takes them, and the agent is told once, by id', async () => {
      const a = await asks('Which sample column is empty?', 26), b = await asks('Does the small sample file load?', 25)
      const told = await turn([ANSWER, `${line(a, 'state="done"')}\n${line(b, 'state="done"')}`], [20, 2])
      expect([words(await card(a)), words(await card(b))]).toEqual([[], []])
      expect(told.split('\n').filter((x) => x.includes('in the chat only'))).toEqual([expect.stringMatching(new RegExp(`^${a} and ${b}: `))])
    })

    it.each([['by the place its CLI took his line at', 'row-1', [['row-1', 1]] as Array<[string, number]>, undefined], ['by time, for an engine that tells no such place', undefined, [], [20, 2]]])('words written before his message came never answer it: %s', async (_name, row, takes, began) => {
      const b = await asks('Does the small sample file load?', 10, undefined, row)
      const told = await turn([ANSWER, line(b, 'state="done"')], began, takes)
      expect(words(await card(b))).toEqual([])
      expect(waits(await card(b))).toEqual(['Does the small sample file load?'])
      expect(told).toMatch(new RegExp(`^${b}: this line has no words, so he still waits there`, 'm'))
    })

    it('a block written before his next message on the same card answers the older one alone', async () => {
      const a = await asks('Does the small sample file load?', 25)
      await asks('Which sample column is empty?', 10, a)
      await turn([block(a, ANSWER, 'state="done"'), line(a, `state="wip" owed="yes" ${THUMB}`)], [20, 2])
      expect([under(await card(a)), waits(await card(a))]).toEqual([{ 'Does the small sample file load?': [ANSWER], 'Which sample column is empty?': [] }, ['Which sample column is empty?']])
    })

    it('so does a block no later line of its card follows', async () => {
      const a = await asks('Does the small sample file load?', 25), c = await asks('Which sample layout is the default?', 26)
      await asks('Which sample column is empty?', 10, a)
      await turn([block(a, ANSWER, 'state="done"'), block(c, 'The wide one.', 'state="done"')], [20, 2])
      expect([under(await card(a)), waits(await card(a))]).toEqual([{ 'Does the small sample file load?': [ANSWER], 'Which sample column is empty?': [] }, ['Which sample column is empty?']])
    })

    it('two blocks, one before and one after his next message, are the answers of one each', async () => {
      const a = await asks('Does the small sample file load?', 25)
      await asks('Which sample column is empty?', 10, a)
      await turn([block(a, ANSWER, 'state="done"'), block(a, 'The north one.', 'state="done"')], [20, 2])
      expect([under(await card(a)), waits(await card(a))]).toEqual([{ 'Does the small sample file load?': [ANSWER], 'Which sample column is empty?': ['The north one.'] }, []])
    })

    it('a block whose line has an emoji and says the answer is owed puts the emoji on the card alone, and the agent is told once', async () => {
      const a = await asks('Does the small sample file load?', 10)
      const told = await turn([block(a, PROGRESS, `state="wip" owed="yes" ${THUMB}`)], [2]), t = await card(a)
      expect([words(t), t.reply ?? '', waits(t), t.messages[0]!.reactions?.length ?? 0]).toEqual([[], '', ['Does the small sample file load?'], own ? 1 : 0])
      expect(told.match(/in the chat only/g)).toHaveLength(1)
      expect(told).toContain(a)
    })

    it.each([['none', ''], ['one', 'A'], ['both', 'A B']])('words over a line at work with owed="yes" are his to read, and both questions go on waiting: it names %s', async (_name, names) => {
      const a = await asks('Does the small sample file load?', 25)
      await asks('Which sample column is empty?', 24, a)
      const [one, two] = (await card(a)).messages.map((m) => `#${m.req}`), request = names && `request="${names.replace('A', one!).replace('B', two!)}"`
      expect(await turn([block(a, 'It opens here. The large sample is not read yet.', `state="wip" owed="yes" ${request}`)], [2])).toBe('')
      expect([waits(await card(a)), status5Of(await card(a) as never, Date.now()).thread]).toEqual([['Does the small sample file load?', 'Which sample column is empty?'], 'read'])
      await turn([block(a, ANSWER, `state="done" request="${one} ${two}"`)], [0])
      expect([waits(await card(a)), Object.values(under(await card(a))).flat()]).toEqual([[], expect.arrayContaining(['It opens here. The large sample is not read yet.', ANSWER])])
    })

    it.each([['at work', 'state="wip"', 'A'], ['with a wider title', 'state="wip" title="Both sample files"', 'A'], ['with an emoji', `state="done" ${THUMB}`, 'A B'], ['done, with a title', 'state="done" title="Both sample files"', 'A B'], ['done, naming the later one alone', 'state="done"', 'B']])('a line of no words moves no reply, gives it no other time and answers nothing: %s', async (_name, attrs, names) => {
      const a = await asks('Does the small sample file load?', 25)
      await asks('Which sample column is empty?', 24, a)
      const [one, two] = (await card(a)).messages.map((m) => `#${m.req}`)
      await turn([block(a, 'The small sample opens.', 'state="wip" needs="nothing"')], [2])
      const replies = async () => (await card(a)).messages.map((m) => m.replies ?? []), before = await replies()
      await turn([line(a, `${attrs} request="${names.replace('A', one!).replace('B', two!)}"`)], [0])
      expect(await replies()).toEqual(before)
      expect(waits(await card(a))).toEqual(['Does the small sample file load?', 'Which sample column is empty?'])
    })

    it('with an emoji and no owed the words are an answer, and stay', async () => {
      const a = await asks('Does the small sample file load?', 10)
      await turn([block(a, ANSWER, `state="done" ${THUMB}`)], [2])
      expect([under(await card(a)), waits(await card(a))]).toEqual([{ 'Does the small sample file load?': [ANSWER] }, []])
    })

    /** He writes again on card `on`, in the Request that is going on there: his messages share one number. */
    const goesOn = async (on: string, text: string, min: number): Promise<void> => { await store.fileThreadMessage(holder, { text, via: 'chat', at: ago(min), sid, threadId: on } as never) }
    const Q1 = 'Does the small sample file load?', Q2 = 'Which sample column is empty?'
    const PICK = 'needs="you" ask="Which sample layout?" options="Wide; Narrow" kind="user_own" why="Both layouts fit the sample."'

    it('a close he asked for closes, with no words of the turn for it', async () => {
      const a = await asks(Q1, 25)
      await goesOn(a, 'Close this sample card.', 10)
      const told = await turn(['', line(a, 'state="done" words="Close this sample card."')], [20, 2])
      expect([told, waits(await card(a)), status5Of((await card(a)) as never, Date.now()).thread]).toEqual(['', [], 'done'])
    })

    it.each([['a result', 'state="done"'], ['a decision', PICK], ['a step', 'state="wip"']])('inside one Request, the words of %s written before his next message answer the one before it alone', async (_what, attrs) => {
      const a = await asks(Q1, 25)
      await goesOn(a, Q2, 10)
      const told = await turn([block(a, ANSWER, attrs), line(a, 'state="done"')], [20, 2])
      const t = await card(a)
      expect(new Set(t.messages.map((m) => m.req)).size).toBe(1)
      expect([under(t)[Q2], waits(t)]).toEqual([[], [Q2]])
      expect(under(t)[Q1]!.join()).toContain(ANSWER)
      expect(told).toMatch(new RegExp(`^${a}: this line has no words, so he still waits there`, 'm'))
    })

    it.each([['a result', 'state="done"'], ['a decision', PICK]])('so they do where no later line of the turn names the card: %s', async (_what, attrs) => {
      const a = await asks(Q1, 25), c = await asks('Which sample layout is the default?', 26)
      await goesOn(a, Q2, 10)
      await turn([block(a, ANSWER, attrs), block(c, 'The wide one.', 'state="done"')], [20, 2])
      const t = await card(a)
      expect([under(t)[Q2], waits(t)]).toEqual([[], [Q2]])
      expect(under(t)[Q1]!.join()).toContain(ANSWER)
    })

    it('a second decision line for one card, in a message that is not the turn\'s last, is told: its question is on no card', async () => {
      const a = await asks(Q1, 25), second = PICK.replace('Which sample layout?', 'Which sample colour?')
      const told = await turn([`${block(a, 'Two layouts load.', PICK)}\n\n${block(a, 'Two colours load.', second)}`, 'The files are saved.'], [20, 2])
      expect((await card(a)).ask).toBe('Which sample layout?')
      expect(told).toContain(`two lines of one reply say how ${a} ends`)
    })

    it.each([['a done line', 'state="done"'], ['a line at work', 'state="wip"'], ['another question', PICK.replace('Which sample layout?', 'Which sample colour?')]])('a question a later line of the turn took off the card is told of, by its words: %s', async (_what, attrs) => {
      const a = await asks(Q1, 25)
      const told = await turn([block(a, 'Two layouts load.', PICK), block(a, 'The files are saved.', attrs)], [20, 2])
      expect((await card(a)).ask).not.toBe('Which sample layout?')
      expect(told.split('\n').filter((x) => x.includes('Which sample layout'))).toEqual([expect.stringMatching(new RegExp(`^${a}: your question "Which sample layout`))])
    })

    it('a question he wrote after is told of with the number of what he wrote, and not to be asked again before that is read', async () => {
      const a = await asks(Q1, 25), b = await asks('Which sample column is empty?', 24), said = ['The wide one, please.', 'The other file can wait.']
      for (const [i, text] of said.entries()) await store.fileThreadMessage(holder, { text, via: 'chat', sid, at: ago(10), key: `row-since-${i}`, threadId: [a, b][i] } as never)
      const told = await turn([block(a, 'Two layouts load.', PICK), 'I save the files now.', block(a, 'The files are saved.', 'state="done"')], [20, 15, 2], [['row-since-0', 2], ['row-since-1', 2]])
      const since = (await Promise.all([a, b].map(card))).map((t) => `#${(t.messages.at(-1) as { req?: number }).req}`)
      expect(told.split('\n').filter((x) => x.includes('your question'))).toEqual([expect.stringContaining(`He wrote ${(own ? since : since.slice(0, 1)).join(' and ')} after you asked:`)])
      expect(told).not.toContain('If he still has to decide it')
    })

    it('what he wrote before the question is no answer to it', async () => {
      const a = await asks(Q1, 25)
      await store.fileThreadMessage(holder, { text: 'The files are big.', via: 'chat', sid, at: ago(18), key: 'row-before', threadId: a } as never)
      const told = await turn(['I look at the layouts.', block(a, 'Two layouts load.', PICK), block(a, 'The files are saved.', 'state="done"')], [20, 15, 2], [['row-before', 1]])
      expect(told).toContain('If he still has to decide it, ask it again')
    })

    it('the same question in other words speaks for the one right before it alone', async () => {
      const a = await asks(Q1, 25), put = (ask: string, more = '') => block(a, `On: ${ask}`, PICK.replace('Which sample layout?', ask) + more)
      const told = await turn([put('Which sample layout?'), put('Which sample colour?'), put('Which of the two colours?', ' decision="same"')], [20, 15, 2])
      expect(told.split('\n').filter((x) => x.includes('your question'))).toEqual([expect.stringContaining('"Which sample layout')])
    })

    it('a question put again by the turn\'s last line, put in other words as the same one, or ended by his own words, is not told of', async () => {
      const a = await asks(Q1, 25)
      expect(await turn([block(a, 'Two layouts load.', PICK), block(a, 'Two layouts load, both well.', PICK)], [20, 2])).not.toContain('your question')
      const c = await asks(Q1, 25)
      expect(await turn([block(c, 'Two layouts load.', PICK), block(c, 'Two layouts load, both well.', PICK.replace('Which sample layout?', 'Which of the two layouts?') + ' decision="same"')], [20, 2])).not.toContain('your question')
      const b = await asks('Close this sample card.', 25)
      expect(await turn([block(b, 'Two layouts load.', PICK), line(b, 'state="done" words="Close this sample card."')], [20, 2])).not.toContain('your question')
    })

    it('inside one Request, words after his next message answer it', async () => {
      const a = await asks(Q1, 25)
      await goesOn(a, Q2, 10)
      expect(await turn([block(a, ANSWER, 'state="done"'), block(a, 'The third column.', 'state="done"')], [20, 2])).toBe('')
      expect([under(await card(a)), waits(await card(a))]).toEqual([{ [Q1]: [ANSWER], [Q2]: ['The third column.'] }, []])
    })

    it('two answers owed since an earlier turn, and two done lines with no words: latest= is no answer, both wait, and the agent is told once', async () => {
      const a = await asks(Q1, 50), b = await asks(Q2, 50)
      await turn([`${line(a, `state="wip" owed="yes" ${THUMB}`)}\n${line(b, `state="wip" owed="yes" ${THUMB}`)}`], [45])
      const told = await turn([ANSWER, `${line(a, 'state="done"')}\n${line(b, 'state="done"')}`], [20, 2])
      for (const [id, q] of [[a, Q1], [b, Q2]] as const) expect([words(await card(id)), waits(await card(id))]).toEqual([[], [q]])
      expect(told.split('\n').filter((x) => x.includes('no words'))).toEqual([expect.stringMatching(new RegExp(`^${a} and ${b}: these lines have no words, so he still waits there`))])
    })

    it('a done line where the turn has no words at all ends nothing he waits on', async () => {
      const a = await asks(Q1, 25)
      const told = await turn(['', line(a, 'state="done"')], [20, 2])
      expect([words(await card(a)), waits(await card(a))]).toEqual([[], [Q1]])
      expect(told).toContain(`${a}: this line has no words, so he still waits there`)
    })

    it.each([['done', 'state="done"'], ['done, the answer owed', 'state="done" owed="yes"'], ['at work', 'state="wip"']])('a line with an emoji takes no words from elsewhere in the turn: %s', async (_what, attrs) => {
      const a = await asks(Q1, 25)
      const told = await turn([PROGRESS, line(a, `${attrs} ${THUMB}`)], [20, 2])
      expect(words(await card(a))).toEqual([])
      expect(told).not.toContain(PROGRESS)
    })

    it.each([['none', ''], ['the older', 'A']])('words over an owed line are no answer of a later done line with no words: the card stays at work, both go on waiting and the agent is told. The owed line names %s', async (_name, names) => {
      const a = await asks(Q1, 25)
      await asks(Q2, 24, a)
      const request = names && `request="#${(await card(a)).messages[0]!.req}"`
      const told = await turn([block(a, 'Half the facts are here.', `state="wip" owed="yes" ${request}`), line(a, 'state="done"')], [20, 2])
      const t = await card(a), replies = t.messages.flatMap((m) => m.replies ?? []) as Array<{ text: string; noAnswer?: true }>
      expect([waits(t), t.state, replies.map((r) => [r.text, r.noAnswer])]).toEqual([[Q1, Q2], 'working', [['Half the facts are here.', true]]])
      expect(told.split('\n').filter((x) => x.includes('no words'))).toHaveLength(1)
    })

    it('owed words and then the answer, in one turn: both stand, and the answer ends the wait', async () => {
      const a = await asks(Q1, 25)
      expect(await turn([block(a, 'Half the facts are here.', 'state="wip" owed="yes"'), block(a, ANSWER, 'state="done"')], [20, 2])).toBe('')
      expect([waits(await card(a)), under(await card(a))]).toEqual([[], { [Q1]: ['Half the facts are here.', ANSWER] }])
    })

    it.each([['one question', false], ['two questions', true]])('an answer, then owed words, then a done line with none: no latest= is a reply, and whoever still waits is told of: %s', async (_name, more) => {
      const a = await asks(Q1, 25)
      if (more) await asks(Q2, 24, a)
      const told = await turn([block(a, ANSWER, 'state="wip"'), block(a, 'Half the facts are here.', 'state="wip" owed="yes"'), line(a, 'state="done"')], [20, 15, 2])
      const t = await card(a), replies = t.messages.flatMap((m) => m.replies ?? []) as Array<{ text: string; noAnswer?: true }>
      expect(replies.map((r) => [r.text, r.noAnswer]).sort()).toEqual([['Half the facts are here.', true], [ANSWER, undefined]].sort())
      if (waits(t).length) expect(told).toContain('waits for an answer')
      expect(waits(t)).not.toContain(more ? Q2 : Q1)
    })

    it('an answer that names one question, owed words that name the other, then a done line with none: the other waits, and the agent is told', async () => {
      const a = await asks(Q1, 25)
      await asks(Q2, 24, a)
      const [one, two] = (await card(a)).messages.map((m) => `#${m.req}`)
      const told = await turn([block(a, ANSWER, `state="done" request="${two}"`), block(a, 'Half the facts are here.', `state="wip" owed="yes" request="${one}"`), line(a, 'state="done"')], [20, 15, 2])
      expect(waits(await card(a))).toEqual([Q1])
      expect(told).toContain(one)
    })

    it('owed words and then a decision with none: the question stands, and the words are marked as no answer', async () => {
      const a = await asks(Q1, 25)
      await turn([block(a, 'Half the facts are here.', 'state="wip" owed="yes"'), line(a, PICK)], [20, 2])
      const t = await card(a), replies = t.messages.flatMap((m) => m.replies ?? []) as Array<{ text: string; kind: string; noAnswer?: true }>
      expect(t.ask).toBe('Which sample layout?')
      expect(replies.filter((r) => r.text.includes('Half the facts')).map((r) => [r.kind, r.noAnswer])).toEqual([['update', true]])
    })

    it.each([['at work', 'state="wip"', 'working'], ['done', 'state="done"', 'answered']])('a line of no words that names two questions: the reply that stands under one answers the other too, and stays where and when it was: %s', async (_name, attrs, state) => {
      const a = await asks(Q1, 25)
      await asks(Q2, 24, a)
      const [one, two] = (await card(a)).messages.map((m) => `#${m.req}`)
      const told = await turn([block(a, ANSWER, `state="wip" request="${two}"`)], [2])
      expect(told).toContain(`end with a line there of no words: state="wip" request="${two} ${one}"`)
      const reply = async () => (await card(a)).messages.flatMap((m, i) => ((m.replies ?? []) as unknown as Array<{ text: string; at: string; filedAt: string }>).map((r) => [i, r.text, r.at, r.filedAt])), before = await reply()
      expect(await turn([line(a, `${attrs} request="${two} ${one}"`)], [0])).toBe('')
      expect([await reply(), waits(await card(a)), (await card(a)).state]).toEqual([before, [], state])
    })

    it('an answer said mid-work under <walnut-answer> is on the card of the done line, not the plain words after it', async () => {
      const a = await asks('Does the small sample file load?', 25)
      await turn([`Looked it up.\n<walnut-answer>\n${ANSWER}`, 'Now I tidy the notes.', line(a, 'state="done"')], [20, 10, 2])
      expect(under(await card(a))).toEqual({ 'Does the small sample file load?': [ANSWER] })
    })

    it('two blocks for two cards: each has its own words', async () => {
      const a = await asks('Does the small sample file load?', 26), b = await asks('Which sample column is empty?', 25)
      expect(await turn([PROGRESS, `${block(a, ANSWER, 'state="done"')}\n\n${block(b, 'The north one.', 'state="done"')}`], [20, 2])).toBe('')
      expect([under(await card(a)), under(await card(b))]).toEqual([{ 'Does the small sample file load?': [ANSWER] }, { 'Which sample column is empty?': ['The north one.'] }])
    })
  })
})

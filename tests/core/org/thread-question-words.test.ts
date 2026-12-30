/**
 * The step `question_words` (src/core/org/thread-question-words.ts): a question that waits for his choice, stored with fewer words than its card
 * shows over it, gets the rest. Its own words stay, no message is read or unread by it, no other card changes, and the way back leaves the store
 * as it was. On both stores. Invented garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-question-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { SHOWN_MAX } from '../../../src/core/org/thread-requests-replies.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'

type Raw = any
const step = 'question_words' as const, N = 'bed-a'
const T0 = Date.now() - 6 * 3600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ASK = 'Plant the tulips now?', WHY = 'The near bed is full of roots, and the far one is dry.', PART = 'Both beds get sun until noon.', GATE = 'The gate is oiled.'
const id = (kind: string, card: number, n: number) => `${kind}-${String(card + 10)}000000000${n}`
/** Card `c`: his two messages, an answer to the first and the question under the second. */
const card = (c: number, text: string, reply: string | undefined, { q = {}, more = {}, answer = GATE }: { q?: Raw; more?: Raw; answer?: string } = {}): Raw => ({
  id: `th-0000000000${c + 10}`, tno: c + 1, title: `Tulips ${c}`, titled: true, by: `task:${N}`, createdAt: at(0), updatedAt: at(30), state: 'needs', ask: ASK, askId: `ask-0000${c + 10}`, needsAt: at(20),
  options: [{ label: 'Now' }, { label: 'Later' }], ...(reply ? { reply, replyAt: at(20), reply_by: `task:${N}` } : {}), last: id('rp', c, 2), nextN: 9,
  messages: [
    { id: id('tm', c, 1), at: at(1), text: 'Is the gate done?', via: 'chat', req: 1, round: 'A', n: 1, answerFiled: true, replies: [{ id: id('rp', c, 1), name: 'A1', n: 2, at: at(5), filedAt: at(5), kind: 'answer', from: 'answer', placed: true, text: answer }] },
    { id: id('tm', c, 2), at: at(10), text: 'And the tulips?', via: 'chat', req: 2, round: 'A', n: 3, answerFiled: true, replies: [{ id: id('rp', c, 2), name: 'A1', n: 4, at: at(20), filedAt: at(20), kind: 'ask', from: 'ask', ask: ASK, askId: `ask-0000${c + 10}`, options: ['Now', 'Later'], text, ...q }] },
  ],
  ...more,
})
const LONG = Array.from({ length: 330 }, (_, i) => `Bed ${i} of the far garden, by the wall and by the gate, is dug over.`).join('\n\n'), LONGER = LONG.replaceAll('Bed', 'Row')
const acted = { acted: { at: at(25), how: 'choice', by: 'human' } }

/** What each card's question says after the step, or why it is left. */
const CARDS: Record<string, { t: (c: number) => Raw; gets?: string; stays?: 'too_long' | 'not_its_words' }> = {
  'the card has a paragraph more': { t: (c) => card(c, PART, `${WHY}\n\n${PART}`), gets: `${WHY}\n\n${PART}` },
  'the two say it otherwise: both are kept': { t: (c) => card(c, PART, WHY), gets: `${PART}\n\n${WHY}` },
  'the message says its question alone': { t: (c) => card(c, ASK, WHY), gets: WHY },
  'the question of the card is in no field of the message: its text keeps it': { t: (c) => card(c, ASK, WHY, { q: { ask: undefined } }), gets: `${ASK}\n\n${WHY}` },
  'words of the card another message says already': { t: (c) => card(c, PART, `${GATE}\n\n${WHY}\n\n${PART}`), gets: `${WHY}\n\n${PART}` },
  'it has them all': { t: (c) => card(c, `${WHY}\n\n${PART}`, `${WHY}\n\n${PART}`) },
  'the card shows nothing over it': { t: (c) => card(c, PART, undefined) },
  'he chose already': { t: (c) => card(c, PART, WHY, { q: acted, more: { state: 'working' } }) },
  'a closed card': { t: (c) => card(c, PART, WHY, { more: { closed: { how: 'dropped', at: at(40), by: 'human' } } }) },
  'a message he had not read asks it now, and the card says something older': { t: (c) => card(c, PART, WHY, { q: { from: 'answer' }, more: { replyAt: at(8) } }), stays: 'not_its_words' },
  'too long together': { t: (c) => card(c, LONG, LONGER), stays: 'too_long' },
}
const names = Object.keys(CARDS)

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const stored = async (): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(N)).stored)).threads
  const words = async () => (await readThreads(N)).threads.map((t) => { const s = status5Of(t as never, Date.now()); return { thread: s.thread, messages: s.messages } })
  const asked = (t: Raw): Raw => t.messages[1].replies[0]
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: names.map((k, i) => CARDS[k]!.t(i)) }))
    expect(await useThreadsDb()).toBe(onDb)
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('the waiting question gets the words of its card that no message holds, and nothing else changes; the way back leaves the store as it was', async () => {
    expect(LONG.length + LONGER.length).toBeGreaterThan(SHOWN_MAX)
    const was = await stored(), seen = await words(), dry = await runOneShape({ dryRun: true, step }), got = dry.question_words!
    const gets = names.flatMap((k, i) => (CARDS[k]!.gets ? [{ node: N, thread: was[i].id, reply: asked(was[i]).id, characters: CARDS[k]!.gets!.length - asked(was[i]).text.length, older: false, fewer: 1 }] : []))
    expect(got.put).toEqual({ questions: gets.length, characters: gets.reduce((n, x) => n + x.characters, 0), older: 0, fewer: gets.length, by_thread: gets })
    expect(got.stays).toEqual(names.flatMap((k, i) => (CARDS[k]!.stays ? [{ node: N, thread: was[i].id, reply: asked(was[i]).id, why: CARDS[k]!.stays }] : [])))
    expect([dry.not_adding_up.count, await stored()]).toEqual([0, was])
    const wrote = await runOneShape({ dryRunAt: dry.at, step }), is = await stored()
    expect(wrote.question_words).toEqual(got)
    names.forEach((k, i) => expect(asked(is[i]).text, k).toBe(CARDS[k]!.gets ?? asked(was[i]).text))
    expect(is.map((t, i) => { asked(t).text = asked(was[i]).text; return t })).toEqual(was)
    expect(await words()).toEqual(seen)
    expect((await runOneShape({ dryRun: true, step })).question_words!.put.questions).toBe(0)
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect(await stored()).toEqual(was)
  })

  it('once he has chosen, nothing of it comes back as news at the next write', async () => {
    const dry = await runOneShape({ dryRun: true, step })
    await runOneShape({ dryRunAt: dry.at, step })
    const t = (await stored())[0]
    await fileThreadMessage(N, { text: 'Now', via: 'follow-up', threadId: t.id, at: new Date().toISOString(), answers: { ask_id: t.askId } } as never)
    await patchThread(N, t.id, { state: 'working', reply: 'The bulbs are laid out.' } as never, `task:${N}`)
    const its = (await stored())[0].messages.flatMap((m: Raw) => m.replies ?? [])
    expect(its.filter((r: Raw) => r.text.includes(WHY)).map((r: Raw) => r.id)).toEqual([id('rp', 0, 2)])
  })
})

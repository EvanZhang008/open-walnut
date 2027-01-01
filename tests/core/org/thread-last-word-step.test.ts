/**
 * The step `last_word_id` (src/core/org/thread-last-id.ts) gives a stored card the id of the message its last word is, changes nothing
 * else of it, names the cards whose words no one message holds, and is taken back whole. Once made, the count says of each card whether
 * the message it names still says its words. On both stores. Invented garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-last-word-step'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { EARLIER_LABEL } from '../../../src/core/org/thread-reply-view.js'
import { storedThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = any
const step = 'last_word_id' as const, N = 'bed-a'
const T0 = Date.now() - 6 * 3600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const WORDS = 'The tulips are in the basket.', LONG = `${WORDS} The near bed is full of roots, and the far one is dry.`, OTHER = 'The hedge can wait until spring.'
const rp = (n: number) => `rp-00000000000${n}`
const said = (n: number, text: string, min: number, more: Raw = {}): Raw => ({ id: rp(n), name: `A${n}`, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', placed: true, text, ...more })
const card = (replies: Raw[], more: Raw = {}): Raw => ({
  title: 'Tulips', titled: true, by: `task:${N}`, createdAt: at(0), updatedAt: at(30), state: 'answered', reply: WORDS, replyAt: at(10), reply_by: `task:${N}`, nextN: 9,
  messages: [{ id: 'tm-000000000001', at: at(1), text: 'Where are the tulips?', via: 'chat', readsNothing: true, req: 1, round: 'A', n: 1, replies: replies.map((r, i) => ({ ...r, n: i + 2 })) }], ...more,
})
const opener = { id: rp(8), at: at(0), by: `task:${N}`, text: WORDS, n: 8 }

/** What each card is found to be: the message it gets, by how it was found, or why it gets none. */
const CARDS: Record<string, { t: () => Raw; gets?: [string, 'same' | 'other_time']; is?: 'named' | 'gone' | 'his' | 'none' }> = {
  'the same words at the same time, and said again later': { t: () => card([said(1, WORDS, 10), said(2, OTHER, 12), said(3, WORDS, 20)]), gets: [rp(1), 'same'] },
  'the same words at another time only: the newest': { t: () => card([said(1, WORDS, 5), said(2, WORDS, 8)]), gets: [rp(2), 'other_time'] },
  'words that are only a part of a longer message': { t: () => card([said(1, LONG, 9), said(2, OTHER, 12)]), is: 'none' },
  'a note of an older answer under them': { t: () => card([said(1, WORDS, 10)], { reply: `${WORDS}\n\n${EARLIER_LABEL.en} ${OTHER}` }), gets: [rp(1), 'same'] },
  'its own first post': { t: () => card([], { opener }), gets: [rp(8), 'other_time'] },
  'a question that waits': { t: () => card([said(1, WORDS, 10, { kind: 'ask', from: 'ask', ask: 'Plant them now?', askId: 'ask-000000000001', options: ['Yes', 'No'] })], { state: 'needs', ask: 'Plant them now?', askId: 'ask-000000000001', options: [{ label: 'Yes' }, { label: 'No' }], needsAt: at(10) }), gets: [rp(1), 'same'] },
  'a closed card': { t: () => card([said(1, WORDS, 10)], { closed: { how: 'dropped', at: at(40), by: 'human' } }), gets: [rp(1), 'same'] },
  'two answers joined for the card': { t: () => card([said(1, WORDS, 10), said(2, OTHER, 10)], { reply: `${WORDS}\n\n${OTHER}` }), is: 'none' },
  'words no message says': { t: () => card([said(1, OTHER, 10)]), is: 'none' },
  'the user\'s own words': { t: () => card([said(1, OTHER, 10)], { reply_by: 'human' }), is: 'his' },
  'one that is named already': { t: () => card([said(1, WORDS, 10), said(2, WORDS, 10)], { last: rp(1) }), is: 'named' },
  'one that names a message with other words: the id says it': { t: () => card([said(1, OTHER, 10), said(2, WORDS, 10)], { last: rp(1) }), is: 'named' },
  'one that names a message that is gone': { t: () => card([said(2, WORDS, 10)], { last: rp(1) }), is: 'gone' },
  'a card with no words': { t: () => card([said(1, WORDS, 10)], { reply: undefined, replyAt: undefined, reply_by: undefined }) },
}
const names = Object.keys(CARDS), th = (i: number) => `th-0000000000${String(i + 10)}`
/** A message's id on card `i`: no two cards of a task have one of the same. */
const on = (i: number, text: string): string => text.replace(/\b(rp|tm)-00/g, `$1-${i + 10}`)
const given = (i: number): string | undefined => { const id = CARDS[names[i]!]!.gets?.[0]; return id && on(i, id) }

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const stored = async (): Promise<Raw[]> => withoutWhichMessage((await storedThreads(N)).stored as { threads: Raw[] }).threads
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: names.map((k, i) => JSON.parse(on(i, JSON.stringify({ id: th(i), tno: i + 1, ...CARDS[k]!.t() })))) }))
    expect(await useThreadsDb()).toBe(onDb)
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('each card gets the id of the message that says its words and nothing else, or is counted; the way back leaves the store as it was', async () => {
    const was = await stored(), dry = await runOneShape({ dryRun: true, step }), got = dry.last_word_id!
    const of = (f: (c: (typeof CARDS)[string]) => boolean) => { const its = names.filter((k) => f(CARDS[k]!)), closed = its.filter((k) => k === 'a closed card').length; return { open: its.length - closed, closed } }
    expect(got.put).toEqual(Object.fromEntries((['same', 'other_time'] as const).map((how) => [how, of((c) => c.gets?.[1] === how)])))
    expect(got.stay).toEqual(Object.fromEntries((['named', 'gone', 'his', 'none'] as const).map((is) => [is, of((c) => c.is === is)])))
    const listed = (is: string) => names.flatMap((k, i) => (CARDS[k]!.is === is ? [{ node: N, thread: th(i) }] : []))
    expect([got.gone, got.none, dry.not_adding_up.count]).toEqual([listed('gone'), listed('none'), 0])
    expect(await stored()).toEqual(was)
    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect(wrote.last_word_id).toEqual(got)
    expect(await stored()).toEqual(was.map((t, i) => ({ ...t, ...(given(i) ? { last: given(i) } : {}) })))
    // Made once: nothing is left to do, and every card it wrote on is counted as one whose message says its words.
    const again = (await runOneShape({ dryRun: true, step })).last_word_id!, put = Object.values(got.put)
    expect([Object.values(again.put).every((n) => !n.open && !n.closed), again.stay.named]).toEqual([true, { open: got.stay.named.open + put.reduce((n, x) => n + x.open, 0), closed: put.reduce((n, x) => n + x.closed, 0) }])
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect(await stored()).toEqual(was)
  })

  it('the next write of the card keeps the id with its words', async () => {
    const dry = await runOneShape({ dryRun: true, step })
    await runOneShape({ dryRunAt: dry.at, step })
    await writeThreadsFor(N, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => ({ ...t, title: `${t.title} by the wall` })) } }))
    const now = await stored()
    for (const [i, k] of names.entries()) if (given(i)) expect(now[i].last, k).toBe(given(i))
  })
})

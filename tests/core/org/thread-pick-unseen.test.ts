/**
 * The count of answers a pick stored as read while the page could not say that one was drawn nowhere (src/core/org/thread-pick-unseen.ts),
 * as GET /api/v1/thread-closed-unread tells it. Every pick and every later act goes through the store. Invented garden data in a temp home.
 * It goes with the count.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import express from 'express'
import fsp from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-pick-unseen'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { drewLess } from '../../../src/core/org/box-ref.js'
import { PICKS_FROM, PICKS_TO } from '../../../src/core/org/thread-pick-unseen.js'
import { settleHeldThread } from '../../../src/core/org/held-thread-model.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads, rewriteThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { threadClosedUnreadV1Router } from '../../../src/web/routes/thread-closed-unread-v1.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const IN = Date.parse('2026-12-31T08:00:00.000Z'), EARLY = Date.parse(PICKS_FROM) - 2 * 3600_000
const after = (from: number, min: number) => new Date(from + min * 60_000).toISOString()
const th = (card: string) => `th-00000000000${card}`, rp = (card: string, n: number) => `rp-${card.repeat(4)}0000000${n}`, tm = (card: string) => `tm-${card.repeat(4)}00000001`
const ask = (card: string) => `ask-tree${card}`

/** A card that asks whether medlar or quince, under answers 1 to `answers`, which nobody acted on but where `over` says so. */
function asking(card: string, answers: number, from = IN, over: Record<number, Raw> = {}): Raw {
  const reply = (n: number, more: Raw): Raw => ({ id: rp(card, n), name: `A${n}`, kind: 'answer', from: 'answer', at: after(from, n), filedAt: after(from, n), text: `Bed ${n} holds six plants.`, ...more })
  const q = { ask: 'Medlar or quince?', askId: ask(card) }
  return {
    id: th(card), title: `Quince bed ${card}`, titled: true, tno: 1, createdAt: after(from, 0), updatedAt: after(from, 9), state: 'needs', ...q, options: [{ label: 'Medlar' }, { label: 'Quince' }], needsAt: after(from, 9),
    messages: [{ id: tm(card), at: after(from, 0), text: 'Is the bed planted?', via: 'follow-up', req: 1, round: 'A', ownAnswer: true, replies: [
      ...Array.from({ length: answers }, (_, i) => reply(i + 1, over[i + 1] ?? {})), reply(9, { kind: 'ask', ...q, text: q.ask, options: ['Medlar', 'Quince'] }),
    ] }],
  }
}
/** The card's question is that of a letter, whose choices are its buttons. */
function onLetter(t: Raw): Raw {
  const buttons = [{ id: 'medlar', label: 'Medlar' }, { id: 'quince', label: 'Quince' }]
  return { ...t, letter: { id: 'lt-0a1d', task: 'bed-a', options: buttons }, messages: t.messages.map((m: Raw) => ({ ...m, replies: m.replies.map(({ options, ...x }: Raw) => (x.kind === 'ask' ? { ...x, choices: buttons } : x)) })) }
}
/** The card waits on nothing now, and keeps its question open. */
function keptOpen({ ask: _ask, askId: _id, options: _options, needsAt: _at, ...t }: Raw): Raw {
  return { ...t, state: 'answered', messages: t.messages.map((m: Raw) => ({ ...m, replies: m.replies.map((x: Raw) => (x.kind === 'ask' ? { ...x, undecided: true, keptOpen: after(IN, 9) } : x)) })) }
}
const put = (node: string, threads: Raw[]) => rewriteThreads(node, () => ({ file: { version: 1, taskId: node, threads }, ids: new Set(threads.map((t) => t.id)) }) as never)
const say = (node: string, card: string, at: string, over: Raw) => fileThreadMessage(node, { via: 'follow-up', threadId: th(card), at, ...over } as never)
/** The option pressed ten minutes after the card began. `drewTo`: what the page said of the card; none: nothing. */
const pick = (node: string, card: string, drewTo?: string, from = IN) => say(node, card, after(from, 10), { text: 'Quince', press: { ask: ask(card), pick: 'Quince', by: 'press', ...(drewTo ? { drewTo } : {}) } })
const drew = (...unseen: string[]) => drewLess(after(IN, 9), unseen)
const acts = async (node: string, card: string) => {
  const t = (await readThreads(node)).threads.find((x) => x.id === th(card))!
  return Object.fromEntries(t.messages.flatMap((m) => validReplies(m.replies)).map((r) => [r.name, r.acted?.how ?? 'unread']))
}

let server: Server, base = ''
beforeAll(async () => {
  closeThreadsDb(); _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
  server = express().use('/api/v1', threadClosedUnreadV1Router).listen(0, '127.0.0.1')
  await new Promise<void>((done) => { server.once('listening', done) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/thread-closed-unread`
})
afterAll(async () => {
  await new Promise((done) => { server.close(done) })
  closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

it('counts what a pick read first, tells no answer as surely unseen, and says what came of each later', async () => {
  const read = { acted: { at: after(IN, 5), how: 'ack', by: 'human' } }
  await put('bed-a', [asking('a', 2), asking('b', 2), asking('c', 2, IN, { 1: read, 2: { at: after(IN, 9.5), filedAt: after(IN, 9.5) } }), asking('d', 1), onLetter(asking('6', 2)), keptOpen(asking('5', 2)), asking('4', 1, IN, { 1: read })])
  await put('bed-b', [asking('e', 2, EARLY), asking('f', 5), asking('7', 1), asking('8', 1), asking('9', 3)])

  await pick('bed-a', 'a', drew())
  expect(await acts('bed-a', 'a')).toEqual({ A1: 'reply', A2: 'reply', A9: 'choice' })
  await pick('bed-a', 'b', drew(rp('b', 2)))
  expect(await acts('bed-a', 'b')).toEqual({ A1: 'reply', A2: 'unread', A9: 'choice' })
  // Right as it is: one acknowledged before the pick, one that came after the card was drawn. It read none.
  await pick('bed-a', 'c', drew())
  expect(await acts('bed-a', 'c')).toEqual({ A1: 'ack', A2: 'unread', A9: 'choice' })
  await pick('bed-a', 'd')
  // A button of a letter, pressed on its card: no message of it is filed.
  await writeThreadsFor('bed-a', (cur) => ({ file: settleHeldThread(cur, th('6'), 'letter', { kind: 'his', words: 'You answered: Quince', pick: { id: 'quince', label: 'Quince' }, drewTo: drew() }, after(IN, 10))!.file, out: null }) as never)
  // A10 is the line that says so, the user's own: no answer that was read.
  expect(await acts('bed-a', '6')).toEqual({ A1: 'reply', A2: 'reply', A9: 'choice', A10: 'reply' })
  expect((await readThreads('bed-a')).threads.find((t) => t.id === th('6'))!.messages).toHaveLength(1)
  // The label typed in a Reply beside a question the card keeps open: the message does not say that it is a choice.
  await say('bed-a', '5', after(IN, 10), { text: 'Quince', re: tm('5'), reReply: { id: rp('5', 1) }, reReplies: ['A1'], drewTo: drew() })
  const typed = (await readThreads('bed-a')).threads.find((t) => t.id === th('5'))!.messages.at(-1)!
  expect([typed.picked, typed.onQuestion?.pick]).toEqual([undefined, undefined])
  expect(await acts('bed-a', '5')).toEqual({ A1: 'reply', A2: 'reply', A9: 'choice' })
  // Read long ago and marked unread before the pick: it is the pick that read it then.
  await patchThread('bed-a', th('4'), { unack: { boxes: [rp('4', 1)] } } as never, 'human')
  await pick('bed-a', '4', drew())
  expect(await acts('bed-a', '4')).toEqual({ A1: 'reply', A9: 'choice' })
  // Before the time.
  await pick('bed-b', 'e', after(EARLY, 9), EARLY)
  // Words of the user's own, and an Acknowledge of the question, are no pick.
  await say('bed-b', '7', after(IN, 10), { text: 'Neither, the soil is wet.', press: { ask: ask('7'), drewTo: drew() } })
  await say('bed-b', '8', after(IN, 10), { text: 'Acknowledged.', press: { ask: ask('8'), drewTo: drew() } })

  // Only the question named as not seen: no answer was.
  await pick('bed-b', 'f', drew(rp('f', 9)))
  // A Reply on one of them, then marks as unread.
  await say('bed-b', 'f', after(IN, 30), { text: 'How deep is bed 4?', re: tm('f'), reReply: { id: rp('f', 4) }, reReplies: ['A4'], drewTo: drew() })
  const unread = (n: number, by: 'human' | 'task:bed-b') => patchThread('bed-b', th('f'), { unack: { boxes: [rp('f', n)] } } as never, by)
  await unread(1, 'human'); await unread(2, 'human'); await unread(3, 'task:bed-b')
  await patchThread('bed-b', th('f'), { ack_replies: [{ req: 1, name: 'A2' }] } as never, 'human')
  expect(await acts('bed-b', 'f')).toMatchObject({ A1: 'unread', A2: 'ack', A3: 'unread', A4: 'reply', A5: 'reply' })
  await pick('bed-b', '9', drew())

  const get = async (q = '') => { const res = await fetch(base + q); expect(res.status).toBe(200); return (await res.json()) as Raw }
  const all = await get()
  const none = { acknowledged_later: 0, marked_unread: 0, given_back: 0, replied_to: 0, wrote_on_card: 0, nothing: 0 }
  expect(all.pick_unseen).toMatchObject({
    from: PICKS_FROM, to: PICKS_TO, picks: { named_some: 1, named_none: 6, no_drew_to: 1, on_an_item: 1 },
    read: {
      named_some: { picks: 1, cards: 1, answers: 1, elsewhere: 0, after: { ...none, nothing: 1 } },
      named_none: { picks: 5, cards: 5, answers: 13, elsewhere: 0, after: { acknowledged_later: 1, marked_unread: 1, given_back: 1, replied_to: 1, wrote_on_card: 1, nothing: 8 } },
      no_drew_to: { picks: 1, cards: 1, answers: 1, elsewhere: 0, after: { ...none, nothing: 1 } },
      on_an_item: { picks: 1, cards: 1, answers: 2, elsewhere: 0, after: { ...none, nothing: 2 } },
    },
    surely_of_the_fault: 0, cannot_tell: 13, threads: [th('a'), th('5'), th('4'), th('f'), th('9')],
  })
  expect(JSON.stringify(all)).not.toMatch(/[Qq]uince|Medlar|planted|plants|Bed \d/)

  // Left out by a card's id and by its task's; the two together leave none.
  expect((await get(`?skip=${th('9')}`)).pick_unseen).toMatchObject({ cannot_tell: 10, threads: [th('a'), th('5'), th('4'), th('f')] })
  // A whole id names that one alone (src/lib/id-ref.ts); the start of several names each of them.
  expect((await get('?skip=bed-')).pick_unseen).toMatchObject({ cannot_tell: 0, threads: [] })
  expect((await get(`?totals=1&skip=bed-b`)).pick_unseen).toMatchObject({ picks: { named_none: 4 }, cannot_tell: 5 })
  expect((await get('?totals=1')).pick_unseen).not.toHaveProperty('threads')
  expect((await get('?skip=bed-a,bed-b')).pick_unseen).toMatchObject({ picks: { named_some: 0, named_none: 0, no_drew_to: 0, on_an_item: 0 }, cannot_tell: 0, threads: [] })
})

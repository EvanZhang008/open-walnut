/**
 * A turn's mark names the replies its words were filed as (src/core/org/turn-write-mark.ts TurnWrite.replies), by the very
 * write that filed them, and that name leads to the reply that holds the words now: grown, asked anew, joined into another
 * or moved with its thread. Through the real store and the read a chat's rows get. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-filed-ids'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _resetReplyThreadIndexForTesting, withReplyThreads, type ReplyRow } from '../../../src/core/org/reply-thread-index.js'
import { withIdsOf } from '../../../src/core/org/thread-message-fields.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { joinedIds, mergedTurnWrites, normalizeTurnWrites } from '../../../src/core/org/turn-write-mark.js'
import { markTurnLines, writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { EXPERIMENTAL_FEATURES } from '../../../src/core/experimental.js'
import { saidAgain } from '../../../src/core/org/reply-card-end.js'
import { sayUnderQuestion, standAgain } from '../../../src/core/org/report-said.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { Edit } from '../../../src/core/org/thread-requests-edit.js'
import { cardThreadsOf, filedOn, partStandingOf } from '../../../web/src/components/sessions/chat-thread-card-model.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const NODE = 'bed-a', SID = '5e55104a-0000-4000-8000-0000000f1d51', BY = `task:${NODE}` as const
const T0 = Date.now() - 60 * 60_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()

beforeEach(async () => {
  closeThreadsDb(); _resetReplyThreadIndexForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, reply_turn_threads: true } } as never)
  await refreshPromptInputs()
})
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

const ask = async (text: string): Promise<string> => (await store.fileThreadMessage(NODE, { text, via: 'chat', at: at(0) })).thread.id
const get = async (id: string): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const replies = (t: OrgThread): ThreadReply[] => t.messages.flatMap((m) => (m as { replies?: ThreadReply[] }).replies ?? [])
const saying = async (id: string, words: string) => replies(await get(id)).find((r) => r.text.includes(words))!
/** The write of the turn whose reply is the chat's row `row`. */
const turn = <R>(row: string, min: number, fn: () => Promise<R>) => writtenByTurn({ sid: SID, row, at: at(min) }, fn)
const says = (id: string, row: string, min: number, patch: Parameters<typeof store.patchThread>[2]) => turn(row, min, () => store.patchThread(NODE, id, patch, BY))
const line = (id: string) => `<walnut-card thread="${id}" state="answered"/>`
/** The chat's rows as a page gets them: his line, then each of `said` (row, minute, the words, the thread its line names). */
const read = async (...said: Array<[string, number, string, string]>) => {
  _resetReplyThreadIndexForTesting()
  return (await withReplyThreads([
    { role: 'user', text: 'And the beans?', timestamp: at(0.5) },
    ...said.map(([msgId, min, text, id]) => ({ role: 'assistant', text, timestamp: at(min), msgId, hidden: line(id) })),
  ] as ReplyRow[], { chat: NODE, sid: SID, turnThreads: true, fromStart: true })).slice(1)
}
/** The card the row draws of its part on `named`, on the thread `t` as a page has it. */
const cardOn = (row: ReplyRow, named: string, t: OrgThread) => partStandingOf({ ...t, status5: status5Of(t as never, Date.now()) } as never, new Set(), Date.now(), { at: row.timestamp, id: row.msgId, streaming: false, ...filedOn(cardThreadsOf(row as never), t.id, named) }, { closed: true }, true)
/** The node's file changed by hand, as an older build left it. */
const asOlder = (node: string, id: string, fn: (t: { turnWrites?: Array<Record<string, unknown>>; messages: Array<{ replies?: Array<Record<string, unknown>> }> }) => void) => store.rewriteThreads(node, (is) => {
  const file = structuredClone(is)
  fn(file.threads.find((x) => x.id === id) as never)
  return { file, ids: new Set([id]) }
})
const markOf = async (id: string, row: string) => (await get(id)).turnWrites?.find((w) => w.row === row)

describe('the replies a turn filed, named by its mark', () => {
  it('its own reply, by its id; the same row again keeps it, and the words that grew are that reply', async () => {
    const id = await ask('Which bed gets the beans?')
    await says(id, 'msg-1', 1, { state: 'answered', reply: 'The long bed gets the beans.' })
    const first = await saying(id, 'The long bed')
    expect(first.id).toMatch(/^rp-/)
    expect(await markOf(id, 'msg-1')).toMatchObject({ replies: [first.id] })
    await says(id, 'msg-1', 1, { state: 'answered', reply: 'The long bed gets the beans. The short one gets the peas.' })
    expect((await saying(id, 'The short one')).id).toBe(first.id)
    expect(await markOf(id, 'msg-1')).toMatchObject({ replies: [first.id] })
  })

  it('a line that says what the card says already names that message; one whose words went nowhere names none', async () => {
    const id = await ask('Is the bean bed dug?')
    await says(id, 'msg-1', 1, { state: 'answered', reply: 'The bean bed is dug.' })
    await turn('msg-2', 3, () => markTurnLines(NODE, [id], { repeats: new Set([id]) }))
    await turn('msg-3', 4, () => markTurnLines(NODE, [id]))
    expect((await markOf(id, 'msg-2'))!.replies).toEqual([(await saying(id, 'is dug')).id])
    expect(await markOf(id, 'msg-3')).not.toHaveProperty('replies')
  })

  it('a question asked anew in other words: each turn names its own, and the older one keeps its id', async () => {
    const id = await ask('Where do the beans go?')
    await says(id, 'msg-1', 1, { state: 'needs', ask: 'Do the beans go in the long bed?', reply: 'Do the beans go in the long bed?', options: [{ label: 'Yes' }, { label: 'No' }], user_kind: 'user_own', user_kind_why: 'the beans are the user\'s own' } as never)
    const first = replies(await get(id)).find((r) => r.kind === 'ask')!
    await says(id, 'msg-2', 5, { state: 'needs', ask: 'The long bed is wet: the short bed for the beans?', reply: 'The long bed is wet: the short bed for the beans?', options: [{ label: 'Short bed' }, { label: 'Wait' }], user_kind: 'user_own', user_kind_why: 'the beans are the user\'s own' } as never)
    const all = replies(await get(id)), now = all.find((r) => r.text.includes('is wet'))!
    expect(all.find((r) => r.id === first.id)).toBeTruthy()
    expect(now.id).not.toBe(first.id)
    expect([(await markOf(id, 'msg-1'))!.replies, (await markOf(id, 'msg-2'))!.replies]).toEqual([[first.id], [now.id]])
  })

  it('a thread merged into another: the row lists the one kept, whose message still has the id', async () => {
    const into = await ask('When do the beans go in?'), from = await ask('How deep do the beans go?')
    await says(from, 'msg-1', 1, { state: 'answered', reply: 'Two fingers deep.' })
    const id = (await saying(from, 'Two fingers')).id!
    await store.mergeThread(NODE, from, into, BY)
    expect((await saying(into, 'Two fingers')).id).toBe(id)
    const rows: ReplyRow[] = [
      { role: 'user', text: 'How deep do the beans go?', timestamp: at(0.5) },
      { role: 'assistant', text: 'Two fingers deep.', timestamp: at(1), msgId: 'msg-1' } as ReplyRow,
    ]
    const read = await withReplyThreads(rows, { chat: NODE, sid: SID, turnThreads: true, fromStart: true })
    expect([read[1]!.thread, ...(read[1]!.wrote ?? [])].filter(Boolean).map((e) => [e!.id, e!.replies])).toEqual([[into, [id]]])
  })

  it('what the turn said before its last words has the same names, for its cards, and no line of its own', async () => {
    const id = await ask('Are the beans in?')
    await says(id, 'msg-2', 2, { state: 'answered', reply: 'The beans are in.\n\nThe peas are not.' })
    const rows = [
      { role: 'user', text: 'Are the beans in?', timestamp: at(0.5) },
      { role: 'assistant', text: 'I look at the bed.', timestamp: at(1) },
      { role: 'assistant', text: 'The beans are in.', timestamp: at(1.5), msgId: 'msg-1', hidden: `<walnut-card thread="${id}" state="answered"/>` },
      { role: 'assistant', text: 'The peas are not.', timestamp: at(2), msgId: 'msg-2', hidden: `<walnut-card thread="${id}" state="answered"/>` },
    ] as ReplyRow[]
    const read = await withReplyThreads(rows, { chat: NODE, sid: SID, turnThreads: true, fromStart: true }), its = (await saying(id, 'The beans are in')).id
    expect(read.map((r) => r.within?.map((e) => [e.id, e.replies]))).toEqual([undefined, undefined, [[id, [its]]], undefined])
    expect(read.map((r) => (r.wrote ?? []).map((e) => e.replies))).toEqual([[], [], [], [[its]]])
  })

  it.each(['kept', 'gone'])('two threads one turn answered, then merged: each card is its own answer, the merged one\'s record %s', async (record) => {
    const a = await ask('When do the beans go in?'), b = await ask('How deep do the beans go?')
    await turn('msg-1', 1, async () => {
      await store.patchThread(NODE, a, { state: 'answered', reply: 'In May.' }, BY)
      await store.patchThread(NODE, b, { state: 'answered', reply: 'Two fingers deep.' }, BY)
    })
    const [may, deep] = [(await saying(a, 'In May')).id, (await saying(b, 'Two fingers')).id]
    await store.mergeThread(NODE, b, a, BY)
    if (record === 'gone') await store.rewriteThreads(NODE, (is) => ({ file: { ...is, threads: is.threads.filter((t) => t.id !== b) }, ids: new Set([b]) }))
    const [row] = await read(['msg-1', 1, 'In May. Two fingers deep.', a]), t = await get(a)
    expect([cardOn(row!, a, t).of, cardOn(row!, b, t).of]).toEqual([may, deep])
    expect((row!.wrote ?? []).map((e) => e.id), 'one line under the reply').toEqual([a])
  })

  it('a thread another task holds: the reply its row wrote, and an Acknowledge there reads that very reply', async () => {
    const id = (await store.fileThreadMessage('bed-b', { text: 'How deep do the beans go?', via: 'chat', at: at(0) })).thread.id
    await turn('msg-1', 1.02, () => store.patchThread('bed-b', id, { state: 'answered', reply: 'Two fingers deep.' }, BY))
    const held = async () => (await store.readThreads('bed-b')).threads.find((x) => x.id === id)!
    const [row] = await read(['msg-1', 1, 'Two fingers deep.', id]), its = replies(await held()).at(-1)!, card = cardOn(row!, id, await held())
    expect(cardThreadsOf(row as never), 'this chat says nothing of it').toEqual([])
    expect(card).toMatchObject({ foot: 'ack', of: its.id, said: { status: 'read' }, answer: { replies: [{ id: its.id }] } })
    const { id: named, at: when } = card.answer!.ack!
    await store.patchThread('bed-b', id, { ack_answers: [{ id: named, at: when }] } as never, 'human')
    expect(replies(await held()).find((r) => r.id === its.id)!.acted).toMatchObject({ how: 'ack' })
    expect(cardOn(row!, id, await held())).toMatchObject({ foot: 'read', how: 'acknowledged' })
  })

  it('a row from before replies named theirs: those stored from its mark up to the next one, by order alone', async () => {
    const id = await ask('How far is the bean bed?')
    for (const [n, words] of [[1, 'The bean bed is dug.'], [2, 'The bean seeds are in.'], [3, 'The bed is watered.'], [4, 'The bed is raked.']] as const) await says(id, `msg-${n}`, n, { state: 'answered', reply: words })
    const later = (min: number, ms: number) => new Date(Date.parse(at(min)) + ms).toISOString()
    // Stored a moment after the turn's end; two in the third's time; the fourth's turn filed none.
    const when = { dug: later(1, 38), 'seeds are': later(2, 560), watered: later(3, 60), raked: later(3, 90) }
    await asOlder(NODE, id, (t) => {
      for (const w of t.turnWrites!) { delete w.replies; delete w.beside }
      for (const r of t.messages.flatMap((m) => m.replies ?? [])) { delete r.write; r.filedAt = r.at = Object.entries(when).find(([w]) => String(r.text).includes(w))![1] }
    })
    const rows = await read(['msg-1', 1, 'The bean bed is dug.', id], ['msg-2', 2, 'The bean seeds are in.', id], ['msg-3', 3, 'The bed is watered.', id], ['msg-4', 4, 'The bed is raked.', id]), t = await get(id)
    const idOf = async (w: string) => (await saying(id, w)).id
    expect(rows.map((r) => cardOn(r, id, t).of)).toEqual([await idOf('dug'), await idOf('seeds are'), undefined, undefined])
    expect(filedOn(cardThreadsOf(rows[2] as never), id).beside, 'nothing says which of two').toEqual([await idOf('watered'), await idOf('raked')])
    expect(rows.map((r) => cardOn(r, id, t).foot === 'read'), 'none reads as read').toEqual([false, false, false, false])
  })

  it('words that stand again under their question: the copy that leaves gives it its id', async () => {
    const id = await ask('Which bed gets the beans?')
    await says(id, 'msg-1', 1, { state: 'answered', reply: 'The long bed gets the beans.' })
    const t = structuredClone(await get(id)) as OrgThread, on = t.messages.find((m) => (m as { replies?: ThreadReply[] }).replies?.length) as unknown as { replies: ThreadReply[] }, r = on.replies[0]!
    Object.assign(r, { stoodUnder: 'ask-1', acted: { at: at(2), how: 'legacy' } })
    on.replies.push({ ...r, id: 'rp-asks', name: 'A2', kind: 'ask', ask: 'Which bed?', askId: 'ask-1', text: 'Which bed?', stoodUnder: undefined, acted: undefined } as never)
    const e = new Edit(t)
    standAgain(e, 'ask-1', 'The long bed gets the beans. The short one gets peas.')
    expect(replies(e.t).map((x) => [x.id, x.tookIds])).toEqual([['rp-asks', [r.id]]])
  })

  it('a report\'s words under a question the card asks itself again: their message leaves, its id stays with the question', async () => {
    const id = await ask('Which bed gets the beans?')
    await says(id, 'msg-1', 1, { state: 'answered', reply: 'I look at the beds.' })
    const t = { ...structuredClone(await get(id)), state: 'needs', askId: 'ask-1', ask: 'Which bed?', reply: 'Which bed?' } as OrgThread, on = t.messages.find((m) => (m as { replies?: ThreadReply[] }).replies?.length) as unknown as { replies: ThreadReply[] }, r = on.replies[0]!
    on.replies.push({ ...r, id: 'rp-asks', name: 'A2', kind: 'ask', from: 'ask', ask: 'Which bed?', askId: 'ask-1', text: 'Which bed?' }, { ...r, id: 'rp-tells', name: 'A3', kind: 'update', text: 'The long bed is dry.', explains: 'ask-1' })
    const its = replies(sayUnderQuestion(t, 'The short bed is dry as well.', at(3), at(3)))
    expect(its.map((x) => [x.id, x.tookIds])).toEqual([[r.id, undefined], ['rp-asks', ['rp-tells']]])
  })

  // The chat then said of the first card what he did on the second.
  it('two turns the history reads as one, no line of his between them: each reply has what its own end filed', async () => {
    const id = await ask('How far is the bean bed?')
    await says(id, 'msg-1', 1, { state: 'answered', reply: 'The bean bed is dug.' })
    await says(id, 'msg-2', 5, { state: 'answered', reply: 'The bean seeds are in.' })
    const line = `<walnut-card thread="${id}" state="answered"/>`, [one, two] = [(await saying(id, 'is dug')).id, (await saying(id, 'seeds are in')).id]
    expect(one).not.toBe(two)
    const rows = [
      { role: 'user', text: 'How far is the bean bed?', timestamp: at(0.5) },
      { role: 'assistant', text: 'I look.', timestamp: at(0.7), msgId: 'msg-0', hidden: line },
      { role: 'assistant', text: 'The bean bed is dug.', timestamp: at(1), msgId: 'msg-1', hidden: line },
      { role: 'assistant', text: 'Now the seeds.', timestamp: at(4), msgId: 'msg-1b', hidden: line },
      { role: 'assistant', text: 'The bean seeds are in.', timestamp: at(5), msgId: 'msg-2', hidden: line },
    ] as ReplyRow[]
    const read = await withReplyThreads(rows, { chat: NODE, sid: SID, turnThreads: true, fromStart: true })
    expect(read.map((r) => [...(r.within ?? []), ...(r.wrote ?? [])].map((e) => e.replies))).toEqual([[], [[one]], [[one]], [[two]], [[two]]])
  })

  it.each(['named no reply', 'the thread keeps no more, for the newer turns on it'])('a row whose mark %s has the reply stored with its row', async (what) => {
    const id = await ask(`Who waters the beans, ${what}?`), gone = what !== 'named no reply'
    await says(id, 'msg-1', 1, { state: 'answered', reply: 'The timer waters the beans.' })
    const its = (await saying(id, 'The timer')).id
    await store.rewriteThreads(NODE, (is) => {
      const file = structuredClone(is) as { threads: Array<{ id: string; turnWrites?: Array<{ replies?: string[] }> }> }, t = file.threads.find((x) => x.id === id)!
      if (gone) delete t.turnWrites
      else for (const w of t.turnWrites!) delete w.replies
      return { file: file as never, ids: new Set([id]) }
    })
    expect(await markOf(id, 'msg-1')).not.toEqual(expect.objectContaining({ replies: expect.anything() }))
    const [row] = await read(['msg-1', 1, 'The timer waters the beans.', id])
    // One pushed out gets no line back under its reply: its card alone finds it.
    expect(row!.wrote?.map((e) => [e.id, e.replies])).toEqual(gone ? undefined : [[id, [its]]])
    expect(cardOn(row!, id, await get(id))).toMatchObject({ foot: 'ack', of: its })
  })
})

describe('the ids by themselves', () => {
  it('two marks of one turn as one: what it filed on the merged thread stays that thread\'s, once, through a second merge and a stored read', () => {
    const w = { sid: SID, at: at(1), row: 'msg-1' }, into = [{ ...w, replies: ['rp-one'] }], from = [{ ...w, replies: ['rp-two'], of: [{ thread: 'th-older', replies: ['rp-old'] }] }]
    const both = [{ ...w, replies: ['rp-one'], of: [{ thread: 'th-older', replies: ['rp-old'] }, { thread: 'th-from', replies: ['rp-two'] }] }]
    expect(mergedTurnWrites(into, from, 'th-from')).toEqual(both)
    expect(mergedTurnWrites(both, from, 'th-from')).toEqual(both)
    expect(normalizeTurnWrites([{ ...both[0], of: [...both[0]!.of, { replies: ['rp-x'] }, 'th-y'] }])).toEqual(both)
  })
  it('a line that repeats what its card says names that message; a line with no words names none', () => {
    const same = [{ id: 'th-a', why: 'same' }] as never
    expect(saidAgain(same, [{ thread: 'th-a', part: 'The bean bed is dug.' }])).toEqual(['th-a'])
    expect(saidAgain(same, [{ thread: 'th-a', part: ' \n' }, { thread: 'th-b', part: 'The peas.' }])).toEqual([])
  })
  it('the switch of the chat\'s cards says which two others they find their message by', () => {
    const of = (id: string) => EXPERIMENTAL_FEATURES.find((f) => f.id === id)!
    for (const id of ['reply_thread_line', 'reply_turn_threads']) expect(of('threads_chat_cards').description).toContain(`"${of(id).name}"`)
  })
  it('a reply that takes the place of another is found by both ids, and by those the other had taken', () => {
    expect(withIdsOf({ id: 'rp-stays' }, [{ id: 'rp-gone', tookIds: ['rp-older'] }, { id: 'rp-stays' }, { name: 'A1' }])).toEqual({ id: 'rp-stays', tookIds: ['rp-gone', 'rp-older'] })
    const none = { id: 'rp-stays' }
    expect(withIdsOf(none, [{ name: 'A1' }])).toBe(none)
  })
  it('two writes of one turn: each id once, its own words never beside them; a stored list keeps the well-formed ids', () => {
    expect(joinedIds({ beside: ['rp-one', 'rp-two'] }, { replies: ['rp-two', 'rp-two'] })).toEqual({ replies: ['rp-two'], beside: ['rp-one'] })
    expect(normalizeTurnWrites([{ sid: SID, at: at(1), replies: ['rp-one', 7, 'not one'], beside: 'rp-two' }])).toEqual([{ sid: SID, at: at(1), replies: ['rp-one'] }])
  })
})

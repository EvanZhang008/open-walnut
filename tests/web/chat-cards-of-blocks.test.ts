/**
 * A reply that says several things on one card draws a chat card for each stored reply, and each card finds its own by the ids the turn's end wrote down
 * (2026-12-26: three answers in one message were stored right, and the chat drew one card with all three texts that matched
 * none, "Not on the card"). The whole turn's end is run (reply-card.ts applyReplyCards); the cards are the chat's own
 * (card-chat-pieces.ts chatCards, chat-thread-card-model.ts partStandingOf), the thread read anew. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-cards-of-blocks'))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../src/core/org/threads-db.js'
import * as store from '../../src/core/org/threads-store.js'
import { chatCards } from '../../src/lib/card-chat-pieces.js'
import { partStandingOf, pressKey, rowPlacesOf, seenRowOf } from '../../web/src/components/sessions/chat-thread-card-model'

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
type Served = Parameters<typeof partStandingOf>[0]
type Reply = { id: string; text: string; kind: string }
let n = 0

beforeAll(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(true)
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  await refreshPromptInputs()
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const PUMP = 'The pump runs since noon.', FILTER = 'The filter was cleaned this morning.', SEAL = 'It takes the 40 mm seal.', ASK = 'One seal is left. Shall I order a spare?'
const LATEST = 'latest="Pond pump: looked at"', ASKS = `state="needs" ask="Order a spare seal?" options="Order it; Wait" kind="user_own" why="He asked to choose it himself" ${LATEST}`
const answer = (req: number) => `state="done" continues="#${req}" ${LATEST}`

describe('the chat cards of a reply of several blocks', () => {
  it.each<[string, Array<[string, string]>]>([
    ['three answers', [[PUMP, answer(1)], [FILTER, answer(2)], [SEAL, answer(3)]]],
    ['two answers, then a decision', [[PUMP, answer(2)], [SEAL, answer(3)], [ASK, ASKS]]],
    ['a decision, then two answers', [[ASK, ASKS], [PUMP, answer(2)], [SEAL, answer(3)]]],
  ])('%s: each is a card of its own, and finds its own reply', async (_what, blocks) => {
    const node = `writer-${++n}`
    let id = ''
    for (const [i, text] of ['Is the pond pump running?', 'And is the filter clean?', 'Which seal does it take?'].entries()) {
      const m = await store.fileThreadMessage(node, { text, via: 'chat', at: ago(5 - i) })
      if (id) await store.mergeThread(node, m.thread.id, id, `task:${node}`)
      else id = m.thread.id
    }
    const reply = blocks.map(([words, attrs]) => `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs}/>`).join('\n\n'), endedAt = ago(1)
    await applyReplyCards({ task: { id: node, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply, replies: [reply], endedAt, turn: { after: ago(10), upTo: endedAt } as never })
    closeThreadsDb()
    const t = (await store.readThreads(node)).threads.find((x) => x.id === id)!, served = { ...t, status5: status5Of(t as never, Date.now()) } as never as Served
    const replies = t.messages.flatMap((m) => ((m as { replies?: Reply[] }).replies ?? []))
    const cards = chatCards(reply)!.pieces.flatMap((p) => (p.kind === 'card' ? [p] : []))
    expect(cards.map((c) => c.text)).toEqual(blocks.map(([words]) => words))
    // What the turn's end wrote down of the replies it filed, as the row of the reply serves it (reply-thread-index.ts).
    const filed = t.turnWrites!.at(-1)!, row = { at: new Date(Date.parse(endedAt) - 1000).toISOString(), streaming: false, turnAt: endedAt, replies: filed.replies, beside: filed.beside }
    for (const c of cards) {
      const own = replies.find((r) => r.text === c.text)!, stands = partStandingOf(served, new Set(), Date.now(), { ...row, of: c.tag }, { closed: c.closed }, true)
      expect(own, c.text).toBeTruthy()
      expect(stands.foot, c.text).toBe(own.kind === 'ask' ? stands.foot : 'ack')
      expect(stands.of, c.text).toBe(own.id)
      if (own.kind !== 'ask') expect(stands.answer?.replies?.map((r) => r.id), c.text).toEqual([own.id])
    }
    // Each has marks of its own, so a press on one greys that one; the decision's choices stand on the card that asks it.
    const places = rowPlacesOf(cards), at = cards.map((c) => places.get(c)!)
    expect(new Set(at.map((x) => pressKey(id, endedAt, x.nth))).size).toBe(cards.length)
    expect(new Set(at.map((x) => seenRowOf('msg-1', endedAt, x.nth))).size).toBe(cards.length)
    const asks = cards.filter((_c, i) => !at[i]!.headElsewhere).map((c) => c.text)
    expect(asks).toEqual([blocks.some(([words]) => words === ASK) ? ASK : SEAL])
  })

  it('one card of a thread in a reply keeps the marks it had: its row alone', () => {
    const [card] = chatCards(`<walnut-card open="th-00000000ef01"/>\n${PUMP}\n<walnut-card thread="th-00000000ef01" state="done"/>`)!.pieces
    expect(rowPlacesOf([card!]).get(card!)).toEqual({ nth: 0, headElsewhere: false, later: [] })
    expect([pressKey('th-1', 'at-1'), seenRowOf('msg-1', 'at-1', 0), seenRowOf(undefined, 'at-1', 0)]).toEqual(['th-1\nat-1', 'msg-1', 'at:at-1'])
  })
})

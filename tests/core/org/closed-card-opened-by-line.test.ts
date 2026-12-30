/**
 * He writes in the chat, and the agent answers with a line for a card that is closed: his line is on that card before the
 * words are filed, so they stand under it (2026-12-27: the card opened with the new words under his old line, and the line he
 * had just written read "No reply yet" for ever). On both stores. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-closed-card-opened'))
/** His chat lines as the transcript has them, and what happens while it is read. */
const transcript = vi.hoisted(() => ({ said: [] as Array<{ at: string; text: string }>, during: async () => {} }))
vi.mock('../../../src/core/org/thread-elsewhere.js', async (real) => ({ ...(await real<object>()), hisChatSince: async () => { await transcript.during(); return transcript.said } }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { resetCache } from '../../../src/core/session-message-queue.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { chatLinesBack } from '../../../src/core/org/thread-chat-back.js'
import { chatKeyOf, noteChatKept } from '../../../src/core/org/thread-chat-kept.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { setLineWordsCurrent } from '../../../src/core/org/thread-words-over.js'
import * as store from '../../../src/core/org/threads-store.js'

const START = Date.now(), ago = (min: number) => new Date(START - min * 60_000).toISOString()
const CARD = 'th-00000000ce01', CHAT = 'th-00000000ce02', OLD = 'tm-0000000ce001', NEW = 'tm-0000000ce002', SAID = 'The gate is painted.'
let n = 0

afterAll(async () => { setLineWordsCurrent(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_store, db) => {
  let node = ''
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    _resetThreadsBackendForTesting(db); _forgetNumberMarks(); resetHeldCards(); resetCache()
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setLineWordsCurrent(true)
    node = `gate-${++n}`
  })
  const read = async () => (await store.readThreads(node)).threads

  /** A card with one answered line of his, closed as `closed` says, and the line he then wrote in the chat. */
  const put = async (closed: object | null, how: { card?: object; more?: object[] } = {}) => {
    const card = { id: CARD, title: 'Gate', titled: true, state: 'answered', createdAt: ago(90), updatedAt: ago(20), reply: SAID, replyAt: ago(29), ...(closed ? { closed: { at: ago(20), ...closed } } : {}), messages: [
      { id: OLD, at: ago(30), text: 'Paint the gate.', via: 'chat', sid: `sid-${node}`, readsNothing: true, req: 1, round: 'A', answer: { text: SAID, at: ago(29) }, replies: [{ id: 'rp-0000000ce001', name: 'A1', at: ago(29), filedAt: ago(29), kind: 'answer', text: SAID, from: 'answer', placed: true, acted: { how: 'ack', at: ago(25) } }] },
    ], ...how.card }
    const chat = { id: CHAT, title: 'And the hinge?', state: 'working', createdAt: ago(3), updatedAt: ago(3), forNow: ago(3), chatOnly: ago(3), messages: [{ id: NEW, at: ago(3), text: 'And the hinge?', via: 'chat', sid: `sid-${node}`, readsNothing: true, req: 2, round: 'A' }] }
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [card, chat, ...(how.more ?? [])] }))
    expect(await read()).toHaveLength(2 + (how.more?.length ?? 0))
  }
  const says = async (words: string, attrs: string, also = '') => {
    const sid = `sid-${node}`, reply = `<walnut-card open="${CARD}"/>\n${words}\n<walnut-card thread="${CARD}" ${attrs}/>${also}`, turn = { sid, after: ago(4), upTo: ago(1) }
    await applyReplyCards({ task: { id: node, title: 'Gate', threads_on: true } as never, sessionId: sid, reply, replies: [reply], endedAt: ago(1), turn: turn as never, forNow: { taskId: node, sessionId: sid, reply, replies: [reply], stopRan: false, judge: true, turn } as never } as never)
  }
  /** Under each line of his on the card, what is kept there; and whether it is open. */
  const kept = async () => {
    const t = (await read()).find((x) => x.id === CARD)!
    return { open: !t.closed, said: t.messages.map((m) => [m.id, ((m as unknown as { replies?: Array<{ text: string }> }).replies ?? []).map((r) => r.text)]), waits: status5Of(t as never, Date.now()).unanswered ?? [] }
  }

  it.each([
    ['an open card', null],
    ['one the agent closed', { how: 'acked', by: 'task' }],
    ['one Walnut closed as settled', { how: 'acked', by: 'agent', settled: 'answered' }],
  ] as const)('%s: the words stand under the line he just wrote', async (_what, closed) => {
    await put(closed && { ...closed, ...(closed.by === 'task' ? { by: `task:${node}` } : {}) })
    await says('The hinge is oiled and swings well now.', 'state="wip"')
    expect(await kept()).toEqual({ open: true, said: [[OLD, [SAID]], [NEW, ['The hinge is oiled and swings well now.']]], waits: [] })
  })

  const CLOSED = () => ({ how: 'acked', by: `task:${node}` }), WORDS = 'The hinge is oiled and swings well now.'
  it('the same end read again changes nothing', async () => {
    await put(CLOSED()); await says(WORDS, 'state="answered"')
    const once = await kept()
    resetHeldCards(); await says(WORDS, 'state="answered"')
    expect(await kept()).toEqual(once)
    expect(once).toEqual({ open: true, said: [[OLD, [SAID]], [NEW, [WORDS]]], waits: [] })
  })

  it('a line that names his old Request has its words there, and the line he just wrote is on the card too and waits', async () => {
    await put(CLOSED())
    await says(WORDS, 'state="answered" continues="#1"')
    expect(await kept()).toEqual({ open: true, said: [[OLD, [SAID, WORDS]], [NEW, []]], waits: [NEW] })
    expect((await read()).filter((t) => t.messages.some((m) => m.id === NEW)).map((t) => t.id)).toEqual([CARD])
  })

  it('a decision the line asks stands under the line he just wrote', async () => {
    await put(CLOSED())
    await says('Shall I paint the hinge too?', 'state="needs" ask="Shall I paint the hinge too?" options="Paint it; Leave it" kind="user_own" why="It is his gate"')
    expect(await kept()).toMatchObject({ open: true, said: [[OLD, [SAID]], [NEW, ['Shall I paint the hinge too?']]] })
  })

  /** Another card of the agent's, and a line for it in the same reply. */
  const SHED = 'th-00000000ce03', shed = () => ({ id: SHED, title: 'Shed', titled: true, state: 'working', createdAt: ago(80), updatedAt: ago(60), messages: [{ id: 'tm-0000000ce003', at: ago(60), text: 'Put the shed roof on.', via: 'chat', sid: `sid-${node}`, readsNothing: true, req: 3, round: 'A' }] })
  const ROOF = `\n\n<walnut-card open="${SHED}"/>\nThe shed roof is on.\n<walnut-card thread="${SHED}" state="answered"/>`
  const shedSaid = async () => (await read()).find((x) => x.id === SHED)!.messages.map((m) => ((m as unknown as { replies?: Array<{ text: string }> }).replies ?? []).map((r) => r.text))

  it('lines for two cards: his line goes on neither, and the closed one ends as its own line leaves it', async () => {
    await put(CLOSED(), { more: [shed()] })
    await says(WORDS, 'state="wip"', ROOF)
    expect(await kept()).toMatchObject({ open: true, said: [[OLD, [SAID, WORDS]]] })
    expect((await read()).find((x) => x.id === CARD)!.state).toBe('answered')
    expect(await shedSaid()).toEqual([['The shed roof is on.']])
  })

  it('a line that names the line he just wrote by number: the words stand under it, on the opened card', async () => {
    await put(CLOSED())
    await says(WORDS, 'state="answered" continues="#2"')
    expect(await kept()).toEqual({ open: true, said: [[OLD, [SAID]], [NEW, [WORDS]]], waits: [] })
  })

  it('lines for two cards, the closed one naming the line he just wrote: it goes there, and the words stand under it', async () => {
    await put(CLOSED(), { more: [shed()] })
    await says(WORDS, 'state="answered" continues="#2"', ROOF)
    expect(await kept()).toEqual({ open: true, said: [[OLD, [SAID]], [NEW, [WORDS]]], waits: [] })
    expect(await shedSaid()).toEqual([['The shed roof is on.']])
  })

  it('a card closed while its question waited: every line of the turn is written', async () => {
    await put(CLOSED(), { more: [shed()], card: { state: 'needs', needsAt: ago(22), ask: 'Red or green?', options: [{ id: 'o1', label: 'Red' }, { id: 'o2', label: 'Green' }] } })
    await says(WORDS, 'state="answered"', ROOF)
    expect((await kept()).said.flatMap(([, r]) => r)).toContain(WORDS)
    expect(await shedSaid()).toEqual([['The shed roof is on.']])
  })

  it('a card closed while its question waited, its line alone: the words stand under the line he just wrote, and the old question is not asked again', async () => {
    await put(CLOSED(), { card: { state: 'needs', needsAt: ago(22), ask: 'Red or green?', options: [{ id: 'o1', label: 'Red' }, { id: 'o2', label: 'Green' }] } })
    await says(WORDS, 'state="answered"')
    expect(await kept()).toEqual({ open: true, said: [[OLD, [SAID]], [NEW, [WORDS]]], waits: [] })
    const card = (await read()).find((x) => x.id === CARD)!
    expect(waitingOnCard(card)).toEqual([])
    expect(card.openedAgain?.was).toMatchObject(CLOSED())
  })

  it('a line that only tells how the work goes opens nothing, and takes no line of his', async () => {
    await put(CLOSED())
    await says('Oiling the hinge now.', 'state="wip" needs="nothing"')
    expect(await kept()).toMatchObject({ open: false, said: [[OLD, [SAID]]] })
  })

  it('a line with nothing new leaves the card closed, and his line in the chat', async () => {
    await put({ how: 'acked', by: `task:${node}` })
    await says(SAID, 'state="answered"')
    expect(await kept()).toEqual({ open: false, said: [[OLD, [SAID]]], waits: [] })
  })

  it('a card he closed himself stays closed', async () => {
    await put({ how: 'acked', by: 'human' })
    await says('The hinge is oiled and swings well now.', 'state="wip"')
    expect(await kept()).toMatchObject({ open: false, said: [[OLD, [SAID]]] })
  })

  /** His line of an earlier turn, kept as chat only, and the turn's line that asks him and names it by number. */
  const byNumber = async (during: () => Promise<void> = async () => {}) => {
    const sid = `sid-${node}`, EARLY = 'Which hinge fits?'
    await put(CLOSED())
    await noteChatKept(node, [{ id: 'tm-0000000ce009', at: ago(10), key: chatKeyOf(EARLY), req: 9, sid }])
    Object.assign(transcript, { said: [{ at: ago(9), text: EARLY }], during })
    await chatLinesBack(node, sid, await store.readThreads(node), [{ cards: [{ thread: CARD, state: 'needs', ask: 'Brass or steel?', continues: [9] }] as never }])
    const card = (await read()).find((x) => x.id === CARD)!
    return { closed: card.closed?.by, his: card.messages.map((m) => m.text) }
  }

  it('his line of an earlier turn goes on the closed card a decision for it is asked on, and the card is open', async () => {
    expect(await byNumber()).toEqual({ closed: undefined, his: ['Paint the gate.', 'Which hinge fits?'] })
  })

  it('he closes the card himself while his earlier lines are read: it stays closed, and takes nothing', async () => {
    const closes = async () => { await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === CARD ? { ...t, closed: { how: 'acked' as const, at: ago(0), by: 'human' } } : t)) }, out: undefined })) }
    expect(await byNumber(closes)).toEqual({ closed: 'human', his: ['Paint the gate.'] })
  })
})

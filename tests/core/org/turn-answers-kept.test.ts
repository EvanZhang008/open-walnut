/**
 * No answer of the agent's is lost (2026-12-26): whatever a turn says on a card, each of its answers is stored once, under
 * the Request its line names, else under his newest question the turn could read, whether he wrote again while it ran or
 * after it, and whether an earlier turn had answered some of his Requests. One with no name was stored nowhere, and nobody
 * was told, once he wrote after the turn's end and an earlier Request had its answer. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { choiceOptions } from '../../helpers/choice-card.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answers-kept'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { enqueueMessage } from '../../../src/core/session-message-queue.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import * as store from '../../../src/core/org/threads-store.js'

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const PUMP = 'The pump runs since noon.', FILTER = 'The filter was cleaned this morning.', EARLIER = 'Looked at it last week.'
let n = 0

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

type Line = { words: string; attrs: string; to?: number }
type Kept = OrgThread & { messages: Array<{ id: string; req?: number; replies?: Array<{ text: string; kind: string; noAnswer?: true }> }> }
const line = (id: string, l: Line) => `<walnut-card open="${id}"/>\n${l.words}\n<walnut-card thread="${id}" ${l.attrs} latest="Pond pump: looked at"/>`

/** What the turn says, and the Request each words are for (none named: his newest question the turn could read). */
const SAYS: Record<string, Line[]> = {
  'one with no name': [{ words: PUMP, attrs: 'state="done"' }],
  'one update with no name': [{ words: PUMP, attrs: 'state="update"' }],
  'one that names #1': [{ words: PUMP, attrs: 'state="done" continues="#1"', to: 1 }],
  'one that names #2': [{ words: PUMP, attrs: 'state="done" continues="#2"', to: 2 }],
  'one that names a number that is none': [{ words: PUMP, attrs: 'state="done" continues="#9"' }],
  'one that names #1, then one with no name': [{ words: PUMP, attrs: 'state="done" continues="#1"', to: 1 }, { words: FILTER, attrs: 'state="done"' }],
  'one with no name, then one that names #2': [{ words: FILTER, attrs: 'state="done"' }, { words: PUMP, attrs: 'state="done" continues="#2"', to: 2 }],
  'one that names #1, one that names #2': [{ words: PUMP, attrs: 'state="done" continues="#1"', to: 1 }, { words: FILTER, attrs: 'state="done" continues="#2"', to: 2 }],
}
/** When he writes once more, on the card: `req`, its Request; `at`, minutes before now. */
const WRITES: Record<string, { req: number; at: number; more?: Record<string, unknown>; then?: { req: number; at: number } } | null> = {
  'nothing more': null,
  'a new question the turn read': { req: 4, at: 3 },
  'a new question while the turn ran, not read': { req: 4, at: 3, more: { delivery: { state: 'pending' } } },
  'a new question after the turn': { req: 4, at: 0 },
  'one more line of his newest after the turn': { req: 3, at: 0 },
  'a word on #3 with no number of its own after the turn': { req: 3, at: 0, more: { req: undefined, reactsTo: { req: 3 } } },
  'a new question the turn read, and another after it': { req: 4, at: 3, then: { req: 5, at: 0 } },
}
/** The Requests an earlier turn answered. */
const HAD: Record<string, number[]> = { 'none answered before': [], '#1 answered before': [1], '#2 answered before': [2], 'his newest answered before': [3], 'all answered before': [1, 2, 3] }

const cases = Object.keys(SAYS).flatMap((says) => Object.keys(WRITES).flatMap((writes) => Object.keys(HAD).map((had) => [says, writes, had] as const)))

const WHOSE = [['the writer\'s own card', true], ['a card another task holds', false]] as const

async function fresh(): Promise<void> {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(false)
  _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  await refreshPromptInputs()
}

interface Card { writer: string; holder: string; id: string }
/** A card with three questions of his, asked an hour ago: #1, #2 and #3. */
async function card(own: boolean): Promise<Card> {
  const writer = `writer-${++n}`, holder = own ? writer : `holder-${n}`
  let id = ''
  for (const [i, text] of ['Is the pond pump running?', 'And is the filter clean?', 'Which seal does it take?'].entries()) {
    const m = await store.fileThreadMessage(holder, { text, via: 'chat', at: ago(60 - i * 10) })
    if (id) await store.mergeThread(holder, m.thread.id, id, `task:${holder}`, { record: false })
    else id = m.thread.id
  }
  return { writer, holder, id }
}
/** A turn of the writer ends with these lines on the card; what it is told. */
async function end(c: Card, lines: Line[], endedAt: string, after: string, blocks = false): Promise<string> {
  const texts = lines.map((l) => line(c.id, l)), said = blocks ? [texts.join('\n\n')] : texts
  const res = await applyReplyCards({ task: { id: c.writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: said.at(-1)!, replies: said, endedAt, turn: { after, upTo: endedAt } as never })
  return JSON.stringify([...res.refused, ...res.notes])
}
/** The card as stored. It names the message its last words are, also where the turn's end had stored that message before the line's own write. */
const kept = async (c: Card): Promise<Kept> => {
  const t = (await store.readThreads(c.holder)).threads.find((x) => x.id === c.id)!, its = t.messages.flatMap((m) => validReplies((m as { replies?: unknown }).replies) as Array<{ id?: string; text: string }>)
  if (t.reply) expect(its.find((r) => r.id === t.last)?.text).toContain(t.reply.replace(/\u2026$/, ''))
  return t as Kept
}
/** The Requests whose replies say `words`. */
const under = (t: Kept, words: string) => t.messages.flatMap((m) => (m.replies ?? []).filter((r) => r.text.includes(words)).map(() => m.req))

/** His message `req` on the card, as it is stored. */
const his = (req: number, at: string, more: Record<string, unknown> = {}) => ({ id: `tm-his-${req}`, text: `Does seal ${req} need grease?`, at, via: 'chat', req, round: 'ABCDEFG'[req - 1], ...more })
async function writes(c: Card, ...messages: ReturnType<typeof his>[]): Promise<void> {
  await store.writeThreadsFor(c.holder, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => (t.id !== c.id ? t : { ...t, messages: [...t.messages, ...messages as never[]] })) } }))
}

describe.each(WHOSE)('every answer is under a Request, or told: %s', (_whose, own) => {
  describe.each([['a message each', false], ['blocks of one message', true]] as const)('%s', (_how, blocks) => {
    beforeEach(fresh)

    it.each(cases.filter(([says]) => !blocks || SAYS[says]!.length > 1))('%s; he writes %s; %s', async (says, more, had) => {
      const c = await card(own)
      for (const req of HAD[had]!) await end(c, [{ words: `${EARLIER} (${req})`, attrs: `state="done" continues="#${req}"` }], ago(12 - req), ago(13 - req))
      const w = WRITES[more]
      if (w) await writes(c, ...[w, ...(w.then ? [w.then] : [])].map((x) => his(x.req, ago(x.at), { id: `tm-at-${x.at}`, ...w.more })))
      if (w?.more?.delivery) await enqueueMessage(`sid-${n}`, composeHinted(`Does seal ${w.req} need grease?`, { before: [renderHintBlock('threads', `filed under thread ${c.id} "Pond"`)], after: [] }), { sentBy: 'person' })
      const lines = SAYS[says]!, told = await end(c, lines, ago(1), ago(6), blocks), t = await kept(c)
      const newest = more.startsWith('a new question the turn read') ? 4 : 3
      expect(lines.map((l) => [l.words, under(t, l.words)]), told).toEqual(lines.map((l) => [l.words, [l.to ?? newest]]))
      expect(t.messages.find((m) => m.id === 'tm-at-0')?.replies ?? []).toEqual([])
      if (says.includes('is none')) expect(told.split('#9').length, told).toBeGreaterThan(1)
    })
  })
})

/**
 * Two questions wait, #4 on the answer to #1 and #5 on the answer to #2: words that name neither answer none, and the agent
 * is told to say them on a line that names each. 2026-12-26: the very same words said again so wrote nothing, and nothing was said back.
 */
describe.each(WHOSE)('words that name none of two that wait, said again with the one they answer: %s', (_whose, own) => {
  beforeEach(fresh)

  const LONG = `${PUMP} It pulls four amps and the flow is steady at both outlets.`
  const LATER = { 'he writes nothing more': [], 'he wrote after the first turn': [2], 'he wrote after each turn': [2, 0] } as const
  it.each(Object.keys(LATER).flatMap((later) => [[PUMP, later], [LONG, later]] as const))('"%s"; %s', async (words, later) => {
    const c = await card(own)
    await end(c, [{ words: EARLIER, attrs: 'state="done" continues="#1 #2 #3"' }], ago(28), ago(29))
    const before = await kept(c), on = (req: number) => ({ re: before.messages.find((m) => m.req === req)!.id, ownAnswer: true })
    await writes(c, his(4, ago(20), on(1)), his(5, ago(19), on(2)))
    const stands = async () => (await kept(c)).messages.flatMap((m) => (m.replies ?? []).filter((r) => r.text === words).map((r) => [m.req, !!r.noAnswer]))
    const [first, second] = LATER[later as keyof typeof LATER]
    if (first !== undefined) await writes(c, his(6, ago(first), on(3)))
    // On another task's card a line answers his newest question, and the other is told of; once he wrote after, as on its own.
    const none = own || first !== undefined
    expect(await end(c, [{ words, attrs: 'state="done"' }], ago(4), ago(6))).toContain(none ? '#4 (tm-his-4), #5 (tm-his-5) wait for an answer; these words name none, so they answer none' : 'these words went to #5; #4 (tm-his-4) waits for an answer')
    expect(await stands()).toEqual([[5, none]])
    if (second !== undefined) await writes(c, his(7, ago(second), on(3)))
    const told = await end(c, [{ words, attrs: 'state="done" continues="#4"' }], ago(1), ago(4))
    // Short words answer many things: those that answer #5 stay its answer.
    expect(await stands(), told).toEqual(none || words === LONG ? [[4, false]] : [[4, false], [5, false]])
  })
})

/**
 * The same words are an answer of their own under each Request a line names them for: an answer named for one never leaves it,
 * and the second is not taken for a line that says nothing new.
 */
describe.each(WHOSE)('the same words, each time with the Request they answer: %s', (_whose, own) => {
  beforeEach(fresh)
  const LONG = 'Both are fine: I looked at them this morning and nothing needs doing before spring.'
  const done = (words: string, req: number): Line => ({ words, attrs: `state="done" continues="#${req}"` })

  it.each([['Done.'], [PUMP], [LONG]])('"%s" for #1, then for #2, then for #1 again: one under each', async (words) => {
    const c = await card(own)
    await end(c, [done(words, 1)], ago(5), ago(6))
    const told = await end(c, [done(words, 2)], ago(3), ago(5))
    expect(under(await kept(c), words), told).toEqual([1, 2])
    await end(c, [done(words, 1)], ago(1), ago(3))
    expect(under(await kept(c), words)).toEqual([1, 2])
  })

  it.each([['Done.'], [LONG]])('"%s" for #1 and for #2 in one reply', async (words) => {
    const c = await card(own), told = await end(c, [done(words, 1), done(words, 2)], ago(1), ago(6)), t = await kept(c)
    const on = t.messages.flatMap((m) => (m.replies ?? []).filter((r) => r.text === words).flatMap((r) => [m.req!, ...((r as { for?: number[] }).for ?? [])]))
    expect([...new Set(on)].sort(), told).toEqual([1, 2])
  })

  it.each([['named first', true, true], ['named last', false, true], ['named first, he writes nothing', true, false], ['named last, he writes nothing', false, false]])('an answer named for #1 beside one with no name: only the one with no name moves; %s', async (_order, first, late) => {
    const c = await card(own), OTHER = 'The seal is the small round one, and two of them lie in the shed drawer.', plain: Line = { words: OTHER, attrs: 'state="done"' }
    if (late) await writes(c, his(4, ago(3)))
    await end(c, first ? [done(LONG, 1), plain] : [plain, done(LONG, 1)], ago(4), ago(6))
    expect([under(await kept(c), LONG), under(await kept(c), OTHER)]).toEqual([[1], [3]])
    const marks = (await kept(c)).messages.flatMap((m) => (m.replies ?? []).map((r) => [r.text, !!(r as { byName?: true }).byName]))
    // The mark stands beside "told that another waits": where nothing was told, neither has one.
    expect(marks.filter(([, named]) => named).map(([words]) => words)).not.toContain(OTHER)
    const told = await end(c, [done(LONG, 2), done(OTHER, 2)], ago(1), ago(4))
    expect(under(await kept(c), LONG), told).toEqual([1, 2])
    expect(under(await kept(c), OTHER), told).toContain(2)
  })

  it('an answer longer than a card keeps is stored once, cut', async () => {
    const c = await card(own), words = `${'The pump runs and the flow is steady. '.repeat(900)}`.trim()
    await end(c, [done(words, 2)], ago(3), ago(6))
    await end(c, [done(words, 2)], ago(1), ago(3))
    expect((await kept(c)).messages.map((m) => m.replies?.length ?? 0)).toEqual([0, 1, 0])
  })

  it('his only message came after the turn: the agent is told its words are not on the card', async () => {
    const holder = own ? `writer-${++n}` : `holder-${++n}`, m = await store.fileThreadMessage(holder, { text: 'Is the pond pump running?', via: 'chat', at: ago(0) })
    const c = { writer: `writer-${n}`, holder, id: m.thread.id }, told = await end(c, [{ words: PUMP, attrs: 'state="done"' }], ago(1), ago(6))
    expect(under(await kept(c), PUMP).length || told.includes('these words are not kept on the card'), told).toBeTruthy()
  })
})

/** His decision asked by the turn's own thread_update stays up, and the words of the turn's line stand on the card beside it. */
describe('a decision the turn asked by thread_update, then a line with other words', () => {
  beforeEach(fresh)

  it.each([['named', ' continues="#1"', 1], ['with no name', '', 3]] as const)('%s: the words are under his question, the decision waits', async (_how, name, req) => {
    const c = await card(true)
    await store.patchThread(c.writer, c.id, { state: 'needs', ask: 'Which seal shall I order?', reply: 'Both seals fit the pump. Once you pick, I order that one.', options: choiceOptions('Rubber', 'Cork'), user_kind: 'user_own', user_kind_why: 'he asked to pick the seal of his own pump' } as never, `task:${c.writer}`)
    const res = await applyReplyCards({ task: { id: c.writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: line(c.id, { words: PUMP, attrs: `state="done"${name}` }), replies: [line(c.id, { words: PUMP, attrs: `state="done"${name}` })], endedAt: new Date().toISOString(), prevEndedAt: ago(5), turn: { after: ago(5), upTo: new Date().toISOString() } as never })
    const t = await kept(c)
    expect(under(t, PUMP), JSON.stringify(res)).toEqual([req])
    expect(t).toMatchObject({ state: 'needs', ask: 'Which seal shall I order?' })
  })

  it.each([['Done.'], [PUMP]])('"%s", said before for another question, is said for this one now', async (words) => {
    const c = await card(true)
    await end(c, [{ words, attrs: 'state="done" continues="#1"' }], ago(30), ago(31))
    await store.patchThread(c.writer, c.id, { state: 'needs', ask: 'Which seal shall I order?', reply: 'Both seals fit the pump. Once you pick, I order that one.', options: choiceOptions('Rubber', 'Cork'), user_kind: 'user_own', user_kind_why: 'he asked to pick the seal of his own pump' } as never, `task:${c.writer}`)
    const said = line(c.id, { words, attrs: 'state="done" continues="#3"' })
    const res = await applyReplyCards({ task: { id: c.writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${n}`, reply: said, replies: [said], endedAt: new Date().toISOString(), prevEndedAt: ago(5), turn: { after: ago(5), upTo: new Date().toISOString() } as never })
    expect(under(await kept(c), words), JSON.stringify(res)).toEqual([1, 3])
  })
})

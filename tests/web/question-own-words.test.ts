/**
 * What a waiting question's box says is that question's own message, never the newest thing the agent said on the card
 * (2026-12-26: the task's report had put a decision he had not made on a card a second time, and the box asked it with the
 * words of the plain reply written after it; core/org/thread-report-ask.ts withHeldAsk, choice-reads.ts anothersWords). Every
 * card draws its question by the two readings here: the Threads list, a card of a task below, the card above a chat. The
 * store's own write rule makes every thread. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { decisionBoxSeen } from '../../src/core/org/choice-reads.js'
import { setOneCard } from '../../src/core/org/one-card.js'
import { setEachMessageRead } from '../../src/core/org/reads-nothing.js'
import { setReplyTag } from '../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch.js'
import { withHeldAsk } from '../../src/core/org/thread-report-ask.js'
import { withRequests } from '../../src/core/org/thread-requests-write.js'
import { cardView } from '../../src/core/org/thread-view.js'
import type { ThreadsFile } from '../../src/core/org/threads-model.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { asAsked, boxesAsking } from '../../web/src/components/org/kept-question'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { storedOfHeld } from '../../web/src/components/org/thread-card-boxes-model'
import { heldDecisionOf } from '../../web/src/components/org/thread-decision-words'

const SWITCHES = [setAnswerBeforeAsk, setReplyIsCard, setReplyTag, setOneCard, (on: boolean) => setEachMessageRead(() => on)]
beforeAll(() => { for (const set of SWITCHES) set(true) })
afterAll(() => { for (const set of SWITCHES) set(false) })

type Loose = Record<string, any>
const at = (min: number) => new Date(Date.parse('2026-11-10T09:00:00.000Z') + min * 60_000).toISOString()
const NOW = Date.parse(at(600)), NONE: ReadonlySet<string> = new Set()
const Q = 'Larch or oak for the raised bed?', WHY = 'Larch is cheaper; oak lasts longer.', PICKS = ['Larch', 'Oak'], LATER = 'The path is swept.'
const options = PICKS.map((label) => ({ label }))

/** One write of the store: `next` over the thread, by the turn whose chat row is `row` (his own: none). */
function write(t: Loose, patch: Loose, min: number, row?: string): Loose {
  const file = (x: Loose) => ({ version: 1, taskId: 'bed', threads: [x] }) as unknown as ThreadsFile
  const next = { ...t, by: row ? 'task:bed' : 'human', updatedAt: at(min), ...patch }
  const r = withRequests(file(t), file(next), { node: 'bed', marks: { req: (t.messages ?? []).length + 1, thread: 2 }, at: at(min), ...(row ? { turn: { sid: 's-1', at: at(min), row } } : {}) } as never)
  return structuredClone(r.file.threads[0]) as Loose
}
const card = (id: string): Loose => write({ id, title: 'Raised bed', titled: true, state: 'new', by: 'human', createdAt: at(0), updatedAt: at(0), messages: [], tno: 1 },
  { messages: [{ id: `tm-${id.slice(3)}`, at: at(1), text: 'How is the bed?', via: 'chat' }] }, 1)
const ONE = 'th-000000000001', TWO = 'th-000000000002', ID = 'ask-kept01'
const plain = (t: Loose, min: number, text = LATER) => write(t, { state: 'answered', ask: undefined, askId: undefined, options: undefined, needsAt: undefined, reply: text, replyAt: at(min), reply_by: 'task:bed' }, min, `r-${min}`)
/** A card that keeps the decision asked on it, with a plain reply after it. */
const kept = () => plain(write(card(ONE), { state: 'needs', needsAt: at(5), ask: Q, askId: ID, options, reply: WHY, replyAt: at(5), reply_by: 'task:bed' }, 5, 'r-5'), 9)
/** The task's report asks `ask` and the threads as he is served them. */
const served = (threads: Loose[], id: string, ask = Q, picks = PICKS) => {
  const ask_options = picks.map((label) => ({ label }))
  const task = { id: 'bed', phase: 'NEED_ACTION', status: 'in_progress', threads_on: true, status_report: { state: 'needs', ask, ask_id: id, ask_options, at: at(10) }, user_status: { state: 'needs', source: 'session', ask, at: at(10), decision: { id, key: `${id}|` }, options: ask_options } }
  return withHeldAsk(task as never, threads as never) as Loose[]
}
const place = (t: Loose, id: string, ask = Q): Loose => ({ ...t, reportAsk: { id, at: at(10), ask, options: PICKS } })
/** What a card says of the decision it draws, and every text of its other boxes: as the list, a card below and the one above a chat build them. */
const drawn = (t: Loose) => {
  const held = t.heldAsk ? heldDecisionOf(t as OrgThread, t.heldAsk.ask, NONE) : null
  const stored = (held ? storedOfHeld(t as never, held.boxReply ?? null) : t) as OrgThread
  const asks = asAsked(t as OrgThread)
  const b = boxesAsking(stored, cardView(stored, NONE, { reply: true }), NONE, asks.state === 'needs' ? (held ? 'after' : true) : false, NOW)
  const texts = (bs: readonly { text?: string }[]) => bs.flatMap((x) => (x.text ? [x.text] : [])), r = requestBoxes(b as never, stored)
  return { request: { says: held?.detail ?? r.decision?.text, others: texts([...r.open, ...r.earlier]) }, ask: asks.state === 'needs' ? asks.ask : undefined, options: (asks.options ?? []).map((o) => o.label), says: held ? held.detail : b.decision?.text, others: texts([...b.open, ...b.earlier]) }
}
const OWN = { ask: Q, options: PICKS, says: WHY }

describe('a card that holds the decision both ways already: kept, and placed again by the report', () => {
  it.each([['the same id', ID], ['the same words, another id', 'ask-other1']])('%s, on its own card: asked once, in its own words, the later reply beside it', (_how, id) => {
    const [t] = served([place(kept(), id)], id)
    expect(t!.heldAsk).toBeUndefined()
    expect(drawn(t!)).toMatchObject(OWN)
    expect(drawn(t!).others).toContain(LATER)
  })
  it.each([['the same id', ID], ['the same words, another id', 'ask-other1']])('%s, on another card: that card asks nothing and keeps its own words', (_how, id) => {
    const [one, two] = served([kept(), place(plain(card(TWO), 9, 'Two rows are dug.'), id)], id)
    expect(drawn(one!)).toMatchObject(OWN)
    expect(two!.heldAsk).toBeUndefined()
    expect(drawn(two!).ask).toBeUndefined()
    expect(drawn(two!).others).toContain('Two rows are dug.')
  })
})

describe('a question with no message of its own on the card', () => {
  const ELSE = 'Pine or cedar for the lid?'
  it('another decision of the report, a plain reply since: the question and its choices alone, the reply in a box of its own', () => {
    const [t] = served([place(plain(plain(card(ONE), 9, 'Two rows are dug.'), 12), 'ask-lid001', ELSE)], 'ask-lid001', ELSE, ['Pine', 'Cedar'])
    expect(t!.heldAsk).toBeTruthy()
    expect(drawn(t!)).toMatchObject({ ask: ELSE, says: undefined })
    expect(drawn(t!).others.join('\n')).toContain(LATER)
  })
  /** The card waits, its own numbered message of the question gone (a card an older build put before him). */
  const bare = (replyMin: number, text: string): Loose => {
    const t = plain(card(ONE), 9, text)
    return { ...t, state: 'needs', needsAt: at(8), ask: Q, askId: ID, options, reply: text, replyAt: at(replyMin) }
  }
  it('its newest reply is a plain answer: not drawn as what he is asked, and his choice leaves it his to read', () => {
    const t = bare(9, LATER)
    expect(drawn(t)).toMatchObject({ ask: Q, options: PICKS, says: undefined })
    expect(drawn(t).others.join('\n')).toContain(LATER)
    expect(decisionBoxSeen(t as never, NONE)).toBeNull()
  })
  it('its newest reply asks the question itself: those are its words', () => {
    const both = `${WHY}\n\n${Q}`
    expect(drawn(bare(9, both)).says).toBe(both)
  })
})

/**
 * The question has a message of its own with a long explanation, and the agent said more on the card since (2026-12-26, a live
 * card: its box showed the title and two choices, the explanation was nowhere). `slot`: the later words are the card's newest.
 */
describe('a question with its own message, an update since: its explanation is in its box', () => {
  const LONG = 'Larch costs a third less and is in stock.\n\nOak lasts twice as long, and has to be ordered from the mill.'
  const NEWS = 'The mill is closed until Monday.'
  const asking = (t: Loose) => write(t, { state: 'needs', needsAt: at(5), ask: Q, askId: ID, options, reply: LONG, replyAt: at(5), reply_by: 'task:bed' }, 5, 'r-5')
  const later = (o: { kind: string; acted: boolean; told: boolean; opener?: boolean }): Loose => ({ name: 'A9', id: 'rp-0000000000c9', at: at(6), filedAt: at(6), kind: o.kind, from: 'summary', text: NEWS, placed: true, write: 'r-6', by: 'task:bed', ...(o.told ? { told: true } : {}), ...(o.acted ? { acted: { at: at(7), how: 'ack' } } : {}) })
  const WAITS: Record<string, (t: Loose) => { t: Loose; held?: boolean }> = {
    'in needs': (t) => ({ t: asking(t) }),
    'kept open': (t) => ({ t: { ...asking(t), state: 'answered', ask: undefined, options: undefined, needsAt: undefined, kept: true } }),
    'placed by the report': (t) => ({ t: { ...place(asking(t), ID), state: 'answered', ask: undefined, askId: undefined, options: undefined, needsAt: undefined }, held: true }),
  }
  const cases = Object.keys(WAITS).flatMap((waits) => ['answer', 'update'].flatMap((kind) => [true, false].flatMap((acted) => [true, false].flatMap((told) => [true, false].map((slot) => [waits, kind, acted ? 'handled' : 'not handled', told ? 'told' : 'whole', slot ? 'the newest words' : 'not the newest words', { kind, acted, told, slot }] as const)))))
  it.each(cases)('%s, %s, %s, %s, %s', (waits, _k, _a, _t, _s, o) => {
    const made = WAITS[waits]!(card(ONE)), open = !!made.t.kept
    delete made.t.kept
    const t: Loose = { ...made.t, messages: made.t.messages.map((m: Loose) => ({ ...m, replies: [...(m.replies ?? []).map((r: Loose) => (r.kind === 'ask' && open ? { ...r, undecided: true, keptOpen: at(6) } : r)), later(o)] })), ...(o.slot ? { reply: NEWS, replyAt: at(6) } : {}) }
    const [x] = made.held ? served([t], ID) : [t]
    expect(!!x!.heldAsk).toBe(!!made.held)
    const d = drawn(x!)
    expect(d.ask).toBe(Q)
    expect(d.says).toBe(LONG)
    expect(d.others).not.toContain(LONG)
    expect(d.request.says).toContain(LONG)
    expect(d.request.others).not.toContain(LONG)
  })
})

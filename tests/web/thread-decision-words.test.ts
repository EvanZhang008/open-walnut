/**
 * A decision's words on its card, each written once (web/src/components/org/thread-decision-words.ts):
 * the question unless the title is that very question, the description once above the choices (the
 * node's reply for the decision, whole, the ask's detail then not drawn), and nothing of the
 * decision under the answer field.
 *
 * Fails when the question line comes back under a title that is it, when a question worded otherwise than
 * the title is dropped, when the ask's detail is drawn beside a reply, when a thread's own reply (no
 * summary the task asked with) is left out, or when a follow-up's answer or an earlier update is
 * taken for the decision's words.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { askFormFrom } from '../../src/core/user-status'
import { heldDecisionOf, ownQuestionOf, saidBeforeHeld, wholeQuestion } from '../../web/src/components/org/thread-decision-words'
import { drawnOnNodeCard, headTldrOf, type Drawn } from '../../web/src/components/org/thread-tldr'
import type { OrgThread } from '../../web/src/api/org-threads'
import { named } from '../../src/core/org/which-message-name.js'

const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()

const FIRST = 'Should the compost go on the vegetable beds this week, or wait?'
const REWORDED = 'Spread the compost on the vegetable beds this week or wait?'
const MORE = 'The left bin has sat since August at 60 degrees; see notes/compost.md for the log.'
const REPLY = 'The compost in the left bin is ready: it sat since August and held 60 degrees for weeks (notes/compost.md has the log). Spreading this week feeds the beds before the frost; waiting keeps both bins full until March, and the new clippings have nowhere to go.'

const card = (extra: Partial<OrgThread> = {}): OrgThread => named({
  id: 'th-0a1b2c3d4e5f', title: REWORDED, state: 'needs', createdAt: at(90), updatedAt: at(5), replyAt: at(20), replyIs: 'reply',
  ask: REWORDED, reply: `${REWORDED}\n\n${MORE}\n\n${REPLY}`, reportAsk: { id: 'as-1', ask: FIRST, at: at(20) },
  heldAsk: { id: 'as-1', ask: REWORDED, more: MORE, reply: REPLY, was: 'pending' }, messages: [],
  ...extra,
} as unknown as OrgThread)

describe('what else a close left him', () => {
  // The line the task's status ends the question's detail with (src/core/action-needed.ts withLeftToo); the card holds that detail as `more`.
  const LINE = 'Also left for you when this task was closed: order the netting; oil the hinge'
  it.each([['under words of its own', MORE], ['alone under the question', undefined]])('%s: no word of the decision, so a card that keeps the question once he answered it does not say those things again', (_where, own) => {
    const held = { id: 'as-1', ask: REWORDED, more: own ? `${own}\n\n${LINE}` : LINE, was: 'pending' }
    expect(heldDecisionOf(card({ reply: `${REWORDED}\n\n${held.more}`, heldAsk: held } as never), REWORDED).detail).toBe(own)
  })
})

describe('the question, once', () => {
  it('is left out only under a title that is that very question', () => {
    expect(ownQuestionOf(card())).toBeUndefined()
    // The words the task first asked it in, a rewording, a subject of its own: each keeps the question he decides on.
    for (const title of [FIRST, 'Spread compost on the vegetable beds this week?', 'Compost bins']) {
      expect(ownQuestionOf(card({ title }))).toBe(REWORDED)
      expect(heldDecisionOf(card({ title }), REWORDED).questionInTitle).toBe(false)
    }
  })
  it('is asked whole under a title cut short', () => {
    const long = `Which of the bulbs go in the front bed by the gate, given ${'the shade of the hedge, '.repeat(6)}and the frost?`
    // The status item holds its head and, beside it, the question whole: the card asks the whole one.
    const form = askFormFrom(long, 'text', [], 'Why it matters.'), cut = form.summary
    expect(cut.endsWith('\u2026')).toBe(true)
    expect(form.full).toBe(long)
    expect(wholeQuestion({ summary: cut, form }, cut)).toBe(long)
    expect(heldDecisionOf(card({ title: cut }), long).questionInTitle).toBe(false)
    expect(ownQuestionOf(card({ title: cut, ask: long }))).toBe(long)
    // Nothing more is known of it than the title says: no second line.
    expect(heldDecisionOf(card({ title: cut }), cut).questionInTitle).toBe(true)
    expect(askFormFrom('Spread the compost?').full).toBeUndefined()
    expect(wholeQuestion(undefined, 'Spread the compost?')).toBe('Spread the compost?')
  })
})

describe('the description, once, above the choices: the node\'s reply', () => {
  it('the shape that drew the question three times: the question once (the title), the reply once, the ask\'s detail gone', () => {
    expect(heldDecisionOf(card(), REWORDED)).toEqual({ questionInTitle: true, detail: REPLY, summaryHere: true })
  })
  it('a detail the reply leaves out is not drawn either: the reply is the card', () => {
    const t = card({ heldAsk: { id: 'as-1', ask: REWORDED, more: 'The bins hold 400 litres in all.', reply: REPLY, was: 'pending' } } as Partial<OrgThread>)
    expect(heldDecisionOf(t, REWORDED).detail).toBe(REPLY)
  })
  it('a card of its own words, before the task asked: its reply, the ask\'s detail gone', () => {
    const W = '**Pick the label colour.** Each tray gets one.\n\n- Red\n- Blue\n\nSee notes/labels.md.'
    const t = card({ reply: W, replyAt: at(10), heldAsk: { id: 'as-1', ask: REWORDED, more: 'Red or blue labels for the seed trays.', reply: W, was: 'answered' } } as Partial<OrgThread>)
    expect(heldDecisionOf(t, REWORDED)).toMatchObject({ detail: W, summaryHere: true })
  })
  it('no reply at all: the ask\'s detail, as before', () => {
    const t = card({ reply: `${REWORDED}\n\n${MORE}`, heldAsk: { id: 'as-1', ask: REWORDED, more: MORE, was: 'pending' } } as Partial<OrgThread>)
    expect(heldDecisionOf(t, REWORDED)).toEqual({ questionInTitle: true, detail: MORE, summaryHere: false })
  })

  it('a summary that is a follow-up\'s answer stays in its box; the decision keeps the ask\'s detail', () => {
    const answer = 'Spread it on the tomato beds first, two inches deep, then water it in well.'
    const t = card({
      reply: `${REWORDED}\n\n${answer}`, replyAt: at(40),
      heldAsk: { id: 'as-1', ask: REWORDED, more: MORE, reply: answer, was: 'answered' },
      messages: [{ id: 'tm-0000000000y1', at: at(42), text: 'Which beds first?', readsNothing: true, answer: { text: answer, at: at(40), part: true } }],
    } as Partial<OrgThread>)
    expect(heldDecisionOf(t, REWORDED)).toEqual({ questionInTitle: true, detail: MORE, summaryHere: false, boxReply: answer })
  })
  it('an update written before an answer he had when the task asked stays its box; the decision keeps the ask\'s detail', () => {
    const t = card({
      replyAt: at(60), reply: `${REWORDED}\n\n${REPLY}`,
      messages: [{ id: 'tm-0000000000z1', at: at(30), text: 'Which beds first?', readsNothing: true, answer: { text: 'The tomato beds.', at: at(25), part: true } }],
    } as Partial<OrgThread>)
    expect(heldDecisionOf(t, REWORDED)).toMatchObject({ summaryHere: false, boxReply: REPLY, detail: MORE })
  })
  it('a one-line reply drawn beside the question (OrgThreads.tsx) is not the card\'s head line too', () => {
    const line = 'The soil came today.'
    const more = 'Oak lasts longer.', said = (n: number, minAgo: number, extra: object) => ({ name: `A${n}`, id: `rp-00000000000${n}`, at: at(minAgo), filedAt: at(minAgo), from: 'summary', ...extra })
    const t = card({ title: 'Raised bed', titled: true, latest: line, reply: line, replyAt: at(5), askId: 'as-1', heldAsk: { id: 'as-1', ask: REWORDED, more, reply: line, was: 'answered' },
      messages: [{ id: 'tm-0000000000w1', at: at(90), text: 'Look at the bed', via: 'chat', req: 1, round: 'A', replies: [said(1, 20, { kind: 'ask', text: more, ask: REWORDED, askId: 'as-1' }), said(2, 5, { kind: 'answer', text: line })] }] } as unknown as Partial<OrgThread>)
    const words = heldDecisionOf(t, REWORDED)
    expect(words.boxReply).toBe(line)
    const head = (entries: Drawn[]) => headTldrOf(t, { drawn: drawnOnNodeCard({ held: `${REWORDED}\n\n${words.detail}`, entries }) })
    expect(head([]), 'untold, the head says it again').toBe(line)
    expect(head([words.boxReply])).not.toBe(line)
    const source = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/org/OrgThreads.tsx'), 'utf8')
    expect(source, 'the card tells its head of it').toMatch(/entries: boxed \? null : \[[^\n]*heldOver\]/)
  })
})

// The code review's probe of 2026-12-08 (C1), as tests: what the description is before and after his
// first follow-up in a box is answered. Judged by when the task asked, never by an answer since.
describe('his follow-up in a box never takes the description away (review C1)', () => {
  const ASK = 'Spread the compost on the vegetable beds this week or wait?'
  const MORE_X = 'The left bin has sat since August at 60 degrees; see notes/compost.md.'
  const REPLY_X = 'The compost in the left bin is ready. Spreading this week feeds the beds before the frost; waiting keeps both bins full until March.'
  const base = card({
    title: ASK, ask: ASK, replyAt: at(20), reply: `${ASK}\n\n${MORE_X}\n\n${REPLY_X}`, reportAsk: { id: 'as-1', ask: ASK, at: at(15) },
    heldAsk: { id: 'as-1', ask: ASK, more: MORE_X, reply: REPLY_X, was: 'answered' },
  } as Partial<OrgThread>)
  const follow = { id: 'tm-0000000000a1', at: at(4), text: 'How deep?', via: 'follow-up', inBox: true, re: 'description', readsNothing: true, answer: { text: 'Two inches.', at: at(3), part: true } }
  it('before a follow-up: the node\'s reply is the description', () => {
    expect(heldDecisionOf(base, ASK)).toEqual({ questionInTitle: true, detail: REPLY_X, summaryHere: true })
  })
  it('after his box follow-up is answered, the summary kept: still the node\'s reply (an answer since the ask is no reason)', () => {
    const after = { ...base, messages: [follow] } as unknown as OrgThread
    expect(heldDecisionOf(after, ASK)).toEqual({ questionInTitle: true, detail: REPLY_X, summaryHere: true })
  })
  it('after it, the summary rewritten to that answer: the answer stays in its box, the decision keeps the ask\'s detail', () => {
    const rewritten = { ...base, replyAt: at(3), reply: `${ASK}\n\n${MORE_X}\n\nTwo inches.`, heldAsk: { ...base.heldAsk!, reply: 'Two inches.' }, messages: [follow] } as unknown as OrgThread
    expect(heldDecisionOf(named({ ...rewritten, whichMessage: undefined }), ASK)).toEqual({ questionInTitle: true, detail: MORE_X, summaryHere: false, boxReply: 'Two inches.' })
  })
  it('a thread that set needs with its reply keeps that reply as the description, even where it also answers his message', () => {
    const answer = 'Two inches deep, then water it in; my pick is to spread it this week.'
    const t = { ...base, needsAt: at(20), replyAt: at(20), reply: `${ASK}\n\n${MORE_X}\n\n${answer}`, heldAsk: { ...base.heldAsk!, reply: answer, was: 'needs' },
      messages: [{ id: 'tm-0000000000a2', at: at(25), text: 'How deep?', readsNothing: true, answer: { text: answer, at: at(20), part: true } }] } as unknown as OrgThread
    expect(heldDecisionOf(t, ASK)).toMatchObject({ detail: answer, summaryHere: true })
  })
})

// Card Y exactly as the production-switch spec stores it and the server projects it (thread-decision-card.spec.ts):
// two follow-ups typed in the decision's field, the first read, the summary the first one's answer.
describe('card Y as stored: the decision keeps its own words (B2)', () => {
  const Y_ASK = 'Spread the tomato beds now or wait for spring?'
  const TOMATO = 'Spread it on the tomato beds first, two inches deep, then water it in well so it settles before the next frost comes.'
  const BEANS = 'The bean rows can take what is left, but only after the last frost, or the young roots burn in the fresh heat of it.'
  const Y_MORE = 'The beds were dug last week; the compost bin is full and the frost is due in ten days.'
  const frame = (w: string) => `Answer to "${Y_ASK}": ${w}`
  const y = (more?: string) => ({
    id: 'th-00000000d102', title: Y_ASK, titled: true, state: 'needs', createdAt: at(63), updatedAt: at(3), askId: 'as-y',
    ask: Y_ASK, reply: [Y_ASK, more, TOMATO].filter(Boolean).join('\n\n'), replyAt: at(40), replyIs: 'reply', known: { through: 'tm-00000000d2a1', at: at(36) },
    reportAsk: { id: 'as-y', ask: Y_ASK, at: at(1) },
    heldAsk: { id: 'as-y', ask: Y_ASK, ...(more ? { more } : {}), reply: TOMATO, was: 'answered' },
    messages: [
      { id: 'tm-00000000d2a1', at: at(42), text: frame('Which beds first?'), via: 'follow-up', readsNothing: true, readAt: at(36), answer: { text: TOMATO, at: at(40), part: true } },
      { id: 'tm-00000000d2a2', at: at(36), text: frame('And the beans?'), via: 'follow-up', readsNothing: true, answer: { text: BEANS, at: at(30), part: true } },
    ],
  } as unknown as OrgThread)
  it('its summary is the first follow-up\'s answer: that answer stays in its box, and with the ask\'s detail the decision draws it', () => {
    expect(heldDecisionOf(y(Y_MORE), Y_ASK)).toEqual({ questionInTitle: true, detail: Y_MORE, summaryHere: false, boxReply: TOMATO })
  })
  it('with no detail and no reply of its own that set needs, nothing else is the decision\'s: the answer is still never taken for it', () => {
    expect(heldDecisionOf(y(), Y_ASK)).toEqual({ questionInTitle: true, summaryHere: false, boxReply: TOMATO })
  })
})

describe('what a card without message boxes said before the question', () => {
  const EARLIER = 'Example answer: the fern bed is dug.'
  const said = (reply: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => card({
    last: 'rp-00000000000a', heldAsk: { id: 'as-1', ask: REWORDED, more: MORE, was: 'answered' },
    messages: [{ id: 'tm-00000000000a', at: at(60), text: 'How is the bin?', replies: [{ id: 'rp-00000000000a', at: at(40), text: EARLIER, ...reply }] }], ...extra,
  } as never)
  it('stands over the question while it is his to read', () => {
    expect(saidBeforeHeld(said())).toBe(EARLIER)
  })
  it.each([
    ['he acted on it', { acted: { at: at(30), how: 'ack' } }, {}],
    ['it came after the question', { at: at(10) }, {}],
    ['it is the question\'s own message', { askId: 'as-1' }, {}],
    ['the question is explained with those very words', {}, { heldAsk: { id: 'as-1', ask: REWORDED, more: EARLIER, was: 'answered' } }],
    ['the question carries the card\'s words itself', {}, { heldAsk: { id: 'as-1', ask: REWORDED, reply: EARLIER, was: 'answered' } }],
  ])('is not drawn there once %s', (_why, reply, extra) => {
    expect(saidBeforeHeld(said(reply, extra))).toBeUndefined()
  })
})

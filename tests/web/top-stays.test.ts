/**
 * What is on show above a chat stays until he moves on (web/src/components/org/top-stays.ts). In a browser, with his pointer, a finger and
 * his words on it: tests/e2e/browser/thread-decision-next-question.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { NO_STAYS, gaveIn, type AckStays } from '../../web/src/components/org/ack-stay'
import { asAsked, overOf } from '../../web/src/components/org/kept-question'
import { knownOf } from '../../web/src/components/org/news-later'
import { cameLater, hisMove, readShown, waitsAs } from '../../web/src/components/org/top-stays'

const at = (min: number) => `2026-01-05T10:${String(min).padStart(2, '0')}:00.000Z`
const reply = (name: string, kind: string, min: number, text: string, more: object = {}) => ({ name, id: `rp-${name}`, kind, from: kind, at: at(min), filedAt: at(min), placed: true, text, ...more })
const ask = (name: string, min: number, q: string, more: object = {}) => reply(name, 'ask', min, `About ${q}`, { ask: q, askId: `ask-${name}`, options: ['Yes', 'No'], ...more })
const thread = (replies: object[], more: object = {}) => ({
  id: 'th-1', title: 'The rose bed', state: 'answered', createdAt: at(0), updatedAt: at(1),
  messages: [{ id: 'tm-1', from: 'human', at: at(0), text: 'How is the bed?', req: 1, round: 'A', readsNothing: true, replies }], ...more,
}) as unknown as OrgThread
const asking = (q: ReturnType<typeof ask> & { ask?: string; askId?: string }, replies: object[], more: object = {}) => thread(replies, { state: 'needs', ask: q.ask, askId: q.askId, needsAt: q.at, options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }], ...more })
const bark = ask('bark', 2, 'Pine bark or oak bark?'), dig = ask('dig', 5, 'May I dig out the old bed?'), news = reply('news', 'answer', 5, 'The bed is dug.')
const open = { undecided: true, keptOpen: at(2) }, first = asking(bark, [bark]), both = asking(dig, [{ ...bark, ...open }, dig])
const read = (was: OrgThread, now: OrgThread, how = {}) => { const had = knownOf(was); return { had, drawn: readShown(had, was, now, how) } }
const shows = (t: OrgThread) => [asAsked(t).ask, overOf(t)]

describe('the thread on show', () => {
  it('goes on asking its question when another one comes beside it, which waits', () => {
    const { had, drawn } = read(first, both)
    expect(shows(drawn)).toEqual([bark.ask, null])
    expect([...had.waits.values()].map((w) => [w.reply.name, w.decides])).toEqual([['dig', true]])
    // And once more, as the next reading of the same thread comes.
    expect(shows(readShown(had, drawn, { ...both, title: 'The long rose bed' }))).toEqual([bark.ask, null])
  })
  it('in new words while an answer waits: the card says those words as the newest, so his pick after them is not older than what he read', () => {
    const again = { ...bark, id: 'rp-bark2', name: 'bark2', at: at(7), filedAt: at(7), text: 'The oak bark is late.' }, had = knownOf(first)
    const beside = readShown(had, first, asking(bark, [{ ...bark, ...open }, news], { reply: news.text, replyAt: news.at }))
    const drawn = readShown(had, beside, asking(bark, [{ ...bark, acted: { how: 'legacy', at: at(7) } }, news, again], { reply: again.text, replyAt: again.at }))
    expect([...had.waits.values()].map((w) => w.reply.name)).toEqual(['news'])
    expect([drawn.reply, drawn.replyAt]).toEqual([again.text, again.at])
  })
  it('stands as it stood, and says so, when another one took its place', () => {
    const now = asking(dig, [{ ...bark, acted: { how: 'legacy', at: at(5) } }, dig])
    expect(shows(read(first, now).drawn)).toEqual([bark.ask, 'Replaced by a newer question'])
  })
  it('keeps its question under an answer that comes, and its unread answer under a question', () => {
    expect(shows(read(first, asking(bark, [{ ...bark, ...open }, news])).drawn)).toEqual([bark.ask, null])
    const answer = reply('first', 'answer', 2, 'The bed is raked.')
    expect(shows(read(thread([answer]), asking(dig, [answer, dig])).drawn)).toEqual([undefined, null])
  })
  // A question of the task's report has no message on the thread that holds it: nothing of it was there to hold back.
  it('keeps an unread answer, and a question of its own, under the question the task\'s report asks on it, alone or with a new answer', () => {
    const answer = reply('first', 'answer', 2, 'The bed is raked.'), was = thread([answer]), held = { state: 'needs', ask: 'Tulips or garlic?', askId: 'ask-report', options: [{ id: '1', label: 'Tulips' }, { id: '2', label: 'Garlic' }], heldAsk: { id: 'ask-report', ask: 'Tulips or garlic?', at: at(5), was: 'answered' } }
    const asked = thread([answer], held), { had, drawn } = read(was, asked)
    expect([drawn.state, drawn.ask, drawn.heldAsk, drawn.options]).toEqual(['answered', undefined, undefined, undefined])
    expect([...had.waits.values()].map((w) => [w.reply.ask, w.decides, w.his])).toEqual([['Tulips or garlic?', true, true]])
    const more = thread([answer, news], held), then = readShown(had, drawn, more)
    expect([then.state, then.ask, had.waits.size]).toEqual(['answered', undefined, 2])
    // As he leaves, all of it comes at once: the question, and what the agent said with it.
    expect(readShown(had, then, more, { moves: true })).toBe(more)
    expect(read(was, more).drawn.ask, 'both in one reading').toBe(undefined)
    expect(shows(read(first, thread([{ ...bark, ...open }], held)).drawn)).toEqual([bark.ask, null])
    // Its own question, on show already: nothing new.
    expect(read(asked, { ...asked, title: 'The long rose bed' } as OrgThread).had.waits.size).toBe(0)
  })
  it('draws its own question in new words where it stands, and holds it with other choices', () => {
    const more = (options: string[]) => { const again = ask('bark2', 5, bark.ask, { askId: bark.askId, options, text: 'The price came in.' }); return { ...asking(again, [{ ...bark, acted: { how: 'legacy', at: at(5) } }, again]), options: options.map((label, i) => ({ id: `${i + 1}`, label })) } as OrgThread }
    const said = more(['Yes', 'No'])
    expect(read(first, said).drawn).toBe(said)
    expect(shows(read(first, more(['Yes', 'No', 'Later'])).drawn)).toEqual([bark.ask, 'Replaced by a newer question'])
  })
  it('keeps the field of its task\'s question as the thread asks the same one by itself', () => {
    const task = { ...first, heldAsk: { id: bark.askId, ask: bark.ask, at: bark.at } } as unknown as OrgThread, { had, drawn } = read(task, first)
    expect(drawn.heldAsk).toEqual(task.heldAsk)
    expect(readShown(had, drawn, first), 'the same row at the next look').toBe(drawn)
    expect(readShown(had, drawn, first, { moves: true })).toBe(first)
    expect(read(task, first, { on: false }).drawn).toBe(first)
  })
  it('is the live one once he moved on', () => {
    expect(shows(read(first, both, { moves: true }).drawn)[0]).toBe(dig.ask)
    // Nobody is on the card: it comes at once.
    expect(read(first, both, { on: false }).drawn).toBe(both)
    const answered = asking(dig, [{ ...bark, acted: { how: 'choice', at: at(5), pick: { label: 'Yes' } } }, dig])
    expect(read(first, answered).drawn).toBe(answered)
    // Words he wrote on a card of the thread, wherever that one stands.
    const wrote = { ...both, messages: [...both.messages, { id: 'tm-2', from: 'human', at: at(6), text: 'The pine one', replies: [] }] } as unknown as OrgThread
    expect(read(first, wrote).drawn).toBe(wrote)
    expect(hisMove(first, both)).toBe(false)
  })
  it('stands on as what he wrote in the chat is filed on the card with the next question, unless it answers the one he reads', () => {
    const chat = (more: object = {}) => ({ id: 'tm-2', from: 'human', at: at(4), text: 'And the long bed?', via: 'chat', replies: [], ...more })
    const filed = (m: object) => ({ ...both, messages: [...both.messages, m] }) as unknown as OrgThread
    expect(hisMove(first, filed(chat()))).toBe(false)
    expect(shows(read(first, filed(chat())).drawn)[0], 'in one reading').toBe(bark.ask)
    // First the question, and his words a moment later.
    const { drawn, had } = read(first, both)
    const after = readShown(had, drawn, filed(chat()))
    expect(shows(after)[0], 'in two').toBe(bark.ask)
    // His words wait with it: a box more on the card would move what he looks at.
    const alone = { ...first, messages: [...first.messages, chat()] } as unknown as OrgThread, ids = (t: OrgThread) => t.messages.map((m) => m.id)
    for (const t of [after, read(first, alone).drawn]) expect(ids(t)).toEqual(['tm-1'])
    expect(ids(read(first, alone, { moves: true }).drawn)).toEqual(['tm-1', 'tm-2'])
    expect(read(first, alone, { on: false }).drawn).toBe(alone)
    for (const answer of [{ onQuestion: { askId: bark.askId } }, { took: [{ askId: bark.askId }] }]) expect(hisMove(first, filed(chat(answer)))).toBe(true)
  })
  it('with nothing that waits on him lets what comes in, but for the words he writes there', () => {
    const through = thread([{ ...bark, acted: { how: 'choice', at: at(3), pick: { label: 'Yes' } } }]), now = asking(dig, [{ ...bark, acted: { how: 'choice', at: at(3), pick: { label: 'Yes' } } }, dig])
    expect(waitsAs(through)).toBe('')
    expect(shows(read(through, now).drawn)[0]).toBe(dig.ask)
    expect(shows(read(through, now, { writes: true }).drawn)[0]).toBe(undefined)
  })
  it('is the row itself while nothing came', () => {
    const now = { ...first, title: 'The long rose bed' } as OrgThread
    expect(read(first, now).drawn).toBe(now)
  })
})

describe('his own answer on the page', () => {
  const stays = (boxes: string[], whole = false) => ({ stays: new Map([['th-1', { row: first, boxes: new Set(boxes), whole }]]), deadline: null, presses: new Map() }) as unknown as AckStays
  it('is known by his press on the decision, or on the whole card, never by one on another box', () => {
    expect([stays(['decision']), stays([], true), stays(['rp-bark']), NO_STAYS].map((m) => gaveIn(m, 'th-1'))).toEqual([true, true, false, false])
    expect(gaveIn(stays(['decision']), 'th-2')).toBe(false)
  })
  it('lets what the node writes next come, though the thread does not say yet that he answered', () => {
    const now = asking(bark, [bark, news]), replies = (t: OrgThread) => (t.messages[0] as unknown as { replies: Array<{ name: string }> }).replies.map((r) => r.name)
    expect(replies(read(first, now).drawn), 'his to answer still: it waits').toEqual(['bark'])
    expect(replies(read(first, now, { moves: true }).drawn)).toEqual(['bark', 'news'])
  })
})

describe('two cards above the chat', () => {
  it.each([
    ['an approval comes over the thread he reads', { strip: undefined, card: 'th-1 bark' }, { strip: 'ap-1', card: 'th-1 bark' }, 'strip'],
    ['a thread comes under the approval he reads', { strip: 'ap-1', card: undefined }, { strip: 'ap-1', card: 'th-1 bark' }, 'card'],
    ['he moved on from the one on show', { strip: undefined, card: 'th-1 bark' }, { strip: 'ap-1', card: 'th-2 dig' }, undefined],
    ['both stood', { strip: 'ap-1', card: 'th-1 bark' }, { strip: 'ap-2', card: 'th-1 bark' }, undefined],
    ['the page is drawn first', null, { strip: 'ap-1', card: 'th-1 bark' }, undefined],
  ] as const)('%s', (_what, was, now, late) => expect(cameLater(was, now)).toBe(late))
})

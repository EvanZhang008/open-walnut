/**
 * The words told to a session with threads_reply_is_card in force (fix pass 1, F7): a card line's
 * words are the reply above it, so no text the Stop check sends back or the turn's end tells names
 * a summary="..." or sends a part's words to thread_update. Read from the source's own tables: every
 * text of CARD_STOP_LINES, of LINE_TOLD_TEXTS and every told refusal is rendered; a new one fails here until it has a
 * sample, and then until it says where the words go with the switch on. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { shortOf } from '../../../src/core/org/reply-card-again.js'
import { droppedOnMerge } from '../../../src/core/org/reply-card-merged.js'
import { LINE_TOLD_TEXTS, refusal, refusalText, type LineRefusal } from '../../../src/core/org/reply-card-told.js'
import type { CardTag } from '../../../src/lib/card-tag.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const T = 'th-aaaaaaaaaaaa'
const thread = { id: T, title: 'Orchard fence', state: 'working', messages: [] } as unknown as OrgThread
const card = { thread: T, state: 'needs', ask: 'Which wire?' } as CardTag

/** One sample of each Stop text: a new key fails until it has one. */
const STOP_SAMPLES: { [K in keyof typeof CARD_STOP_LINES]: () => string[] } = {
  unread: () => [CARD_STOP_LINES.unread('the line has no state')],
  missing: () => [CARD_STOP_LINES.missing(thread)],
}
/** One sample of each text about a line that was not written. */
const LINE_SAMPLES: { [K in keyof typeof LINE_TOLD_TEXTS]: () => string[] } = {
  gone: () => [LINE_TOLD_TEXTS.gone(`${T} is closed`)],
  unnamed: () => [LINE_TOLD_TEXTS.unnamed('none')],
  merge: () => [LINE_TOLD_TEXTS.merge(T, 'it waits on his decision')],
  close: () => [LINE_TOLD_TEXTS.close(T, 'he did not ask to close it')],
  needs: () => [LINE_TOLD_TEXTS.needs(T, 'a card that waits on him needs options')],
  under: () => [LINE_TOLD_TEXTS.under(T, 'threads_layers is off')],
}

/** One sample of each told refusal: a new builder fails until it has one. */
const TOLD_SAMPLES: { [K in keyof typeof refusal]: () => LineRefusal[] } = {
  unread: () => [refusal.unread('the line has no state', T)],
  opening: () => [refusal.opening(`the words after <walnut-card open="${T}"/> have no end line for ${T} by the end of the message: they went on no card`, T)],
  unnamed: () => [refusal.unnamed('none')],
  gone: () => [refusal.gone({ ...card, state: 'answered', summary: 'Posts in.' }, `${T} is closed`, true)],
  merge: () => [refusal.merge({ ...card, merge: 'th-bbbbbbbbbbbb' }, new Error('it waits on his decision'))],
  until: () => [refusal.until({ ...card, state: 'waiting', until: '2026-01-01' }, new Error('snooze "2026-01-01" is not in the future.'))],
  asksOn: () => [refusal.asksOn(card.thread, 'ask-abc123', 'Oak or ash for the gate?')],
  leftUnread: () => [refusal.leftUnread(card.thread, 'ask-abc123', `Beside this decision on ${T} he still has a message of the same Request to read.`)],
  part: () => [refusal.part(T, [{ thread: T, error: `${T}: until is a duration ("4h", "3d"), a date or an ISO time, not "soon"`, part: 'until' }, { thread: T, error: `${T}: "option" is no attribute of a card line`, part: 'options' }])],
  others: () => [refusal.others(card.thread, 'ask-abc123', `${T} asks him 2 questions now: ask-abc124 "Oak?", just put, and ask-abc123 "Ash?", not answered yet.`)],
  noAsk: () => [refusal.noAsk(card)],
  noOptions: () => [refusal.noOptions(card.thread, 'Oak or ash for the gate?')],
  sameNoAsk: () => [refusal.sameNoAsk(card)],
  askGone: () => [refusal.askGone({ ...card, ask: 'Oak or ash for the gate?' }), refusal.askGone({ ...card, ask: 'Oak or ash for the gate?' }, [57]), refusal.askGone({ ...card, ask: 'Oak or ash for the gate?' }, [])],
  noWords: () => [refusal.noWords([T], []), refusal.noWords([T, 'th-bbbbbbbbbbbb'], ['tm-aaaaaaaaaaaa']), refusal.noWords([T, 'th-bbbbbbbbbbbb'], ['tm-aaaaaaaaaaaa'], 'The gate is two metres wide.')],
  stands: () => [refusal.stands(card.thread)],
  seen: () => (['not_his', 'filed_after', 'decides', 'his_to_read', 'he_marked', 'other_request'] as const).map((why) => refusal.seen(card.thread, why)),
  noUntil: () => [refusal.noUntil({ ...card, state: 'waiting' }, 'at most 4 h')],
  hisSnooze: () => [refusal.hisSnooze({ ...card, state: 'waiting', until: '4h' }, 'He put this thread aside himself until 2026-12-28T08:00:00.000Z: that stands, and you are woken then.')],
  shortUntil: () => [refusal.shortUntil({ ...card, state: 'waiting', until: '1m' }, 'A snooze you set lasts at least 5 minutes.')],
  under: () => [refusal.under({ ...card, under: 'th-bbbbbbbbbbbb' }, new Error('threads_layers is off'))],
  close: () => [refusal.close(card, new Error('he did not ask to close it'))],
  needs: () => [refusal.needs(card, new Error('a card that waits on him needs options'))],
  yielded: () => [refusal.yielded(card), refusal.yielded(card, true)],
  unwritten: () => (['kept_result', 'acked', 'store_refused'] as const).map((why) => refusal.unwritten(T, why)),
  words: () => [refusal.words({ ...card, words: 'Oak' }, 'nothing he wrote in this chat says it')],
  keptOpen: () => [refusal.keptOpen({ ...card, words: 'Oak' })],
  cut: () => [refusal.cut(T, 20_000, 16_000, T, 'part'), refusal.cut(T, 400, 240, T, 'summary')],
  newer: () => [refusal.newer(T)],
  turnUnread: () => [refusal.turnUnread('2026-12-08T01:35:09.000Z')],
  notApplied: () => [refusal.notApplied('2026-12-08T01:35:09.000Z')],
  said: () => [refusal.said({ thread: T, what: 'continues', code: 'unknown', text: `${T}: its line's continues="#9" was not applied (#9 is no request of ${T}; its requests: #1, #3), so its reply was filed where Walnut places it by itself.` })],
}

async function everyText(): Promise<string[]> {
  const stop = [...Object.values(STOP_SAMPLES), ...Object.values(LINE_SAMPLES)].flatMap((f) => f())
  const told = await Promise.all(Object.values(TOLD_SAMPLES).flatMap((f) => f()).map(refusalText))
  return [...stop, ...told]
}

describe('with the switch in force, no text names summary="..."', () => {
  it('every Stop text and every told refusal has a sample', () => {
    expect(Object.keys(STOP_SAMPLES).sort()).toEqual(Object.keys(CARD_STOP_LINES).sort())
    expect(Object.keys(LINE_SAMPLES).sort()).toEqual(Object.keys(LINE_TOLD_TEXTS).sort())
    expect(Object.keys(TOLD_SAMPLES).sort()).toEqual(Object.keys(refusal).sort())
  })

  it('each says the words go above the line, in the reply', async () => {
    for (const text of await everyText()) expect(text).not.toMatch(/summary=/)
    // A part over the cap: say less in the reply, never thread_update.
    const part = refusal.cut(T, 20_000, 16_000, T, 'part').reason
    expect(part).toContain('Say less in the reply, or point to a file by its path.')
    expect(part).not.toContain('thread_update')
  })
})

// Which kinds have a short line for a repeat, and its words: any other would say less than is true of it, or leave out what to do.
describe('the short line of a refusal told before is only for the kinds it is true of', () => {
  const BEFORE = 'the reason is the one you were told before'
  const SHORT: Partial<Record<keyof typeof refusal, Array<string | null>>> = {
    needs: [`the decision on ${T} was not put to him: ${BEFORE}. He does not see it until its line is written with that fixed.`],
    close: [`${T} was not closed: ${BEFORE}.`],
    under: [`${T} was not put under another thread: ${BEFORE}.`],
    unread: [`a card line for ${T} was not read: ${BEFORE}.`],
    merge: [`${T} was not merged: ${BEFORE}.`],
    yielded: Array(2).fill(`${T}: your thread_update stands, so this card line was not written, as you were told before.`) as string[],
  }
  it('every kind, by its sample', () => {
    for (const [kind, of] of Object.entries(TOLD_SAMPLES)) expect(of().map(shortOf), kind).toEqual(SHORT[kind as keyof typeof refusal] ?? of().map(() => null))
  })

  it('none for one of those kinds that says more: words on no card, a latest or a decision lost with it, another question, no thread', () => {
    const c = { ...card, merge: 'th-bbbbbbbbbbbb' }, why = new Error('it waits on his decision')
    const more = [refusal.merge(c, why, 'nowhere'), refusal.merge(c, why, { on: 'th-bbbbbbbbbbbb' }), refusal.merge(c, why, undefined, true),
      droppedOnMerge({ thread: T, under: 'th-bbbbbbbbbbbb' }), refusal.yielded(card, false, 'Oak or ash?'), refusal.yielded(card, false, undefined, true), refusal.unread('a reply holds at most 12 card lines, not 14'),
      refusal.unwritten(T, 'answer_in_reply'), refusal.newer(T, { ask: 'Oak or ash?' })]
    expect(more.map(shortOf)).toEqual(more.map(() => null))
  })
})

/**
 * The words told to a session with threads_reply_is_card in force (fix pass 1, F7): a card line's
 * words are the reply above it, so no text the Stop check sends back or the turn's end tells names
 * a summary="..." or sends a part's words to thread_update. Read from the source's own tables: every
 * text of CARD_STOP_LINES, of LINE_TOLD_TEXTS and every told refusal is rendered; a new one fails here until it has a
 * sample, and then until it says where the words go with the switch on. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { LINE_TOLD_TEXTS, nothingText, refusal, refusalText, type LineRefusal } from '../../../src/core/org/reply-card-told.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import type { CardTag } from '../../../src/lib/card-tag.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const T = 'th-aaaaaaaaaaaa'
const thread = { id: T, title: 'Orchard fence', state: 'working', messages: [] } as unknown as OrgThread
const card = { thread: T, state: 'needs', ask: 'Which wire?' } as CardTag
const replyIsCard = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => replyIsCard(false))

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
  stands: () => [refusal.stands(card.thread)],
  seen: () => (['not_his', 'too_soon', 'decides', 'his_to_read'] as const).map((why) => refusal.seen(card.thread, why)),
  noUntil: () => [refusal.noUntil({ ...card, state: 'waiting' }, 'at most 4 h')],
  hisSnooze: () => [refusal.hisSnooze({ ...card, state: 'waiting', until: '4h' }, 'He put this thread aside himself until 2026-12-28T08:00:00.000Z: that stands, and you are woken then.')],
  shortUntil: () => [refusal.shortUntil({ ...card, state: 'waiting', until: '1m' }, 'A snooze you set lasts at least 5 minutes.')],
  under: () => [refusal.under({ ...card, under: 'th-bbbbbbbbbbbb' }, new Error('threads_layers is off'))],
  close: () => [refusal.close(card, new Error('he did not ask to close it'))],
  needs: () => [refusal.needs(card, new Error('a card that waits on him needs options'))],
  yielded: () => [refusal.yielded(card), refusal.yielded(card, true)],
  nothing: () => [refusal.nothing(T, 'Posts in.', 'passed on'), refusal.nothing(T, 'Posts in.', 'passed on', true)],
  unwritten: () => (['kept_result', 'acked', 'store_refused'] as const).map((why) => refusal.unwritten(T, why)),
  thin: () => [refusal.thin(T, 'it names a page and does not say what it holds')],
  asks: () => [refusal.asks(T, 'it asks him to pick a day, and its work waits on that')],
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
    replyIsCard(true)
    for (const text of await everyText()) expect(text).not.toMatch(/summary=/)
    expect(nothingText(T, false)).toContain('say it in the reply above the same line')
    // A part over the cap: say less in the reply, never thread_update.
    const part = refusal.cut(T, 20_000, 16_000, T, 'part').reason
    expect(part).toContain('Say less in the reply, or point to a file by its path.')
    expect(part).not.toContain('thread_update')
  })

  it('off: the texts are today\'s', async () => {
    expect(nothingText(T, false)).toContain('the same line again with summary="<the result')
    expect(refusal.cut(T, 400, 240, T).reason).toContain('thread_update {"id":"...","reply":"..."}')
  })
})

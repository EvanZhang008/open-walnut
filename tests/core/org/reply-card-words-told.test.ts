/**
 * The words told to a session with threads_reply_is_card in force (fix pass 1, F7): a card line's
 * words are the reply above it, so no text the Stop check sends back or the turn's end tells names
 * a summary="..." or sends a part's words to thread_update. Read from the source's own tables: every
 * text of CARD_STOP_LINES and every told refusal is rendered; a new one fails here until it has a
 * sample, and then until it says where the words go with the switch on. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { CARD_STOP_LINES } from '../../../src/core/org/reply-card-stop.js'
import { refusal, refusalText, type LineRefusal } from '../../../src/core/org/reply-card-told.js'
import { noBackground } from '../../../src/core/org/ask-card-context.js'
import { DONE_KINDS } from '../../../src/core/org/done-has-result.js'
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
  gone: () => [CARD_STOP_LINES.gone(`${T} is closed`)],
  tldr: () => [CARD_STOP_LINES.tldr(`The TL;DR of ${T} says its title again, so it is not written.`)],
  unnamed: () => [CARD_STOP_LINES.unnamed('none')],
  merge: () => [CARD_STOP_LINES.merge(T, 'it waits on his decision')],
  close: () => [CARD_STOP_LINES.close(T, 'he did not ask to close it')],
  // The store's own refusals ride it: the one that names where a decision's words go.
  needs: () => [CARD_STOP_LINES.needs(T, noBackground())],
  returned: () => [CARD_STOP_LINES.returned(T, ['since']), CARD_STOP_LINES.returned(T, ['decision'])],
  waits: () => [CARD_STOP_LINES.waits(T)],
  missing: () => [CARD_STOP_LINES.missing(thread)],
  forNow: () => [CARD_STOP_LINES.forNow({ thread, candidates: [thread] }), CARD_STOP_LINES.forNow({ thread, candidates: [thread], under: true })],
  under: () => [CARD_STOP_LINES.under(T, 'threads_layers is off')],
  nothing: () => DONE_KINDS.map((k) => CARD_STOP_LINES.nothing(T, k)),
  said: () => [CARD_STOP_LINES.said({ thread: T, what: 'continues', attr: 'continues="#9"', why: `#9 is no request of ${T}; its requests: #1, #3` }), CARD_STOP_LINES.said({ thread: T, what: 'replaces', attr: 'replaces="#2"', why: `#2 is on th-bbbbbbbbbbbb: say it in th-bbbbbbbbbbbb's line` })],
  alike: () => [CARD_STOP_LINES.alike(T, { id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?', on: 'th-bbbbbbbbbbbb' }), CARD_STOP_LINES.alike(T, { id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?' })],
}

/** One sample of each told refusal: a new builder fails until it has one. */
const TOLD_SAMPLES: { [K in keyof typeof refusal]: () => LineRefusal[] } = {
  unread: () => [refusal.unread('the line has no state', T)],
  opening: () => [refusal.opening(`the words after <walnut-card open="${T}"/> have no end line for ${T} by the end of the message: they went on no card`, T)],
  unnamed: () => [refusal.unnamed('none')],
  gone: () => [refusal.gone({ ...card, state: 'answered', summary: 'Posts in.' }, `${T} is closed`, true)],
  merge: () => [refusal.merge({ ...card, merge: 'th-bbbbbbbbbbbb' }, new Error('it waits on his decision'))],
  under: () => [refusal.under({ ...card, under: 'th-bbbbbbbbbbbb' }, new Error('threads_layers is off'))],
  close: () => [refusal.close(card, new Error('he did not ask to close it'))],
  needs: () => [refusal.needs(card, new Error(noBackground()))],
  waits: () => [refusal.waits(T)],
  yielded: () => [refusal.yielded(card), refusal.yielded(card, true)],
  nothing: () => DONE_KINDS.map((k) => refusal.nothing(T, k, 'Posts in.')),
  unwritten: () => (['kept_result', 'acked', 'words_dropped', 'waits_on_him', 'store_refused', 'picture_lost'] as const).map((why) => refusal.unwritten(T, why)),
  thin: () => [refusal.thin(T, 'it names a page and does not say what it holds')],
  asks: () => [refusal.asks(T, 'it asks him to pick a day, and its work waits on that')],
  described: () => [refusal.described(T)],
  titled: () => [refusal.titled(T)],
  latest: () => [refusal.latest(T, 'Result: two metres for deer, one for rabbits, posts Monday, wire Tuesday')],
  cut: () => [refusal.cut(T, 20_000, 16_000, T, 'part'), refusal.cut(T, 400, 240, T, 'summary')],
  newer: () => [refusal.newer(T)],
  turnUnread: () => [refusal.turnUnread('2026-12-08T01:35:09.000Z')],
  notApplied: () => [refusal.notApplied('2026-12-08T01:35:09.000Z')],
  unchecked: () => [refusal.unchecked('2026-12-08T01:35:09.000Z')],
  said: () => [refusal.said({ thread: T, what: 'continues', code: 'unknown', attr: 'continues="#9"', why: `#9 is no request of ${T}; its requests: #1, #3`, text: `${T}: its line's continues="#9" was not applied (#9 is no request of ${T}; its requests: #1, #3), so its reply was filed where Walnut places it by itself.` })],
}

async function everyText(): Promise<string[]> {
  const stop = Object.values(STOP_SAMPLES).flatMap((f) => f())
  const told = await Promise.all(Object.values(TOLD_SAMPLES).flatMap((f) => f()).map(refusalText))
  return [...stop, ...told]
}

describe('with the switch in force, no text names summary="..."', () => {
  it('every Stop text and every told refusal has a sample', () => {
    expect(Object.keys(STOP_SAMPLES).sort()).toEqual(Object.keys(CARD_STOP_LINES).sort())
    expect(Object.keys(TOLD_SAMPLES).sort()).toEqual(Object.keys(refusal).sort())
  })

  it('each says the words go above the line, in the reply', async () => {
    replyIsCard(true)
    for (const text of await everyText()) expect(text).not.toMatch(/summary=/)
    expect(CARD_STOP_LINES.nothing(T, DONE_KINDS[0])).toContain('say it in the reply above the same line')
    expect(noBackground()).toContain('the words above its card line in your reply')
    // A part over the cap: say less in the reply, never thread_update.
    const part = refusal.cut(T, 20_000, 16_000, T, 'part').reason
    expect(part).toContain('Say less in the reply, or point to a file by its path.')
    expect(part).not.toContain('thread_update')
  })

  it('off: the texts are today\'s', async () => {
    expect(CARD_STOP_LINES.nothing(T, DONE_KINDS[0])).toContain('the same line again with summary="<the result')
    expect(noBackground()).toContain('summary="..." in its card line')
    expect(refusal.cut(T, 400, 240, T).reason).toContain('thread_update {"id":"...","reply":"..."}')
  })
})

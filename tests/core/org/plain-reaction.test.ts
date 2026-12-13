/**
 * A plain reaction, by rule (src/core/org/plain-reaction.ts readsAsPlainReaction; review round 3,
 * S4): short, no question mark, at least one approval or thanks phrase, and nothing left once those,
 * the filler words and the punctuation are taken out. A message that is one reads the answer before
 * it; any other follow-up, with threads_reply_is_card in force, is filed as reading nothing.
 * Chinese rows are written as escapes (the repository keeps ASCII source); their English meaning is
 * beside each. Invented phrases.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readsAsPlainReaction, readsAsThanks, REACTION_MAX } from '../../../src/core/org/plain-reaction.js'
import { isPlainReaction } from '../../../src/core/org/thread-question.js'
import { readsNothingNow } from '../../../src/core/org/threads-model.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const REACTIONS = [
  'looks good, thanks', 'Thanks, that works', 'ok, got it', 'ok thanks', 'Thanks!', 'great, thank you!', 'perfect, thanks a lot',
  'good, thanks', 'lgtm', 'Sounds good to me.', 'yes, that works for me', 'cool', 'nice... ok', 'Got it, thx', 'ty',
  'kk', 'sure, fine', 'all good now', 'Perfect \ud83d\udc4d', '\ud83d\udc4d\ud83c\udffb', 'Done, thanks',
  'thank you so much', 'yep, works now', 'that works then',
  // "ok, thanks" / "received" / "fine, thanks" / "no problem" / "got it" / "great" / "ok la"
  '\u597d\u7684\uff0c\u8c22\u8c22', '\u6536\u5230', '\u884c\uff0c\u591a\u8c22', '\u6ca1\u95ee\u9898', '\u660e\u767d\u4e86', '\u592a\u597d\u4e86\uff01', '\u597d\u5566',
]
const NOT_REACTIONS = [
  'ok but why is it slow', 'thanks, can you also check the gate', 'looks good?', 'thanks, what about the pump?', 'ok, now order the seeds',
  'good morning', 'great, and the fence?', 'not good', 'yes please paint it green', 'perfect, ship it on Monday',
  'thanks for the list, I will read it later tonight', 'cool, but the north gate is still open', 'fine, use the oak', 'sure, but later',
  'ok' + ' and then call the yard'.repeat(4), 'works for the barn, not the shed', 'how is it going', 'it is broken again',
  'lgtm except the latch', 'thanks. one more: the hinges', 'nice, how much was it',
  // "ok, what about the gate" / "thanks, and the pump?" / "received, but it is wrong" / "why"
  '\u597d\u7684\uff0c\u90a3\u95e8\u5462', '\u8c22\u8c22\uff0c\u6cf5\u5462\uff1f', '\u6536\u5230\uff0c\u4f46\u662f\u4e0d\u5bf9', '\u4e3a\u4ec0\u4e48',
]

describe('a plain reaction is read by rule', () => {
  for (const text of REACTIONS) it(`reacts: ${JSON.stringify(text)}`, () => expect(readsAsPlainReaction(text)).toBe(true))
  for (const text of NOT_REACTIONS) it(`does not react: ${JSON.stringify(text)}`, () => expect(readsAsPlainReaction(text)).toBe(false))

  it('holds at least twenty rows each way', () => {
    expect(REACTIONS.length).toBeGreaterThanOrEqual(20)
    expect(NOT_REACTIONS.length).toBeGreaterThanOrEqual(20)
  })

  it('every message the older rule read as a plain reaction still is one', () => {
    for (const text of ['done', 'ok', 'okay', 'k', 'thanks', 'thank you', 'thx', 'got it', 'great', 'nice', 'good', 'cool', 'perfect', 'sounds good', 'lgtm', 'ok thanks', 'Done!', '\u597d', '\u597d\u7684', '\u884c', '\u53ef\u4ee5', '\u6536\u5230', '\u8c22\u8c22', '\u77e5\u9053\u4e86', '\u660e\u767d', '\u6ca1\u95ee\u9898', '\u5b8c\u6210', '\u641e\u5b9a', '\ud83d\udc4d']) {
      expect(isPlainReaction(text), text).toBe(true)
      expect(readsAsPlainReaction(text), text).toBe(true)
    }
  })

  it('a long message is never one, however approving', () => {
    const long = Array.from({ length: 20 }, () => 'thanks').join(' ')
    expect(long.length).toBeGreaterThan(REACTION_MAX)
    expect(readsAsPlainReaction(long)).toBe(false)
  })
})

describe('with the switch in force, a widened reaction reads the answer; any other follow-up reads nothing', () => {
  const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
  afterEach(() => inForce(false))
  it('the reviewer\'s three reactions read the answer, his questions do not', () => {
    inForce(true)
    for (const text of ['looks good, thanks', 'Thanks, that works', 'ok, got it']) expect(readsNothingNow(text, { state: 'answered' }), text).toBe(false)
    for (const text of ['ok but why is it slow', 'thanks, can you also check the gate']) expect(readsNothingNow(text, { state: 'answered' }), text).toBe(true)
    inForce(false)
    expect(readsNothingNow('ok but why is it slow', { state: 'answered' })).toBe(false)
  })
})

// QA r33: every way he types a thanks or a receipt is his act (readsAsThanks), several phrases in a row, ok words
// beside them, ASCII or full-width punctuation, a trailing full stop; a consent word or a question stays a request.
describe('readsAsThanks: every thanks or receipt, never a consent or a question', () => {
  it('reads each way he says he has it', () => {
    const acts = [
      // Chinese, QA's words: "ok, understood, thanks." with full-width commas and the ideographic full stop.
      '\u597d\u7684\uff0c\u77e5\u9053\u4e86\uff0c\u8c22\u8c22\u3002',
      // "thanks." and "thanks!" full width; "received, thanks"; "understood" (two forms); "got it, thanks la".
      '\u8c22\u8c22\u3002', '\u8c22\u8c22\uff01', '\u6536\u5230\uff0c\u8c22\u8c22', '\u660e\u767d\u4e86', '\u61c2\u4e86',
      '\u4e86\u89e3\uff0c\u8c22\u8c22', '\u77e5\u9053\u5566\uff0c\u8c22\u5566', '\u597d\u7684\u6536\u5230',
      // The same with ASCII punctuation and spaces.
      '\u597d\u7684, \u77e5\u9053\u4e86, \u8c22\u8c22.', '\u8c22\u8c22!',
      'ok, understood, thanks.', 'Understood, thank you!', 'OK. Got it. Thanks.', 'ok got it thanks', 'Thanks again.',
      'Many thanks', 'much appreciated', 'makes sense, thanks', 'noted, cheers.', 'thank u', 'Roger, thanks.',
    ]
    for (const s of acts) expect(readsAsThanks(s), s).toBe(true)
  })
  it('a consent, a bare ok, a question or a new ask stays a request', () => {
    const requests = [
      'yes, thanks', 'sure, thanks', 'ok', 'okay.', 'understood?', 'thanks, but why?', 'thanks, now do the north row',
      // Chinese: "fine, thanks", "can do, thanks", "ok" alone, "do not understand", "do not know", "thanks, is it late?"
      '\u884c\uff0c\u8c22\u8c22', '\u53ef\u4ee5\uff0c\u8c22\u8c22\u3002', '\u597d\u7684\u3002', '\u4e0d\u61c2',
      '\u4e0d\u77e5\u9053', '\u8c22\u8c22\uff0c\u665a\u4e86\u5417\uff1f',
    ]
    for (const s of requests) expect(readsAsThanks(s), s).toBe(false)
  })
  // Review r33 r1, m2: "understood understood" in Chinese reads "look into it a bit", a request in common use.
  // Review r33 r2, M1: only that one word; every other receipt said twice is still his receipt.
  it('the Chinese "understand" said twice is no thanks; every other receipt or thanks said twice still is', () => {
    // Chinese: understand x2, and with a comma between.
    for (const s of ['\u4e86\u89e3\u4e86\u89e3', '\u4e86\u89e3\uff0c\u4e86\u89e3']) expect(readsAsThanks(s), s).toBe(false)
    // Chinese: received x2 then thanks, see x2 then thanks, know x2, see x2 with a comma, thanks x2, thanks for the
    // trouble x2; English: got it x2, got it x2 then thanks, understood x2, thanks thanks.
    for (const s of ['\u6536\u5230\u6536\u5230\uff0c\u8c22\u8c22', '\u660e\u767d\u660e\u767d\uff0c\u8c22\u8c22', '\u77e5\u9053\u77e5\u9053',
      '\u660e\u767d\uff0c\u660e\u767d', '\u8c22\u8c22\u8c22\u8c22', '\u8f9b\u82e6\u4e86\u8f9b\u82e6\u4e86', 'got it got it', 'got it, got it, thanks',
      'understood, understood', 'thanks thanks', 'thank you, thank you']) expect(readsAsThanks(s), s).toBe(true)
  })
})

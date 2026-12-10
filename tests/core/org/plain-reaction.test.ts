/**
 * A plain reaction, by rule (src/core/org/plain-reaction.ts readsAsPlainReaction; review round 3,
 * S4): short, no question mark, at least one approval or thanks phrase, and nothing left once those,
 * the filler words and the punctuation are taken out. A message that is one reads the answer before
 * it; any other follow-up, with threads_reply_is_card in force, is filed as reading nothing.
 * Chinese rows are written as escapes (the repository keeps ASCII source); their English meaning is
 * beside each. Invented phrases.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { readsAsPlainReaction, REACTION_MAX } from '../../../src/core/org/plain-reaction.js'
import { isPlainReaction } from '../../../src/core/org/thread-question.js'
import { readsNothingNow } from '../../../src/core/org/threads-model.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { ask, file, get, part, write } from '../../helpers/said-replaced-shapes.js'

const REACTIONS = [
  'looks good, thanks', 'Thanks, that works', 'ok, got it', 'ok thanks', 'Thanks!', 'great, thank you!', 'perfect, thanks a lot',
  'good, thanks', 'lgtm', 'Sounds good to me.', 'yes, that works for me', 'cool', 'nice... ok', 'Got it, thx', 'ty',
  'kk', 'sure, fine', 'all good now', 'Perfect \ud83d\udc4d', '\ud83d\udc4d\ud83c\udffb', 'Done, thanks',
  'thank you so much', 'yep, works now', 'that works then',
  // "ok, thanks" / "received" / "fine, thanks" / "no problem" / "got it" / "great" / "ok la"
  '\u597d\u7684\uff0c\u8c22\u8c22', '\u6536\u5230', '\u884c\uff0c\u591a\u8c22', '\u6ca1\u95ee\u9898', '\u660e\u767d\u4e86', '\u592a\u597d\u4e86\uff01', '\u597d\u5566',
  // The class beyond one phrase (QA 2026-12-10: "ok, thanks" with a tester's label was numbered as a request).
  'thanks again!', 'much appreciated', 'appreciate it, thanks', 'makes sense, thanks', 'understood', 'alright, cheers',
  'awesome, thank u', "that's great, thanks", 'no worries, got it', 'ok \ud83d\ude04', 'ok, thanks (test data)', '[test] ok thanks',
  // "ok, thanks (test data)" / "thank you" / "thanks a lot!" / "understood" / "okay" / "thanks la" / "thanks for the work" /
  // "ok" (soft) / "got it, many thanks" / "like" and a thumbs up
  '\u597d\u7684\uff0c\u8c22\u8c22\uff08\u6d4b\u8bd5\u6570\u636e\uff09', '\u8c22\u8c22\u4f60', '\u975e\u5e38\u611f\u8c22\uff01', '\u4e86\u89e3\u4e86',
  '\u597d\u54d2', '\u8c22\u5566', '\u8f9b\u82e6\u5566', '\u597d\u7684\u5462', '\u61c2\u4e86\uff0c\u591a\u8c22', '\u8d5e\ud83d\udc4d',
  // Short mixes: "ok thanks" / "ok thanks" / "thx, received" / "understood ok"
  'ok \u8c22\u8c22', '\u597d\u7684 thanks', 'thx \u6536\u5230', '\u4e86\u89e3 ok',
]
const NOT_REACTIONS = [
  'ok but why is it slow', 'thanks, can you also check the gate', 'looks good?', 'thanks, what about the pump?', 'ok, now order the seeds',
  'good morning', 'great, and the fence?', 'not good', 'yes please paint it green', 'perfect, ship it on Monday',
  'thanks for the list, I will read it later tonight', 'cool, but the north gate is still open', 'fine, use the oak', 'sure, but later',
  'ok' + ' and then call the yard'.repeat(4), 'works for the barn, not the shed', 'how is it going', 'it is broken again',
  'lgtm except the latch', 'thanks. one more: the hinges', 'nice, how much was it',
  // "ok, what about the gate" / "thanks, and the pump?" / "received, but it is wrong" / "why"
  '\u597d\u7684\uff0c\u90a3\u95e8\u5462', '\u8c22\u8c22\uff0c\u6cf5\u5462\uff1f', '\u6536\u5230\uff0c\u4f46\u662f\u4e0d\u5bf9', '\u4e3a\u4ec0\u4e48',
  // A real question or ask after the thanks stays a request, in either language or both.
  'thanks, but what about 15 C', 'thanks again, now order the bulbs', 'ok thanks (but plant them 10 cm deep)', 'understood, use the oak instead',
  'right, now the hedge', 'much appreciated, one more: the gate',
  // A filler that turns an approval into an ask (review r1, M1): "run it again", "done again", "so is it done",
  // and "is it done" / "is it sorted" with the question particle and no question mark.
  'yes, again', 'done again', 'ok again', 'so done', 'really done', 'really good', '\u5b8c\u6210\u4e86\u5462', '\u641e\u5b9a\u4e86\u5462', '\u597d\u4e86\u5462',
  // "thanks, and at 15 degrees" (no question mark) / "ok, check the pump again" / "understood, but it is too late" / "ok thanks, the fence?"
  '\u8c22\u8c22\uff0c\u90a315\u5ea6\u5462', '\u597d\u7684\uff0c\u518d\u67e5\u4e00\u4e0b\u6c34\u6cf5', '\u4e86\u89e3\u4e86\uff0c\u4f46\u662f\u592a\u665a\u4e86', 'ok \u8c22\u8c22\uff0c\u7bf1\u7b06\u5462\uff1f',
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

describe('his acknowledgement or thanks is an act on a request, never a request of its own (thread-requests-write.ts reactionOf)', () => {
  /** His #1 answered, then each message as his next on the same thread: its number, or the request it acts on. */
  const after = (text: string) => {
    let f = write(file([]), ask('tm-r00001', 0, 'How deep do the garlic cloves go?'), 0)
    f = write(f, part('tm-r00001', 'About 5 centimetres deep, pointed end up.', 5), 5)
    f = write(f, ask('tm-r00002', 20, text), 20)
    const m = get(f).messages[1]!
    return { req: m.req, reactsTo: m.reactsTo, requests: requestsOf(get(f) as never).length }
  }
  for (const text of REACTIONS) {
    it(`no number and no reply box: ${JSON.stringify(text)}`, () => expect(after(text)).toEqual({ req: undefined, reactsTo: { req: 1 }, requests: 1 }))
  }
  for (const text of ['thanks, but what about 15 C', '\u8c22\u8c22\uff0c\u90a315\u5ea6\u5462', 'ok \u8c22\u8c22\uff0c\u7bf1\u7b06\u5462\uff1f']) {
    it(`a question after the thanks is request #2: ${JSON.stringify(text)}`, () => expect(after(text)).toEqual({ req: 2, reactsTo: undefined, requests: 2 }))
  }
})

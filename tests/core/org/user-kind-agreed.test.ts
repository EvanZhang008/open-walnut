/**
 * A question is never turned away for saying the user agreed to something before (2026-12-23).
 *
 * From 2026-11-20 a word list read "you approved" or "he agreed" in user_kind_why as "the rest is
 * yours, do it now". Words cannot tell a follow-up from a new step, and its mistake sent an agent on
 * without his yes ("You already approved the design; the vendor now wants a signed contract").
 * Whether a step follows from what he agreed to is the agent's to judge, by the charter
 * (TELL_AND_ASK_RULE); an agent that still asks reaches him. The rest of this file is the other
 * checks of the same door.
 */
import { describe, it, expect } from 'vitest'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { emptyThreads, openThread } from '../../../src/core/org/threads-model.js'

const AT = '2026-11-20T21:22:00.000Z'

const REASONS = [
  'You already approved the design; the vendor now wants a signed contract',
  'You approved the trip, but the airline moved the flight to Friday',
  'The user already agreed to the CR, this only updates its pictures',
  '\u4f60\u5df2\u7ecf\u540c\u610f\u8fc7\u8bbe\u8ba1\uff0c\u4f46\u4f9b\u5e94\u5546\u73b0\u5728\u8981\u7b7e\u5408\u540c',
]

describe('a reason that names an earlier yes', () => {
  it.each(REASONS)('still reaches him: %s', (why) => {
    for (const kind of ['outward', 'irreversible', 'user_own'] as const) {
      const v = userKindVerdict({
        user_kind: kind, user_kind_why: why, subject: 'Sign the vendor contract for the orchard gate today?',
        detail: 'The vendor sent the final contract for the gate. It costs nothing more than the quote; signing it binds you for one year.',
      })
      expect(v, JSON.stringify(v)).toMatchObject({ ok: true, kind, why })
    }
  })
})

describe('words of his cover only what they were about', () => {
  // His words in another task, about one CR; the ask is about two other CRs.
  const why = 'You said the CR descriptions and pictures go to you first'
  const words = 'show me the description and the diagram before you publish it'
  const ask = 'Swap in the new descriptions of CR-400000111 and CR-400000222?'

  it('words about another CR are refused for this one, with the rule in the refusal', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: why, user_kind_words: words, user_kind_about: 'CR-1234 (task abcd1234)', subject: ask })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.message).toMatch(/Those words cover only what they were about/)
    expect(() => openThread(emptyThreads('vp'), {
      title: 'New CR descriptions', text: ask, from: 'task', user_kind: 'user_own', user_kind_why: why, user_kind_words: words, user_kind_about: 'CR-1234',
    }, 'task:cis', AT)).toThrow(/Those words cover only what they were about/)
  })

  it('naming the other CR in the reason does not make the ask about it', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: 'You said on CR-1234 that descriptions go to you first', user_kind_words: words, user_kind_about: 'CR-1234', subject: ask })
    expect(v.ok).toBe(false)
  })

  it('words about this very CR pass, and asking alone is no citation', () => {
    const same = 'Swap in the new description of CR-1234?'
    expect(userKindVerdict({ user_kind: 'user_own', user_kind_why: why, user_kind_words: words, user_kind_about: 'CR-1234', subject: same, detail: 'The new text names the retry fix and links its diagram; the old one predates the fix.' }).ok).toBe(true)
    expect(userKindVerdict({ user_kind: 'user_own', user_kind_why: 'The user asked to pick the date himself', subject: 'Pick a date', detail: 'The team offsite can be on May 3 or May 10; both venues hold the booking until Friday.', labels: ['Book it for May 3', 'Book it for May 10'] }).ok).toBe(true)
    // The turn-end line has no room for the words: it is judged as before.
    expect(userKindVerdict({ user_kind: 'user_own', user_kind_why: why }).ok).toBe(true)
  })
})

describe('what a card of his asks in words is his to read: nothing in them turns it away (2026-12-23)', () => {
  const kind = { user_kind: 'user_own', user_kind_why: 'He decides what Walnut builds next' }

  it('a short question, one that points, one with a picture and no review, a plan page with no path', () => {
    for (const subject of ['Put it here, ok?', 'Should we do this? I recommend yes.', 'Store passkeys in the extension? See the plan page.', 'Show the row here? Picture: /tmp/a.png']) {
      expect(userKindVerdict({ ...kind, subject }).ok, subject).toBe(true)
      const { thread } = openThread(emptyThreads('vp'), { title: subject, text: subject, reply: subject, from: 'task', ...kind, options: [{ label: 'OK' }, { label: 'No' }] }, 'task:wifi', AT)
      expect(thread, subject).toMatchObject({ state: 'needs', reply: subject })
    }
  })

  it('a card with no summary, whose post is longer than the one line it shows, is refused for the missing field', () => {
    const card = { title: 'Passkeys', text: 'Go ahead with this plan?\nThe extension stores passkeys next to passwords.', from: 'node' as const, ...kind, options: [{ label: 'Build it' }, { label: 'Skip it' }] }
    expect(() => openThread(emptyThreads('vp'), card, 'task:vp', AT)).toThrow(/has no summary, so it shows him one line/)
    expect(openThread(emptyThreads('vp'), { ...card, reply: 'Store passkeys in the password extension? I recommend yes.' }, 'task:vp', AT).thread.state).toBe('needs')
  })
})

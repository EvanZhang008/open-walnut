/**
 * A question is never turned away for saying the user agreed to something before.
 *
 * No word list may read "you approved" or "he agreed" in user_kind_why as "the rest is yours, do it
 * now": words cannot tell a follow-up from a new step, and a mistake sends an agent on without the
 * user's yes ("You already approved the design; the bakery now wants a new rye order").
 * Whether a step follows from what the user agreed to is the agent's to judge, by the charter
 * (TELL_AND_ASK_RULE); an agent that still asks reaches the user. The rest of this file is the other
 * checks of the same door.
 */
import { describe, it, expect } from 'vitest'
import { userKindVerdict } from '../../../src/core/org/user-kind.js'
import { emptyThreads, openThread } from '../../../src/core/org/threads-model.js'

const AT = '2026-01-01T00:00:00.000Z'

const REASONS = [
  'You already approved the design; the bakery now wants a new rye order',
  'You approved the boat race, but the library moved the start to Friday',
  'The user already agreed to the seed list, this only updates its pictures',
  '\u4f60\u5df2\u7ecf\u540c\u610f\u8fc7\u8bbe\u8ba1\uff0c\u4f46\u9762\u5305\u623f\u73b0\u5728\u8981\u6539\u8ba2\u5355',
]

describe('a reason that names an earlier yes', () => {
  it.each(REASONS)('still reaches him: %s', (why) => {
    for (const kind of ['outward', 'irreversible', 'user_own'] as const) {
      const v = userKindVerdict({
        user_kind: kind, user_kind_why: why, subject: 'Send the final rye order to the bakery today?',
        detail: 'The bakery sent the final list for the order. It holds the same loaves as the draft; sending it fixes the order for one week.',
      })
      expect(v, JSON.stringify(v)).toMatchObject({ ok: true, kind, why })
    }
  })
})

describe('words of his cover only what they were about', () => {
  // The words belong to another task and one CR; the ask is about two other CRs.
  const why = 'The colors of the paper flags and sails are yours to pick'
  const words = 'a green flag and a yellow sail for the paper boat'
  const ask = 'Swap in the new paper flags of CR-100001 and CR-100002?'

  it('words about another CR are refused for this one, with the rule in the refusal', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: why, user_kind_words: words, user_kind_about: 'CR-1234 (task abcd1234)', subject: ask })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.message).toMatch(/Those words cover only what they were about/)
    expect(() => openThread(emptyThreads('vp'), {
      title: 'New paper flags', text: ask, from: 'task', user_kind: 'user_own', user_kind_why: why, user_kind_words: words, user_kind_about: 'CR-1234',
    }, 'task:flags', AT)).toThrow(/Those words cover only what they were about/)
  })

  it('naming the other CR in the reason does not make the ask about it', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: `${why} (CR-1234)`, user_kind_words: words, user_kind_about: 'CR-1234', subject: ask })
    expect(v.ok).toBe(false)
  })

  it('words about this very CR pass, and asking alone is no citation', () => {
    const same = 'Swap in the new paper flag of CR-1234?'
    expect(userKindVerdict({ user_kind: 'user_own', user_kind_why: why, user_kind_words: words, user_kind_about: 'CR-1234', subject: same, detail: 'The new flag shows the lower sail and links its drawing; the old one predates the sail.' }).ok).toBe(true)
    expect(userKindVerdict({ user_kind: 'user_own', user_kind_why: 'The user is asked to pick one of two paints for the lighthouse model', subject: 'Pick a color', detail: 'The lighthouse model can be red or blue; both paints cover the wood equally well and look bright.', labels: ['Paint it red', 'Paint it blue'] }).ok).toBe(true)
    // The turn-end line has no room for the words: it is judged as before.
    expect(userKindVerdict({ user_kind: 'user_own', user_kind_why: why }).ok).toBe(true)
  })
})

describe('what a card of his asks in words is his to read: nothing in them turns it away', () => {
  const kind = { user_kind: 'user_own', user_kind_why: 'He decides what Walnut builds next' }

  it('a short question, one that points, one with a picture and no review, a plan page with no path', () => {
    for (const subject of ['Put it here, ok?', 'Should we do this? I recommend yes.', 'Store passkeys in the extension? See the plan page.', 'Show the row here? Picture: /tmp/a.png']) {
      expect(userKindVerdict({ ...kind, subject }).ok, subject).toBe(true)
      const { thread } = openThread(emptyThreads('vp'), { title: subject, text: subject, reply: subject, from: 'task', ...kind, options: [{ label: 'OK' }, { label: 'No' }] }, 'task:shed', AT)
      expect(thread, subject).toMatchObject({ state: 'needs', reply: subject })
    }
  })
})

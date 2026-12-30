/**
 * An ask about a place outside Walnut is read there again, the user's own replies included, before
 * it is asked, reworded or kept (src/core/answered-there.ts). Without that read, a task can keep
 * asking for something the user has already answered in that place.
 *
 * Every reader of the rule is listed here: the charter every task and lead gets, and the needs
 * re-check. A reader that loses the rule fails, and so does a rule that loses the words that make it work.
 */
import { describe, it, expect } from 'vitest'
import { ANSWERED_THERE_MARKS, ANSWERED_THERE_RECHECK } from '../../src/core/answered-there.js'
import { TELL_AND_ASK_RULE } from '../../src/core/tell-and-ask-rule.js'
import { TEAM_CHARTER } from '../../src/core/team-charter.js'
import { recheckBody } from '../../src/core/sessions/needs-recheck.js'

const T0 = Date.parse('2030-01-01T12:00:00Z')

describe('the answered-there rule', () => {
  it('names the places, the user\'s own messages, and dropping the ask', () => {
    for (const text of [TELL_AND_ASK_RULE, ANSWERED_THERE_RECHECK]) {
      for (const mark of ANSWERED_THERE_MARKS) expect(text).toContain(mark)
      expect(text).toMatch(/mail thread/)
    }
    expect(TELL_AND_ASK_RULE).toMatch(/drop the ask/)
    // Consent: agreeing to one thing never covers a step that touches others or cannot be undone.
    expect(TELL_AND_ASK_RULE).toMatch(/needs their own yes for that step, every time/)
    // A rule the user states is their yes ahead, in its words, so a lead does not ask again for each later step the
    // rule covers. One yes still covers one thing; money, people and deletes only when the rule names them, so a
    // broad rule never approves such a step by accident; and the rule goes in the note: after a compaction the
    // note is the only place it lives.
    expect(TELL_AND_ASK_RULE).toMatch(/A yes covers one thing; a rule they state is their yes ahead in its words \(money, people, deletes only if named\): keep it in your note\./)
    // A press is sent as the user's message, so "I" on a button changes person: written for the agent, it reads as
    // the user, and the agent waits for them. Only the button names the actor, and with the why.
    expect(TELL_AND_ASK_RULE).toContain('makes every answer a button that says what happens next; where who acts differs, only the button says "agent" or "human": pressed, its "I" would mean them.')
    // The rule must not read as if the user's words could never be a standing rule.
    expect(TELL_AND_ASK_RULE).not.toMatch(/cover only what they were about/)
    expect(ANSWERED_THERE_RECHECK).toMatch(/close the thread or set it answered/)
  })

  it('is a bullet of the charter every task and lead gets', () => {
    expect(TEAM_CHARTER).toContain(`- ${TELL_AND_ASK_RULE}`)
  })

  it('rides the needs re-check', () => {
    expect(recheckBody('Pick blue or green for the shed repaint', new Date(T0 - 5 * 3_600_000).toISOString(), T0)).toContain(ANSWERED_THERE_RECHECK)
  })
})

describe('what the user reads is short and uses pictures and GIFs', () => {
  it('the charter says it', () => {
    expect(TEAM_CHARTER).toMatch(/What the user reads is short: .* the answer first, a few lines, a picture, table or GIF over a block of text, long detail in a file by its path/)
  })
})

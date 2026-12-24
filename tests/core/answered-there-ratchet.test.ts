/**
 * An ask about a place outside Walnut is read there again, the user's own replies included, before
 * it is asked, reworded or kept (src/core/answered-there.ts; 2026-11-20: a Slack monitor task asked
 * the user for two hours what he had already answered in the same DM).
 *
 * Every reader of the rule is listed here: the charter every task and lead gets, and the needs
 * re-check. A reader that loses the rule fails, and so does a rule that loses the words that make it work.
 */
import { describe, it, expect } from 'vitest'
import { ANSWERED_THERE_MARKS, ANSWERED_THERE_RECHECK } from '../../src/core/answered-there.js'
import { TELL_AND_ASK_RULE } from '../../src/core/tell-and-ask-rule.js'
import { TEAM_CHARTER } from '../../src/core/team-charter.js'
import { recheckBody } from '../../src/core/sessions/needs-recheck.js'

const T0 = Date.parse('2026-11-20T19:00:00Z')

describe('the answered-there rule', () => {
  it('names the places, the user\'s own messages, and dropping the ask', () => {
    for (const text of [TELL_AND_ASK_RULE, ANSWERED_THERE_RECHECK]) {
      for (const mark of ANSWERED_THERE_MARKS) expect(text).toContain(mark)
      expect(text).toMatch(/mail thread/)
    }
    expect(TELL_AND_ASK_RULE).toMatch(/drop the ask/)
    // Consent: agreeing to one thing never covers a step that touches others or cannot be undone.
    expect(TELL_AND_ASK_RULE).toMatch(/needs their own yes for that step, every time/)
    // A rule he states is his yes ahead, in its words (2026-12-24: he said "once approved, merge", and a lead
    // asked him again for each later change). One yes still covers one thing; money, people and deletes only when
    // the rule names them (a first wording merged a change that handed out payment cards, unasked); and the rule
    // goes in the note: after a compaction the note is the only place it lives.
    expect(TELL_AND_ASK_RULE).toMatch(/A yes covers one thing; a rule they state is their yes ahead in its words \(money, people, deletes only if named\): keep it in your note\./)
    // A press is his message, so "I" on a button changes person (2026-12-24: he pressed "raise it to Level 1, I do it",
    // meaning the agent; it read "I" as him and waited six days). Only the button names the actor, and with the why.
    expect(TELL_AND_ASK_RULE).toContain('makes every answer a button that says what happens next; where who acts differs, only the button says "agent" or "human": pressed, its "I" would mean them.')
    // The sentence it replaced read as "his words are never a rule".
    expect(TELL_AND_ASK_RULE).not.toMatch(/cover only what they were about/)
    expect(ANSWERED_THERE_RECHECK).toMatch(/close the thread or set it answered/)
  })

  it('is a bullet of the charter every task and lead gets', () => {
    expect(TEAM_CHARTER).toContain(`- ${TELL_AND_ASK_RULE}`)
  })

  it('rides the needs re-check', () => {
    expect(recheckBody('Pick 4:00 or 4:30 for the meeting move', new Date(T0 - 5 * 3_600_000).toISOString(), T0)).toContain(ANSWERED_THERE_RECHECK)
  })
})

describe('what the user reads is short (2026-11-20: "no one wants to read this much ... use pictures and GIFs")', () => {
  it('the charter says it', () => {
    expect(TEAM_CHARTER).toMatch(/What the user reads is short: .* the answer first, a few lines, a picture, table or GIF over a block of text, long detail in a file by its path/)
  })
})
